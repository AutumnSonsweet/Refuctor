import type { Pools } from '../../pools/types.ts';
import type { Rng } from '../../random.ts';
import type { Level } from '../../types.ts';
import type { Analysis } from '../analysis.ts';
import type { Edits } from '../edits.ts';
import type { GoId } from '../ids.ts';
import type { Words } from '../index.ts';
import type { GoNameBook } from '../names.ts';
import type { GoPools } from '../pools.ts';
import type { GoNode } from '../tree.ts';
import type { GoTuning } from '../tuning.ts';

/**
 * What a Go transform works on: the file as the transforms before it left it, read afresh, and
 * the edits it gathers. Names are tracked by spelling, since every transform reads the file anew
 * and nodes do not last from one to the next.
 */
export interface GoContext {
  readonly source: string;
  readonly root: GoNode;
  readonly analysis: Analysis;
  readonly edits: Edits;
  readonly book: GoNameBook;
  readonly level: Level;
  /** How far the level goes (`../tuning.ts`). */
  readonly tuning: GoTuning;
  /** Length of the file as it came in, for transforms that grow it. */
  readonly size: number;
  /** The pools every language shares. */
  readonly pools: Pools;
  /** Lines and names only Go files get. */
  readonly goPools: GoPools;
  readonly rng: Rng;
  /** Names that earlier renames gave. Renames that only make names meaningless leave them be. */
  readonly renamed: Set<string>;
  /**
   * The names the package's other files declare at its top level. This file sees them too, and
   * where they are Go's own names (`any`, `true`, `int`), they are no longer Go's.
   */
  readonly packageNames: ReadonlySet<string>;
  /**
   * Every name the package's other files spell, when the package's top level may change: a
   * transform that declares something new there, or takes a declaration away, needs them
   * (`top-level.ts`).
   */
  readonly packageWords: Words | undefined;
  /** The Go version the file is built with, such as `1.22`, when known. */
  readonly goVersion: string | undefined;
  /**
   * The bag at the file's top level where globals go (`bag.ts`): its name once a transform has
   * put one there, which the next transforms see if this one's edits stand.
   */
  readonly bag: { name: string | undefined };
}

/**
 * One behaviour-preserving rewrite of a Go file. `run` records edits in `ctx.edits` and returns
 * how many places it changed. The rules of the other engines' transforms hold: only changes it
 * can prove safe, every random choice from `ctx.rng` in a fixed order, new names from the name
 * book. Its output is gofmt-formatted when its input is.
 */
export interface GoTransform {
  readonly id: GoId;
  /** Set when it adds or moves lines: a file that reads its line numbers is left out. */
  readonly movesLines?: true;
  run(ctx: GoContext): number;
}
