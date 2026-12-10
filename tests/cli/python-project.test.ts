import { spawnSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { PYSHOP, PYSHOP_APP } from '../helpers/pyshop.ts';
import { python } from '../helpers/python.ts';
import { removeFolder } from '../helpers/temp.ts';

const CLI = join(import.meta.dirname, '../../src/cli/main.ts');
const roots: string[] = [];

afterAll(() => {
  for (const root of roots) removeFolder(root);
});

/** Each test runs the command line and Python in real processes. */
const REAL_PROCESSES = { timeout: 180_000 };

/** A fresh folder holding the files, and the path its copy goes to. */
function project(files: Record<string, string | Buffer>): {
  root: string;
  from: string;
  to: string;
} {
  const root = mkdtempSync(join(tmpdir(), 'refuctor-py-'));
  roots.push(root);
  const from = join(root, 'pyshop');
  for (const [path, code] of Object.entries(files)) {
    mkdirSync(dirname(join(from, path)), { recursive: true });
    writeFileSync(join(from, path), code);
  }
  return { root, from, to: join(root, 'out') };
}

const pyshop = (extra: Record<string, string | Buffer> = {}) =>
  project({ ...Object.fromEntries(PYSHOP.map((f) => [f.path, f.code])), ...extra });

/** Every file under a folder with its bytes. */
function snapshot(root: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const entry of readdirSync(root, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const path = join(entry.parentPath, entry.name);
    out[path.slice(root.length + 1).replaceAll('\\', '/')] = readFileSync(path, 'latin1');
  }
  return out;
}

/** The command line, with the variables given put in its environment instead of those it had. */
function cliWith(env: Record<string, string>, ...args: string[]) {
  const own = Object.entries(process.env).filter(([name]) =>
    Object.keys(env).every((given) => given.toLowerCase() !== name.toLowerCase()),
  );
  const run = spawnSync(process.execPath, [CLI, '--locale', 'en', ...args], {
    encoding: 'utf8',
    timeout: 170_000,
    // A virtual environment active around the tests is not the one they mean.
    env: { ...Object.fromEntries(own), VIRTUAL_ENV: '', ...env },
  });
  return { code: run.status, out: run.stdout, err: run.stderr };
}

const cli = (...args: string[]) => cliWith({}, ...args);

/**
 * A virtual environment of the local Python, without pip, with a .pth file in its site-packages:
 * what an editable install of the project leaves there. Returns its Python.
 */
function environment(root: string, pth: string): string {
  const folder = join(root, 'env');
  const made = spawnSync(python as string, ['-m', 'venv', '--without-pip', folder]);
  if (made.status !== 0) throw new Error(String(made.stderr));
  const bin = join(folder, process.platform === 'win32' ? 'Scripts' : 'bin');
  const own = join(bin, process.platform === 'win32' ? 'python.exe' : 'python');
  const site = spawnSync(own, ['-c', "import sysconfig; print(sysconfig.get_paths()['purelib'])"], {
    encoding: 'utf8',
  }).stdout.trim();
  writeFileSync(join(site, '_pyshop_editable.pth'), pth);
  return own;
}

describe.skipIf(!python)('refuctor command line on a Python project', REAL_PROCESSES, () => {
  it('refuctors a copy, passes its tests there with --test auto and leaves it alone', () => {
    const { from, to } = pyshop({
      '.venv/pyvenv.cfg': 'home = nowhere\n',
      '.venv/Lib/site-packages/x.py': 'x = 1\n',
      'old-env/pyvenv.cfg': 'home = nowhere\n',
      'old-env/lib/thing.py': 'x = 1\n',
      'src/pyshop/__pycache__/cart.cpython-313.pyc': 'bytes',
      'src/pyshop.egg-info/PKG-INFO': 'Name: pyshop\n',
      '.pytest_cache/v/cache/lastfailed': '{}',
      '.mypy_cache/3.13/cart.data.json': '{}',
      '.ruff_cache/0.5.0/1': 'x',
      '.tox/py313/pyvenv.cfg': 'home = nowhere\n',
      '.nox/tests/lib/x.py': 'x = 1\n',
      '.hypothesis/examples/ab/cd': 'x',
    });
    const before = snapshot(from);
    const run = cli(from, '--out', to, '--level', 'legacy', '--seed', '4', '--test', 'auto');
    expect(run.code, run.err).toBe(0);
    expect(snapshot(from)).toEqual(before);
    expect(run.err).toMatch(/Reading .+: \d+ files, 9 of them code/);
    expect(run.out).toMatch(
      /Tests: the original and the new version both pass \(.+ -m (?:unittest discover|pytest -q -p no:cacheprovider)\)/,
    );
    // A config packages it for others to install, so its public modules stay where they are, and
    // what it gains goes beside them.
    const after = snapshot(to);
    const paths = PYSHOP.map((f) => f.path);
    expect(Object.keys(after)).toEqual(expect.arrayContaining(paths));
    const folders = new Set(paths.map(dirname));
    for (const path of Object.keys(after)) expect(folders, path).toContain(dirname(path));
    for (const path of ['setup.py', 'tests/conftest.py', 'README.md', 'pyproject.toml'])
      expect(after[path], path).toBe(before[path]);
    expect(after['src/pyshop/cart.py']).not.toBe(before['src/pyshop/cart.py']);
  });

  it('moves a module of an application into a package made for it, and its tests still pass', () => {
    const { from, to } = project(Object.fromEntries(PYSHOP_APP.map((f) => [f.path, f.code])));
    const run = cli(from, '--out', to, '--level', 'legacy', '--seed', '4', '--test', 'auto');
    expect(run.code, run.err).toBe(0);
    expect(run.out).toMatch(/Tests: the original and the new version both pass/);
    // money.py moves under another name.
    const after = snapshot(to);
    const moved = ['src/pyshop/shared/__init__.py', 'src/pyshop/shared/final.py'];
    const stayed = PYSHOP_APP.map((f) => f.path).filter((path) => path !== 'src/pyshop/money.py');
    expect(Object.keys(after).sort()).toEqual([...stayed, ...moved].sort());
    expect(after['src/pyshop/shared/__init__.py']).toBe('');
    expect(after['tests/test_cart.py']).toContain('from pyshop.shared import final as money');
  });

  it('names the changed files of a language nothing checked, beside the one the tests did', () => {
    const total = [
      'export function total(items) {',
      '  let sum = 0;',
      '  for (const item of items) sum += item.price;',
      '  return sum;',
      '}',
      '',
    ].join('\n');
    const { from, to } = pyshop({ 'web/total.js': total });
    const args = ['--level', 'legacy', '--seed', '4', '--test', 'auto', '--no-calls'];
    const run = cli(from, '--out', to, ...args);
    expect(run.code, run.err).toBe(0);
    expect(run.out).toMatch(/Tests: the original and the new version both pass/);
    expect(run.out).toMatch(/\nChanged JavaScript files nothing checked: .*web\//);
    expect(run.out).not.toContain('Changed Python files');
  });

  it('says --test auto would run the tests when no test was given', () => {
    const { from, to } = pyshop();
    const run = cli(from, '--out', to, '--no-calls');
    expect(run.code, run.err).toBe(0);
    expect(run.out).toContain(
      'Not checked: no --test. The project has Python tests; add --test auto to run them.',
    );
    expect(run.out).not.toContain('Entry calls');
    // Once calls have checked it, or with other code besides, that line comes on its own.
    const called = cli(from, '--out', `${to}-called`).out;
    expect(called).toMatch(/\nEntry calls: .+\nThe project has Python tests; add --test auto/);
    expect(called).not.toContain('Not checked');
    const mixed = pyshop({ 'web/index.js': 'export const a = 1;\n' });
    const both = cli(mixed.from, '--out', mixed.to, '--no-calls').out;
    expect(both).toContain('\nThe project has Python tests; add --test auto to run them.');
    expect(both).not.toContain('no --test. The project');
    // Python alone, with no tests and nothing to call.
    const flat = project({ 'tool.py': 'def f():\n    return 1\n' });
    const alone = cli(flat.from, '--out', flat.to).out;
    expect(alone).not.toContain('--test auto');
    expect(alone).toContain('Not checked: no --test, and no Python tests found in the project.');
  });

  it('says when there is no Python to call the entries with, or the one there is too old', () => {
    // Nothing on the PATH but Node.
    const flat = project({ 'tool.py': 'def f():\n    return 1\n' });
    const none = cliWith({ PATH: dirname(process.execPath) }, flat.from, '--out', flat.to);
    expect(none.code, none.err).toBe(0);
    expect(none.out).toContain('Not checked: no Python 3.10 or later found.');
    expect(none.out).toContain(`then empty or delete ${flat.to}, or pick another output folder`);
    expect(none.out).not.toContain('no Python tests found');
    // A Python that says it is 3.8, with what else it needs to run the tests.
    const { root, from, to } = pyshop();
    const old = environment(
      root,
      'import sys, collections; sys.version_info = collections.namedtuple("v", "major minor micro releaselevel serial")(3, 8, 10, "final", 0)\n',
    );
    const why = `${old} is Python 3.8.10`;
    const alone = cli(from, '--out', to, '--python', old);
    expect(alone.code, alone.err).toBe(0);
    expect(alone.out).toContain(
      `Not checked: ${why}, and checking needs 3.10 or later. To check, empty or delete ${to}, or pick another output folder, and run again with a newer one given with --python.`,
    );
    expect(alone.out).not.toContain('Entry calls');
    const tested = cli(from, '--out', `${to}-tested`, '--python', old, '--test', 'auto');
    expect(tested.code, tested.err).toBe(0);
    expect(tested.out).toContain('Tests: the original and the new version both pass');
    expect(tested.out).toContain(`Python entries not called: ${why}, and calling them needs 3.10`);
    // A file on its own, too.
    const file = cli(join(from, 'src/pyshop/money.py'), '--out', join(root, 'money.py'));
    expect(file.out).not.toContain('Not checked');
    const given = cli(
      join(from, 'src/pyshop/codes.py'),
      '--out',
      join(root, 'codes.py'),
      '--python',
      old,
    );
    expect(given.code, given.err).toBe(0);
    expect(given.out).toContain(
      `Not checked: ${why}, and checking needs 3.10 or later. To check, delete ${join(root, 'codes.py')} and run again`,
    );
  });

  it('calls the modules --entry gives too, before the packages', () => {
    const { from, to } = pyshop();
    const run = cli(from, '--out', to, '--level', 'summit', '--entry', 'src/pyshop/money.py');
    expect(run.code, run.err).toBe(0);
    expect(run.out).toMatch(
      /\nEntry calls: 3 functions exported by src\/pyshop\/money\.py, called \d+ times, same output\nEntry calls: 2 functions exported by src\/pyshop\/__init__\.py/,
    );
  });

  it('runs the tests on the copy where an editable install adds the original to the path', () => {
    const { root, from, to } = pyshop();
    const own = environment(root, `${join(from, 'src')}\n`);
    const run = cli(from, '--out', to, '--test', 'auto', '--python', own);
    expect(run.code, run.err).toBe(0);
    expect(run.out).toContain(`(${own} -m unittest discover)`);
  });

  it('stops when the tests would import the project from outside the copy', () => {
    const { root, from, to } = pyshop();
    const before = snapshot(from);
    const own = environment(
      root,
      `import sys; sys.path.insert(0, ${JSON.stringify(join(from, 'src'))})\n`,
    );
    const run = cli(from, '--out', to, '--test', 'auto', '--python', own);
    expect(run.code).toBe(2);
    expect(run.err).toContain('The tests would import pyshop from outside the copy');
    expect(run.err).toContain(join(from, 'src', 'pyshop', '__init__.py'));
    // The copy is taken away, out folder and all, and the project is left as it was.
    expect(existsSync(to)).toBe(false);
    expect(snapshot(from)).toEqual(before);
    // An out folder that was there, empty, stays, empty.
    mkdirSync(to);
    expect(cli(from, '--out', to, '--test', 'auto', '--python', own).code).toBe(2);
    expect(readdirSync(to)).toEqual([]);
  });

  it('reads Python in the encoding it declares, and keeps what it leaves alone as it was', () => {
    const gbk = (head: string) =>
      Buffer.concat([
        Buffer.from(`# -*- coding: gbk -*-\n${head}def greet(name):\n    return "`),
        Buffer.from([0xc4, 0xe3, 0xba, 0xc3]),
        Buffer.from('" + name\n'),
      ]);
    const { from, to } = project({ 'greet.py': gbk(''), 'setup.py': gbk('') });
    const run = cli(from, '--out', to, '--level', 'contractor');
    expect(run.code, run.err).toBe(0);
    const written = readFileSync(join(to, 'greet.py'), 'utf8');
    expect(written).toContain('# -*- coding: utf-8 -*-');
    expect(written).toContain('"你好"');
    expect(readFileSync(join(to, 'setup.py'))).toEqual(gbk(''));
  });

  it('refuses --test auto without Python to test, and a --python that does not run', () => {
    const js = project({ 'index.js': 'export const a = 1;\n' });
    const auto = cli(js.from, '--out', js.to, '--test', 'auto');
    expect(auto.code).toBe(2);
    expect(auto.err).toContain(
      '--test auto runs Python and Go tests, and this project has no Python files and no Go tests',
    );
    const { from, to } = pyshop();
    const missing = join(from, 'no-python.exe');
    const given = cli(from, '--out', to, '--test', 'auto', '--python', missing);
    expect(given.code).toBe(2);
    expect(given.err).toContain(`The Python given with --python, ${missing}, does not run.`);
  });
});
