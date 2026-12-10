import { spawnSync } from 'node:child_process';
import {
  chmodSync,
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';
import { LEDGER } from '../helpers/ledger.ts';
import { python } from '../helpers/python.ts';
import { SHOP } from '../helpers/shop.ts';
import { removeFolder } from '../helpers/temp.ts';

const CLI = join(import.meta.dirname, '../../src/cli/main.ts');
const TSC = join(
  dirname(createRequire(import.meta.url).resolve('typescript/package.json')),
  'bin',
  'tsc',
);
const MATH = SHOP.find((f) => f.path === 'src/math.js')?.code ?? '';
const roots: string[] = [];

afterAll(() => {
  for (const root of roots) removeFolder(root);
});

/**
 * Each test runs the command line in real processes, each given as long as `cli` waits for it:
 * on a busy machine a test that runs it several times outlasts the usual 30 seconds.
 */
const REAL_PROCESSES = { timeout: 120_000 };

/** A fresh folder holding the files, and the path its copy goes to. */
function project(files: Record<string, string>): { from: string; to: string } {
  const root = mkdtempSync(join(tmpdir(), 'refuctor-cli-'));
  roots.push(root);
  const from = join(root, 'shop');
  for (const [path, code] of Object.entries(files)) {
    mkdirSync(dirname(join(from, path)), { recursive: true });
    writeFileSync(join(from, path), code);
  }
  return { from, to: join(root, 'out') };
}

/** Every file under a folder with its bytes, node_modules left out. */
function snapshot(root: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const entry of readdirSync(root, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const path = join(entry.parentPath, entry.name);
    const key = path.slice(root.length + 1).replaceAll('\\', '/');
    if (!key.startsWith('node_modules/')) out[key] = readFileSync(path, 'latin1');
  }
  return out;
}

function cli(...args: string[]) {
  const run = spawnSync(process.execPath, [CLI, '--locale', 'en', ...args], {
    encoding: 'utf8',
    timeout: 120_000,
  });
  return { code: run.status, out: run.stdout, err: run.stderr };
}

/** A shell command that runs a line of JavaScript without double quotes. */
const node = (script: string) => `"${process.execPath}" -e "${script}"`;

const TEST_SCRIPT = `import assert from 'node:assert/strict';
import { receipt, count } from '../src/index.js';
import { check } from './math.test.js';
import { greet } from 'tiny';
assert.equal(receipt([4, 8, 'x'], 'TEN'), 'Total: 2');
assert.equal(receipt([3, 3], 'HALF'), 'Total: 3');
assert.equal(count([1, 'a', 2]), 2);
assert.ok(check());
assert.equal(greet(), 'hi');
`;

/** SHOP with a test command, and a package in node_modules the test imports. */
function shop(extra: Record<string, string> = {}) {
  const files: Record<string, string> = Object.fromEntries(SHOP.map((f) => [f.path, f.code]));
  files['package.json'] = JSON.stringify({
    name: 'shop',
    type: 'module',
    main: 'src/index.js',
    scripts: { test: 'node test/run.js' },
  });
  files['test/run.js'] = TEST_SCRIPT;
  files['node_modules/tiny/package.json'] =
    '{ "name": "tiny", "type": "module", "main": "index.js" }';
  files['node_modules/tiny/index.js'] = "export const greet = () => 'hi';\n";
  return project({ ...files, ...extra });
}

describe('refuctor command line', REAL_PROCESSES, () => {
  it('refuctors a copy, passes the tests there and leaves the project alone', () => {
    const { from, to } = shop();
    const before = snapshot(from);
    const run = cli(from, '--out', to, '--level', 'legacy', '--test', 'npm test');
    expect(run.code, run.err).toBe(0);
    expect(snapshot(from)).toEqual(before);

    const after = snapshot(to);
    // Only internal modules move; everything else stays, and what is not code stays as it was.
    for (const path of Object.keys(before).filter((p) => !(p in after)))
      expect(path).toMatch(/^src\/(?!index\.js).+\.js$/);
    for (const path of ['README.md', 'package.json', 'src/style.css', 'src/broken.js'])
      expect(after[path]).toBe(before[path]);
    expect(after['src/index.js']).not.toBe(before['src/index.js']);
    expect(Object.keys(after).length).toBeGreaterThan(Object.keys(before).length);
    expect(run.out).toMatch(
      /^\d+ files changed \(\d+ modified, \d+ renamed, \d+ added\), \+\d+ -\d+; \d+ unchanged$/m,
    );
    expect(run.out).toContain('Tests: the original and the new version both pass (npm test)');
    expect(run.out).toMatch(
      /Entry calls: 2 functions exported by src\/index\.js, called \d+ times/,
    );
    expect(run.out).toContain('Syntax errors, left unchanged: src/broken.js');
    expect(spawnSync('npm test', { cwd: to, shell: true }).status).toBe(0);
  });

  it('leaves out the change that fails a test, and keeps the rest', () => {
    const { from, to } = shop({
      'test/name.js': `import assert from 'node:assert/strict';
import { total } from '../src/math.js';
assert.equal(total.name, 'total');
`,
    });
    const run = cli(from, '--out', to, '--level', 'contractor', '--test', 'node test/name.js');
    expect(run.code, run.err).toBe(0);
    expect(run.out).toMatch(/Failed the tests, left out: .+ in src\/math\.js/);
    expect(run.err).toContain('Bisecting');
    expect(spawnSync('node test/name.js', { cwd: to, shell: true }).status).toBe(0);
    expect(readFileSync(join(to, 'src/math.js'), 'utf8')).not.toBe(MATH);
  });

  it('takes back the files a left-out move, relay or copy had added', () => {
    // Counts what is in src: any file moved or added there fails it.
    const { from, to } = shop({
      'test/layout.js': `import assert from 'node:assert/strict';
import { readdirSync } from 'node:fs';
assert.equal(readdirSync('src', { recursive: true }).length, 6);
`,
    });
    const run = cli(
      from,
      '--out',
      to,
      '--level',
      'legacy',
      '--test',
      'node test/layout.js',
      '--no-calls',
    );
    expect(run.code, run.err).toBe(0);
    expect(run.out).toMatch(/Failed the tests, left out: /);
    expect(Object.keys(snapshot(to)).sort()).toEqual(Object.keys(snapshot(from)).sort());
  });

  it('stops when the original fails its own tests, and takes away the copy, not what it links', () => {
    const { from, to } = shop();
    const elsewhere = join(dirname(from), 'elsewhere');
    mkdirSync(elsewhere);
    writeFileSync(join(elsewhere, 'keep.txt'), 'mine');
    symlinkSync(elsewhere, join(from, 'outside'), 'junction');
    const before = snapshot(from);
    const failing = 'node -e "process.exit(3)"';
    const run = cli(from, '--out', to, '--test', failing);
    expect(run.code).toBe(1);
    expect(run.err).toContain('The original fails the tests');
    expect(run.err).toContain(`The copy in ${to} is removed.`);
    expect(existsSync(to)).toBe(false);
    // The packages the copy linked to and the folder the project links to are all still there.
    expect(snapshot(from)).toEqual(before);
    expect(readFileSync(join(from, 'node_modules/tiny/index.js'), 'utf8')).toContain('hi');
    expect(readFileSync(join(elsewhere, 'keep.txt'), 'utf8')).toBe('mine');
    // An empty folder given to copy into stays, empty again.
    const given = join(dirname(from), 'given');
    mkdirSync(given);
    expect(cli(from, '--out', given, '--test', failing).code).toBe(1);
    expect(readdirSync(given)).toEqual([]);
  });

  it('says when the tests of the original ran out of time', () => {
    const { from, to } = shop();
    const slow = node('setTimeout(() => {}, 30000)');
    const run = cli(from, '--out', to, '--timeout', '1', '--test', slow, '--no-calls');
    expect(run.code).toBe(1);
    expect(run.err).toContain("The original's tests timed out (--timeout)");
    expect(run.err).not.toContain('The original fails the tests');
  });

  it('blames no change for tests that run past --timeout on the new version', () => {
    // The tests stall once src/math.js is not the original.
    const { from, to } = shop({
      'test/math.orig': MATH,
      'test/slow.js': `import { readFileSync } from 'node:fs';
if (readFileSync('src/math.js', 'utf8') !== readFileSync('test/math.orig', 'utf8'))
  setTimeout(() => {}, 60000);
`,
    });
    const run = cli(
      from,
      '--out',
      to,
      '--level',
      'contractor',
      '--timeout',
      '5',
      '--test',
      'node test/slow.js',
      '--no-calls',
    );
    expect(run.code, run.err).toBe(1);
    expect(run.err).toMatch(
      /Tests timed out: node test\/slow\.js ran past --timeout \(5 s\) on the new version; the original took [\d.]+ s/,
    );
    expect(run.err).not.toContain('Bisecting');
    expect(run.out).not.toContain('Failed the tests, left out');
    // Taken away, so that the run can be repeated with a bigger --timeout.
    expect(run.err).toContain(`The copy in ${to} is removed.`);
    expect(existsSync(to)).toBe(false);
  });

  it('blames nothing, and calls no entry, when the original does not repeat itself', () => {
    const { from, to } = shop({
      'src/index.js': 'export function where(n) {\n  return process.pid + n;\n}\n',
    });
    const run = cli(from, '--out', to);
    expect(run.code, run.err).toBe(0);
    expect(run.out).toContain(
      'src/index.js not called: the original gives different results in two runs',
    );
    expect(run.out).not.toContain('Failed the tests');
    expect(snapshot(to)).not.toEqual(snapshot(from));
  });

  it('messes up a TypeScript project, and its own tsc finds nothing wrong with the copy', () => {
    const { from, to } = project(Object.fromEntries(LEDGER.map((f) => [f.path, f.code])));
    const before = snapshot(from);
    const tsc = `"${process.execPath}" "${TSC}" -p . --noEmit`;
    const run = cli(from, '--out', to, '--level', 'summit', '--test', tsc);
    expect(run.code, run.err).toBe(0);
    expect(run.err).toContain(`Reading ${from}: 10 files, 8 of them code`);
    expect(run.out).toContain('Tests: the original and the new version both pass');
    expect(run.out).not.toContain('Failed the tests');
    // summarize, and printReport, which it forwards from report.ts.
    expect(run.out).toMatch(
      /Entry calls: 2 functions exported by src\/index\.ts, called \d+ times, same output/,
    );
    const after = snapshot(to);
    expect(after['src/index.ts']).not.toBe(before['src/index.ts']);
    expect(Object.keys(after).filter((path) => path.includes('.refuctor'))).toEqual([]);
    for (const path of ['src/legacy.d.ts', 'src/env.d.ts', 'tsconfig.json'])
      expect(after[path]).toBe(before[path]);
  });

  it('copies the files a tool generated as they are, and names them', () => {
    const generated = `// @generated by a script\n${MATH}`;
    const { from, to } = shop({ 'src/math.js': generated });
    const run = cli(from, '--out', to, '--no-calls', '--level', 'summit');
    expect(run.code, run.err).toBe(0);
    expect(run.out).toContain('Files a tool generated, copied as they are: src/math.js');
    expect(readFileSync(join(to, 'src/math.js'), 'utf8')).toBe(generated);
  });

  it('says when nothing tested the copy', () => {
    const { from, to } = shop();
    const run = cli(from, '--out', to, '--no-calls');
    expect(run.code, run.err).toBe(0);
    expect(run.out).toContain('Not checked');
  });

  it('keeps Windows line endings and byte order marks', () => {
    const math = `\uFEFF${MATH.replace(/\n/g, '\r\n')}`;
    const readme = '\uFEFF# Shop\r\n';
    const { from, to } = shop({ 'src/math.js': math, 'README.md': readme });
    expect(cli(from, '--out', to).code).toBe(0);
    const changed = readFileSync(join(to, 'src/math.js'), 'utf8');
    expect(changed).not.toBe(math);
    expect(changed.startsWith('\uFEFF')).toBe(true);
    expect(
      changed.split('\n').every((line, i, all) => i === all.length - 1 || line.endsWith('\r')),
    ).toBe(true);
    expect(readFileSync(join(to, 'README.md'), 'utf8')).toBe(readme);
  });

  it.skipIf(process.platform === 'win32')('keeps a script executable', () => {
    const { from, to } = shop();
    chmodSync(join(from, 'src/math.js'), 0o755);
    expect(cli(from, '--out', to).code).toBe(0);
    expect(statSync(join(to, 'src/math.js')).mode & 0o111).toBe(0o111);
  });

  it('gives the copy node_modules of its own, with workspace packages linked to their copies', () => {
    const { from, to } = shop({
      'packages/lib/package.json': '{ "name": "lib", "type": "module", "main": "index.js" }',
      'packages/lib/index.js': "export const where = 'lib';\n",
    });
    symlinkSync(join(from, 'packages/lib'), join(from, 'node_modules/lib'), 'junction');
    const cache = node(
      "require('fs').mkdirSync('node_modules/.cache', { recursive: true }); require('fs').writeFileSync('node_modules/.cache/x', '1')",
    );
    const run = cli(from, '--out', to, '--test', cache, '--no-calls');
    expect(run.code, run.err).toBe(0);
    expect(lstatSync(join(to, 'node_modules')).isSymbolicLink()).toBe(false);
    expect(realpathSync(join(to, 'node_modules/lib'))).toBe(realpathSync(join(to, 'packages/lib')));
    expect(realpathSync(join(to, 'node_modules/tiny'))).toBe(
      realpathSync(join(from, 'node_modules/tiny')),
    );
    expect(readdirSync(join(to, 'node_modules/.cache'))).toEqual(['x']);
    expect(readdirSync(join(from, 'node_modules'))).not.toContain('.cache');
  });

  it('never writes through a node_modules that is a link to somewhere else', () => {
    const { from, to } = shop();
    const shared = join(dirname(from), 'shared_modules');
    renameSync(join(from, 'node_modules'), shared);
    symlinkSync(shared, join(from, 'node_modules'), 'junction');
    const before = readdirSync(shared);
    const run = cli(from, '--out', to, '--test', 'npm test', '--no-calls');
    expect(run.code, run.err).toBe(0);
    expect(lstatSync(join(to, 'node_modules')).isSymbolicLink()).toBe(false);
    expect(readdirSync(shared)).toEqual(before);
  });

  it('makes links into the project point into the copy', () => {
    const { from, to } = shop({ 'assets/logo.txt': 'logo' });
    symlinkSync(join(from, 'assets'), join(from, 'assets-link'), 'junction');
    expect(cli(from, '--out', to, '--no-calls').code).toBe(0);
    expect(realpathSync(join(to, 'assets-link'))).toBe(realpathSync(join(to, 'assets')));
  });

  it('calls entry functions without letting them write files or start processes', () => {
    const { from, to } = shop({
      'src/index.js': `import { execSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';

export function save(text) {
  try {
    writeFileSync('written.txt', String(text));
    return 'wrote';
  } catch (error) {
    return error.code;
  }
}

export function launch() {
  try {
    execSync('echo ran > ran.txt');
    return 'ran';
  } catch (error) {
    return error.code;
  }
}
`,
    });
    const run = cli(from, '--out', to);
    expect(run.code, run.err).toBe(0);
    expect(run.out).toMatch(/Entry calls: 2 functions exported by src\/index\.js/);
    const files = readdirSync(to);
    expect(files).not.toContain('written.txt');
    expect(files).not.toContain('ran.txt');
  });

  it('adds the entries it is given to those it finds', () => {
    const { from, to } = shop();
    const run = cli(from, '--out', to, '--entry', './src/math.js');
    expect(run.code, run.err).toBe(0);
    expect(run.out).toContain('exported by src/index.js');
    expect(run.out).toContain('exported by src/math.js');
  });

  it('leaves out what git ignores', () => {
    const { from, to } = shop({ '.gitignore': 'node_modules/\nscratch.js\n', 'scratch.js': 'x' });
    if (spawnSync('git', ['init', '-q'], { cwd: from }).status !== 0) return;
    expect(cli(from, '--out', to).code).toBe(0);
    const copied = snapshot(to);
    expect(copied['scratch.js']).toBeUndefined();
    expect(copied['.gitignore']).toBeDefined();
  });

  it.runIf(process.platform === 'win32')(
    'runs the git on the PATH, not a git.exe in the folder it starts in',
    () => {
      const { from, to } = shop({ '.gitignore': 'node_modules/\nscratch.js\n', 'scratch.js': 'x' });
      if (spawnSync('git', ['init', '-q'], { cwd: from }).status !== 0) return;
      // Something that is not git, under its name, where Windows looks first by default.
      const here = dirname(from);
      const system = join(process.env.SystemRoot ?? 'C:/Windows', 'System32');
      copyFileSync(join(system, 'whoami.exe'), join(here, 'git.exe'));
      const env = Object.fromEntries(
        Object.entries(process.env).filter(
          ([key]) => !/^NoDefaultCurrentDirectoryInExePath$/i.test(key),
        ),
      );
      const run = spawnSync(process.execPath, [CLI, from, '--out', to, '--no-calls'], {
        cwd: here,
        env,
        encoding: 'utf8',
        timeout: 120_000,
      });
      expect(run.status, run.stderr).toBe(0);
      expect(snapshot(to)['scratch.js']).toBeUndefined();
    },
  );

  it('runs no program that the settings of the repository name', () => {
    const { from, to } = shop({ '.gitignore': 'node_modules/\n' });
    if (spawnSync('git', ['init', '-q'], { cwd: from }).status !== 0) return;
    const marker = join(dirname(from), 'ran');
    const hook = join(dirname(from), 'hook.sh');
    writeFileSync(hook, `#!/bin/sh\necho ran > '${marker.replaceAll('\\', '/')}'\n`);
    chmodSync(hook, 0o755);
    spawnSync('git', ['config', 'core.fsmonitor', hook.replaceAll('\\', '/')], { cwd: from });
    expect(cli(from, '--out', to, '--no-calls').code).toBe(0);
    expect(existsSync(marker)).toBe(false);
  });

  it('reads every file of a folder that the repository around it ignores', () => {
    const { from, to } = shop();
    const parent = dirname(from);
    writeFileSync(join(parent, '.gitignore'), 'shop/\n');
    if (spawnSync('git', ['init', '-q'], { cwd: parent }).status !== 0) return;
    expect(cli(from, '--out', to, '--no-calls').code).toBe(0);
    expect(Object.keys(snapshot(to))).toContain('src/index.js');
  });

  it('copies a repository nested in the project as plain files', () => {
    const { from, to } = shop({ 'sub/index.js': 'export const sub = 1;\n' });
    if (spawnSync('git', ['init', '-q'], { cwd: from }).status !== 0) return;
    spawnSync('git', ['init', '-q'], { cwd: join(from, 'sub') });
    expect(cli(from, '--out', to, '--no-calls').code).toBe(0);
    const copied = Object.keys(snapshot(to));
    expect(copied).toContain('sub/index.js');
    expect(copied.filter((path) => path.includes('//') || path.includes('.git/'))).toEqual([]);
  });

  it('keeps moved and added files off the paths git ignores', () => {
    const { from, to } = shop();
    if (spawnSync('git', ['init', '-q'], { cwd: from }).status !== 0) return;
    const args = ['--level', 'summit', '--no-calls'];
    expect(cli(from, '--out', to, ...args).code).toBe(0);
    const before = Object.keys(snapshot(from));
    const fresh = Object.keys(snapshot(to)).filter((path) => !before.includes(path));
    expect(fresh.length).toBeGreaterThan(0);

    // Ignored through .git, so no file of the project names them.
    writeFileSync(join(from, '.git/info/exclude'), fresh.map((path) => `/${path}\n`).join(''));
    const again = join(dirname(to), 'again');
    expect(cli(from, '--out', again, ...args).code).toBe(0);
    const now = Object.keys(snapshot(again)).filter((path) => !before.includes(path));
    expect(now.length).toBeGreaterThan(0);
    expect(now.filter((path) => fresh.includes(path))).toEqual([]);
  });

  it('keeps moved and added files off the paths a .gitignore names, without git too', () => {
    // Not UTF-8, so the engine sees no more of it than its name, whatever rules it holds.
    const gitignore = (rules: string) => Buffer.from(`# caf\xe9\n${rules}`, 'latin1');
    const { from, to } = shop();
    writeFileSync(join(from, '.gitignore'), gitignore(''));
    const args = ['--level', 'summit', '--no-calls'];
    expect(cli(from, '--out', to, ...args).code).toBe(0);
    const before = Object.keys(snapshot(from));
    const fresh = Object.keys(snapshot(to)).filter((path) => !before.includes(path));
    expect(fresh.length).toBeGreaterThan(0);

    writeFileSync(join(from, '.gitignore'), gitignore(fresh.map((path) => `/${path}\n`).join('')));
    const again = join(dirname(to), 'again');
    expect(cli(from, '--out', again, ...args).code).toBe(0);
    const now = Object.keys(snapshot(again)).filter((path) => !before.includes(path));
    expect(now.length).toBeGreaterThan(0);
    expect(now.filter((path) => fresh.includes(path))).toEqual([]);
  });

  it('keeps in place the scripts a link leads to', () => {
    const args = ['--level', 'summit', '--no-calls'];
    const moved = (from: string, to: string) => {
      const after = snapshot(to);
      return Object.keys(snapshot(from)).filter((path) => !(path in after));
    };
    const plain = shop();
    expect(cli(plain.from, '--out', plain.to, ...args).code).toBe(0);
    expect(moved(plain.from, plain.to).length).toBeGreaterThan(0);

    const { from, to } = shop();
    symlinkSync(join(from, 'src'), join(from, 'src-link'), 'junction');
    expect(cli(from, '--out', to, ...args).code).toBe(0);
    expect(moved(from, to)).toEqual([]);
  });

  it('sees a link leads into the project however its target is spelt', () => {
    const { from, to } = shop({ 'assets/logo.txt': 'logo' });
    const alias = join(dirname(from), 'alias');
    symlinkSync(from, alias, 'junction');
    symlinkSync(join(alias, 'assets'), join(from, 'assets-link'), 'junction');
    const touch = node("require('fs').writeFileSync('assets-link/touched.txt', '1')");
    const run = cli(from, '--out', to, '--test', touch, '--no-calls');
    expect(run.code, run.err).toBe(0);
    expect(realpathSync(join(to, 'assets-link'))).toBe(realpathSync(join(to, 'assets')));
    expect(readdirSync(join(from, 'assets'))).toEqual(['logo.txt']);
  });

  it('refuses a folder that is not there, an output that is not empty, and bad options', () => {
    const { from, to } = shop();
    expect(cli(join(from, 'nope')).code).toBe(2);
    mkdirSync(to);
    writeFileSync(join(to, 'keep.txt'), 'mine');
    const busy = cli(from, '--out', to);
    expect(busy.code).toBe(2);
    expect(busy.err).toContain('is not empty');
    expect(readFileSync(join(to, 'keep.txt'), 'utf8')).toBe('mine');
    expect(cli(from, '--out', from).code).toBe(2);
    const inside = cli(from, '--out', join(from, 'out'));
    expect(inside.code).toBe(2);
    expect(inside.err).toContain('cannot be the project folder, or inside it');
    expect(existsSync(join(from, 'out'))).toBe(false);
    expect(cli(from, '--level', 'boss').code).toBe(2);
    expect(cli(from, '--entry', 'src/nope.js').code).toBe(2);
    const empty = join(dirname(from), 'empty');
    mkdirSync(empty);
    const nothing = cli(empty, '--out', join(dirname(from), 'empty-out'));
    expect(nothing.code).toBe(2);
    expect(nothing.err).toContain('holds no files');
    expect(cli('--help').out).toContain('Usage: refuctor');
  });

  it('says in its own words what is wrong with the command line, and where to look', () => {
    const { from } = shop();
    const zh = cli(from, '--colour', '--locale', 'zh');
    expect(zh.code).toBe(2);
    expect(zh.err.trim()).toBe('未知选项 --colour。\n所有选项见 refuctor --help。');
    const en = cli(from, '-s', '');
    expect(en.code).toBe(2);
    expect(en.err.trim()).toBe(
      'The seed must be a whole number, not "".\nSee refuctor --help for every option.',
    );
  });
});

describe('refuctor command line on a single file', REAL_PROCESSES, () => {
  const TYPESCRIPT = [
    'interface Item { price: number; qty: number }',
    'export function total(items: Item[], discount: number): number {',
    '  let sum = 0;',
    '  for (const item of items) sum += item.price * item.qty;',
    '  return Math.max(0, sum - discount);',
    '}',
    '',
  ].join('\n');

  /** A fresh folder holding one file with the given bytes; its path. */
  function file(name: string, content: string | Buffer): string {
    const root = mkdtempSync(join(tmpdir(), 'refuctor-file-'));
    roots.push(root);
    writeFileSync(join(root, name), content);
    return join(root, name);
  }

  it('writes the mess next to the file, checked by random calls, and leaves the file alone', () => {
    const path = file('cart.ts', TYPESCRIPT);
    const run = cli(path, '--level', 'legacy');
    expect(run.code).toBe(0);
    expect(run.err).toContain('TypeScript');
    expect(run.out).toMatch(/Random calls: \d+, same output/);
    const out = join(dirname(path), 'cart-refuctored.ts');
    expect(run.out).toContain(out);
    expect(readFileSync(out, 'utf8')).not.toBe(TYPESCRIPT);
    expect(readFileSync(path, 'utf8')).toBe(TYPESCRIPT);
  });

  it('leaves out the calls that fetch, and checks nothing when most of them do', () => {
    const add = 'export function add(a, b) {\n  return a + b;\n}\n';
    const scale = 'export function scale(a) {\n  return a * 3;\n}\n';
    const status =
      "export async function status(path) {\n  const reply = await fetch('https://example.com/' + path);\n  return reply.status;\n}\n";
    // A refusal the code catches is one all the same.
    const size =
      "export async function size(path) {\n  try {\n    return (await fetch('https://example.com/' + path)).status;\n  } catch {\n    return -1;\n  }\n}\n";
    const few = cli(file('few.js', [add, scale, status].join('\n')));
    expect(few.code, few.err).toBe(0);
    expect(few.out).toMatch(/Random calls: \d+, same output/);
    expect(few.out).toMatch(
      /\d+ more calls tried to write files, reach the network or start processes, which a check does not allow, and were not compared/,
    );
    const most = cli(file('most.js', [status, size, add].join('\n')));
    expect(most.code, most.err).toBe(0);
    expect(most.out).not.toContain('Random calls');
    expect(most.out).toContain(
      'Most calls of the original write files, reach the network or start processes',
    );
  });

  it('keeps Windows line endings and a byte order mark', () => {
    const code =
      'function greet(name) {\r\n  console.log("hi " + name);\r\n  return name.length;\r\n}\r\n';
    const path = file(
      'greet.js',
      Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(code)]),
    );
    const out = join(dirname(path), 'greet.out.js');
    expect(cli(path, '--out', out).code).toBe(0);
    const written = readFileSync(out);
    expect([...written.subarray(0, 3)]).toEqual([0xef, 0xbb, 0xbf]);
    const text = written.toString('utf8');
    expect(text.split('\n').length - 1).toBe(text.split('\r\n').length - 1);
  });

  it('names the language that reads a file whose name says another', () => {
    const path = file('cart.js', TYPESCRIPT);
    const misread = cli(path);
    expect(misread.code).toBe(2);
    expect(misread.err).toContain('add --language typescript');
    expect(cli(path, '--language', 'typescript').code).toBe(0);
    const cpp = cli(file('main.ts', '#include <stdio.h>\nint main() { return 0; }\n'));
    expect(cpp.code).toBe(2);
    expect(cpp.err).toContain('Supported: JavaScript, TypeScript, Python and Go.');
  });

  it('finds the syntax error of a file named for no language where the language it looks like does', () => {
    const broken = file('totals', '# Totals\nimport os\n\n\ndef total(:\n    return 1\n');
    const run = cli(broken);
    expect(run.code).toBe(2);
    // After the line that says it reads the file as Python.
    const said = run.err.trim().split('\n').at(-1) ?? '';
    expect(said.startsWith(`${broken}, read as Python, has a syntax error at line 5,`), said).toBe(
      true,
    );
    // It is Python, so nothing more to say than where the error is.
    expect(said).toMatch(/column \d+\.$/);
    const rust = file('main', 'fn main() {\n    let mut total = 0;\n}\n');
    const other = cli(rust);
    expect(other.code).toBe(2);
    expect(other.err.trim()).toBe(
      `${rust} looks like Rust, which isn't supported. Supported: JavaScript, TypeScript, Python and Go.`,
    );
  });

  it('says a file with no code in it is empty, whatever its language', () => {
    for (const [name, code] of [
      ['empty.go', ''],
      ['empty.js', ''],
      ['blank.py', '\n  \n'],
    ]) {
      const path = file(name as string, code as string);
      const run = cli(path);
      expect(run.code).toBe(2);
      expect(run.err.trim()).toBe(`${path} is empty: there is no code to refuctor.`);
    }
  });

  it('copies a file a tool generated as it is, and says so', () => {
    const code = `// Code generated by a script. DO NOT EDIT.\n\n${TYPESCRIPT}`;
    const path = file('cart.ts', code);
    const run = cli(path, '--level', 'summit');
    expect(run.code, run.err).toBe(0);
    expect(run.out).toContain('A tool generated this file');
    expect(readFileSync(join(dirname(path), 'cart-refuctored.ts'), 'utf8')).toBe(code);
  });

  it('says why it could not run the file on its own', () => {
    const path = file('uses.js', "import { x } from './dep.js';\nexport const f = (a) => a + x;\n");
    const run = cli(path);
    expect(run.code).toBe(0);
    expect(run.out).toContain('Give refuctor the whole folder');
  });

  it('reads Python in the encoding it declares, and writes UTF-8 that says so', () => {
    const gbk = Buffer.concat([
      Buffer.from('# -*- coding: gbk -*-\ndef greet(name):\n    return "'),
      Buffer.from([0xc4, 0xe3, 0xba, 0xc3]),
      Buffer.from('" + name\n'),
    ]);
    const path = file('greet.py', gbk);
    const run = cli(path, '--no-calls');
    expect(run.code).toBe(0);
    const written = readFileSync(join(dirname(path), 'greet-refuctored.py'), 'utf8');
    expect(written).toContain('# -*- coding: utf-8 -*-');
    expect(written).toContain('"你好"');
    expect(readFileSync(path)).toEqual(gbk);
  });

  it('reads a file without an extension as Python, where it shows the signs', () => {
    const run = cli(file('hello', 'print("Hello, World!")\n'), '--no-calls');
    expect(run.code).toBe(0);
    expect(run.err).toContain('Python');
  });

  it.skipIf(!python)('runs Python in its own folder, where the modules it imports are', () => {
    const path = file(
      'price.py',
      'import rates\n\ndef price(amount):\n    return amount * rates.TAX\n',
    );
    writeFileSync(join(dirname(path), 'rates.py'), 'TAX = 1.13\n');
    const run = cli(path);
    expect(run.code).toBe(0);
    expect(run.out).toMatch(/Random calls: \d+, same output/);
    expect(readdirSync(dirname(path)).sort()).toEqual([
      'price-refuctored.py',
      'price.py',
      'rates.py',
    ]);
  });

  it('imports no module that a file beside the input or the output would stand in for', () => {
    const code = [
      'def loads(text):',
      '    count = 0',
      '    count += len(text)',
      '    return count',
      '',
      'def dumps(value):',
      '    return str(value)',
      '',
    ].join('\n');
    const imported = (output: string) =>
      ['json', 'copy', 'threading'].filter((module) =>
        new RegExp(`^import ${module} `, 'm').test(readFileSync(output, 'utf8')),
      );
    const options = ['--level', 'summit', '--seed', '1', '--no-calls'];
    const alone = file('work.py', code);
    expect(cli(alone, ...options).code).toBe(0);
    expect(imported(join(dirname(alone), 'work-refuctored.py'))).toEqual([
      'json',
      'copy',
      'threading',
    ]);
    const path = file('work.py', code);
    writeFileSync(join(dirname(path), 'json.py'), 'x = 1\n');
    writeFileSync(join(dirname(path), 'copy.py'), 'x = 1\n');
    const out = join(dirname(file('threading.py', 'x = 1\n')), 'work.py');
    expect(cli(path, ...options, '--out', out).code).toBe(0);
    expect(imported(out)).toEqual([]);
    // On the safe side: a folder that is no package would lose to the standard library's copy,
    // but any name beside the file counts.
    const beside = file('work.py', code);
    mkdirSync(join(dirname(beside), 'copy'));
    expect(cli(beside, ...options).code).toBe(0);
    expect(imported(join(dirname(beside), 'work-refuctored.py'))).toEqual(['json', 'threading']);
  });

  it('refuses folder options, an output that is there, and a language for a folder', () => {
    const path = file('cart.ts', TYPESCRIPT);
    const folderOnly = cli(path, '--test', 'npm test', '--entry', 'a.js');
    expect(folderOnly.code).toBe(2);
    expect(folderOnly.err).toContain('--test, --entry are for project folders');
    writeFileSync(join(dirname(path), 'cart-refuctored.ts'), 'mine');
    expect(cli(path).err).toContain('is already there');
    expect(readFileSync(join(dirname(path), 'cart-refuctored.ts'), 'utf8')).toBe('mine');
    expect(cli(path, '--out', path).code).toBe(2);
    expect(cli(dirname(path), '--language', 'typescript').err).toContain('is for single files');
  });

  it('says before any work that the result has nowhere to go, in plain words', () => {
    const path = file('cart.ts', TYPESCRIPT);
    for (const folder of [join(dirname(path), 'missing'), path]) {
      const run = cli(path, '--out', join(folder, 'out.ts'));
      expect(run.code).toBe(2);
      expect(run.err).toContain(`There is no folder ${folder} to write the result in.`);
      expect(run.err).not.toContain('Reading');
    }
    // A folder that cannot be written to, as Node says it.
    const preload = join(dirname(path), 'denied.mjs');
    const lines = [
      "import fs from 'node:fs/promises';",
      "import { syncBuiltinESMExports } from 'node:module';",
      'fs.writeFile = async (path) => {',
      "  const error = new Error('EPERM: operation not permitted, open ' + path);",
      "  throw Object.assign(error, { code: 'EPERM', syscall: 'open', path });",
      '};',
      'syncBuiltinESMExports();',
    ];
    writeFileSync(preload, lines.join('\n'));
    const args = ['--import', pathToFileURL(preload).href, CLI, '--locale', 'en', path];
    const run = spawnSync(process.execPath, args, { encoding: 'utf8', timeout: 60_000 });
    expect(run.status).toBe(3);
    expect(run.stderr.trim()).toBe(
      `Could not read or write ${dirname(path)}: no permission, or another program has it open.`,
    );
    expect(readdirSync(dirname(path)).sort()).toEqual(['cart.ts', 'denied.mjs']);
  });

  it('ends on a bug, thrown or broken out of a callback, with its own exit code', () => {
    const path = file('cart.ts', TYPESCRIPT);
    // Reading the file breaks as a bug would: at once, or later in a callback.
    const broken = {
      thrown: "fs.readFile = async () => { throw new TypeError('broken on purpose'); };",
      later: `fs.readFile = () => {
        setImmediate(() => { throw new RangeError('broken on purpose'); });
        return new Promise(() => {});
      };`,
    };
    for (const [how, patch] of Object.entries(broken)) {
      const preload = join(dirname(path), `${how}.mjs`);
      const lines = [
        "import fs from 'node:fs/promises';",
        "import { syncBuiltinESMExports } from 'node:module';",
        patch,
        'syncBuiltinESMExports();',
      ];
      writeFileSync(preload, lines.join('\n'));
      const args = ['--import', pathToFileURL(preload).href, CLI, '--locale', 'en', path];
      const run = spawnSync(process.execPath, args, { encoding: 'utf8', timeout: 60_000 });
      expect(run.status, run.stderr).toBe(4);
      expect(run.stderr).toContain('broken on purpose');
      expect(run.stderr).toContain('This is a bug in Refuctor. Please report it');
    }
    expect(cli('--help').out).toContain('4 a bug in Refuctor');
  });
});
