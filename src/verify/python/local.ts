/**
 * Runs Python plans on this machine's CPython, through the same runner every Python host uses.
 * One process serves run after run, since starting Python costs more than most runs; the runner
 * puts back what a run changed. A run that outlasts its budget is cut off by killing the process,
 * and the next run starts a new one.
 *
 * The runner refuses file writes, processes, threads and the network: a seat belt for code
 * called with made-up arguments, not a sandbox for hostile code.
 */
import { type ChildProcess, spawn, spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import type { Writable } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { findProgram } from '../../executable.ts';
import { callsOf } from '../inputs.ts';
import { PYTHON_KEPT, runnerEnv } from '../runner-env.ts';
import type { Plan, RunMessage, RunResult } from '../types.ts';
import { hearRun, type RunnerLine } from './heard.ts';
import { PY_VALUES } from './values.ts';

const RUNNER = fileURLToPath(new URL('./runner.py', import.meta.url));
/** What starts each message line of the runner; every other line on its stdout is ignored. */
const MESSAGE_PREFIX = '\x1erefuctor:';
/** How long one run may take, counted from when its request is sent. */
const RUN_BUDGET_MS = 10_000;
/** How long a new process may take to start before the run counts as stuck. */
const START_BUDGET_MS = 20_000;

/** The version of the Python a command runs, such as `3.12.1`, if it runs one. */
export function pythonVersion(command: string): string | undefined {
  const program = findProgram(command);
  if (!program) return undefined;
  const found = spawnSync(program, ['-c', 'import sys; print("%d.%d.%d" % sys.version_info[:3])'], {
    encoding: 'utf8',
    timeout: 10_000,
    windowsHide: true,
  });
  const version = found.status === 0 ? found.stdout.trim() : '';
  return /^\d+\.\d+\.\d+$/.test(version) ? version : undefined;
}

/** Whether the runner runs on a Python of this version: 3.10 or later. */
export function runsRunner(version: string): boolean {
  const [major = 0, minor = 0] = version.split('.').map(Number);
  return major > 3 || (major === 3 && minor >= 10);
}

/** The full path of a CPython 3.10 or later on the PATH, if there is one. */
export function findPython(): string | undefined {
  return ['python3', 'python']
    .map((name) => findProgram(name))
    .find((python) => {
      const version = python && pythonVersion(python);
      return version !== undefined && runsRunner(version);
    });
}

/** A runner process, heard on its stdout. */
interface Runner extends RunnerLine {
  child: ChildProcess;
  /** Resolves when the runner is ready for a request; false if it died first. */
  ready: Promise<boolean>;
  /** Resolves when the process has ended. */
  ended: Promise<void>;
}

/** A module of a project by its dotted name, and the project's import roots in its folder. */
interface ProjectModule {
  module: string;
  roots: readonly string[];
}

export interface LocalPython {
  /** Runs code given as text, or a module of the project in the runner's folder, by its name. */
  run(code: string | ProjectModule, plan: Plan): Promise<RunResult>;
  /** Stops the process, and resolves once it has ended. Runs after this start a new one. */
  close(): Promise<void>;
}

/**
 * Runs plans on the given Python command, one after another. With a `folder`, the code runs there
 * and imports what `python file.py` in that folder would: the modules next to it and the user's
 * own packages. Without one it runs in the temp folder, with neither.
 */
export function localPython(
  command: string,
  budgetMs = RUN_BUDGET_MS,
  folder?: string,
): LocalPython {
  let runner: Runner | undefined;
  let queue: Promise<unknown> = Promise.resolve();

  const stop = () => {
    // The runner ends when its stdin does, so this stops it even where the kill reaches only a
    // launcher that started Python (Windows does not end a process's children with it).
    const ended = runner?.ended ?? Promise.resolve();
    runner?.child.stdin?.destroy();
    runner?.child.kill();
    runner = undefined;
    return ended;
  };

  const runOne = async (code: string | ProjectModule, plan: Plan): Promise<RunResult> => {
    runner ??= start(command, folder);
    const current = runner;
    const ready = await Promise.race([current.ready, delay(START_BUDGET_MS, false)]);
    if (!ready) {
      stop();
      return { ok: false, reason: 'stuck' };
    }
    const heard = hearRun(current, budgetMs, stop);
    const what = typeof code === 'string' ? { code } : { module: code.module, roots: code.roots };
    if (current.child.stdin) writeRequest(current.child.stdin, { ...what, seed: plan.seed }, plan);
    return heard;
  };

  return {
    run(code, plan) {
      const result = queue.then(() => runOne(code, plan));
      queue = result.catch(() => {});
      return result;
    },
    close: stop,
  };
}

/** How much of a request is written at once. */
const CHUNK_CHARS = 1 << 20;

/**
 * Writes a request as the runner reads it, one line of JSON, the calls in pieces as they are
 * made: one string of them all could be longer than a string can be.
 */
function writeRequest(stdin: Writable, head: object, plan: Plan): void {
  let chunk = `${JSON.stringify(head).slice(0, -1)},"calls":[`;
  let first = true;
  for (const call of callsOf(plan, PY_VALUES)) {
    chunk += `${first ? '' : ','}${JSON.stringify(call)}`;
    first = false;
    if (chunk.length >= CHUNK_CHARS) {
      stdin.write(chunk);
      chunk = '';
    }
  }
  stdin.write(`${chunk}]}\n`);
}

function start(command: string, folder: string | undefined): Runner {
  const args = folder === undefined ? ['-B', '-s', RUNNER] : ['-B', RUNNER, folder];
  const child = spawn(command, args, {
    cwd: folder ?? tmpdir(),
    stdio: ['pipe', 'pipe', 'ignore'],
    // Only what Python needs of ours; the same hash order for strings in every run, and UTF-8
    // whatever the system's code page.
    env: {
      ...runnerEnv(process.env, PYTHON_KEPT),
      PYTHONHASHSEED: '0',
      PYTHONUTF8: '1',
      PYTHONIOENCODING: 'utf-8',
    },
  });
  let announce: (ready: boolean) => void = () => {};
  let end: () => void = () => {};
  const runner: Runner = {
    child,
    ready: new Promise((resolve) => (announce = resolve)),
    ended: new Promise((resolve) => (end = resolve)),
  };
  let pending = '';
  child.stdout?.setEncoding('utf8');
  child.stdout?.on('data', (chunk: string) => {
    const lines = (pending + chunk).split('\n');
    pending = lines.pop() ?? '';
    for (const line of lines) {
      if (!line.startsWith(MESSAGE_PREFIX)) continue;
      const message = JSON.parse(line.slice(MESSAGE_PREFIX.length)) as RunMessage;
      if (message.type === 'ready') announce(true);
      else runner.listen?.(message);
    }
  });
  const gone = () => {
    announce(false);
    runner.gone?.();
    end();
  };
  child.on('exit', gone);
  child.on('error', gone);
  // A process that died takes its pipe with it; the exit is what counts.
  child.stdin?.on('error', () => {});
  return runner;
}

function delay<T>(ms: number, value: T): Promise<T> {
  return new Promise((resolve) => setTimeout(() => resolve(value), ms).unref());
}
