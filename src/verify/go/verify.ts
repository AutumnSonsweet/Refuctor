/**
 * Proves a messed-up Go file does what the original does, as far as the Go toolchain tells, and
 * repairs it when it does not: the command line's check of a single Go file.
 *
 * Every version is built, vetted and, for a main package, run in the sandbox (`toolchain.ts`).
 * The original runs twice first: a program that prints something else each time, as one that
 * ranges over a map may, cannot tell a broken version from a good one, so then only the builds
 * and go vet are compared. When the new version differs, the pipeline is replayed in halves to
 * find the first transform that makes it differ, that transform is left out and the check
 * repeated, as the page's verifier does with its runs. A go command that runs out of time ends
 * the check: that tells nothing of the version it was checking.
 */
import type { RefuctorOptions, RefuctorResult, TransformId } from '../../engine/types.ts';
import { blameUntilPasses, CheckCut } from '../blame.ts';
import type { Step } from '../repair.ts';
import { type Refuctored, withSkips } from '../verifier.ts';
import type { SandboxRun } from './sandbox.ts';
import { differenceOf, type GoCheck, type GoCut, type GoDifference, sameRun } from './toolchain.ts';

export interface GoServices {
  refuctor(source: string, options: RefuctorOptions): RefuctorResult;
  /**
   * Builds and vets a version and, if `run` says so, runs it, twice if `twice` does; or says
   * which go command ran out of time.
   */
  check(code: string, run: { run: boolean; twice?: boolean }): Promise<GoCheck | { cut: GoCut }>;
}

/** Why the versions' runs were not compared, or that they were and matched. */
export type RunNote =
  | 'same'
  /** Running was turned off (`--no-calls`). */
  | 'off'
  /** Not a main package: there is nothing to run. */
  | 'library'
  /** The original's two runs did not print the same. */
  | 'unstable'
  /** The original's run did not finish, or could not start. */
  | { failed: Exclude<SandboxRun, { ok: true }>['reason'] | 'no-wasm'; detail: string };

type GoVerdict =
  /** `vet`: whether go vet ran on the original, so that its findings were compared. */
  | { kind: 'same'; vet: boolean; run: RunNote }
  /** The original does not build, so nothing can be compared with it. */
  | { kind: 'baseline'; output: string }
  /**
   * A go command ran out of time, so the check did not finish. `differs`: how the version at hand
   * was found to differ before then, as the transform to blame was being looked for; it is not to
   * be written then. Without it, the version at hand was not checked.
   */
  | { kind: 'cut'; cut: GoCut; differs?: GoDifference }
  /** Still different with every transform it could blame left out. Should not happen. */
  | { kind: 'different'; difference: GoDifference };

export interface GoVerified {
  result: Refuctored;
  verdict: GoVerdict;
  /** Transforms left out because they changed what the checks tell, in the order found. */
  blamed: TransformId[];
}

/** What became of the original's run, and whether the new versions' runs are to be compared. */
function runNote(original: GoCheck, calls: boolean): RunNote {
  if (!calls) return 'off';
  const { run, again } = original;
  if (!run) return 'library';
  if (!run.ok) return { failed: run.reason, detail: run.detail };
  if (!again?.ok || !sameRun(run, again)) return 'unstable';
  return 'same';
}

/**
 * How a version differs from the original. One whose run did not finish where the original's
 * finished twice differs as well, although `differenceOf` takes no run that did not finish as
 * evidence. Where go vet could not look at the original, it is not asked about the version.
 */
function differs(original: GoCheck, changed: GoCheck): GoDifference | undefined {
  const compared = original.vet?.ok ? changed : { ...changed, vet: undefined };
  const difference = differenceOf(original, compared);
  if (difference) return difference;
  if (original.run?.ok && changed.run && !changed.run.ok)
    return { kind: 'run', before: original.run, after: changed.run };
  return undefined;
}

export interface GoVerifyOptions {
  /** Whether to run the programs at all. */
  calls: boolean;
  /** The file's name, which the steps blame transforms in. */
  name: string;
  /** Hears what is about to be checked, for a progress line. */
  onStep?: (step: Step) => void;
}

/** Checks `first`, the source's mess with `options`, against the source. */
export async function verifyGo(
  source: string,
  options: RefuctorOptions,
  first: Refuctored,
  services: GoServices,
  { calls, name, onStep = () => {} }: GoVerifyOptions,
): Promise<GoVerified> {
  onStep({ kind: 'original' });
  const checked = await services.check(source, { run: calls, twice: calls });
  if ('cut' in checked)
    return { result: first, verdict: { kind: 'cut', cut: checked.cut }, blamed: [] };
  if (!checked.build.ok) {
    return {
      result: first,
      verdict: { kind: 'baseline', output: checked.build.output },
      blamed: [],
    };
  }
  const note = runNote(checked, calls);
  const run = note === 'same';
  // Without runs to compare, the versions are built and vetted only.
  const original: GoCheck = run ? checked : { build: checked.build, vet: checked.vet };
  const check = async (code: string) => {
    const changed = await services.check(code, { run });
    if ('cut' in changed) throw new CheckCut(changed.cut);
    return changed;
  };
  const refuctor = (skip: readonly TransformId[]): Refuctored => {
    const result = services.refuctor(source, withSkips(options, skip));
    if (!result.ok) throw new Error('the source stopped parsing');
    return result;
  };

  const blaming = await blameUntilPasses(first, {
    make: refuctor,
    check: async (version) => differs(original, await check(version.code)),
    passes: async (version) => !differs(original, await check(version.code)),
    // With every transform left out the engine hands back the source itself, which matches.
    suspects: (version) => version.runs.filter((r) => !r.dropped).map((r) => r.id),
    onStep: (step) =>
      onStep(
        step.kind === 'probe'
          ? step
          : { kind: 'refuctored', blamed: step.blamed.map((id) => ({ path: name, id })) },
      ),
  });
  const { version: result, blamed } = blaming;
  switch (blaming.kind) {
    case 'failing':
      return { result, verdict: { kind: 'different', difference: blaming.failure }, blamed };
    case 'cut': {
      // A version found to differ before the check ran out of time is not to be written.
      const { failure } = blaming;
      const cut = blaming.cut as GoCut;
      return {
        result,
        verdict: { kind: 'cut', cut, ...(failure && { differs: failure }) },
        blamed,
      };
    }
    default:
      return {
        result,
        verdict: { kind: 'same', vet: original.vet?.ok === true, run: note },
        blamed,
      };
  }
}
