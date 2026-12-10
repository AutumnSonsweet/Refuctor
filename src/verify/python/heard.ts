/**
 * What every Python host does with the runner's messages about a run: the page's worker, this
 * machine's CPython and the tests alike. The runner serves run after run, so a host hears one run
 * at a time on the same line.
 */
import { countdown } from '../countdown.ts';
import type { RunMessage, RunResult, Trace } from '../types.ts';

/** Gathers one run's messages into its result. */
export interface TraceTaker {
  /** Takes a message of the run; true when it says the run is done. */
  take(message: RunMessage): boolean;
  /** The run as heard so far; `cut` when it was stopped before it was done. */
  result(cut: boolean, ms: number): RunResult;
}

export function takeTrace(): TraceTaker {
  const trace: Trace = { loadLogs: [], calls: [] };
  let loaded = false;
  return {
    take(message) {
      switch (message.type) {
        case 'loaded':
          loaded = true;
          trace.loadLogs = message.loadLogs;
          // JSON has no undefined: the runner sends null when the code loaded.
          if (message.loadError) trace.loadError = message.loadError;
          return false;
        case 'called':
          for (const call of message.calls) trace.calls.push(call);
          return false;
        case 'done':
          return true;
        default:
          return false;
      }
    },
    result(cut, ms) {
      if (!loaded) return { ok: false, reason: 'stuck' };
      return { ok: true, trace: cut ? { ...trace, cut: true } : trace, ms };
    },
  };
}

/** Where a host hears the runner: its messages about the current run, and that it is gone. */
export interface RunnerLine {
  listen?: (message: RunMessage) => void;
  gone?: () => void;
}

/**
 * Hears the next run on `line`, from now until the runner says it is done. When `budgetMs` runs
 * out first (counted by `countdown`), the run counts as cut: `stop` ends the runner, and the
 * result keeps the calls heard so far. When the runner goes first, the run `died`: whatever
 * ended it, the code or the runner, the calls it never got to are no evidence either way, and a
 * cut run would be compared only as far as it got. Set this up before the request goes out.
 */
export function hearRun(line: RunnerLine, budgetMs: number, stop: () => void): Promise<RunResult> {
  return new Promise((resolve) => {
    const taker = takeTrace();
    const finish = (result: RunResult) => {
      clock.stop();
      line.listen = undefined;
      line.gone = undefined;
      resolve(result);
    };
    const clock = countdown(budgetMs, () => {
      const ms = clock.counted();
      finish(taker.result(true, ms));
      stop();
    });
    const died = () => {
      finish({ ok: false, reason: 'died' });
      stop();
    };
    line.gone = died;
    line.listen = (message) => {
      if (message.type === 'died') died();
      else if (taker.take(message)) finish(taker.result(false, clock.counted()));
    };
  });
}
