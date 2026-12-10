/**
 * The environment of a process Refuctor starts to call the code's functions: what a program
 * needs to start and find its temporary and home folders, the time zone and the language, and
 * nothing else of ours, so that a call made with made-up arguments never sees a token or a
 * password the environment holds. Node's own options stay out too. A test command given on the
 * command line is not such a process: it keeps the whole environment.
 */

/** The variables kept, by their names in capitals: Windows spells some of them otherwise. */
const KEPT = new Set([
  'PATH',
  'SYSTEMROOT',
  'WINDIR',
  'TEMP',
  'TMP',
  'TMPDIR',
  'TZ',
  'LANG',
  'HOME',
  'USERPROFILE',
  'HOMEDRIVE',
  'HOMEPATH',
]);

/** What Python itself reads to start and to find modules: its home and the import path. */
export const PYTHON_KEPT = ['PYTHONHOME', 'PYTHONPATH'];

/** The variables of `env` a runner keeps, and those of `more` it has. */
export function runnerEnv(
  env: NodeJS.ProcessEnv = process.env,
  more: readonly string[] = [],
): Record<string, string> {
  const kept: Record<string, string> = {};
  for (const [name, value] of Object.entries(env)) {
    const upper = name.toUpperCase();
    if (value !== undefined && (KEPT.has(upper) || upper.startsWith('LC_') || more.includes(upper)))
      kept[name] = value;
  }
  return kept;
}
