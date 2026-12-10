/**
 * The languages Refuctor reads, and the files that are in each. Shared by the page, the workers
 * and the command line, so it imports nothing.
 *
 * A language's other parts live with the thread that uses them, each in a table keyed by its id,
 * so the compiler names every table a new language is missing from:
 *
 * 1. here: its name and file extensions;
 * 2. `ui/highlight/index.ts`: a scanner that colours its code;
 * 3. `examples/index.ts`: its examples, with test calls, and `examples/page.ts`: whether the page
 *    has them in its own script or fetches them when one is picked;
 * 4. `snippets.ts`: its engine, which tells its code apart, messes up a snippet and reads what
 *    can be called in it, for the page's engine worker and the command line alike;
 * 5. `ui/services.ts`: where a snippet runs on the page to be compared with the original, and
 *    `cli/runners.ts`: where a single file runs on the command line (Go has the Go toolchain
 *    check it instead, `cli/go-file.ts`, and does not run on the page);
 * 6. `score/index.ts` and `workers/score.worker.ts`: its tree-sitter grammar for the score.
 *
 * Projects: `files/`, the page's project mode and a folder on the command line treat the files of
 * the languages in PROJECT_LANGUAGE_IDS as code. A project's JavaScript and TypeScript go to the
 * Babel engine, its Python to the Python one (`engine/python/project.ts`) and its Go to the Go
 * one (`engine/go/project.ts`), each of which reads the others' files as text: `engine/index.ts`
 * has the order they run in, which names every language but JavaScript and TypeScript. Files in
 * the other languages are copied as they are.
 */

export const LANGUAGES = {
  javascript: { name: 'JavaScript', extensions: ['.js', '.mjs', '.cjs', '.jsx'] },
  typescript: { name: 'TypeScript', extensions: ['.ts', '.mts', '.cts', '.tsx'] },
  python: { name: 'Python', extensions: ['.py', '.pyw'] },
  go: { name: 'Go', extensions: ['.go'] },
} as const satisfies Record<string, { name: string; extensions: readonly string[] }>;

export type LanguageId = keyof typeof LANGUAGES;

/** In the order the page lists them. */
export const LANGUAGE_IDS = Object.keys(LANGUAGES) as LanguageId[];

const BY_EXTENSION = new Map<string, LanguageId>(
  LANGUAGE_IDS.flatMap((id) => LANGUAGES[id].extensions.map((ext) => [ext, id] as const)),
);

/** The language of a file, from its extension in any case; undefined for anything else. */
export function languageOf(path: string): LanguageId | undefined {
  const extension = path.match(/\.[^./]+$/)?.[0];
  return extension === undefined ? undefined : BY_EXTENSION.get(extension.toLowerCase());
}

/** The languages whose files a project's engine reads, in the order the page lists them. */
export const PROJECT_LANGUAGE_IDS: readonly LanguageId[] = [
  'javascript',
  'typescript',
  'python',
  'go',
];

/** The language of a file in a project: of the ones in PROJECT_LANGUAGE_IDS, or undefined. */
export function projectLanguageOf(path: string): LanguageId | undefined {
  const language = languageOf(path);
  return language && PROJECT_LANGUAGE_IDS.includes(language) ? language : undefined;
}

/** The name a snippet goes by where a file name is needed, as in a diff's header. */
export function snippetPath(language: LanguageId): string {
  return `snippet${LANGUAGES[language].extensions[0]}`;
}
