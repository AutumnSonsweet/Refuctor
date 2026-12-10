import { mkdirSync, mkdtempSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { goModules } from '../../../src/engine/go/layout.ts';
import { refuctorGoProject } from '../../../src/engine/go/project.ts';
import {
  goProjectCheck,
  goProjectEnv,
  goTestCommand,
  listGo,
  testedModules,
} from '../../../src/verify/go/project.ts';
import type { GoToolchain } from '../../../src/verify/go/toolchain.ts';
import { go, goEnv, loadGoGrammar, stalledGo } from '../../helpers/go.ts';
import { GOSHOP } from '../../helpers/goshop.ts';
import { removeFolder } from '../../helpers/temp.ts';

beforeAll(loadGoGrammar);

const roots: string[] = [];
afterAll(() => {
  // A go command a timed-out test started may still hold the folder for a moment.
  for (const root of roots) removeFolder(root, 10);
});

/** Writes the files into a folder of their own, or over the ones in `root`. */
function write(files: readonly { path: string; code: string }[], root?: string): string {
  const folder = root ?? mkdtempSync(join(tmpdir(), 'refuctor-goproject-'));
  if (!root) roots.push(folder);
  for (const { path, code } of files) {
    mkdirSync(dirname(join(folder, path)), { recursive: true });
    writeFileSync(join(folder, path), code);
  }
  return folder;
}

/** Every file in a folder and the folders in it, as project paths. */
function filesIn(folder: string, prefix = ''): string[] {
  return readdirSync(folder, { withFileTypes: true }).flatMap((entry) =>
    entry.isDirectory()
      ? filesIn(join(folder, entry.name), `${prefix}${entry.name}/`)
      : [`${prefix}${entry.name}`],
  );
}

describe('the Go modules of a project', () => {
  it('are the folders with a go.mod that the go command does not leave out', () => {
    const paths = ['go.mod', 'main.go', 'tools/go.mod', 'testdata/go.mod', '_old/go.mod', 'a.go'];
    expect(goModules(paths)).toEqual(['', 'tools']);
    expect(goModules(['README.md'])).toEqual([]);
  });

  it('are checked on the toolchain here, with no workspace but one of the project', () => {
    expect(goProjectEnv(['go.mod'])).toEqual({ GOTOOLCHAIN: 'local', GOWORK: 'off' });
    expect(goProjectEnv(['go.work', 'a/go.mod'])).toEqual({ GOTOOLCHAIN: 'local' });
  });

  it('have tests when a test file the go command builds is in them, and not in a module inside', () => {
    const modules = ['', 'tools', 'tools/gen'];
    const paths = ['a_test.go', 'tools/gen/b_test.go', 'tools/testdata/c_test.go', 'tools/x.go'];
    expect(testedModules(paths, modules)).toEqual(['', 'tools/gen']);
    expect(testedModules(['lib/a_test.go'], ['app'])).toEqual([]);
    expect(testedModules(['toolsy/a_test.go'], ['tools'])).toEqual([]);
  });

  it('are not taken for unbuilt or unlisted when a go command runs out of time', async () => {
    const folder = write([
      { path: 'go.mod', code: 'module shop\n\ngo 1.22\n' },
      { path: 'main.go', code: 'package main\n\nfunc main() {}\n' },
    ]);
    const { toolchain, env } = stalledGo(folder);
    expect(await listGo(toolchain, folder, [''], env, 500)).toEqual({
      compiled: new Set(),
      failed: [{ module: '', output: '', cut: { command: 'go list', ms: 500 } }],
    });
    // The original's check ends there, and leaves no reference to compare with.
    const { check, report } = goProjectCheck(toolchain, folder, [''], env, 500);
    expect(await check()).toEqual({ kind: 'cut', module: '', command: 'go build', ms: 500 });
    expect(report).toEqual({ compared: [], unbuilt: [], unvetted: [] });
  });

  it('run their tests with the go command given, without a shell', () => {
    expect(goTestCommand({ command: 'C:/Program Files/Go/bin/go.exe', version: '1.22' })).toEqual({
      program: 'C:/Program Files/Go/bin/go.exe',
      args: ['test', './...'],
    });
  });
});

describe.runIf(go)('the go command on a copy of a project', () => {
  const toolchain: GoToolchain = { command: go as string, version: '' };
  const TIMEOUT = 120_000;
  const env = () => ({ ...goEnv(), ...goProjectEnv([]) });
  const platform = process.platform === 'win32' ? 'windows' : 'other';

  it('lists the files it builds here', async () => {
    const copy = write(GOSHOP);
    const listing = await listGo(toolchain, copy, [''], env(), TIMEOUT);
    expect([...listing.compiled].sort()).toEqual([
      'cart/cart.go',
      'cart/cart_test.go',
      'cart/example_test.go',
      'cart/money.go',
      `cart/platform_${platform}.go`,
      'main.go',
      'web/web.go',
    ]);
    expect(listing.failed).toEqual([]);
  }, 60_000);

  it('finds a version that does not build, or draws other findings from go vet', async () => {
    const copy = write(GOSHOP);
    const { compiled } = await listGo(toolchain, copy, [''], env(), TIMEOUT);
    const { check, report } = goProjectCheck(toolchain, copy, [''], env(), TIMEOUT);
    expect(await check()).toBeUndefined();
    expect(report).toEqual({ compared: [''], unbuilt: [], unvetted: [] });

    const messed = refuctorGoProject(GOSHOP, {
      level: 'summit',
      seed: 2,
      locale: 'en',
      languages: { go: { compiled } },
    });
    write(
      messed.files.flatMap((f) => (f.status === 'deleted' ? [] : [f])),
      copy,
    );
    expect(await check()).toBeUndefined();

    const money = GOSHOP.find((f) => f.path === 'cart/money.go')?.code as string;
    write(
      [{ path: 'cart/money.go', code: money.replace('return total\n', 'return totl\n') }],
      copy,
    );
    expect(await check()).toMatchObject({ kind: 'build', module: '' });
    const printf = money.replace('return 0\n', 'fmt.Printf("%d")\n\t\treturn 0\n');
    write([{ path: 'cart/money.go', code: printf }], copy);
    expect(await check()).toEqual({
      kind: 'vet',
      module: '',
      analyzer: 'printf',
      before: 0,
      after: 1,
    });
    // go build wrote no program into the copy.
    const known = new Set(messed.files.map((f) => f.path));
    expect(filesIn(copy).filter((path) => !known.has(path))).toEqual([]);
  }, 120_000);

  it('builds a module of packages alone, or of one program, and writes no program', async () => {
    const one = [
      { path: 'go.mod', code: 'module example.com/one\n\ngo 1.22\n' },
      { path: 'main.go', code: 'package main\n\nfunc main() {}\n' },
    ];
    for (const files of [GOSHOP.filter((f) => f.path !== 'main.go'), one]) {
      const copy = write(files);
      const { check, report } = goProjectCheck(toolchain, copy, [''], env(), TIMEOUT);
      expect(await check()).toBeUndefined();
      expect(report).toEqual({ compared: [''], unbuilt: [], unvetted: [] });
      expect(await check()).toBeUndefined();
      expect(filesIn(copy).sort()).toEqual(files.map((f) => f.path).sort());
    }
  }, 60_000);

  it('leaves a module out whose original does not build', async () => {
    const broken = GOSHOP.map((f) =>
      f.path === 'main.go' ? { ...f, code: f.code.replace('os.Exit(1)', 'os.Exit()') } : f,
    );
    const copy = write(broken);
    const { check, report } = goProjectCheck(toolchain, copy, [''], env(), TIMEOUT);
    expect(await check()).toBeUndefined();
    expect(report.compared).toEqual([]);
    expect(report.unbuilt).toMatchObject([{ module: '' }]);
    expect(report.unbuilt[0]?.output).toContain('main.go');
    expect(await check()).toBeUndefined();
  }, 60_000);
});
