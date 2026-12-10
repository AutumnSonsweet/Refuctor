/**
 * Checks a project copy by calling the functions its entry modules export, the way the page
 * checks a snippet: same plan, same stubs, traces compared. Each run is a child Node process that
 * imports the entry from the copy, so the entry's own imports, node_modules included, load too;
 * `child-run.ts` says what the process may not do. A TypeScript entry runs as the JavaScript the
 * engine strips it to, as a snippet does, and so does the TypeScript it imports: see sidecars.ts.
 * A CommonJS entry is loaded with require, and called through what it exports (`survey.ts`).
 */
import { join, posix } from 'node:path';
import { isDeclarationFile, syntaxOf } from '../engine/project/paths.ts';
import { toJavaScript } from '../engine/strip.ts';
import type { ProjectFile } from '../engine/types.ts';
import {
  compareRuns,
  type Mismatch,
  maskedBelow,
  mostlyMasked,
  refusedCalls,
  unstableCalls,
} from '../verify/compare.ts';
import { planFor } from '../verify/inputs.ts';
import { survey } from '../verify/survey.ts';
import type { Plan, RunResult, Survey } from '../verify/types.ts';
import { checkOriginal, type Unusable } from '../verify/verifier.ts';
import { PLAN_BUDGET_MS, runInChild } from './child-run.ts';
import { Forwards } from './forwarded.ts';
import { removeSidecars, writeSidecars } from './sidecars.ts';

export interface CallableEntry {
  path: string;
  plan: Plan;
  /** Loaded with require rather than import. */
  commonjs?: true;
}

/**
 * Why an entry is not called: it is not a module Node can run (a plain script, CommonJS that
 * exports no functions the survey finds, JSX), it is TypeScript that stripping cannot turn into
 * JavaScript (decorators, a namespace that holds code, `export =` or `import x =`), it is Python
 * no import can name (in a folder such as my-scripts), or it exports no functions.
 */
export type Uncallable = 'not-module' | 'not-strippable' | 'not-importable' | 'no-functions';

/** JavaScript Node runs as it is, and TypeScript it runs once stripped. */
const RUNNABLE = /\.[cm]?js$/i;
const STRIPPABLE = /\.m?ts$/i;
const isStrippable = (path: string) => STRIPPABLE.test(path) && !isDeclarationFile(path);

/** The JavaScript an entry runs as, its own or its TypeScript stripped, or why it has none. */
function runnableCode(path: string, code: string): { code: string } | { reason: Uncallable } {
  if (RUNNABLE.test(path)) return { code };
  if (!isStrippable(path)) return { reason: 'not-module' };
  const stripped = toJavaScript(code);
  return stripped.ok ? { code: stripped.code } : { reason: 'not-strippable' };
}

type Surveyed = Extract<Survey, { ok: true }>;

/** Whether a package.json says its package is made of ES modules. */
function saysModule(manifest: string): boolean {
  try {
    return (JSON.parse(manifest) as { type?: unknown }).type === 'module';
  } catch {
    return false;
  }
}

/**
 * Whether Node loads a file as CommonJS, as long as it has no import or export: a .cjs file, or
 * a .js one whose nearest package.json does not say `"type": "module"`.
 */
function isCommonJs(path: string, files: ReadonlyMap<string, string>): boolean {
  if (/\.cjs$/i.test(path)) return true;
  if (!/\.js$/i.test(path)) return false;
  for (let dir = posix.dirname(path); ; dir = posix.dirname(dir)) {
    const manifest = files.get(dir === '.' ? 'package.json' : `${dir}/package.json`);
    if (manifest !== undefined) return !saysModule(manifest);
    if (dir === '.') return true;
  }
}

/**
 * How Node loads an entry it can call into: imported, or required for CommonJS, which has no
 * import or export. A file with neither that exports no function is taken for a plain script,
 * and neither JSX nor ES syntax in a .cjs file loads at all.
 */
function loaderOf(
  path: string,
  surveyed: Survey | undefined,
  commonjs: boolean,
): 'import' | 'require' | undefined {
  if (surveyed?.ok === false && surveyed.reason === 'jsx') return undefined;
  if (!surveyed?.ok || surveyed.mode === 'module')
    return /\.cjs$/i.test(path) ? undefined : 'import';
  return commonjs && surveyed.entries.length > 0 ? 'require' : undefined;
}

