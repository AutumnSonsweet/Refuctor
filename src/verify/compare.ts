import type { CallTrace, RunResult, Trace } from './types.ts';

export interface Mismatch {
  /**
   * Which part of the run differed:
   * - `load`: what the code printed as it loaded;
   * - `load-error`: what it threw as it loaded, `ok` for nothing;
   * - `load-time`: the new version did not finish loading;
   * - `result`, `logs`, `mutation`: what a call returned, printed or did to its arguments;
   * - `time`: one version finished its calls, the other hung;
   * - `died`: the process running the new version ended in the middle of its run.
   */
  where: 'load' | 'load-error' | 'load-time' | 'result' | 'logs' | 'mutation' | 'time' | 'died';
  entry?: string;
  /** Canonical arguments of the call that differed. */
  args?: string;
  expected: string;
  actual: string;
}

function callMismatch(a: CallTrace, b: CallTrace): Mismatch | undefined {
  const base = { entry: a.entry, args: a.args };
  if (a.result !== b.result)
    return { where: 'result', ...base, expected: a.result, actual: b.result };
  if (a.logs.join('\n') !== b.logs.join('\n')) {
    return { where: 'logs', ...base, expected: a.logs.join('\n'), actual: b.logs.join('\n') };
  }
  if (a.after !== b.after)
    return { where: 'mutation', ...base, expected: a.after, actual: b.after };
  return undefined;
}

/**
 * When the original finished within this share of the time budget and the new version was cut
 * off, the new version hung rather than ran a little slower.
 */
const HANG_SHARE = 0.25;

/** The calls, by their place in a run, that a comparison leaves out. */
export interface Masked {
  has(index: number): boolean;
}

const NO_CALLS: Masked = { has: () => false };
const EVERY_CALL: Masked = { has: () => true };

type Finished = Extract<RunResult, { ok: true }>;

/** How many of a run's first `count` calls are masked. */
export function maskedBelow(masked: ReadonlySet<number>, count: number): number {
  let below = 0;
  for (const index of masked) if (index < count) below++;
  return below;
}

/** Whether more than half of the `calls` compared are masked: too many to call the rest a check. */
export function mostlyMasked(masked: ReadonlySet<number>, calls: number): boolean {
  return maskedBelow(masked, calls) * 2 > calls;
}

/** The calls the host refused something in a run, by their place (`CallTrace.refused`). */
export function refusedCalls(trace: Trace): Set<number> {
  const refused = new Set<number>();
  trace.calls.forEach((call, index) => {
    if (call.refused) refused.add(index);
  });
  return refused;
}

/**
 * The calls the original made differently in two runs of the same plan, by their place: the
 * ones to leave out of the comparison with a new version. A second run stopped for time says
 * nothing of the calls it did not get to, so they are left out too. Undefined when what differed
 * is not a call of its own: what it did as it loaded, how many calls it finished, or that it
 * finished.
 */
export function unstableCalls(
  first: Finished,
  again: RunResult,
  budgetMs: number,
): Set<number> | undefined {
  if (compareRuns(first, again, budgetMs, EVERY_CALL) || !again.ok) return undefined;
  const made = first.trace.calls.length;
  const count = Math.min(made, again.trace.calls.length);
  const unstable = new Set<number>();
  for (let i = 0; i < count; i++) {
    const a = first.trace.calls[i];
    const b = again.trace.calls[i];
    if (a && b && callMismatch(a, b)) unstable.add(i);
  }
  if (again.trace.cut) for (let i = count; i < made; i++) unstable.add(i);
  return unstable;
}

/**
 * The first difference between the original's finished run and a new version's run of the same
 * plan, if any: the new version never loaded, hung, or did something else.
 */
export function compareRuns(
  original: Finished,
  changed: RunResult,
  budgetMs: number,
  masked: Masked = NO_CALLS,
): Mismatch | undefined {
  if (!changed.ok && changed.reason === 'died')
    return { where: 'died', expected: 'finished', actual: 'died' };
  if (!changed.ok) return { where: 'load-time', expected: 'loaded', actual: 'stuck' };
  const hung = changed.trace.cut && !original.trace.cut && original.ms < budgetMs * HANG_SHARE;
  if (hung) return { where: 'time', expected: 'finished', actual: 'stuck' };
  return compareTraces(original.trace, changed.trace, masked);
}

/**
 * The first observable difference between two runs of the same plan, if any, but in the calls
 * `masked` leaves out. When a run was cut short, only the calls both runs completed are compared.
 */
export function compareTraces(
  original: Trace,
  changed: Trace,
  masked: Masked = NO_CALLS,
): Mismatch | undefined {
  if (original.loadError !== changed.loadError) {
    return {
      where: 'load-error',
      expected: original.loadError ?? 'ok',
      actual: changed.loadError ?? 'ok',
    };
  }
  const logsA = original.loadLogs.join('\n');
  const logsB = changed.loadLogs.join('\n');
  if (logsA !== logsB) return { where: 'load', expected: logsA, actual: logsB };
  const cut = original.cut || changed.cut;
  const count = (cut ? Math.min : Math.max)(original.calls.length, changed.calls.length);
  for (let i = 0; i < count; i++) {
    const a = original.calls[i];
    const b = changed.calls[i];
    if (!a || !b)
      return {
        where: 'result',
        expected: String(original.calls.length),
        actual: String(changed.calls.length),
      };
    if (masked.has(i)) continue;
    const mismatch = callMismatch(a, b);
    if (mismatch) return mismatch;
  }
  return undefined;
}
