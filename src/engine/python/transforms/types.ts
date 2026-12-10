import type { Pools } from '../../pools/types.ts';
import type { Rng } from '../../random.ts';
import type { Level } from '../../types.ts';
import type { Analysis } from '../analysis.ts';
import type { Edits } from '../edits.ts';
import type { PythonId } from '../ids.ts';
import type { PyNameBook } from '../names.ts';
import type { PyPools } from '../pools.ts';
import type { PyNode } from '../tree.ts';
import type { PyTuning } from '../tuning.ts';

/**
 * What a Python transform works on: the file as the transforms before it left it, read afresh,
 * and the edits it gathers. Names are tracked by spelling, since every transform reads the file
 * anew and nodes do not last from one to the next.
 */
export interface PyContext {
  readonly source: string;
  readonly root: PyNode;
  readonly analysis: Analysis;
  readonly edits: Edits;
  readonly book: PyNameBook;
  readonly level: Level;
  /** How far the level goes (`../tuning.ts`). */
  readonly tuning: PyTuning;
  /** Length of the file as it came in, for transforms that grow it. */
  readonly size: number;
  /** The pools every language shares. */
  readonly pools: Pools;
  /** Lines only Python files get. */
  readonly pyPools: PyPools;
  readonly rng: Rng;
  /** Names that earlier renames gave. Renames that only make names meaningless leave them be. */
  readonly renamed: Set<string>;
  /**
   * The functions whose names `keep-names.ts` puts back: each one's first qualified name, by
   * the qualified name it has now, `_total` to `get_total`, `_total.<locals>._f` to
   * `get_total.<locals>.inner`.
   */
  readonly keptNames: Map<string, string>;
  /**
   * The module-level functions god-function made, by the names they have now. Each call of one
   * runs the body of a function that could not recurse, so a cycle through it is none
   * (`Analysis.mayRecurse`).
   */
  readonly merged: Set<string>;
  /** The global bag, once a transform has put it in the module. */
  readonly bag: { name: string | undefined };
}

/**
 * One behaviour-preserving rewrite of a Python file. `run` records edits in `ctx.edits` and
 * returns how many places it changed. The rules of the JavaScript transforms hold: only changes
 * it can prove safe, every random choice from `ctx.rng` in a fixed order, new names from the
 * name book.
 */
export interface PyTransform {
  readonly id: PythonId;
  /** Set when it cannot change behaviour even in a file whose names cannot be followed. */
  readonly blindToScope?: true;
  run(ctx: PyContext): number;
}
