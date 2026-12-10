/**
 * The Go toolchain of this machine, and what it makes of one file: whether the file compiles,
 * what go vet finds in it, and for a main package what the program does in the sandbox
 * (`sandbox.ts`).
 *
 * Each check builds a module of its own in the temp folder, with the file under its own name, so
 * a name that limits it to some systems (`_linux.go`) still does. The file's own folder is never
 * touched. The module asks for the Go version of the module the file came from, as the language
 * changes with it (loop variables are new in each iteration from Go 1.22 on), and never for a
 * newer one than the toolchain's: with GOTOOLCHAIN=local nothing is downloaded. Everything else
 * comes from the user's environment.
 */
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { mkdtemp, open, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { findProgram } from '../../executable.ts';
import { OWN_GROUP, stopTree, track } from '../../process-tree.ts';
import { runSandboxed, type SandboxRun } from './sandbox.ts';

export interface GoToolchain {
  /** The go command. */
  readonly command: string;
  /** Its version, such as `1.27.4`. */
  readonly version: string;
}

/** Go 1.21 is the first that compiles for wasip1. */
const OLDEST: readonly [number, number] = [1, 21];

/** How long a go command may take: the first build of a fresh cache compiles the runtime. */
const GO_COMMAND_MS = 120_000;

/** How long `go env GOVERSION` may take: on a machine busy with other work, a minute. */
const GO_VERSION_MS = 60_000;

/** The most output of a go command that is kept. */
const MAX_COMMAND_OUTPUT = 4 * 1024 * 1024;

function versionParts(version: string): [number, number] {
  const [major = 0, minor = 0] = version.split('.').map(Number);
  return [major, minor];
}

function isOlder(version: string, than: readonly [number, number]): boolean {
  const [major, minor] = versionParts(version);
  return major < than[0] || (major === than[0] && minor < than[1]);
}

/**
 * The version of the Go a command runs, such as `1.27.4`, if it runs one: its own, whatever toolchain
 * the go.mod of the working folder asks for. `cut` when it did not say in time.
 */
function goVersion(
  command: string,
  env: NodeJS.ProcessEnv,
  timeoutMs: number,
): { version?: string; cut?: true } {
  const found = spawnSync(command, ['env', 'GOVERSION'], {
    encoding: 'utf8',
    env: { ...env, GOTOOLCHAIN: 'local' },
    timeout: timeoutMs,
    windowsHide: true,
  });
  if ((found.error as NodeJS.ErrnoException | undefined)?.code === 'ETIMEDOUT')
    return { cut: true };
  const match = found.status === 0 ? /^go(\d+\.\d+(?:\.\d+)?)/.exec(found.stdout.trim()) : null;
  return { version: match?.[1] };
}

/** The Go to check files with, or why there is none. */
export type FoundGo =
  | { ok: true; toolchain: GoToolchain }
  /** None that runs, or `old`, the version of one too old to compile for wasip1. */
  | { ok: false; missing: true; old?: string }
  /**
   * The command did not say its version in time, as on a machine too busy: whether it runs Go is
   * not known.
   */
  | { ok: false; cut: GoCut };

/** The Go to check files with: the command given, or `go` on the PATH, by its full path. */
export function findGo(
  given?: string,
  env: NodeJS.ProcessEnv = process.env,
  timeoutMs = GO_VERSION_MS,
): FoundGo {
  const command = findProgram(given ?? 'go', env);
  if (!command) return { ok: false, missing: true };
  const { version, cut } = goVersion(command, env, timeoutMs);
  if (cut) return { ok: false, cut: { command: 'go env GOVERSION', ms: timeoutMs } };
  if (!version) return { ok: false, missing: true };
  if (isOlder(version, OLDEST)) return { ok: false, missing: true, old: version };
  return { ok: true, toolchain: { command, version } };
}

/** The Go version the nearest go.mod at or above a folder asks for, such as `1.22`. */
export function moduleGoVersion(folder: string): string | undefined {
  for (let current = folder; ; current = dirname(current)) {
    const file = join(current, 'go.mod');
    if (existsSync(file)) {
      return /^go[ \t]+(\d+\.\d+(?:\.\d+)?)[ \t]*$/m.exec(readFileSync(file, 'utf8'))?.[1];
    }
    if (dirname(current) === current) return undefined;
  }
}

/** The version the check's module asks for: the file's module's, but never above the toolchain's. */
export function languageVersion(toolchain: GoToolchain, wanted: string | undefined): string {
  const [major, minor] = versionParts(toolchain.version);
  if (wanted && isOlder(wanted, [major, minor + 1])) return wanted;
  return `${major}.${minor}`;
}

export interface ProgramResult {
  /** The exit code, or undefined when the command was stopped or could not start. */
  code: number | undefined;
  /** Set when the command was stopped because its time ran out: it did not finish. */
  cut?: true;
  stdout: string;
  stderr: string;
}

/**
 * A go command stopped when its time ran out, as on a machine too busy to build in time: which
 * one, such as `go build`, and the time it had. That says nothing of the code either way.
 */
export interface GoCut {
  command: string;
  ms: number;
}

/**
 * Runs a program with these arguments, and keeps what it printed, up to a point. When its time
 * runs out, it is stopped with all it started (the compiler and the linker, for the go command),
 * and what it printed comes back once they are gone, so the folder they worked in is free.
 */
export function runProgram(
  command: string,
  args: readonly string[],
  cwd: string,
  env: NodeJS.ProcessEnv,
  timeoutMs: number,
): Promise<ProgramResult> {
  return new Promise((resolve) => {
    const child = spawn(command, args, {
      cwd,
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
      ...OWN_GROUP,
    });
    const forget = track(child);
    const out: Buffer[] = [];
    const err: Buffer[] = [];
    let size = 0;
    const keep = (into: Buffer[]) => (chunk: Buffer) => {
      size += chunk.length;
      if (size <= MAX_COMMAND_OUTPUT) into.push(chunk);
    };
    child.stdout.on('data', keep(out));
    child.stderr.on('data', keep(err));
    let cut = false;
    let stopped = Promise.resolve();
    // Set before the stop, so that the exit it brings is never taken for the command's own.
    const timer = setTimeout(() => {
      cut = true;
      stopped = stopTree(child);
    }, timeoutMs);
    const done = (code: number | undefined) => {
      clearTimeout(timer);
      forget();
      const text = (chunks: Buffer[]) => Buffer.concat(chunks).toString('utf8');
      const result: ProgramResult = {
        code,
        ...(cut ? { cut: true } : {}),
        stdout: text(out),
        stderr: text(err),
      };
      void stopped.then(() => resolve(result));
    };
    child.on('error', (error) => {
      err.push(Buffer.from(error.message));
      done(undefined);
    });
    child.on('close', (code, signal) => done(signal ? undefined : (code ?? undefined)));
  });
}

/** What go vet found, as how many findings each analyzer reported. */
export type VetFindings = Record<string, number>;

/**
 * The JSON objects in the output of a go command, one after another, among other lines: `go list
 * -json` writes one per package, and `go vet -json` too, to stdout or stderr as the Go version
 * has it, among lines that start with `#`.
 */
export function jsonObjects(output: string): unknown[] {
  const objects: unknown[] = [];
  let depth = 0;
  let start = -1;
  let inString = false;
  for (let i = 0; i < output.length; i++) {
    const char = output[i];
    if (inString) {
      if (char === '\\') i++;
      else if (char === '"') inString = false;
      continue;
    }
    if (char === '"' && depth > 0) inString = true;
    else if (char === '{' && depth++ === 0) start = i;
    else if (char === '}' && --depth === 0) objects.push(JSON.parse(output.slice(start, i + 1)));
  }
  return objects;
}

/** Reads `go vet -json` output: one object per package, analyzer to findings. */
export function vetFindings(output: string): VetFindings {
  const findings: VetFindings = {};
  for (const packages of jsonObjects(output) as Record<string, Record<string, unknown[]>>[]) {
    for (const analyzers of Object.values(packages)) {
      for (const [analyzer, list] of Object.entries(analyzers)) {
        findings[analyzer] = (findings[analyzer] ?? 0) + list.length;
      }
    }
  }
  return findings;
}

/** What the checks found out about one version of a file. */
export interface GoCheck {
  /** Whether it compiled, and what the compiler said when it did not. */
  build: { ok: true } | { ok: false; output: string };
  /** What go vet found, or what it said when it could not run. Missing when the build failed. */
  vet?: { ok: true; findings: VetFindings } | { ok: false; output: string };
  /**
   * How the program ran in the sandbox, when it was asked to, the package is main and it
   * compiled for wasip1.
   */
  run?: SandboxRun | { ok: false; reason: 'no-wasm'; detail: string };
  /** A second run of the same program, when it was asked for and the first one finished. */
  again?: SandboxRun;
}

export interface CheckOptions {
  /** The Go version of the module the file came from (`moduleGoVersion`). */
  goVersion?: string;
  /** Whether to run it in the sandbox, if it is a main package's program. */
  run: boolean;
  /** Whether to run it twice, to see whether it does the same each time. */
  twice?: boolean;
  /** How long the program may run. */
  runTimeoutMs: number;
  /** How long each go command may take. */
  commandTimeoutMs?: number;
  /** The environment of the go commands, this process's when left out. */
  env?: NodeJS.ProcessEnv;
}

const exe = process.platform === 'win32' ? '.exe' : '';

/**
 * Whether go build wrote a program: for a package that is not main, `-o` gets the compiled
 * package, an archive.
 */
async function isProgram(file: string): Promise<boolean> {
  const handle = await open(file, 'r');
  try {
    const { buffer, bytesRead } = await handle.read(Buffer.alloc(8), 0, 8, 0);
    return buffer.toString('latin1', 0, bytesRead) !== '!<arch>\n';
  } finally {
    await handle.close();
  }
}

/**
 * Builds, vets and, if asked, runs one Go file in a module of its own; or says which go command
 * ran out of time, when one did, as the check did not finish then. `name` is the file's name,
 * which may limit it to some systems; the file is never written anywhere but the temp folder,
 * which is gone when the check is done.
 */
export async function checkGoFile(
  toolchain: GoToolchain,
  file: { name: string; code: string },
  options: CheckOptions,
): Promise<GoCheck | { cut: GoCut }> {
  const folder = await mkdtemp(join(tmpdir(), 'refuctor-go-'));
  const timeout = options.commandTimeoutMs ?? GO_COMMAND_MS;
  // A module of its own, never a workspace, and no toolchain but this one.
  const env = { ...(options.env ?? process.env), GOWORK: 'off', GOTOOLCHAIN: 'local' };
  const go = (args: readonly string[], extra: NodeJS.ProcessEnv = {}) =>
    runProgram(toolchain.command, args, folder, { ...env, ...extra }, timeout);
  try {
    const version = languageVersion(toolchain, options.goVersion);
    await writeFile(join(folder, 'go.mod'), `module refuctor.check\n\ngo ${version}\n`);
    await writeFile(join(folder, basename(file.name)), file.code);
    // -o keeps go build from writing the program into the current folder.
    const program = join(folder, `program${exe}`);
    const cut = (command: string) => ({ cut: { command, ms: timeout } });
    const build = await go(['build', '-o', program, '.']);
    if (build.cut) return cut('go build');
    if (build.code !== 0) return { build: { ok: false, output: build.stderr || build.stdout } };
    const vetted = await go(['vet', '-json', '.']);
    if (vetted.cut) return cut('go vet');
    const vet: GoCheck['vet'] =
      vetted.code === 0
        ? { ok: true, findings: vetFindings(`${vetted.stdout}\n${vetted.stderr}`) }
        : { ok: false, output: vetted.stderr || vetted.stdout };
    if (!options.run || !(await isProgram(program))) return { build: { ok: true }, vet };
    const wasm = join(folder, 'program.wasm');
    const wasip1 = await go(['build', '-trimpath', '-o', wasm, '.'], {
      GOOS: 'wasip1',
      GOARCH: 'wasm',
    });
    if (wasip1.cut) return cut('GOOS=wasip1 go build');
    if (wasip1.code !== 0) {
      const run = { ok: false as const, reason: 'no-wasm' as const, detail: wasip1.stderr };
      return { build: { ok: true }, vet, run };
    }
    const run = await runSandboxed(wasm, { timeoutMs: options.runTimeoutMs });
    if (!options.twice || !run.ok) return { build: { ok: true }, vet, run };
    const again = await runSandboxed(wasm, { timeoutMs: options.runTimeoutMs });
    return { build: { ok: true }, vet, run, again };
  } finally {
    // What a stopped command started may hold the folder a moment longer. Left in the temp folder
    // if it still cannot go: what the check found stands either way.
    await rm(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }).catch(
      () => undefined,
    );
  }
}

