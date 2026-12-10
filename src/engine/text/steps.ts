/**
 * The loop an engine that edits text runs a file through: a level's transforms one after another,
 * each on the text the one before it left. Each transform proves its own edits safe. As a second
 * line of defence the file must read cleanly again after every transform: one that throws or
 * leaves code that does not is left out, as if it had never run, and the result lists it as
 * dropped.
 */
import type { Rng } from '../random.ts';
import { thrown } from '../thrown.ts';
import type { SyntaxNode } from '../tree-sitter.ts';
import type { DropReason, TransformId, TransformRun } from '../types.ts';
import type { TextEdits } from './edits.ts';
import type { Parsed } from './parse.ts';

/** How a language takes one step: what a transform is given, and the file after its edits. */
export interface Stepper<State, Context> {
  /**
   * What a transform on `state` is given, with the edits it makes. `close` reads the file as the
   * edits left it into the next state, or says it does not read cleanly.
   */
  open(
    state: State,
    rng: Rng,
  ): { ctx: Context; edits: TextEdits; close(source: string, root: SyntaxNode): State | 'syntax' };
  parse(text: string): Parsed;
}

/** The changes a transform made and the state after them, or why it failed. */
export type StepOutcome<State> =
  | { changes: number; state: State }
  | { failed: Exclude<DropReason, 'asked'>; detail?: string };

/** A transform left out of a file; `detail`: for one that threw, what it threw. */
export interface Failed {
  id: TransformId;
  reason: Exclude<DropReason, 'asked'>;
  detail?: string;
}

/** Runs one transform on the file. One that makes no edits leaves the state as it was. */
export function step<State, Context>(
  run: (ctx: Context) => number,
  state: State,
  stepper: Stepper<State, Context>,
  rng: Rng,
): StepOutcome<State> {
  try {
    const { ctx, edits, close } = stepper.open(state, rng);
    const changes = run(ctx);
    if (edits.count === 0) return { changes: 0, state };
    const parsed = stepper.parse(edits.apply());
    if (!parsed.ok) return { failed: 'syntax' };
    const next = close(parsed.source, parsed.root);
    return next === 'syntax' ? { failed: 'syntax' } : { changes, state: next };
  } catch (error) {
    return { failed: 'threw', detail: thrown(error) };
  }
}

/**
 * Runs the transforms of `pipeline` on the file in turn, each with a random stream of its own
 * forked from `random`. `held.state` goes from the file as it came in to the file as the last
 * transform left it: nothing else holds the states, so a big file's tree goes as soon as the next
 * transform leaves a new one. A transform `skip` names is dropped; one `mayRun` turns away makes
 * no changes.
 */
export function runSteps<State, Context, T extends { id: TransformId; run(ctx: Context): number }>(
  pipeline: readonly T[],
  held: { state: State },
  stepper: Stepper<State, Context>,
  options: {
    random: Rng;
    skip?: readonly TransformId[] | undefined;
    mayRun?: (transform: T, state: State) => boolean;
  },
): { runs: TransformRun[]; failed: Failed[] } {
  const runs: TransformRun[] = [];
  const failed: Failed[] = [];
  for (const transform of pipeline) {
    const { id } = transform;
    if (options.skip?.includes(id)) {
      runs.push({ id, changes: 0, dropped: true });
      continue;
    }
    if (options.mayRun && !options.mayRun(transform, held.state)) {
      runs.push({ id, changes: 0 });
      continue;
    }
    const outcome = step((ctx) => transform.run(ctx), held.state, stepper, options.random.fork(id));
    if ('failed' in outcome) {
      runs.push({ id, changes: 0, dropped: true });
      const { detail } = outcome;
      failed.push({ id, reason: outcome.failed, ...(detail === undefined ? {} : { detail }) });
      continue;
    }
    runs.push({ id, changes: outcome.changes });
    held.state = outcome.state;
  }
  return { runs, failed };
}
