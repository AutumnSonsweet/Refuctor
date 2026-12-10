import type { Level } from '../../types.ts';
import type { GoId } from '../ids.ts';
import { GO_TUNING } from '../tuning.ts';
import { arrowCode } from './arrow-code.ts';
import { booleanDetour } from './boolean-detour.ts';
import { cloneFunctions } from './clone-functions.ts';
import { comments } from './comments.ts';
import { deadCode } from './dead-code.ts';
import { globalBag } from './global-bag.ts';
import { godFunction } from './god-function.ts';
import { justInCase } from './just-in-case.ts';
import { lasagna } from './lasagna.ts';
import { oldIdioms } from './old-idioms.ts';
import { renameLying, renameMeaningless, renameStyle } from './renames.ts';
import type { GoTransform } from './types.ts';
import { writeOnly } from './write-only.ts';

const INTERN: readonly GoTransform[] = [renameLying, renameMeaningless, renameStyle, comments];

const CONTRACTOR: readonly GoTransform[] = [
  arrowCode,
  booleanDetour,
  oldIdioms,
  renameLying,
  renameMeaningless,
  cloneFunctions,
  renameStyle,
  comments,
];

const LEGACY: readonly GoTransform[] = [
  godFunction,
  lasagna,
  arrowCode,
  booleanDetour,
  oldIdioms,
  renameLying,
  renameMeaningless,
  cloneFunctions,
  renameStyle,
  globalBag,
  writeOnly,
  justInCase,
  comments,
];

/**
 * The Go transforms each level runs, in order: the JavaScript pipelines' order, with old idioms
 * and code just in case where Python's have them. Functions merge and get layers first, so the
 * transforms after them mess up the new functions too. The global bag and the counts nobody reads come after the
 * renames, which leave the package's top level as it is, and dead code comes last, so it copies
 * the finished functions, comments and all.
 */
export const GO_PIPELINE: Record<Level, readonly GoTransform[]> = {
  intern: INTERN,
  contractor: CONTRACTOR,
  legacy: LEGACY,
  summit: [...LEGACY, deadCode],
};

/**
 * Every transform a project run at the level reports, in order: the pipeline's, then the backups
 * where the level makes them.
 */
export function idsAt(level: Level): GoId[] {
  return [
    ...GO_PIPELINE[level].map((transform) => transform.id),
    ...(GO_TUNING[level].deadFiles ? (['dead-files'] as const) : []),
  ];
}