/**
 * An entry's survey with the functions it forwards from other modules of the project added, as
 * their own modules' surveys guess their parameters, and the literals of those modules.
 */
function withForwarded(
  own: Surveyed,
  path: string,
  forwards: Forwards,
  surveyOf: (path: string) => Survey | undefined,
): Surveyed {
  const entries = [...own.entries];
  const strings = new Set(own.strings);
  const numbers = new Set(own.numbers);
  for (const { name, origin } of forwards.forwarded(path)) {
    const there = surveyOf(origin.path);
    if (!there?.ok) continue;
    const fn = there.entries.find((e) => e.name === origin.name);
    if (!fn) continue;
    entries.push({ name, params: fn.params });
    for (const value of there.strings) strings.add(value);
    for (const value of there.numbers) numbers.add(value);
  }
  return { ...own, entries, strings: [...strings], numbers: [...numbers] };
}

export function callableEntries(
  files: readonly ProjectFile[],
  entries: readonly string[],
): { callable: CallableEntry[]; uncallable: Map<Uncallable, string[]> } {
  const callable: CallableEntry[] = [];
  const uncallable = new Map<Uncallable, string[]>();
  const skip = (path: string, reason: Uncallable) => {
    const paths = uncallable.get(reason);
    if (paths) paths.push(path);
    else uncallable.set(reason, [path]);
  };
  const forwards = new Forwards(files);
  const texts = new Map(files.map((f) => [f.path, f.code]));
  const commonjs = (path: string) => isCommonJs(path, texts);
  const surveys = new Map<string, Survey | undefined>();
  /** A module's survey, of the JavaScript it runs as; undefined when it cannot run. */
  const surveyOf = (path: string) => {
    if (!surveys.has(path)) {
      const file = files.find((f) => f.path === path);
      const runnable = file && runnableCode(path, file.code);
      const code = runnable && 'code' in runnable ? runnable.code : undefined;
      const options = { imports: 'allow', commonjs: commonjs(path) } as const;
      surveys.set(path, code === undefined ? undefined : survey(code, options));
    }
    return surveys.get(path);
  };
  for (const path of entries) {
    const file = files.find((f) => f.path === path);
    if (!file || !syntaxOf(path)) continue;
    const runnable = runnableCode(path, file.code);
    if ('reason' in runnable) {
      skip(path, runnable.reason);
      continue;
    }
    const surveyed = surveyOf(path);
    const loader = loaderOf(path, surveyed, commonjs(path));
    if (!loader) skip(path, 'not-module');
    else if (!surveyed?.ok) skip(path, 'no-functions');
    else {
      const whole = withForwarded(surveyed, path, forwards, surveyOf);
      if (whole.entries.length === 0) skip(path, 'no-functions');
      else {
        const how = loader === 'require' ? { commonjs: true as const } : {};
        callable.push({ path, plan: planFor(whole), ...how });
      }
    }
  }
  return { callable, uncallable };
}

/**
 * One run of one entry in a fresh process in the copy, stopped when its time is up. TypeScript
 * runs from its sidecars, which go once the run is over. TypeScript that cannot be stripped
 * fails to load, as code that throws on load would.
 */
export async function runEntry(
  root: string,
  entry: CallableEntry,
  budgetMs = PLAN_BUDGET_MS,
): Promise<RunResult> {
  if (!isStrippable(entry.path)) {
    const file = join(root, entry.path);
    const request = entry.commonjs
      ? { file, plan: entry.plan, commonjs: true }
      : { file, plan: entry.plan };
    return runInChild(request, root, budgetMs);
  }
  const sidecars = await writeSidecars(root, entry.path);
  if ('problem' in sidecars)
    return { ok: true, trace: { loadLogs: [], loadError: sidecars.problem, calls: [] }, ms: 0 };
  try {
    return await runInChild({ file: join(root, sidecars.entry), plan: entry.plan }, root, budgetMs);
  } finally {
    await removeSidecars(root, sidecars.written);
  }
}

type Finished = Extract<RunResult, { ok: true }>;

export interface EntryFailure {
  path: string;
  mismatch: Mismatch;
}

/**
 * Why an entry's original cannot serve as a reference: `unstable`, two runs did not agree;
 * `refused`, the run refused most of its calls something they may not do while checked.
 */
