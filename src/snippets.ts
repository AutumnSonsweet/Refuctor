/**
 * Each language's engine for one snippet of code: the page's engine worker and the command
 * line's single files ask the same table, so a language is added once for both.
 */
import { parseSnippet } from './engine/ast.ts';
import { claimsGo } from './engine/go/claims.ts';
import type { GoWasm } from './engine/go/tree.ts';
import { refuctor } from './engine/index.ts';
import { claimsPython } from './engine/python/claims.ts';
import type { PythonWasm } from './engine/python/tree.ts';
import type { ProjectEngine, RefuctorOptions, RefuctorResult } from './engine/types.ts';
import { LANGUAGE_IDS, type LanguageId } from './languages.ts';
import { survey } from './verify/survey.ts';
import type { Survey } from './verify/types.ts';

/** What a language's engine does with one snippet. */
export interface SnippetEngine {
  /** Whether the source parses in the language, which is how languages are told apart. */
  reads(source: string): boolean;
  refuctor(source: string, options: RefuctorOptions): RefuctorResult;
  /**
   * What the verifier can call in the source, and the values it should try. `packages`: whether
   * the code may import what is installed besides the standard library, as on this machine's
   * Python; the page's has only the standard library. `builtin`: the modules JavaScript may
   * import or require, the ones Node has built in on the command line; the page has none.
   */
  survey(
    source: string,
    options?: { packages?: boolean; builtin?: (name: string) => boolean },
  ): Survey;
}

/** The wasm files the engines that read code with tree-sitter load: the runtime and a grammar. */
export type EngineWasm = PythonWasm | GoWasm;

let engineWasm: ((file: EngineWasm) => string) | undefined;

/**
 * Tells the Python and Go engines where their wasm files are. Each host calls it once, at its
 * start.
 */
export function locateEngineWasm(locate: (file: EngineWasm) => string): void {
  engineWasm = locate;
}

function located(): (file: EngineWasm) => string {
  if (!engineWasm) throw new Error('locateEngineWasm() has not been called');
  return engineWasm;
}

/**
 * Each language's engine, asked for on every request. A loader that fetches code or starts
 * something keeps what it made for the next request, but not a failure: the next one tries again.
 */
export const SNIPPET_ENGINES: Record<LanguageId, () => Promise<SnippetEngine>> = {
  javascript: async () => ({
    reads: (source) => parseSnippet(source, 'javascript').ok,
    refuctor,
    survey: (source, options) => survey(source, { builtin: options?.builtin }),
  }),
  typescript: async () => ({
    reads: (source) => parseSnippet(source, 'typescript').ok,
    refuctor: (source, options) => refuctor(source, options, 'typescript'),
    survey: (source, options) =>
      survey(source, { language: 'typescript', builtin: options?.builtin }),
  }),
  // Loaded the first time code is read as Python: tree-sitter, its grammar and the engine.
  python: async () => (await import('./engine/python/snippet.ts')).loadPythonEngine(located()),
  // Loaded the first time code is read as Go: tree-sitter, its grammar and the engine.
  go: async () => (await import('./engine/go/snippet.ts')).loadGoEngine(located()),
};

/**
 * The Python engine for a project's Python files, loaded like the snippet one, the first time a
 * project has any: `refuctorProject` takes it to mess them up.
 */
export async function pythonProjectEngine(): Promise<ProjectEngine> {
  return (await import('./engine/python/snippet.ts')).loadPythonProject(located());
}

/**
 * The Go engine for a project's Go files, loaded the same way. Given the files the go command
 * builds on this machine (`LanguageOptions`), it changes only those.
 */
export async function goProjectEngine(): Promise<ProjectEngine> {
  return (await import('./engine/go/snippet.ts')).loadGoProject(located());
}

/** Signs, cheap to look for, that code is in a language: one that has them is tried first. */
const CLAIMS: Partial<Record<LanguageId, (source: string) => boolean>> = {
  python: claimsPython,
  go: claimsGo,
};

/**
 * The language that reads the source, or undefined when none does: first one whose signs the
 * source shows (CLAIMS), then, in the order of LANGUAGES, the ones that have no signs to show.
 * The order matters where one language reads another's code: JavaScript comes before TypeScript,
 * which reads nearly all of it, and Python's signs before both, as JavaScript reads some Python.
 * Go's sign is its package clause, which no other language reads.
 */
export async function detectLanguage(source: string): Promise<LanguageId | undefined> {
  const reads = async (language: LanguageId) => (await SNIPPET_ENGINES[language]()).reads(source);
  for (const language of LANGUAGE_IDS)
    if (CLAIMS[language]?.(source) && (await reads(language))) return language;
  for (const language of LANGUAGE_IDS)
    if (!CLAIMS[language] && (await reads(language))) return language;
  return undefined;
}

/** What code is, as far as can be told without running it (`identifyCode`). */
export type Identified =
  /** A language reads it. */
  | { kind: 'reads'; language: LanguageId }
  /** None reads it, but it shows the signs of one: code in that language with a syntax error. */
  | { kind: 'looks'; language: LanguageId }
  /** None reads it, and it looks like a language Refuctor does not do, or data such as JSON. */
  | { kind: 'other'; name: string }
  | { kind: 'unknown' };

/**
 * Signs of languages Refuctor does not do. They are looked for only in code that no language it
 * does reads, so a JavaScript file with a line that looks like Rust is still JavaScript.
 */
const OTHERS: readonly (readonly [name: string, sign: RegExp])[] = [
  ['PHP', /^\s*<\?php\b/],
  [
    'Rust',
    /^[ \t]*(?:pub(?:\([^)\n]*\))?[ \t]+)?(?:async[ \t]+)?fn[ \t]+\w+|^[ \t]*use[ \t]+(?:std|crate|super)::|\blet[ \t]+mut[ \t]+\w+|^[ \t]*#!?\[\w+/m,
  ],
  [
    'C/C++',
    /^[ \t]*#[ \t]*(?:include|define|ifndef|pragma)\b|\bstd::\w+|^[ \t]*using[ \t]+namespace[ \t]+\w+[ \t]*;/m,
  ],
  ['C#', /^[ \t]*using[ \t]+System(?:\.[\w.]+)?[ \t]*;|\bConsole\.Write/m],
  [
    'Java',
    /^[ \t]*package[ \t]+[\w.]+[ \t]*;|^[ \t]*import[ \t]+(?:static[ \t]+)?[\w.]+(?:\.\*)?[ \t]*;|\bSystem\.out\.print/m,
  ],
];

/** JSON that is an object or an array: data, which no engine has code to mess up in. */
function isJson(source: string): boolean {
  const text = source.trim();
  if (!/^[[{]/.test(text)) return false;
  try {
    JSON.parse(text);
    return true;
  } catch {
    return false;
  }
}

/**
 * What the code is: the language that reads it (`detectLanguage`); or, when none does, the
 * language Refuctor does not do that it looks like, or the one it does whose signs it shows
 * (CLAIMS). A foreign language's signs come first, as Java starts with a package clause too.
 */
export async function identifyCode(source: string): Promise<Identified> {
  const language = await detectLanguage(source);
  if (language) return { kind: 'reads', language };
  if (isJson(source)) return { kind: 'other', name: 'JSON' };
  const other = OTHERS.find(([, sign]) => sign.test(source));
  if (other) return { kind: 'other', name: other[0] };
  const looks = LANGUAGE_IDS.find((id) => CLAIMS[id]?.(source));
  return looks ? { kind: 'looks', language: looks } : { kind: 'unknown' };
}
