/**
 * Blames what makes a version fail a check, one suspect at a time, until a version passes: the
 * loop the check of one file, of one Go file and of a project share.
 *
 * Each round checks the current version. When it fails, its suspects are halved: a version with
 * the first `n` of them in and the rest left out is made and checked, until the first suspect
 * that makes it fail is found (`firstFailing`). That one is blamed and left out from then on, and
 * the next version is made without every suspect blamed so far.
 *
 * A check that could not finish throws `CheckCut`: that tells nothing of the version it checked,
 * so the loop stops there, with what it knew of the version at hand.
 */

/**
 * What a check throws when it could not finish, as when a command it runs ran out of time: `cut`
 * says what ran out. That is no failure of the version checked, nor a pass.
 */
export class CheckCut<C> extends Error {
  readonly cut: C;

  constructor(cut: C) {
    super('the check did not finish');
    this.cut = cut;
  }
}

/** What the loop is about to do, for a progress line. */
type BlameStep<S> =
  /** Check the version made without `blamed`. */
  | { kind: 'version'; blamed: readonly S[] }
  /** Halve the suspects: `left` of them are still in the running. */
  | { kind: 'probe'; left: number };

/**
 * What a failed check leads to: `blame`, halving the suspects; `again`, checking the same version
 * once more, after the caller learned something of the check; or a stop, and why.
 */
type AfterFailure<X> = 'blame' | 'again' | { stop: X };

/** `S`: a suspect; `V`: a version; `F`: why a version fails; `X`: why the loop stopped. */
export interface Blamer<S, V, F, X = never> {
  /** The version with these suspects left out. */
  make(leftOut: readonly S[]): V | Promise<V>;
  /** Why the version fails, or undefined when it passes. */
  check(version: V): Promise<F | undefined>;
  /** Whether a version made to halve the suspects passes: by default, whether `check` passes it. */
  passes?(version: V): Promise<boolean>;
  /** What may be left out of a version that fails, in the order they are halved. */
  suspects(version: V): readonly S[];
  /** Hears every failed check of the current version, and says what comes next: by default, blame. */
  failed?(failure: F): Promise<AfterFailure<X>>;
  /**
   * When halving blames the first suspect, the version with every suspect left out is checked as
   * well, and this hears it fail too: then nothing is blamed, and the current version is checked
   * again. Without it, that version is taken to pass.
   */
  noneLeftFails?(): void;
  /** How many suspects may be blamed: a version still failing then is left failing. */
  most?: number;
  onStep?(step: BlameStep<S>): void;
}

export type Blamed<S, V, F, X = never> =
  | { kind: 'passed'; version: V; blamed: S[] }
  /** Still failing: with no suspect to blame, or with `most` blamed. */
  | { kind: 'failing'; why: 'no-suspects' | 'most'; version: V; failure: F; blamed: S[] }
  /** Stopped where `failed` said so. */
  | { kind: 'stopped'; stop: X; version: V; blamed: S[] }
  /**
   * A check did not finish (`CheckCut`), and `cut` says what ran out. `failure`: how the version
   * at hand failed before then, when it had, as a version made to halve the suspects, or the
   * original checked once more, was being checked.
   */
  | { kind: 'cut'; cut: unknown; version: V; failure?: F; blamed: S[] };

/** The version at hand, and how it failed once it did. */
interface AtHand<V, F> {
  version: V;
  failure?: F;
}

/** Checks `first`, and blames suspects until a version passes or the loop stops. */
export async function blameUntilPasses<S, V, F, X = never>(
  first: V,
  blamer: Blamer<S, V, F, X>,
): Promise<Blamed<S, V, F, X>> {
  const blamed: S[] = [];
  const hand: AtHand<V, F> = { version: first };
  try {
    return await blame(hand, blamer, blamed);
  } catch (error) {
    if (!(error instanceof CheckCut)) throw error;
    const { version, failure } = hand;
    return {
      kind: 'cut',
      cut: error.cut,
      version,
      ...(failure !== undefined && { failure }),
      blamed,
    };
  }
}

async function blame<S, V, F, X>(
  hand: AtHand<V, F>,
  blamer: Blamer<S, V, F, X>,
  blamed: S[],
): Promise<Blamed<S, V, F, X>> {
  const { onStep = () => {} } = blamer;
  const passes = blamer.passes ?? (async (v: V) => (await blamer.check(v)) === undefined);
  for (;;) {
    const { version } = hand;
    onStep({ kind: 'version', blamed: [...blamed] });
    const failure = await blamer.check(version);
    if (failure === undefined) return { kind: 'passed', version, blamed };
    hand.failure = failure;
    const next = (await blamer.failed?.(failure)) ?? 'blame';
    if (next === 'again') continue;
    if (next !== 'blame') return { kind: 'stopped', stop: next.stop, version, blamed };
    const suspects = blamer.suspects(version);
    if (suspects.length === 0)
      return { kind: 'failing', why: 'no-suspects', version, failure, blamed };
    if (blamed.length === blamer.most)
      return { kind: 'failing', why: 'most', version, failure, blamed };
    const passesWith = async (n: number) =>
      passes(await blamer.make([...blamed, ...suspects.slice(n)]));
    const index = await firstFailing(suspects.length, passesWith, (left) =>
      onStep({ kind: 'probe', left }),
    );
    if (index === 0 && blamer.noneLeftFails && !(await passesWith(0))) {
      blamer.noneLeftFails();
      continue;
    }
    blamed.push(suspects[index] as S);
    hand.version = await blamer.make(blamed);
    hand.failure = undefined;
  }
}

/**
 * The first of `count` suspects that makes a check fail, given that it passes with none of them
 * in and fails with all of them in. `passes(n)` checks with the first `n` in: the first `lo` are
 * known to pass and the first `hi` to fail, so halving the gap ends on the culprit's index in
 * about log2(count) checks. `onProbe` hears how many suspects are left before each one.
 */
async function firstFailing(
  count: number,
  passes: (n: number) => Promise<boolean>,
  onProbe: (left: number) => void,
): Promise<number> {
  let lo = 0;
  let hi = count;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    onProbe(hi - lo);
    if (await passes(mid)) lo = mid;
    else hi = mid;
  }
  return hi - 1;
}