export type UnusableEntry = Unusable | 'unstable' | 'refused';

interface EntryReport {
  /**
   * Entries compared, with how many calls each made in the last run, and how many of those were
   * left out: because the original made them differently in two runs (`masked`), or the run
   * refused them something (`refused`).
   */
  compared: { path: string; functions: number; calls: number; masked: number; refused: number }[];
  /** Entries whose original run cannot serve as a reference, and why. */
  unusable: { path: string; reason: UnusableEntry; error?: string }[];
}

/**
 * A check for repairProject that runs each entry with `run`. Its first call must be on the
 * original: those runs become the reference every later version is compared against. Each entry
 * of the original runs twice then, and the calls it makes differently are left out of every
 * comparison, as the verifier leaves them out of a single file's (`verifier.ts`). An entry whose
 * original cannot serve as a reference (it does not load, prints and returns nothing, or does not
 * repeat itself in how it loads or in most of its calls) is left out from then on. `again` marks
 * a run of the original once more: the calls it now makes differently are left out too, unless
 * they are most of them.
 */
export function entryCheck<E extends CallableEntry>(
  entries: readonly E[],
  run: (entry: E) => Promise<RunResult>,
  budgetMs = PLAN_BUDGET_MS,
) {
  let reference: Map<string, Finished> | undefined;
  /** By entry, the calls left out: those the original made differently, and the refused ones. */
  const masks = new Map<string, ReadonlySet<number>>();
  const refused = new Map<string, ReadonlySet<number>>();
  const report: EntryReport = { compared: [], unusable: [] };
  const unusable = (path: string, reason: UnusableEntry, error?: string) =>
    report.unusable.push({ path, reason, ...(error ? { error } : {}) });

  /** Takes the original's runs as the reference, each checked against a second run. */
  const learn = async (runs: ReadonlyMap<string, RunResult>, targets: readonly E[]) => {
    const learned = new Map<string, Finished>();
    for (const entry of targets) {
      const first = runs.get(entry.path) as RunResult;
      const problem = checkOriginal(first);
      if (problem) {
        unusable(entry.path, problem.reason, problem.error);
        continue;
      }
      const base = first as Finished;
      const made = base.trace.calls.length;
      const denied = refusedCalls(base.trace);
      if (mostlyMasked(denied, made)) {
        unusable(entry.path, 'refused');
        continue;
      }
      const unstable = unstableCalls(base, await run(entry), budgetMs);
      const masked = new Set([...denied, ...(unstable ?? [])]);
      if (!unstable || mostlyMasked(masked, made)) {
        unusable(entry.path, 'unstable');
        continue;
      }
      learned.set(entry.path, base);
      refused.set(entry.path, denied);
      masks.set(entry.path, masked);
    }
    return learned;
  };

  const check = async (again = false): Promise<EntryFailure | undefined> => {
    const runs = new Map<string, RunResult>();
    const targets = reference ? entries.filter((e) => reference?.has(e.path)) : entries;
    for (const entry of targets) runs.set(entry.path, await run(entry));

    if (!reference) reference = await learn(runs, targets);
    else {
      for (const [path, original] of reference) {
        const changed = runs.get(path) as RunResult;
        const masked = masks.get(path) ?? new Set<number>();
        const mismatch = compareRuns(original, changed, budgetMs, masked);
        if (!mismatch) continue;
        const more = again ? unstableCalls(original, changed, budgetMs) : undefined;
        const grown = more && new Set([...masked, ...more]);
        if (grown && !mostlyMasked(grown, original.trace.calls.length)) {
          masks.set(path, grown);
          continue;
        }
        return { path, mismatch };
      }
    }
    report.compared = targets
      .filter((e) => reference?.has(e.path))
      .map((e) => {
        const done = runs.get(e.path);
        const calls = done?.ok ? done.trace.calls.length : 0;
        const left = maskedBelow(masks.get(e.path) ?? new Set(), calls);
        const denied = maskedBelow(refused.get(e.path) ?? new Set(), calls);
        return {
          path: e.path,
          functions: e.plan.entries.length,
          calls: calls - left,
          masked: left - denied,
          refused: denied,
        };
      });
    return undefined;
  };
  return { check, report };
}
