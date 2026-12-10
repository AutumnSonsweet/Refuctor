/**
 * Proves a refuctored version behaves like the original, and repairs it when it does not.
 *
 * Both versions run the same plan in separate sandboxes and their traces are compared. On every
 * difference the original runs once more: the calls it makes differently from its first run are
 * left out of every comparison from then on, and if more than half of the calls compared are, or
 * what differs is how it loads, the code is called unstable. A call with few outcomes may agree
 * with itself twice by chance, so this is asked again before each round of blame. Then the
 * pipeline is replayed in halves to find the first transform that causes the difference, that
 * transform is left out and the run repeated. When even the version with every transform left out
 * differs, and running the original once more shows nothing new, the original is what does not
 * repeat itself: the code is called unstable, never different. The original's trace is kept, so
 * asking for another mess of the same code only runs the new version.
 *
 * Works through `Services`, so it runs the same with browser workers or in Node tests.
 */

import type { Translated } from '../engine/strip.ts';
import type {
  RefuctorOptions,
  RefuctorResult,
  SourceMode,
  TransformId,
  TransformRun,
} from '../engine/types.ts';
import { blameUntilPasses } from './blame.ts';
import {
  compareRuns,
  type Masked,
  type Mismatch,
  maskedBelow,
  mostlyMasked,
  refusedCalls,
  unstableCalls,
} from './compare.ts';
import { planFor } from './inputs.ts';
import type { FixedCall, Plan, RunResult, Survey, Trace, Unverifiable } from './types.ts';

/**
 * Where the verifier makes and runs versions. `signal` aborts once nobody waits for the answer:
 * a service may then leave the work undone.
 */
export interface Services {
  refuctor(source: string, options: RefuctorOptions, signal?: AbortSignal): Promise<RefuctorResult>;
  survey(source: string, signal?: AbortSignal): Promise<Survey>;
  run(code: string, plan: Plan, signal: AbortSignal): Promise<RunResult>;
}

/**
 * A run for TypeScript: the code runs as the JavaScript the engine strips it to. Code that cannot
 * be stripped fails to load, as code that throws on load would.
 */
export function runStripped(
  toJavaScript: (code: string, signal: AbortSignal) => Translated | Promise<Translated>,
  run: Services['run'],
): Services['run'] {
  return async (code, plan, signal) => {
    const stripped = await toJavaScript(code, signal);
    if (stripped.ok) return run(stripped.code, plan, signal);
    return { ok: true, trace: { loadLogs: [], loadError: stripped.problem, calls: [] }, ms: 0 };
  };
}

export interface Refuctored {
  code: string;
  mode: SourceMode;
  runs: TransformRun[];
}

/**
 * Why the original's own run cannot serve as a reference. `silent`: no output at all. `stuck`:
 * never finished loading. `slow`: loaded, but its first call outlasted the time budget. `died`:
 * the process running it ended in the middle.
 */
export type Unusable = 'load-error' | 'stuck' | 'slow' | 'silent' | 'died';

export type Verdict =
  /**
   * Every compared call gave the same result, output and mutations. `complete` is false when a
   * run was stopped for time and only the calls both finished were compared. Left out, when there
   * were any, and together at most half of them: `masked`, the calls the original made
   * differently in two runs, and `refused`, the ones the host refused something it may not do
   * while it is checked (`CallTrace.refused`). The counts of calls and cases do not include them.
   */
  | {
      kind: 'same';
      calls: number;
      cases: number;
      loadLogs: number;
      complete: boolean;
      masked?: number;
      refused?: number;
    }
  /**
   * `unstable`: runs of the original did not agree, on how it loaded or on most of the calls
   * compared, or the version with every transform left out still differed from it. `refused`:
   * the host refused most of the original's calls something, as writing files or the network.
   */
  | {
      kind: 'unverifiable';
      reason: Exclude<Unverifiable, 'untranslatable'> | Unusable | 'unstable' | 'refused';
      error?: string;
    }
  /** `construct`: the TypeScript that has no JavaScript to run, as the code spells it. */
  | { kind: 'unverifiable'; reason: 'untranslatable'; construct: string }
  /**
   * Still different after leaving out every transform it could blame. The verifier says unstable
   * then; a check of a whole program by its own tests, which runs no original again, may not.
   */
  | { kind: 'different'; mismatch: Mismatch };

