/**
 * The transforms of the JavaScript and TypeScript engine. The order they run in is PIPELINE's, in
 * `../index.ts`.
 */

/** The transforms JavaScript and TypeScript share. */
export const SCRIPT_TRANSFORM_IDS = [
  'rename-lying',
  'rename-meaningless',
  'rename-style',
  'comments',
  'arrow-code',
  'boolean-detour',
  'useless-ops',
  'clone-functions',
  'god-function',
  'lasagna',
  'reuse-variables',
  'global-bag',
  'write-only',
  'discarded-calls',
  'dead-code',
  'move-files',
  'relay-files',
  'dead-files',
] as const;

/**
 * Transforms only TypeScript has, run by the same engine as the shared ones: parameters typed
 * `any`, type aliases that lie, and types written the long way round.
 */
export const TYPESCRIPT_TRANSFORM_IDS = ['any-types', 'lying-types', 'type-dolls'] as const;

/** Every transform of the JavaScript and TypeScript engine: the shared ones and TypeScript's own. */
export type ScriptTransformId =
  | (typeof SCRIPT_TRANSFORM_IDS)[number]
  | (typeof TYPESCRIPT_TRANSFORM_IDS)[number];
