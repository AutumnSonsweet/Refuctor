/**
 * Runs on the page, loaded by python-runtime.ts: the Python worker, started the first time Python
 * code is tested and kept for the runs after it, since starting Python takes seconds. Says how
 * the start goes, for the page to show. A run that outlasts its budget ends the worker, as only
 * that stops Python in the middle of a run, and the next run starts a new one, from the cache by
 * then.
 */
import { type Countdown, countdown } from '../verify/countdown.ts';
import { hearRun, type RunnerLine } from '../verify/python/heard.ts';
import type { Plan, RunResult } from '../verify/types.ts';
import {
  keptWhole,
  PYODIDE_CACHE,
  PYODIDE_DOWNLOADS,
  type PythonMessage,
  type PythonRequest,
  pyodideUrl,
  type RuntimeProblem,
} from './pyodide.ts';
import {
  PYTHON_RUN_BUDGET_MS,
  type PythonRuntime,
  PythonUnavailable,
  type RuntimeState,
} from './python-runtime.ts';

/**
 * How long Python may take to start once its files are in: wasm to compile, a library to unpack.
 * Counted (`countdown`) without the time the page was held up, as when a phone put the tab away,
 * and at most a minute by the clock.
 */
const START_BUDGET_MS = 30_000;
/**
 * How long a download may go without a byte before it counts as failed, counted again from each
 * byte. A slow one may go on. Not bounded by the clock: a tab put away for minutes waits for no
 * byte, and costs nothing meanwhile.
 */
const STALL_MS = 30_000;

/** A Python worker, heard once Python is ready. */
interface Started extends RunnerLine {
  worker: Worker;
  ready: Promise<void>;
}

/** Whether every file the download brings is in Cache Storage already. */
async function pythonKept(): Promise<boolean> {
  try {
    if (typeof caches === 'undefined') return false;
    const cache = await caches.open(PYODIDE_CACHE);
    const base = import.meta.env.BASE_URL;
    for (const file of Object.keys(PYODIDE_DOWNLOADS))
      if (!(await keptWhole(cache, pyodideUrl(base, location.origin, file), file))) return false;
    return true;
  } catch {
    return false;
  }
}

/**
 * `savesData`: whether the browser says the user saves data. Then the download waits for a yes,
 * unless an earlier visit kept it; checked each time Python is about to start.
 */
export function createPythonRuntime(savesData: () => boolean): PythonRuntime {
  let started: Started | undefined;
  let state: RuntimeState = { kind: 'idle' };
  let allowed = false;
  /**
   * Why Python last failed to download or start: every run fails the same way, the runs queued
   * behind the one that failed included, until the user asks to try again.
   */
  let failed: RuntimeProblem | undefined;
  let queue: Promise<unknown> = Promise.resolve();
  const listeners = new Set<(state: RuntimeState) => void>();

  const set = (next: RuntimeState) => {
    state = next;
    for (const listener of listeners) listener(next);
  };

  const stop = (next: RuntimeState) => {
    const gone = started;
    started = undefined;
    gone?.worker.terminate();
    set(next);
    gone?.gone?.();
  };

  function start(): Started {
    const worker = new Worker(new URL('./python.worker.ts', import.meta.url), { type: 'module' });
    const current: Started = { worker, ready: Promise.resolve() };
    current.ready = new Promise((resolve, reject) => {
      let clock: Countdown | undefined;
      const fail = (problem: RuntimeProblem) => {
        clock?.stop();
        if (started === current) {
          failed = problem;
          stop({ kind: 'failed', problem });
        }
        reject(new PythonUnavailable(problem));
      };
      const wait = (ms: number, problem: RuntimeProblem, maxWallMs?: number) => {
        clock?.stop();
        clock = countdown(ms, () => fail(problem), maxWallMs);
      };
      set({ kind: 'starting' });
      wait(START_BUDGET_MS, 'start');
      worker.onmessage = (event: MessageEvent<PythonMessage>) => {
        const message = event.data;
        switch (message.type) {
          case 'progress':
            if (message.loaded < message.total) {
              set({ kind: 'downloading', loaded: message.loaded, total: message.total });
              wait(STALL_MS, 'download', Number.POSITIVE_INFINITY);
            } else {
              set({ kind: 'starting' });
              wait(START_BUDGET_MS, 'start');
            }
            break;
          case 'ready':
            clock?.stop();
            set({ kind: 'ready' });
            resolve();
            break;
          case 'failed':
            fail(message.problem);
            break;
          default:
            current.listen?.(message);
        }
      };
      // The worker's own script did not load: offline, most likely.
      worker.onerror = (event) => {
        event.preventDefault();
        if (state.kind === 'ready') stop({ kind: 'idle' });
        else fail('download');
      };
    });
    started = current;
    return current;
  }

  async function runOne(code: string, plan: Plan): Promise<RunResult> {
    if (failed) throw new PythonUnavailable(failed);
    if (!started && !allowed && savesData() && !(await pythonKept()))
      throw new PythonUnavailable('ask');
    const current = started ?? start();
    await current.ready;
    const heard = hearRun(current, PYTHON_RUN_BUDGET_MS, () => {
      if (started === current) stop({ kind: 'idle' });
    });
    current.worker.postMessage({ type: 'run', code, plan } satisfies PythonRequest);
    return heard;
  }

  return {
    run(code, plan, signal) {
      if (signal.aborted) return Promise.reject(signal.reason);
      // A run whose job was replaced while it waited its turn never starts. One already started
      // still finishes, or runs out of time: ending the worker would cost the next run a new start.
      const result = queue.then(() => {
        if (signal.aborted) throw signal.reason;
        return runOne(code, plan);
      });
      queue = result.catch(() => {});
      return new Promise((resolve, reject) => {
        const onAbort = () => reject(signal.reason);
        signal.addEventListener('abort', onAbort, { once: true });
        result.then(resolve, reject).finally(() => signal.removeEventListener('abort', onAbort));
      });
    },
    watch(listener) {
      listeners.add(listener);
      listener(state);
      return () => listeners.delete(listener);
    },
    allow() {
      allowed = true;
    },
    retry() {
      failed = undefined;
    },
  };
}
