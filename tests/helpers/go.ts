/**
 * Helpers for the Go tests: the grammar loaded from node_modules, and a Go toolchain as the judge
 * of what Go code means. Tests that need Go run only where two variables say where it is:
 *
 * - REFUCTOR_GO: the go command, `/usr/local/go/bin/go` say;
 * - REFUCTOR_GO_DATA: a folder of the tests' own for Go's caches, settings and modules, so they
 *   leave the user's alone.
 *
 * Every go command runs offline, on the toolchain it is given, with two jobs at a time at most.
 */
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { loadGo } from '../../src/engine/go/tree.ts';
import type { GoCheck, GoCut, GoToolchain } from '../../src/verify/go/toolchain.ts';
import { removeFolder } from './temp.ts';
import { engineWasmPath } from './wasm.ts';

export function loadGoGrammar(): Promise<void> {
  return loadGo(engineWasmPath);
}

const data = process.env.REFUCTOR_GO_DATA;

/** The go command the tests may run, when both variables are set. */
export const go = data ? process.env.REFUCTOR_GO : undefined;

/**
 * How long a test that runs the go command, or a hook that asks it its version, may take: on a
 * machine busy with other work one go command can take tens of seconds.
 */
export const GO_TEST_MS = 120_000;
export const GO_HOOK_MS = 60_000;

/** How long one go command of these helpers may run before it is killed. */
const GO_TIMEOUT_MS = 300_000;

/**
 * The environment for go commands of the tests: caches and settings in the tests' folder (Go
 * keeps its settings and telemetry under the user's configuration folder, APPDATA on Windows and
 * XDG_CONFIG_HOME elsewhere), no network, no toolchain downloads, no cgo, two jobs at a time.
 */
export function goEnv(): NodeJS.ProcessEnv {
  if (!data) throw new Error('REFUCTOR_GO_DATA is not set');
  return {
    ...process.env,
    GOPATH: join(data, 'gopath'),
    GOCACHE: join(data, 'gocache'),
    GOMODCACHE: join(data, 'gomodcache'),
    APPDATA: join(data, 'appdata'),
    XDG_CONFIG_HOME: join(data, 'config'),
    GOTOOLCHAIN: 'local',
    GOPROXY: 'off',
    GOFLAGS: '-mod=mod -p=2',
    GOWORK: 'off',
    CGO_ENABLED: '0',
  };
}

/**
 * A go command that never gets round to anything, to be stopped when its time runs out: Node,
 * held up for a minute by a module it loads before it reads its arguments, written into `folder`.
 * With the environment that has it load that module.
 */
export function stalledGo(folder: string): { toolchain: GoToolchain; env: NodeJS.ProcessEnv } {
  const stall = join(folder, 'stall.cjs');
  writeFileSync(stall, 'Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 60000);\n');
  return {
    toolchain: { command: process.execPath, version: '1.22.0' },
    env: { ...process.env, NODE_OPTIONS: `--require ${JSON.stringify(stall)}` },
  };
}

/**
 * A go command that starts a program of its own, as go build starts the compiler, and that one
 * keeps a file of the folder it works in open; then neither gets round to anything. Once the
 * program holds its file, the go command writes its pid and that folder to `report` as JSON.
 */
export function busyGo(folder: string): {
  toolchain: GoToolchain;
  env: NodeJS.ProcessEnv;
  report: string;
} {
  const busy = join(folder, 'busy.cjs');
  const report = join(folder, 'busy.json');
  writeFileSync(
    busy,
    [
      "const { spawn } = require('node:child_process');",
      "const { existsSync, openSync, writeFileSync } = require('node:fs');",
      "const { join } = require('node:path');",
      'const sleep = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);',
      "const ready = join(process.cwd(), 'held.ready');",
      'if (process.env.REFUCTOR_HOLDER) {',
      "  openSync(join(process.cwd(), 'held.txt'), 'w');",
      "  writeFileSync(ready, '');",
      '  sleep(60000);',
      '} else {',
      "  const env = { ...process.env, REFUCTOR_HOLDER: '1' };",
      // Node on Windows takes the programs it starts down with it, as the go command does not:
      // detached, it leaves them running. Elsewhere it does not, and they stay in its group.
      "  const detached = process.platform === 'win32';",
      "  const child = spawn(process.execPath, ['-e', ''], { env, stdio: 'ignore', detached });",
      '  for (let i = 0; i < 500 && !existsSync(ready); i++) sleep(20);',
      '  const held = { pid: child.pid, folder: process.cwd() };',
      `  writeFileSync(${JSON.stringify(report)}, JSON.stringify(held));`,
      '  sleep(60000);',
      '}',
      '',
    ].join('\n'),
  );
  return {
    toolchain: { command: process.execPath, version: '1.22.0' },
    env: { ...process.env, NODE_OPTIONS: `--require ${JSON.stringify(busy)}` },
    report,
  };
}

