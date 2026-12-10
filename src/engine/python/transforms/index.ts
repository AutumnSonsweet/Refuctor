import type { Level } from '../../types.ts';
import type { PythonId } from '../ids.ts';
import { PY_TUNING } from '../tuning.ts';
import { arrowCode } from './arrow-code.ts';
import { booleanDetour } from './boolean-detour.ts';
import { cloneFunctions } from './clone-functions.ts';
import { comments } from './comments.ts';
import { deadCode } from './dead-code.ts';
import { discardedCalls } from './discarded-calls.ts';
import { globalBag } from './global-bag.ts';
import { godFunction } from './god-function.ts';
import { justInCase } from './just-in-case.ts';
import { lasagna } from './lasagna.ts';
import { lyingHints } from './lying-hints.ts';
import { oldIdioms } from './old-idioms.ts';
import { renameLying, renameMeaningless, renameStyle } from './renames.ts';
import { reuseVariables } from './reuse-variables.ts';
import type { PyTransform } from './types.ts';
import { uselessOps } from './useless-ops.ts';
import { writeOnly } from './write-only.ts';

const INTERN: readonly PyTransform[] = [renameLying, renameMeaningless, renameStyle, comments];

const CONTRACTOR: readonly PyTransform[] = [
  arrowCode,
  booleanDetour,
  uselessOps,
  oldIdioms,
  renameLying,
  renameMeaningless,
  // Before the copies are made, so that every copy tells the same lies.
  lyingHints,
  cloneFunctions,
  renameStyle,
  comments,
];

const LEGACY: readonly PyTransform[] = [
  godFunction,
  lasagna,
  arrowCode,
  booleanDetour,
  uselessOps,
  oldIdioms,
  reuseVariables,
  renameLying,
  renameMeaningless,
  lyingHints,
  cloneFunctions,
  renameStyle,
  globalBag,
  writeOnly,
  discardedCalls,
  justInCase,
  comments,
];

/**
 * The Python transforms each level runs, in order: the JavaScript pipelines' order, with the
 * transforms only Python has among them.
 */
export const PY_PIPELINE: Record<Level, readonly PyTransform[]> = {
  intern: INTERN,
  contractor: CONTRACTOR,
  legacy: LEGACY,
  summit: [...LEGACY, deadCode],
};

/**
 * Every transform a project run at the level reports, in order: moves and relays where the level
 * makes them, the pipeline's, then the backups where the level makes them.
 */
export function idsAt(level: Level): PythonId[] {
  const tuning = PY_TUNING[level];
  return [
    ...(tuning.moveFiles.move ? (['move-files'] as const) : []),
    ...(tuning.relayFiles.relay ? (['relay-files'] as const) : []),
    ...PY_PIPELINE[level].map((transform) => transform.id),
    ...(tuning.deadFiles ? (['dead-files'] as const) : []),
  ];
}
