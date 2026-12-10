/** Reads the command line into options, or says what is wrong with it. */
import { parseArgs } from 'node:util';
import { LEVELS, type Level, type Locale } from '../engine/types.ts';
import { LANGUAGE_IDS, type LanguageId } from '../languages.ts';

export interface CliOptions {
  /** A project folder, or a single file. */
  target: string;
  /** Where the copy goes; next to the folder or file when left out. */
  out: string | undefined;
  /** For a single file: the language to read it in, instead of the one its name says. */
  language: LanguageId | undefined;
  level: Level;
  seed: number;
  locale: Locale;
  /** The project's test command, or `auto` for its Python tests (see `python-project.ts`). */
  test: string | undefined;
  timeoutMs: number;
  /** The Python to run with, instead of the one found. */
  python: string | undefined;
  /** The go command to check Go with, instead of the one on the PATH. */
  go: string | undefined;
  /** Entry files besides those package.json and HTML files name. */
  entries: string[];
  /** Call the entry modules' exports, or a single file's functions, to compare the versions. */
  calls: boolean;
  /** Options given that only a project folder takes, as they were spelt: --test and the like. */
  folderOnly: string[];
}

export type Problem =
  | { code: 'target' | 'extra' }
  | { code: 'level' | 'seed' | 'locale' | 'timeout' | 'language'; value: string }
  /** An option there is none of, one given without its value, or one that takes none given one. */
  | { code: 'unknown' | 'missing' | 'unwanted'; option: string }
  /** Node's own words for anything else it cannot read. */
  | { code: 'parse'; message: string };

export type Parsed =
  | { kind: 'run'; options: CliOptions }
  | { kind: 'help' | 'version'; locale: Locale }
  | { kind: 'error'; problem: Problem; locale: Locale };

const DEFAULT_TIMEOUT_S = 600;
/** The longest delay a Node timer takes, about 24.8 days. */
const MAX_TIMEOUT_MS = 2 ** 31 - 1;

const OPTIONS = {
  out: { type: 'string', short: 'o' },
  level: { type: 'string', short: 'l' },
  seed: { type: 'string', short: 's' },
  locale: { type: 'string' },
  language: { type: 'string' },
  test: { type: 'string', short: 't' },
  timeout: { type: 'string' },
  python: { type: 'string' },
  go: { type: 'string' },
  entry: { type: 'string', multiple: true },
  calls: { type: 'boolean' },
  help: { type: 'boolean', short: 'h' },
  version: { type: 'boolean', short: 'v' },
} as const;

type Option = keyof typeof OPTIONS;

function systemLocale(): Locale {
  return Intl.DateTimeFormat().resolvedOptions().locale.startsWith('zh') ? 'zh' : 'en';
}

/** The locale --locale asks for, if it names one, or the system's. */
const localeOf = (asked: unknown): Locale =>
  asked === 'zh' || asked === 'en' ? asked : systemLocale();

export function parseOptions(args: readonly string[]): Parsed {
  let parsed: ReturnType<typeof read>;
  try {
    parsed = read(args);
  } catch (error) {
    return misread(args, (error as Error).message);
  }
  const { values, positionals } = parsed;
  const locale = localeOf(values.locale);
  const fail = (problem: Problem): Parsed => ({ kind: 'error', problem, locale });

  if (values.help) return { kind: 'help', locale };
  if (values.version) return { kind: 'version', locale };
  if (values.locale !== undefined && values.locale !== locale)
    return fail({ code: 'locale', value: values.locale });
  const [target, ...extra] = positionals;
  if (!target) return fail({ code: 'target' });
  if (extra.length > 0) return fail({ code: 'extra' });
  const level = values.level ?? 'intern';
  if (!LEVELS.includes(level as Level)) return fail({ code: 'level', value: level });
  const seed = Number(values.seed ?? '1');
  if (!/^\d+$/.test(values.seed ?? '1') || !Number.isSafeInteger(seed))
    return fail({ code: 'seed', value: values.seed ?? '' });
  const timeout = Number(values.timeout ?? DEFAULT_TIMEOUT_S);
  if (!Number.isFinite(timeout) || timeout <= 0)
    return fail({ code: 'timeout', value: values.timeout ?? '' });
  const language = values.language;
  if (language !== undefined && !LANGUAGE_IDS.includes(language as LanguageId))
    return fail({ code: 'language', value: language });
  const folderOnly = [
    values.test !== undefined ? '--test' : '',
    values.timeout !== undefined ? '--timeout' : '',
    values.entry !== undefined ? '--entry' : '',
  ].filter(Boolean);

  return {
    kind: 'run',
    options: {
      target,
      out: values.out,
      language: language as LanguageId | undefined,
      level: level as Level,
      seed,
      locale,
      test: values.test,
      timeoutMs: Math.min(Math.ceil(timeout * 1000), MAX_TIMEOUT_MS),
      python: values.python,
      go: values.go,
      entries: values.entry ?? [],
      calls: values.calls ?? true,
      folderOnly,
    },
  };
}

function read(args: readonly string[]) {
  return parseArgs({
    args: [...args],
    allowPositionals: true,
    allowNegative: true,
    options: OPTIONS,
  });
}

/**
 * What is wrong with a command line Node refused, said in the locale it asks for: read again
 * without refusing anything, each option as it was given.
 */
function misread(args: readonly string[], message: string): Parsed {
  const { values, tokens } = parseArgs({
    args: [...args],
    allowPositionals: true,
    allowNegative: true,
    options: OPTIONS,
    strict: false,
    tokens: true,
  });
  const fail = (problem: Problem): Parsed => ({
    kind: 'error',
    problem,
    locale: localeOf(values.locale),
  });
  for (const token of tokens) {
    if (token.kind !== 'option') continue;
    const option = token.rawName;
    // Node names --no-calls `calls`, but --no-calls=1 `no-calls`.
    const type = OPTIONS[token.name.replace(/^no-/, '') as Option]?.type;
    if (type === undefined || (option.startsWith('--no-') && type !== 'boolean'))
      return fail({ code: 'unknown', option });
    const { value } = token;
    if (type === 'boolean' && value !== undefined) return fail({ code: 'unwanted', option });
    // As to Node, a value that looks like an option is one, the option before left without.
    if (type === 'string' && (value === undefined || (!token.inlineValue && value.startsWith('-'))))
      return fail({ code: 'missing', option });
  }
  return fail({ code: 'parse', message });
}
