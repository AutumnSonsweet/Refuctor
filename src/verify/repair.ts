/**
 * Repairs a project run against a check from outside the engine, such as the project's tests.
 *
 * The check runs on the original first: it has to pass there, or it says nothing about the new
 * version. When the refuctored project fails it, the original runs once more, to rule out a check
 * that does not repeat itself; a check that leaves out what the original does differently from
 * one run to the next may learn more of that from this run, so the new version is checked once
 * more before anything is blamed. Then the (file, transform) pairs that changed something are
 * halved to find the first one that makes the check fail: with every pair left out the files are
 * the original, which passes, and with all of them in they fail. That pair is left out of its
 * file and the run repeated, until the check passes. A check that could not finish (`CheckCut`)
 * tells nothing of the version it checked, so the repair stops there, with how the version at
 * hand failed, if it had.
 */
import { refuctorProject } from '../engine/index.ts';
import type {
  FileResult,
  LanguageEngines,
  ProjectFile,
  ProjectOptions,
  ProjectResult,
  TransformId,
} from '../engine/types.ts';
import { blameUntilPasses, CheckCut } from './blame.ts';

/** A transform in one file. */
export interface Blame {
  path: string;
  id: TransformId;
}

/**
 * Checks one version of the project: why it failed, or undefined when it passed. `again` marks
 * the original run once more, after a new version failed. A check that could not finish throws
 * `CheckCut`.
 */
export type Check<F> = (files: readonly FileResult[], again?: boolean) => Promise<F | undefined>;

/** What the repair is about to check, for a progress line. */
export type Step =
  /** `again`: the new version failed, and the original runs once more to see if it still passes. */
  | { kind: 'original'; again?: true }
  | { kind: 'refuctored'; blamed: readonly Blame[] }
  /** Halving the suspects: `left` of them are still in the running. */
  | { kind: 'probe'; left: number };

export type Repaired<F> =
  | { kind: 'passed'; result: ProjectResult; blamed: Blame[] }
  /**
   * The original fails the check, or the check did not finish on it (`CheckCut`), so it cannot
   * tell a broken version from a good one.
   */
  | { kind: 'baseline'; failure: F }
  /**
   * The original passed once and failed the next time, or a version with every change left out,
   * which is the original again, failed.
   */
  | { kind: 'unstable'; failure: F }
  /**
   * Still failing after MOST_BLAMES pairs were left out: the check probably reads the source
   * itself, as a snapshot of the code would.
   */
  | { kind: 'failing'; failure: F; blamed: Blame[] }
  /**
   * A check did not finish (`CheckCut`), and `cut` says what ran out. `failure`: how the version
   * at hand failed before then, when it had.
   */
  | { kind: 'cut'; cut: F; failure?: F };

/** Past this many culprits, more halving is unlikely to end anywhere useful. */
const MOST_BLAMES = 16;

type SkipIn = Readonly<Record<string, readonly TransformId[]>>;

/** `engines`: those for the languages that load on their own, as `refuctorProject` takes them. */
export async function repairProject<F>(
  files: readonly ProjectFile[],
  options: ProjectOptions,
  check: Check<F>,
  onStep: (step: Step) => void = () => {},
  engines: LanguageEngines = {},
): Promise<Repaired<F>> {
  const original = unchangedFiles(files);
  onStep({ kind: 'original' });
  let baseline: F | undefined;
  try {
    baseline = await check(original);
  } catch (error) {
    if (!(error instanceof CheckCut)) throw error;
    return { kind: 'baseline', failure: error.cut as F };
  }
  if (baseline !== undefined) return { kind: 'baseline', failure: baseline };

  const make = (leftOut: readonly Blame[]) =>
    refuctorProject(
      files,
      { ...options, skipIn: leaveOut(options.skipIn ?? {}, leftOut) },
      engines,
    );
  /** Whether the original was checked again, after the first version failed. */
  let again = false;
  const blaming = await blameUntilPasses(make([]), {
    make,
    check: (version) => check(version.files),
    suspects: suspectsIn,
    // The first time a version fails, the original is checked again, then the version.
    failed: async () => {
      if (again) return 'blame';
      again = true;
      onStep({ kind: 'original', again: true });
      const failure = await check(original, true);
      return failure === undefined ? 'again' : { stop: failure };
    },
    most: MOST_BLAMES,
    onStep: (step) =>
      onStep(step.kind === 'probe' ? step : { kind: 'refuctored', blamed: step.blamed }),
  });
  const { blamed } = blaming;
  switch (blaming.kind) {
    case 'passed':
      return { kind: 'passed', result: blaming.version, blamed };
    case 'stopped':
      return { kind: 'unstable', failure: blaming.stop };
    case 'failing':
      return blaming.why === 'most'
        ? { kind: 'failing', failure: blaming.failure, blamed }
        : { kind: 'unstable', failure: blaming.failure };
    case 'cut': {
      const { failure } = blaming;
      return { kind: 'cut', cut: blaming.cut as F, ...(failure !== undefined && { failure }) };
    }
  }
}

/** The project as it came in, as the files of a run that changed nothing. */
export function unchangedFiles(files: readonly ProjectFile[]): FileResult[] {
  return files.map(({ path, code }) => ({ status: 'unchanged', path, code }));
}

/**
 * Every transform still running in every input file that changed, by path and then pipeline
 * order. A moved file, and a file added for another, count under the input path they came from,
 * which is where leaving a transform out takes effect.
 */
function suspectsIn(result: ProjectResult): Blame[] {
  const ids = result.runs.filter((run) => !run.dropped).map((run) => run.id);
  const out = new Set(result.droppedIn.map(({ path, id }) => `${path}\n${id}`));
  const changed = new Set<string>();
  for (const file of result.files) {
    if (file.status === 'moved' || file.status === 'added') changed.add(file.from);
    else if (file.status !== 'unchanged') changed.add(file.path);
  }
  return [...changed]
    .sort()
    .flatMap((path) => ids.filter((id) => !out.has(`${path}\n${id}`)).map((id) => ({ path, id })));
}

function leaveOut(skipIn: SkipIn, pairs: readonly Blame[]): Record<string, TransformId[]> {
  const out: Record<string, TransformId[]> = {};
  for (const [path, ids] of Object.entries(skipIn)) out[path] = [...ids];
  for (const { path, id } of pairs) out[path] = [...(out[path] ?? []), id];
  return out;
}