/** A check of a Go file that finished, as the tests expect: one that ran out of time throws. */
export function finishedCheck(check: GoCheck | { cut: GoCut }): GoCheck {
  if ('cut' in check) throw new Error(`${check.cut.command} ran out of time`);
  return check;
}

/** Runs the go command, or another program of its toolchain, and returns what it printed. */
export function runGo(
  args: readonly string[],
  options: { cwd?: string; input?: string; command?: string } = {},
): { status: number | null; stdout: string; stderr: string } {
  if (!go) throw new Error('REFUCTOR_GO is not set');
  const run = spawnSync(options.command ?? go, args, {
    cwd: options.cwd,
    input: options.input,
    env: goEnv(),
    encoding: 'utf8',
    maxBuffer: 256 * 1024 * 1024,
    timeout: GO_TIMEOUT_MS,
    windowsHide: true,
  });
  if (run.error) throw run.error;
  return { status: run.status, stdout: run.stdout, stderr: run.stderr };
}

const exe = process.platform === 'win32' ? '.exe' : '';

/** gofmt's version of a source: the same text when it is formatted already. */
export function gofmt(source: string): string {
  const run = runGo([], { input: source, command: join(dirname(go as string), `gofmt${exe}`) });
  if (run.status !== 0) throw new Error(run.stderr);
  return run.stdout;
}

let judge: string | undefined;

/** The judge program (`go/names.go`), built once into the temp folder. */
function judgeProgram(): string {
  if (judge) return judge;
  const code = readFileSync(join(import.meta.dirname, 'go', 'names.go'));
  const hash = createHash('sha256').update(code).digest('hex').slice(0, 12);
  const folder = join(tmpdir(), `refuctor-go-names-${hash}`);
  const program = join(folder, `names${exe}`);
  if (!existsSync(program)) {
    mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, 'go.mod'), 'module names\n\ngo 1.21\n');
    copyFileSync(join(import.meta.dirname, 'go', 'names.go'), join(folder, 'names.go'));
    const built = runGo(['build', '-o', program, '.'], { cwd: folder });
    if (built.status !== 0) throw new Error(built.stderr);
  }
  judge = program;
  return program;
}

/** An identifier as go/types sees it: [byte offset, kind, byte offset of its declaration]. */
type JudgedName = [at: number, kind: 'L' | 'P' | 'F' | 'U' | 'X', declaration: number];

export interface JudgedFile {
  /** The file's path, or a snippet's index. */
  path: string;
  names: JudgedName[];
  /** How many type errors its package has. */
  errors: number;
}

/** Runs the judge and returns what it wrote, one JSON value a line. */
function judged(mode: 'snippets' | 'dirs' | 'files', inputs: readonly string[], file?: string) {
  const args: string[] = [mode];
  let folder: string | undefined;
  if (file !== undefined) {
    folder = mkdtempSync(join(tmpdir(), 'refuctor-go-overlay-'));
    args.push(join(folder, 'views.json'));
    writeFileSync(args[1] as string, file);
  }
  let run: ReturnType<typeof runGo>;
  try {
    run = runGo(args, { input: JSON.stringify(inputs), command: judgeProgram() });
  } finally {
    if (folder) removeFolder(folder);
  }
  if (run.status !== 0) throw new Error(run.stderr);
  return run.stdout
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line) as unknown);
}

/** What go/types makes of each snippet, each one a file of its own package. */
export function judgeSnippets(sources: readonly string[]): JudgedFile[] {
  return judged('snippets', sources) as JudgedFile[];
}

/** The files of the packages in these folders that judgePackages reads, tests included. */
export function packageFiles(folders: readonly string[]): string[] {
  return judged('files', folders) as string[];
}

/**
 * What go/types makes of the files of the packages in these folders, tests included: first as
 * they are, then with the sources of each overlay read in place of the files at their paths, a
 * list of files for each. The packages they import are read once for all.
 */
export function judgePackages(
  folders: readonly string[],
  overlays: readonly Readonly<Record<string, string>>[] = [],
): JudgedFile[][] {
  const views: JudgedFile[][] = [[], ...overlays.map(() => [])];
  const lines = judged('dirs', folders, overlays.length > 0 ? JSON.stringify(overlays) : undefined);
  for (const line of lines as (JudgedFile & { view: number })[]) {
    const { view, ...file } = line;
    views[view]?.push(file);
  }
  return views;
}
