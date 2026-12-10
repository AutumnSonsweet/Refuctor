/**
 * Runs on the page: what it knows of Python's runtime up front, and a handle on it that loads the
 * host (python-host.ts) the first time Python code is tested, so a page that only ever sees
 * JavaScript never fetches it.
 */
import type { Plan, RunResult } from '../verify/types.ts';
import type { RuntimeProblem } from './pyodide.ts';

export type { RuntimeProblem } from './pyodide.ts';

/** How long one version may run, counted from when Python has it. */
export const PYTHON_RUN_BUDGET_MS = 5000;

export type RuntimeState =
  | { kind: 'idle' }
  | { kind: 'downloading'; loaded: number; total: number }
  | { kind: 'starting' }
  | { kind: 'ready' }
  | { kind: 'failed'; problem: RuntimeProblem };

/**
 * Thrown by a run when Python cannot start, or must not start yet: `ask` until the user agrees to
 * the download.
 */
export class PythonUnavailable extends Error {
  readonly problem: RuntimeProblem | 'ask';

  constructor(problem: RuntimeProblem | 'ask') {
    super(`Python cannot run here: ${problem}`);
    this.name = 'PythonUnavailable';
    this.problem = problem;
  }
}

export interface PythonRuntime {
  run(code: string, plan: Plan, signal: AbortSignal): Promise<RunResult>;
  /** Hears every change of state, the current one first. Returns what stops it. */
  watch(listener: (state: RuntimeState) => void): () => void;
  /** Lets the download start without asking, for the rest of the visit. */
  allow(): void;
  /**
   * Lets Python try to download and start again after it failed to: until then every run fails
   * the same way, without trying.
   */
  retry(): void;
}

/**
 * The runtime, its host loaded at the first call. `savesData`: whether the browser says the user
 * saves data, when the download should wait for a yes unless an earlier visit kept it.
 */
export function lazyPythonRuntime(savesData: () => boolean): PythonRuntime {
  let host: Promise<PythonRuntime> | undefined;
  let allowed = false;
  // The host not loading is the same to the user as Python not downloading; the next call tries
  // again.
  const load = () =>
    (host ??= import('./python-host.ts').then(
      ({ createPythonRuntime }) => {
        const runtime = createPythonRuntime(savesData);
        if (allowed) runtime.allow();
        return runtime;
      },
      () => {
        host = undefined;
        throw new PythonUnavailable('download');
      },
    ));
  return {
    run: async (code, plan, signal) => (await load()).run(code, plan, signal),
    watch(listener) {
      let stop: (() => void) | undefined;
      let stopped = false;
      load().then(
        (runtime) => {
          if (!stopped) stop = runtime.watch(listener);
        },
        () => {},
      );
      return () => {
        stopped = true;
        stop?.();
      };
    },
    allow() {
      allowed = true;
      load().then(
        (runtime) => runtime.allow(),
        () => {},
      );
    },
    retry() {
      // A host that did not load is tried again at the next call anyway.
      host?.then(
        (runtime) => runtime.retry(),
        () => {},
      );
    },
  };
}