export interface Verified {
  result: Refuctored;
  verdict: Verdict;
  /** Transforms left out because they changed behaviour, in the order they were found. */
  blamed: TransformId[];
}

interface Prepared {
  key: string;
  controller: AbortController;
  ready: Promise<Reference>;
}

/** What every version of one input is checked against. */
interface Reference {
  survey: Survey;
  plan?: Plan;
  original?: Promise<RunResult>;
}

type Finished = Extract<RunResult, { ok: true }>;

export function createVerifier(services: Services, budgetMs: number) {
  let prepared: Prepared | undefined;

  /** Reads the source once and starts its run; later calls with the same input reuse both. */
  function prepare(source: string, fixed: readonly FixedCall[]): Promise<Reference> {
    const key = `${JSON.stringify(fixed)}\n${source}`;
    if (prepared?.key === key) return prepared.ready;
    prepared?.controller.abort();
    const controller = new AbortController();
    const entry: Prepared = { key, controller, ready: reference(source, fixed, controller.signal) };
    prepared = entry;
    // A failed or stopped run must not be reused.
    const forget = () => {
      if (prepared === entry) prepared = undefined;
    };
    entry.ready.then((ref) => ref.original?.catch(forget), forget);
    return entry.ready;
  }

  async function reference(
    source: string,
    fixed: readonly FixedCall[],
    signal: AbortSignal,
  ): Promise<Reference> {
    const survey = await services.survey(source, signal);
    if (!survey.ok) return { survey };
    const plan = planFor(survey, fixed);
    return { survey, plan, original: services.run(source, plan, signal) };
  }

  const differs = (original: Finished, changed: RunResult, masked: Masked) =>
    compareRuns(original, changed, budgetMs, masked);

  async function verify(
    source: string,
    options: RefuctorOptions,
    fixed: readonly FixedCall[],
    first: Refuctored,
    signal: AbortSignal,
  ): Promise<Verified> {
    const { survey, plan, original: originalRun } = await prepare(source, fixed);
    if (!survey.ok || !plan || !originalRun) {
      return { result: first, verdict: unrunnable(survey), blamed: [] };
    }

    const [original, firstRun] = await Promise.all([
      originalRun,
      services.run(first.code, plan, signal),
    ]);
    const unusable = checkOriginal(original);
    // Code with nothing to call that prints nothing as it loads has no entries, not no output.
    const nothing = unusable?.reason === 'silent' && plan.entries.length === 0;
    const unverifiable: Verdict | undefined = nothing
      ? { kind: 'unverifiable', reason: 'no-entries' }
      : unusable;
    if (unverifiable) return { result: first, verdict: unverifiable, blamed: [] };
    return blameUntilSame(
      source,
      options,
      fixed,
      plan,
      original as Finished,
      first,
      firstRun,
      signal,
    );
  }

  /**
   * Takes out the transform to blame for each difference from the original, until the result
   * matches or the original turns out not to repeat itself.
   */
  async function blameUntilSame(
    source: string,
    options: RefuctorOptions,
    fixed: readonly FixedCall[],
    plan: Plan,
    base: Finished,
    first: Refuctored,
    firstRun: RunResult,
    signal: AbortSignal,
  ): Promise<Verified> {
    // What a call the host refused something did is not what it would do: never compared.
    const refused = refusedCalls(base.trace);
    let masked: ReadonlySet<number> = refused;
    /** The version with every transform left out differed, and nothing was masked since. */
    let originalDiffered = false;
    const blaming = await blameUntilPasses<TransformId, Version, Differs, Unstable>(
      { result: first, run: firstRun },
      {
        make: async (leftOut) => {
          const result = await services.refuctor(source, withSkips(options, leftOut), signal);
          if (!result.ok) throw new Error('the source stopped parsing');
          return { result, run: await services.run(result.code, plan, signal) };
        },
        check: async ({ run }) => {
          const calls = comparedCalls(base, run);
          const tooFew = tooFewLeft(masked, refused, calls);
          if (tooFew) return { calls, tooFew };
          return differs(base, run, masked) ? { calls } : undefined;
        },
        passes: async ({ run }) => !differs(base, run, masked),
        suspects: ({ result }) => result.runs.filter((run) => !run.dropped).map((run) => run.id),
        // Blame assumes the original matches itself; code that reads the time or the order of
        // events may not, and every transform would be blamed in turn. The calls it makes
        // differently are left out, unless they are most of the ones compared.
        failed: async ({ calls, tooFew }) => {
          if (tooFew) return { stop: tooFew };
          const again = unstableCalls(base, await services.run(source, plan, signal), budgetMs);
          if (!again) return { stop: 'unstable' };
          const grown = new Set([...masked, ...again]);
          if (mostlyMasked(grown, calls))
            return { stop: tooFewLeft(grown, refused, calls) ?? 'unstable' };
          if (grown.size > masked.size) {
            masked = grown;
            originalDiffered = false;
            return 'again';
          }
          return originalDiffered ? { stop: 'unstable' } : 'blame';
        },
        // With every transform left out the engine hands back the source itself, which should
        // match. When it differs as well, running the original again tells whether it repeats.
        noneLeftFails: () => {
          originalDiffered = true;
        },
      },
    );
    const { version, blamed } = blaming;
    const { result } = version;
    if (blaming.kind === 'passed') {
      const run = (version.run as Finished).trace;
      return { result, verdict: same(base.trace, run, fixed.length, masked, refused), blamed };
    }
    const reason = blaming.kind === 'stopped' ? blaming.stop : 'unstable';
    return { result, verdict: { kind: 'unverifiable', reason }, blamed };
  }

  return { verify };
}

