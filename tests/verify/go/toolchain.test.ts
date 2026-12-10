import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  checkGoFile,
  differenceOf,
  findGo,
  type GoCheck,
  type GoToolchain,
  moduleGoVersion,
  stderrToCompare,
  vetFindings,
} from '../../../src/verify/go/toolchain.ts';
import {
  busyGo,
  finishedCheck,
  GO_HOOK_MS,
  GO_TEST_MS,
  go,
  goEnv,
  stalledGo,
} from '../../helpers/go.ts';
import { removeFolder } from '../../helpers/temp.ts';

/** Whether a process is still there. */
function isRunning(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

describe('the Go toolchain', () => {
  let folder: string;
  beforeAll(() => {
    folder = mkdtempSync(join(tmpdir(), 'refuctor-toolchain-'));
  });
  afterAll(() => {
    if (folder) removeFolder(folder);
  });

  it('is missing when the command does not run Go', () => {
    expect(findGo(join(folder, 'no-go'))).toEqual({ ok: false, missing: true });
    expect(findGo(process.execPath)).toEqual({ ok: false, missing: true });
  });

  it('says a go command that ran out of time did not finish, not that the file does not build', async () => {
    const { toolchain, env } = stalledGo(folder);
    const file = { name: 'main.go', code: 'package main\n\nfunc main() {}\n' };
    const options = { run: false, runTimeoutMs: 1_000, commandTimeoutMs: 500, env };
    expect(await checkGoFile(toolchain, file, options)).toEqual({
      cut: { command: 'go build', ms: 500 },
    });
  });

  it('stops what a go command started when its time runs out, and clears its folder', async () => {
    const { toolchain, env, report } = busyGo(folder);
    const file = { name: 'main.go', code: 'package main\n\nfunc main() {}\n' };
    const options = { run: false, runTimeoutMs: 1_000, commandTimeoutMs: 4_000, env };
    let held: { pid: number; folder: string } | undefined;
    try {
      expect(await checkGoFile(toolchain, file, options)).toEqual({
        cut: { command: 'go build', ms: 4_000 },
      });
      held = JSON.parse(readFileSync(report, 'utf8'));
      expect(held && isRunning(held.pid)).toBe(false);
      expect(held && existsSync(held.folder)).toBe(false);
    } finally {
      held ??= existsSync(report) ? JSON.parse(readFileSync(report, 'utf8')) : undefined;
      if (held && isRunning(held.pid)) process.kill(held.pid);
    }
  }, 60_000);

  it('says a Go that did not say its version in time did not, not that there is none', () => {
    const { toolchain, env } = stalledGo(folder);
    expect(findGo(toolchain.command, env, 500)).toEqual({
      ok: false,
      cut: { command: 'go env GOVERSION', ms: 500 },
    });
  });

  it('reads the Go version of the nearest go.mod', () => {
    const nested = join(folder, 'module', 'cmd', 'tool');
    mkdirSync(nested, { recursive: true });
    writeFileSync(join(folder, 'module', 'go.mod'), 'module example.com/m\n\ngo 1.22.3\n');
    expect(moduleGoVersion(nested)).toBe('1.22.3');
    writeFileSync(join(folder, 'module', 'go.mod'), 'module example.com/m\n');
    expect(moduleGoVersion(nested)).toBeUndefined();
  });

  it('counts what go vet found, by analyzer, whatever else it printed', () => {
    const finding = (message: string) =>
      `{"posn": "main.go:1:1", "message": ${JSON.stringify(message)}}`;
    const output = [
      '# example.com/a',
      `{\n\t"example.com/a": {\n\t\t"printf": [\n\t\t\t${finding('a } and a "{" in a message')},\n\t\t\t${finding('two')}\n\t\t]\n\t}\n}`,
      '# example.com/b',
      `{\n\t"example.com/b": {\n\t\t"printf": [${finding('three')}],\n\t\t"unreachable": [${finding('four')}]\n\t}\n}`,
    ].join('\n');
    expect(vetFindings(output)).toEqual({ printf: 3, unreachable: 1 });
    expect(vetFindings('')).toEqual({});
  });

  it('compares stderr up to the stacks of goroutines', () => {
    const stderr = 'panic: boom\n\ngoroutine 1 [running]:\nmain.main()\n\t/tmp/main.go:4 +0x1d\n';
    expect(stderrToCompare(stderr)).toBe('panic: boom');
    expect(stderrToCompare('warning\n')).toBe('warning');
  });

  it('tells how a changed version differs, if it does', () => {
    const run = (stdout: string, exitCode = 0) =>
      ({ ok: true, exitCode, stdout, stderr: '' }) as const;
    const check = (findings: Record<string, number>, stdout: string): GoCheck => ({
      build: { ok: true },
      vet: { ok: true, findings },
      run: run(stdout),
    });
    const original = check({ printf: 1 }, 'hi\n');
    expect(differenceOf(original, check({ printf: 1 }, 'hi\n'))).toBeUndefined();
    expect(differenceOf(original, { build: { ok: false, output: 'undefined: x' } })).toEqual({
      kind: 'build',
      output: 'undefined: x',
    });
    expect(differenceOf(original, check({ printf: 1, unreachable: 1 }, 'hi\n'))).toEqual({
      kind: 'vet',
      analyzer: 'unreachable',
      before: 0,
      after: 1,
    });
    expect(differenceOf(original, check({}, 'hi\n'))).toMatchObject({ kind: 'vet', before: 1 });
    expect(differenceOf(original, check({ printf: 1 }, 'ho\n'))).toMatchObject({ kind: 'run' });
    // A run that did not finish tells nothing.
    const timedOut = { ...original, run: { ok: false, reason: 'timeout', detail: '' } as const };
    expect(differenceOf(original, timedOut)).toBeUndefined();
  });
});

describe.runIf(go)('checks of Go files', { timeout: GO_TEST_MS }, () => {
  let toolchain: GoToolchain;
  beforeAll(() => {
    const found = findGo(go, goEnv());
    if (!found.ok) throw new Error('go does not run');
    toolchain = found.toolchain;
  }, GO_HOOK_MS);

  const check = async (
    code: string,
    options: { name?: string; goVersion?: string; run?: boolean } = {},
  ) =>
    finishedCheck(
      await checkGoFile(
        toolchain,
        { name: options.name ?? 'main.go', code },
        {
          goVersion: options.goVersion,
          run: options.run ?? true,
          runTimeoutMs: 30_000,
          env: goEnv(),
        },
      ),
    );

  it('know the version of the toolchain', () => {
    expect(toolchain.version).toMatch(/^1\.\d+/);
  });

  it('know it as it is, whatever other toolchain the environment asks for', () => {
    const found = findGo(go, { ...goEnv(), GOTOOLCHAIN: 'go1.99.0' });
    expect(found.ok && found.toolchain.version).toBe(toolchain.version);
  });

  it('say what the compiler said about a file that does not build', async () => {
    const result = await check('package main\n\nfunc main() {\n\tmissing()\n}\n');
    expect(result.build.ok).toBe(false);
    expect(!result.build.ok && result.build.output).toContain('undefined: missing');
    expect(result.vet).toBeUndefined();
    expect(result.run).toBeUndefined();
  });

  it('count what go vet finds, and run nothing they are not asked to', async () => {
    const code = 'package main\n\nimport "fmt"\n\nfunc main() {\n\tfmt.Printf("%d\\n", "x")\n}\n';
    expect(await check(code, { run: false })).toEqual({
      build: { ok: true },
      vet: { ok: true, findings: { printf: 1 } },
    });
  });

  it('run no package but main', async () => {
    const result = await check('package lib\n\nfunc F() int { return 1 }\n', { name: 'lib.go' });
    expect(result).toEqual({ build: { ok: true }, vet: { ok: true, findings: {} } });
  });

  it('keep the name of the file, which may leave it out of the build', async () => {
    const result = await check('package main\n\nfunc main() {}\n', { name: 'main_plan9.go' });
    expect(result.build.ok).toBe(false);
  });

  it('build with the Go version of the file’s module', async () => {
    const code = `package main

import "fmt"

func main() {
	var fs []func() int
	for i := 0; i < 3; i++ {
		fs = append(fs, func() int { return i })
	}
	for _, f := range fs {
		fmt.Print(f())
	}
	fmt.Println()
}
`;
    // Before Go 1.22 a loop had one variable for all its iterations.
    expect((await check(code, { goVersion: '1.21' })).run).toMatchObject({ stdout: '333\n' });
    expect((await check(code)).run).toMatchObject({ stdout: '012\n' });
    // Never a newer one than the toolchain's, which would download another.
    expect((await check(code, { goVersion: '9.0' })).run).toMatchObject({ stdout: '012\n' });
  });
});
