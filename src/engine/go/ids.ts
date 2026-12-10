/**
 * Every transform of the Go engine, in the order a project run reports them: the pipeline
 * (`transforms/index.ts`), then the backups. Old idioms and code just in case are the ones the
 * JavaScript engine does not have.
 */
export const GO_IDS = [
  'god-function',
  'lasagna',
  'arrow-code',
  'boolean-detour',
  'old-idioms',
  'rename-lying',
  'rename-meaningless',
  'clone-functions',
  'rename-style',
  'global-bag',
  'write-only',
  'just-in-case',
  'comments',
  'dead-code',
  'dead-files',
] as const;

export type GoId = (typeof GO_IDS)[number];