export type Verifier = ReturnType<typeof createVerifier>;

/** Why the survey left nothing to run. */
function unrunnable(survey: Survey): Verdict {
  if (survey.ok) return { kind: 'unverifiable', reason: 'no-entries' };
  if (survey.reason === 'untranslatable')
    return { kind: 'unverifiable', reason: 'untranslatable', construct: survey.construct };
  return { kind: 'unverifiable', reason: survey.reason };
}

/** The options with more transforms to leave out. */
export function withSkips(options: RefuctorOptions, more: readonly TransformId[]): RefuctorOptions {
  return { ...options, skip: [...new Set([...(options.skip ?? []), ...more])] };
}

/** Why the original's own run cannot serve as a reference, if it cannot. */
export function checkOriginal(
  original: RunResult,
): { kind: 'unverifiable'; reason: Unusable; error?: string } | undefined {
  if (!original.ok) return { kind: 'unverifiable', reason: original.reason };
  const { trace } = original;
  if (trace.loadError !== undefined)
    return { kind: 'unverifiable', reason: 'load-error', error: trace.loadError };
  if (trace.calls.length === 0 && trace.loadLogs.length === 0) {
    return { kind: 'unverifiable', reason: trace.cut ? 'slow' : 'silent' };
  }
  return undefined;
}

/** A version and its run. */
interface Version {
  result: Refuctored;
  run: RunResult;
}

/** Why a version's run differs: of `calls` compared, too few were left (`tooFew`), or some differ. */
interface Differs {
  calls: number;
  tooFew?: Unstable;
}

/** Why the runs of the original cannot tell whether a version behaves the same. */
type Unstable = 'unstable' | 'refused';

/** How many calls a comparison of the two runs looks at: the ones both made. */
function comparedCalls(original: Finished, changed: RunResult): number {
  const made = original.trace.calls.length;
  return changed.ok ? Math.min(made, changed.trace.calls.length) : made;
}

/**
 * Why too few of the `calls` compared are left once the masked ones, the refused among them, are
 * left out, if they are: mostly refused, or mostly made differently by the original.
 */
function tooFewLeft(
  masked: ReadonlySet<number>,
  refused: ReadonlySet<number>,
  calls: number,
): 'refused' | 'unstable' | undefined {
  if (!mostlyMasked(masked, calls)) return undefined;
  return maskedBelow(refused, calls) * 2 >= maskedBelow(masked, calls) ? 'refused' : 'unstable';
}

/** The verdict on runs that matched, but for the masked calls, the refused among them. */
function same(
  original: Trace,
  changed: Trace,
  fixed: number,
  masked: ReadonlySet<number>,
  refused: ReadonlySet<number>,
): Verdict {
  const complete = !original.cut && !changed.cut;
  const calls = Math.min(original.calls.length, changed.calls.length);
  const cases = Math.min(fixed, calls);
  const left = maskedBelow(masked, calls);
  const denied = maskedBelow(refused, calls);
  return {
    kind: 'same',
    calls: calls - left,
    cases: cases - maskedBelow(masked, cases),
    loadLogs: original.loadLogs.length,
    complete,
    ...(left > denied ? { masked: left - denied } : {}),
    ...(denied > 0 ? { refused: denied } : {}),
  };
}
