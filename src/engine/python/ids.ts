/**
 * Every transform of the Python engine, in the order a project run reports them: those that move
 * and relay modules, the pipeline (`transforms/index.ts`), and the backups. Old idioms, lying hints
 * and code just in case are the ones the JavaScript engine does not have.
 */
export const PYTHON_IDS = [
  'move-files',
  'relay-files',
  'god-function',
  'lasagna',
  'arrow-code',
  'boolean-detour',
  'useless-ops',
  'old-idioms',
  'reuse-variables',
  'rename-lying',
  'rename-meaningless',
  'lying-hints',
  'clone-functions',
  'rename-style',
  'global-bag',
  'write-only',
  'discarded-calls',
  'just-in-case',
  'comments',
  'dead-code',
  'dead-files',
] as const;

export type PythonId = (typeof PYTHON_IDS)[number];
