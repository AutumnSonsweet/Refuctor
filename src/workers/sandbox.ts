/**
 * Runs on the page: starts one fresh sandbox worker per run and stops it when its time is up.
 * The sandbox is there for determinism and to keep the page responsive, not as a security
 * boundary: the code is the user's own.
 */
import { countdown } from '../verify/countdown.ts';
import type { Plan, RunMessage, RunResult, Trace } from '../verify/types.ts';

export interface SandboxRequest {
  code: string;
  plan: Plan;
}

/** How long one version may run, counted (`verify/countdown.ts`) from when the worker is ready. */
export const RUN_BUDGET_MS = 3000;
/** How long a worker may take to start before the run counts as stuck. */
const START_BUDGET_MS = 10_000;
export function runInSandbox(
  code: string,
  plan: Plan,
  signal: AbortSignal,
  budgetMs = RUN_BUDGET_MS,
): Promise<RunResult> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(signal.reason);
      return;
    }
    const worker = new Worker(new URL('./sandbox.worker.ts', import.meta.url), { type: 'module' });
    const trace: Trace = { loadLogs: [], calls: [] };
    let loaded = false;

    const stop = () => {
      clock.stop();
      worker.terminate();
      signal.removeEventListener('abort', onAbort);
    };
    /** `cut` when its time ran out and it was stopped, `died` when the worker failed first. */
    const finish = (end: 'done' | 'cut' | 'died') => {
      const ms = clock.counted();
      stop();
      if (end === 'died') resolve({ ok: false, reason: 'died' });
      else if (!loaded) resolve({ ok: false, reason: 'stuck' });
      else resolve({ ok: true, trace: end === 'cut' ? { ...trace, cut: true } : trace, ms });
    };
    const onAbort = () => {
      stop();
      reject(signal.reason);
    };
    let clock = countdown(START_BUDGET_MS, () => finish('cut'));
    signal.addEventListener('abort', onAbort);

    worker.onmessage = (event: MessageEvent<RunMessage>) => {
      const message = event.data;
      switch (message.type) {
        case 'ready':
          clock.stop();
          clock = countdown(budgetMs, () => finish('cut'));
          worker.postMessage({ code, plan } satisfies SandboxRequest);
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
        case 'died':
          finish('died');
          break;
      }
    };
    // Only reaches here when the worker script itself fails; errors from the user's code are
    // swallowed inside the worker. The calls it never got to are no evidence either way.
    worker.onerror = (event) => {
      event.preventDefault();
      finish('died');
    };
  });
}