/**
 * What a program wrote on stderr, without the goroutine stacks a panic or a fatal error prints
 * after its message: they hold line numbers and the numbers of function literals, which change
 * with any line that moves.
 */
export function stderrToCompare(stderr: string): string {
  const lines = stderr.split('\n');
  const stack = lines.findIndex((line) => /^goroutine \d+ \[/.test(line));
  return (stack === -1 ? lines : lines.slice(0, stack)).join('\n').trimEnd();
}

/** How a changed version differs from the original, if it does as far as the checks tell. */
export type GoDifference =
  | { kind: 'build'; output: string }
  | { kind: 'vet'; analyzer: string; before: number; after: number }
  | { kind: 'run'; before: SandboxRun | GoCheck['run']; after: SandboxRun | GoCheck['run'] };

/** The first analyzer go vet found more or fewer findings of the second time, if any. */
export function vetDifference(
  before: VetFindings,
  after: VetFindings,
): { analyzer: string; before: number; after: number } | undefined {
  for (const analyzer of new Set([...Object.keys(before), ...Object.keys(after)])) {
    const counts = { before: before[analyzer] ?? 0, after: after[analyzer] ?? 0 };
    if (counts.before !== counts.after) return { analyzer, ...counts };
  }
  return undefined;
}

/** Whether two runs that finished exited with the same code after the same output. */
export function sameRun(
  a: Extract<SandboxRun, { ok: true }>,
  b: Extract<SandboxRun, { ok: true }>,
) {
  return (
    a.exitCode === b.exitCode &&
    a.stdout === b.stdout &&
    stderrToCompare(a.stderr) === stderrToCompare(b.stderr)
  );
}

/**
 * Whether a changed version compiles, draws the same findings from go vet and, when both ran,
 * exits with the same code after the same output. A run that did not finish is no evidence
 * either way: the caller may run the original again to see whether it always does that.
 */
export function differenceOf(original: GoCheck, changed: GoCheck): GoDifference | undefined {
  if (!changed.build.ok) return { kind: 'build', output: changed.build.output };
  const vet = vetDifference(
    original.vet?.ok ? original.vet.findings : {},
    changed.vet?.ok ? changed.vet.findings : {},
  );
  if (vet) return { kind: 'vet', ...vet };
  const [a, b] = [original.run, changed.run];
  if (a?.ok && b?.ok && !sameRun(a, b)) return { kind: 'run', before: a, after: b };
  return undefined;
}
