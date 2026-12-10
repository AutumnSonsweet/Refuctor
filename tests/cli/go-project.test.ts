/**
 * A project's Go on the command line: changed unchecked where there is no Go, and otherwise only
 * where the go command builds it here, with each module built and vetted before and after and its
 * tests run with --test auto (see helpers/go.ts for the Go the tests are given).
 */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import type { ProjectFile } from '../../src/engine/types.ts';
import { go, goEnv } from '../helpers/go.ts';
import { GOSHOP } from '../helpers/goshop.ts';
import { removeFolder } from '../helpers/temp.ts';

const CLI = join(import.meta.dirname, '../../src/cli/main.ts');
const roots: string[] = [];

afterAll(() => {
  for (const root of roots) removeFolder(root);
});

/** Each test runs the command line, which builds, vets and tests the project a few times over. */
const REAL_PROCESSES = { timeout: 240_000 };

/** This environment with nothing on the PATH but Node, so that no Go is found. */
function withoutGo(): NodeJS.ProcessEnv {
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([key]) => key.toLowerCase() !== 'path'),
  );
  return { ...env, PATH: dirname(process.execPath) };
}

/** The Go of the tests' environment, but for a workspace: the command line sees to that. */
function withGo(): NodeJS.ProcessEnv {
  const { GOWORK: _, ...env } = goEnv();
  return env;
}

function cli(args: string[], env: NodeJS.ProcessEnv) {
  const run = spawnSync(process.execPath, [CLI, '--locale', 'en', ...args], {
    encoding: 'utf8',
    env,
    timeout: 230_000,
  });
  return { code: run.status, out: run.stdout, err: run.stderr };
}

/** A fresh folder holding the project's files, and the path its copy goes to. */
function project(files: readonly ProjectFile[]): { root: string; from: string; to: string } {
  const root = mkdtempSync(join(tmpdir(), 'refuctor-go-project-'));
  roots.push(root);
  const from = join(root, 'goshop');
  for (const { path, code } of files) {
    mkdirSync(dirname(join(from, path)), { recursive: true });
    writeFileSync(join(from, path), code);
  }
  return { root, from, to: join(root, 'out') };
}

const read = (folder: string, path: string) => readFileSync(join(folder, path), 'utf8');
const codeOf = (path: string) => GOSHOP.find((f) => f.path === path)?.code;
const changed = (to: string) =>
  GOSHOP.filter((f) => f.path.endsWith('.go') && existsSync(join(to, f.path)))
    .filter((f) => read(to, f.path) !== f.code)
    .map((f) => f.path);

describe('refuctor command line on a Go project', REAL_PROCESSES, () => {
  it('changes the Go unchecked where there is no Go, and says so', () => {
    const { from, to } = project(GOSHOP);
    const run = cli([from, '--out', to, '--level', 'legacy'], withoutGo());
    expect(run.code, run.err).toBe(0);
    expect(run.out).toContain(
      'Go not checked with go build and go vet: no Go 1.21 or later found.',
    );
    expect(run.out).toContain(`then empty or delete ${to}, or pick another output folder, and`);
    expect(run.out).toContain('The project has Go tests; add --test auto to run them.');
    // The lines on Go say all there is to say of a project of Go alone.
    expect(run.out).not.toContain('no entry exports functions');
    expect(changed(to)).toContain('cart/cart.go');
    // What the go command never builds, wherever it runs.
    for (const path of ['testdata/broken.go', '_attic/old.go'])
      expect(read(to, path)).toBe(codeOf(path));
    expect(read(from, 'main.go')).toBe(codeOf('main.go'));
  });

  it('refuses --test auto with no Go to run the tests, or nothing to test', () => {
    const { from, to } = project(GOSHOP);
    const auto = cli([from, '--out', to, '--test', 'auto'], withoutGo());
    expect(auto.code).toBe(2);
    expect(auto.err).toContain(
      "--test auto cannot run the project's Go tests: no Go 1.21 or later found.",
    );
    expect(existsSync(to)).toBe(false);
    const untested = project(GOSHOP.filter((f) => !f.path.endsWith('_test.go')));
    const none = cli([untested.from, '--out', untested.to, '--test', 'auto'], withoutGo());
    expect(none.code).toBe(2);
    expect(none.err).toContain('this project has no Python files and no Go tests');
    const missing = join(from, 'no-go.exe');
    const given = cli([from, '--out', to, '--go', missing], withoutGo());
    expect(given.code).toBe(2);
    expect(given.err).toContain(`The Go given with --go, ${missing}, does not run.`);
  });
});

