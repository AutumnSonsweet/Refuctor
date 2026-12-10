/**
 * Runs a plan in a fresh child Node process, the way the page runs one in a fresh sandbox
 * worker, and stops it when its time is up.
 *
 * The calls use made-up arguments, so the process may read files but not write them, start
 * processes or threads, signal other processes, open databases or reach the network: a seat
 * belt against what such calls might set off, not a sandbox for hostile code.
 */
import { fork } from 'node:child_process';
import { extname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runnerEnv } from '../verify/runner-env.ts';
import type { RunMessage, RunResult, Trace } from '../verify/types.ts';
import type { RunnerRequest } from './plan-runner.ts';

/** How long one version may run, counted from when its process is ready. */
export const PLAN_BUDGET_MS = 10_000;
/** How long a process may take to start before the run counts as stuck. */
const START_BUDGET_MS = 20_000;

const here = fileURLToPath(import.meta.url);
// Next to this file, with its extension: .ts from source, .js once built.
const RUNNER = join(here, '..', `plan-runner${extname(here)}`);

/**
 * Node's permission model: reads only. Stable since Node 22.13 and 23.5, experimental before.
 * Network access has no flag of its own; the runner cuts it.
 */
const flags = process.allowedNodeEnvironmentFlags;
const PERMISSION = ['--permission', '--experimental-permission'].find((flag) => flags.has(flag));

/** Whether this Node can run plans with the permissions they need taken away. */
export const canRunPlans = PERMISSION !== undefined;

/** How a run ended: the runner said it was done, its time ran out, or its process ended. */
type End = 'done' | 'cut' | 'died';

/**
 * One run in a fresh process in the folder `cwd`, stopped when its time is up: the run is cut,
 * and keeps the calls it made. A process that ends on its own first, the code's process.exit()
 * for one, `died`: the calls it never got to are no evidence either way. An aborted signal stops
 * it too, and rejects with the signal's reason, as the page's sandbox does.
 */
export function runInChild(
  request: RunnerRequest,
  cwd: string,
  budgetMs = PLAN_BUDGET_MS,
  signal?: AbortSignal,
): Promise<RunResult> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(signal.reason);
      return;
    }
    const child = fork(RUNNER, [], {
      cwd,
      execArgv: [PERMISSION as string, '--allow-fs-read=*'],
      // Only what Node needs of ours: no secrets, and no NODE_OPTIONS to undo the flags above.
      env: runnerEnv(),
      stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
      // Plans hold values JSON cannot carry, such as NaN.
      serialization: 'advanced',
    });
    const trace: Trace = { loadLogs: [], calls: [] };
    let loaded = false;
    let started = 0;
    let done = false;
    const stop = () => {
      done = true;
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      child.kill('SIGKILL');
    };
    const finish = (end: End) => {
      if (done) return;
      // Set before the kill, whose exit then finds the run over: a cut is never taken for died.
      stop();
      if (end === 'died') resolve({ ok: false, reason: 'died' });
      else if (!loaded) resolve({ ok: false, reason: 'stuck' });
      else
        resolve({
          ok: true,
          trace: end === 'cut' ? { ...trace, cut: true } : trace,
          ms: performance.now() - started,
        });
    };
    const onAbort = () => {
      if (done) return;
      stop();
      reject(signal?.reason);
    };
    signal?.addEventListener('abort', onAbort);
    let timer = setTimeout(() => finish('cut'), START_BUDGET_MS);
    child.on('message', (message: RunMessage) => {
      switch (message.type) {
        case 'ready':
          clearTimeout(timer);
          started = performance.now();
          timer = setTimeout(() => finish('cut'), budgetMs);
          child.send(request);
          break;
        case 'loaded':
          loaded = true;
          trace.loadLogs = message.loadLogs;
          if (message.loadError !== undefined) trace.loadError = message.loadError;
          break;
        case 'called':
          for (const call of message.calls) trace.calls.push(call);
          break;
        case 'done':
          finish('done');
          break;
      }
    });
    // The code may end the process itself, with process.exit for one. 'close' comes once the
    // messages it sent before it ended are all heard.
    child.on('close', () => finish('died'));
    child.on('error', () => finish('died'));
  });
}
