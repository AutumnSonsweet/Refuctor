/**
 * Every transform, by id. The rules a transform keeps are on the Transform type in ./types.ts;
 * helpers they share live in ./shared. A ProjectTransform changes the layout of a project instead
 * of one file: see the same file.
 *
 * Adding one:
 * 1. Add its id to SCRIPT_TRANSFORM_IDS in ./ids.ts, or to TYPESCRIPT_TRANSFORM_IDS when only
 *    TypeScript has it; such a transform does nothing to a file that is not TypeScript.
 * 2. Write it in its own file here and register it below.
 * 3. Put it in the levels it belongs to in PIPELINE (../index.ts). Order matters: see there.
 * 4. Name it for the page in src/ui/strings/zh.ts and en.ts; the compiler asks for both.
 * 5. Give tests/engine/legacy.test.ts a case it must not break. Every transform also runs alone
 *    over every tricky case and example there.
 */
import type { ScriptTransformId } from '../types.ts';
import { anyTypes } from './any-types.ts';
import { arrowCode } from './arrow-code.ts';
import { booleanDetour } from './boolean-detour.ts';
import { cloneFunctions } from './clone-functions.ts';
import { comments } from './comments.ts';
import { deadCode } from './dead-code.ts';
import { deadFiles } from './dead-files.ts';
import { discardedCalls } from './discarded-calls.ts';
import { globalBag } from './global-bag.ts';
import { godFunction } from './god-function.ts';
import { lasagna } from './lasagna.ts';
import { lyingTypes } from './lying-types.ts';
import { moveFiles } from './move-files.ts';
import { relayFiles } from './relay-files.ts';
import { renameLying } from './rename-lying.ts';
import { renameMeaningless } from './rename-meaningless.ts';
import { renameStyle } from './rename-style.ts';
import { reuseVariables } from './reuse-variables.ts';
import { typeDolls } from './type-dolls.ts';
import type { ProjectTransform, Transform } from './types.ts';
import { uselessOps } from './useless-ops.ts';
import { writeOnly } from './write-only.ts';

export const TRANSFORMS = {
  'rename-lying': renameLying,
  'rename-meaningless': renameMeaningless,
  'rename-style': renameStyle,
  comments,
  'arrow-code': arrowCode,
  'boolean-detour': booleanDetour,
  'useless-ops': uselessOps,
  'clone-functions': cloneFunctions,
  'god-function': godFunction,
  lasagna,
  'reuse-variables': reuseVariables,
  'global-bag': globalBag,
  'write-only': writeOnly,
  'discarded-calls': discardedCalls,
  'dead-code': deadCode,
  'move-files': moveFiles,
  'relay-files': relayFiles,
  'dead-files': deadFiles,
  'any-types': anyTypes,
  'lying-types': lyingTypes,
  'type-dolls': typeDolls,
} satisfies Record<ScriptTransformId, Transform | ProjectTransform>;
