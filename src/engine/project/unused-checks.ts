/**
 * Whether tsc refuses names nobody reads in a project: what `noUnusedLocals` and
 * `noUnusedParameters` come to in its tsconfig.json and jsconfig.json files, through every config
 * they extend. Transforms leave no such name behind in the files tsc would check so, as tsc must
 * find no more errors in the output than in the input.
 *
 * Every config counts for every file of the project: tsc checks the files a config's imports
 * reach as well as the ones it finds, so which config checks which file is not known for sure.
 * A config the engine cannot read, or one that extends a config it was not given (a package's,
 * as `@tsconfig/strictest`), may set either option, and so counts as setting both.
 */
import { dirname, join } from './paths.ts';
import { configObject, findsNothing, isProjectConfig } from './tsconfig.ts';

/** The options under which tsc refuses names nobody reads. */
export type UnusedOption = 'noUnusedLocals' | 'noUnusedParameters';

const OPTIONS = ['noUnusedLocals', 'noUnusedParameters', 'checkJs'] as const;
type Option = (typeof OPTIONS)[number];

/** What a config sets an option to; `maybe` when it may set it, in a config it cannot read. */
type Setting = boolean | 'maybe';
type Settings = Partial<Record<Option, Setting>>;

const UNKNOWN: Settings = {
  noUnusedLocals: 'maybe',
  noUnusedParameters: 'maybe',
  checkJs: 'maybe',
};

export interface UnusedChecks {
  /** The options that may refuse names nobody reads in TypeScript files. */
  readonly typescript: ReadonlySet<UnusedOption>;
  /** The same in JavaScript files, which tsc checks only when `checkJs` is on as well. */
  readonly javascript: ReadonlySet<UnusedOption>;
}

/**
 * The config an `extends` names, as tsc finds it: a relative path as it is or with `.json` added,
 * anything else in a node_modules folder on the way up. Undefined when it is not in the project.
 */
function extended(
  texts: ReadonlyMap<string, string>,
  from: string,
  name: string,
): string | undefined {
  const given = (path: string | undefined, ...endings: string[]) =>
    path === undefined
      ? undefined
      : ['', ...endings].map((ending) => path + ending).find((found) => texts.has(found));
  if (/^\.\.?\//.test(name)) return given(join(dirname(from), name), '.json');
  for (let dir = dirname(from); ; dir = dirname(dir)) {
    const found = given(join(dir, `node_modules/${name}`), '.json', '/tsconfig.json');
    if (found || dir === '') return found;
  }
}

/** What the configs a config extends come to, each over the ones before it. */
function inheritedSettings(
  texts: ReadonlyMap<string, string>,
  path: string,
  bases: readonly unknown[],
  seen: ReadonlySet<string>,
): Settings {
  let settings: Settings = {};
  for (const base of bases) {
    const found = typeof base === 'string' ? extended(texts, path, base) : undefined;
    const inherited = found ? settingsOf(texts, found, new Set([...seen, path])) : UNKNOWN;
    settings = { ...settings, ...inherited };
  }
  return settings;
}

/** The options a config comes to, with what it extends under its own. */
function settingsOf(
  texts: ReadonlyMap<string, string>,
  path: string,
  seen: ReadonlySet<string> = new Set(),
): Settings {
  const config = seen.has(path) ? undefined : configObject(texts.get(path));
  if (!config) return UNKNOWN;
  const bases = typeof config.extends === 'string' ? [config.extends] : config.extends;
  if (bases !== undefined && !Array.isArray(bases)) return UNKNOWN;
  const settings = inheritedSettings(texts, path, bases ?? [], seen);
  const options = config.compilerOptions;
  if (options !== undefined && (typeof options !== 'object' || options === null)) return UNKNOWN;
  for (const option of OPTIONS) {
    const value = (options as Record<string, unknown> | undefined)?.[option];
    if (value !== undefined) settings[option] = typeof value === 'boolean' ? value : 'maybe';
  }
  return settings;
}

export function unusedChecks(texts: ReadonlyMap<string, string>): UnusedChecks {
  const typescript = new Set<UnusedOption>();
  const javascript = new Set<UnusedOption>();
  const on = (setting: Setting | undefined) => setting === true || setting === 'maybe';
  for (const [path, text] of texts) {
    const config = configObject(text);
    if (!isProjectConfig(path) || (config && findsNothing(config))) continue;
    const settings = settingsOf(texts, path);
    for (const option of ['noUnusedLocals', 'noUnusedParameters'] as const) {
      if (!on(settings[option])) continue;
      typescript.add(option);
      if (on(settings.checkJs)) javascript.add(option);
    }
  }
  return { typescript, javascript };
}