describe.runIf(go)('refuctor command line on a Go project, with Go', REAL_PROCESSES, () => {
  const other =
    process.platform === 'win32' ? 'cart/platform_other.go' : 'cart/platform_windows.go';

  it('builds, vets and tests each version, changing only what this machine builds', () => {
    const { root, from, to } = project(GOSHOP);
    // A workspace above the copy that it is not in, which the go command would refuse to work in.
    writeFileSync(join(root, 'go.work'), 'go 1.22\n\nuse ./goshop\n');
    const run = cli(
      [from, '--out', to, '--level', 'summit', '--test', 'auto', '--go', go as string],
      withGo(),
    );
    expect(run.code, run.err + run.out).toBe(0);
    expect(run.out).toContain('Build and go vet: both versions build, and vet finds the same');
    expect(run.out).toMatch(
      /Tests: the original and the new version both pass \(.+ test \.\/\.\.\.\)/,
    );
    expect(run.out).toContain('Copied as they are, Go files this machine does not build');
    expect(run.out).toContain(other);
    expect(run.out).toContain('tools/gen.go');
    expect(read(to, other)).toBe(codeOf(other));
    expect(read(to, 'tools/gen.go')).toBe(codeOf('tools/gen.go'));
    expect(changed(to).length).toBeGreaterThan(3);
    // A backup or two, which the go command leaves out.
    const vetted = spawnSync(go as string, ['vet', './...'], { cwd: to, env: goEnv() });
    expect(vetted.status, String(vetted.stderr)).toBe(0);
  });

  it('tests each module where its go.mod is', () => {
    const tool = [
      { path: 'tools/lint/go.mod', code: 'module example.com/lint\n\ngo 1.22\n' },
      {
        path: 'tools/lint/lint.go',
        code: 'package lint\n\n// Count counts the words.\nfunc Count(words []string) int {\n\tn := 0\n\tfor range words {\n\t\tn++\n\t}\n\treturn n\n}\n',
      },
      {
        path: 'tools/lint/lint_test.go',
        code: 'package lint\n\nimport "testing"\n\nfunc TestCount(t *testing.T) {\n\tif Count([]string{"a", "b"}) != 2 {\n\t\tt.Fatal("not 2")\n\t}\n}\n',
      },
    ];
    const { from, to } = project([...GOSHOP, ...tool]);
    const run = cli([from, '--out', to, '--test', 'auto', '--go', go as string], withGo());
    expect(run.code, run.err + run.out).toBe(0);
    expect(run.out).toContain('Build and go vet: in all 2 modules, both versions build');
    expect(run.out).toMatch(/both pass \(.+ test \.\/\.\.\.\)\n/);
    expect(run.out).toMatch(/both pass \(.+ test \.\/\.\.\., run in tools\/lint\)/);
  });

  it('changes a module whose original does not build here, and says it was not checked', () => {
    const broken = GOSHOP.map((f) =>
      f.path === 'main.go' ? { ...f, code: f.code.replace('os.Exit(1)', 'os.Exit()') } : f,
    );
    const { from, to } = project(broken);
    const run = cli([from, '--out', to, '--go', go as string], withGo());
    expect(run.code, run.err + run.out).toBe(0);
    expect(run.out).toContain(
      "The Go in the project was changed but not checked: the original doesn't build on this machine.",
    );
    expect(run.out).toContain('main.go');
    expect(changed(to)).toContain('cart/cart.go');
  });
});
