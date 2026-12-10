/**
 * What a project's tsconfig.json and jsconfig.json files say about where files are. Options that
 * map module names to folders or point at other projects would lose a file that moves, so they
 * keep every file in place; but a config that finds no file itself and only points at configs in
 * the project, as the tsconfig.json of Vite's and Angular's templates does, leaves the layout to
 * them. A list of `files` holds the files it names in place as any mention of their names does
 * (layout.ts); tsc finds the rest through their imports. `include` and `exclude` keep a file where
 * they find it: a new path must be found by the same patterns as the file it comes from.
 */
import { dirname, join, joinParts } from './paths.ts';

/** tsconfig.json, tsconfig.app.json, tsconfig-base.json, jsconfig.json and the like. */
const CONFIG = /(?:^|\/)[jt]sconfig[^/]*\.json$/i;

/** Whether a path is a config of the project's own, and not of a package it installed. */
export function isProjectConfig(path: string): boolean {
  return CONFIG.test(path) && !dirname(path).split('/').includes('node_modules');
}
/** Compiler options that map module names or folders to other folders. */
const BY_FOLDER = ['paths', 'baseUrl', 'rootDirs'] as const;
/** Folders tsc leaves out when a config does not say, besides its output folders. */
const DEFAULT_EXCLUDE = ['node_modules', 'bower_components', 'jspm_packages'];
/** Options naming output folders, which tsc leaves out when a config does not say. */
const OUTPUT_DIRS = ['outDir', 'declarationDir'] as const;
/** One folder that `**` goes through when tsc looks for files: no package or hidden folder. */
const FOUND_FOLDER = '(?!(?:node_modules|bower_components|jspm_packages)(?:/|$))[^./][^/]*';
const ABSOLUTE = /^(?:\/|[a-z]:)/i;

/**
 * JSON with comments and trailing commas, the way tsc reads its config. Undefined when it does
 * not read even so.
 */
export function readJsonc(text: string): unknown {
  let out = '';
  for (let i = 0; i < text.length; i++) {
    const skipped = skipAt(text, i);
    if (skipped) {
      out += skipped.out;
      i = skipped.end;
    } else out += text[i];
  }
  try {
    // Strings stay as they are; a comma before a closing bracket goes.
    const strict = out.replace(/"(?:[^"\\]|\\.)*"|,(\s*[}\]])/g, (all, close) => close ?? all);
    return JSON.parse(strict);
  } catch {
    return undefined;
  }
}

/**
 * A string or comment that starts at `i`: the index of its last character, and what stands for it
 * in plain JSON. A string stays as it is, with its escapes; a line comment becomes its line break,
 * a block comment a space. Undefined for anything else.
 */
function skipAt(text: string, i: number): { end: number; out: string } | undefined {
  if (text[i] === '"') {
    let end = i + 1;
    while (end < text.length && text[end] !== '"') end += text[end] === '\\' ? 2 : 1;
    return { end, out: text.slice(i, end + 1) };
  }
  if (text[i] !== '/') return undefined;
  if (text[i + 1] === '/') {
    let end = i;
    while (end < text.length && text[end] !== '\n') end++;
    return { end, out: '\n' };
  }
  if (text[i + 1] !== '*') return undefined;
  const close = text.indexOf('*/', i + 2);
  return { end: close === -1 ? text.length : close + 1, out: ' ' };
}

/** A config as an object, or undefined when it does not read as one. */
export function configObject(text: string | undefined): Record<string, unknown> | undefined {
  const value = text === undefined ? undefined : readJsonc(text);
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

/** Whether a config finds no file of its own: an empty `files`, and no `include`. */
export function findsNothing(config: Record<string, unknown>): boolean {
  return Array.isArray(config.files) && config.files.length === 0 && config.include === undefined;
}

/**
 * The project's configs a config's `references` point at: a config file, or the tsconfig.json of
 * a folder. Undefined when one of them is not a config the project holds.
 */
function referenced(
  texts: ReadonlyMap<string, string>,
  path: string,
  config: Record<string, unknown>,
): string[] | undefined {
  const held = (candidate: string) => isProjectConfig(candidate) && texts.has(candidate);
  const found: string[] = [];
  for (const reference of Array.isArray(config.references) ? config.references : []) {
    const named = (reference as { path?: unknown } | null)?.path;
    const target = typeof named === 'string' ? join(dirname(path), named) : undefined;
    const at =
      target === undefined ? undefined : [target, joinParts(target, 'tsconfig.json')].find(held);
    if (at === undefined) return undefined;
    found.push(at);
  }
  return found;
}

function strings(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string') : [];
}

/** One part of a pattern between slashes: `*` and `?` stay within it. */
function partSource(part: string, finding: boolean): string {
  const source = part
    .replace(/[.+^${}()|[\]\\]/g, '\\$&')
    .replace(/\*/g, '[^/]*')
    .replace(/\?/g, '[^/]');
  // A wildcard that finds files skips names that start with a dot.
  return finding && /^[*?]/.test(part) ? `(?!\\.)${source}` : source;
}

/**
 * An `include` or `exclude` pattern written in `dir`, as tsc reads it, over project paths. To
 * find files, a pattern whose last part has no wildcard or dot names a folder and finds what is
 * in it, and `**` goes through no package or hidden folder; one ending in `**` finds nothing. To
 * leave files out, a pattern leaves out everything under what it matches. Undefined for a
 * pattern that reaches nothing in the project.
 */
function patternOf(dir: string, pattern: string, finding: boolean): RegExp | undefined {
  const path = join(dir, pattern);
  if (path === undefined) return undefined;
  const parts = path ? path.split('/') : [];
  const last = parts.at(-1) ?? '';
  if (finding && last === '**') return undefined;
  if (finding && !/[.*?]/.test(last)) parts.push('**', '*');
  // Every part is matched with the slash before it, against the path with a slash in front.
  const folder = finding ? FOUND_FOLDER : '[^/]+';
  const source = parts
    .map((part) => (part === '**' ? `(?:/${folder})*` : `/${partSource(part, finding)}`))
    .join('');
  return new RegExp(`^${source}${finding ? '$' : '(?:/|$)'}`, 'i');
}

/** The patterns one config finds files with and leaves them out with. */
interface Scope {
  readonly include: readonly RegExp[];
  readonly exclude: readonly RegExp[];
  /** It builds into an output folder, laid out from the folder all its sources share. */
  readonly rootless: boolean;
}

/**
 * Whether a config finds files in a way no move keeps: by mapped folders, through other projects
 * (unless it is a `shell`, which only points at them), or by patterns for places outside the
 * project.
 */
function findsElsewhere(
  config: Record<string, unknown>,
  options: Record<string, unknown>,
  shell: boolean,
) {
  const { references, include, exclude } = config;
  return (
    BY_FOLDER.some((option) => options[option] !== undefined) ||
    (!shell && Array.isArray(references) && references.length > 0) ||
    [...strings(include), ...strings(exclude)].some((pattern) => ABSOLUTE.test(pattern))
  );
}

/**
 * The scope of the config at `path`, as tsc reads it: everything in its folder when it says
 * neither files nor include, and its output and package folders left out when it says no
 * exclude. Undefined when no move can keep what it finds, or when it cannot be read, as it may
 * say anything.
 */
function scopeOf(path: string, fields: Record<string, unknown>, shell: boolean): Scope | undefined {
  const options = (fields.compilerOptions ?? {}) as Record<string, unknown>;
  if (findsElsewhere(fields, options, shell)) return undefined;
  const dir = dirname(path);
  const include =
    fields.include !== undefined
      ? strings(fields.include)
      : fields.files === undefined
        ? ['**/*']
        : [];
  const exclude =
    fields.exclude !== undefined
      ? strings(fields.exclude)
      : [...DEFAULT_EXCLUDE, ...OUTPUT_DIRS.flatMap((option) => strings([options[option]]))];
  const patterns = (list: string[], finding: boolean) =>
    list.flatMap((pattern) => patternOf(dir, pattern, finding) ?? []);
  const rootless =
    OUTPUT_DIRS.some((option) => options[option] !== undefined) &&
    options.rootDir === undefined &&
    options.composite !== true;
  return { include: patterns(include, true), exclude: patterns(exclude, false), rootless };
}

/** Which of the config's patterns find the path, or `x` when it leaves the path out. */
function reachOf(scope: Scope, path: string): string {
  const slashed = `/${path}`;
  if (scope.exclude.some((pattern) => pattern.test(slashed))) return 'x';
  return scope.include.flatMap((pattern, i) => (pattern.test(slashed) ? [i] : [])).join(',');
}

export interface ConfigReach {
  /**
   * Whether a config finds files in a way no move keeps: `paths`, `baseUrl`, `rootDirs`, project
   * references or absolute patterns; or one that cannot be read, as it may say any of these. A
   * config nothing points at, which finds no file itself (`files: []` and no `include`) and points
   * only at configs the project holds, is a shell: its references keep nothing in place, and the
   * configs it points at are read as any other. One of those that points at configs in turn
   * keeps every file in place as before.
   */
  readonly frozen: boolean;
  /**
   * Whether every config finds a file at `path` through the same `include` patterns as one at
   * `near`, or leaves both out. A file stays in the folder it is included from, and out of what
   * is excluded. A config that extends another is read on its own as well as the other, which
   * keeps what it inherits.
   */
  same(path: string, near: string): boolean;
  /**
   * Whether a config builds into an output folder and leaves out `rootDir`: tsc then lays the
   * output out from the deepest folder all its sources share, so a move that makes that folder
   * deeper moves every output file, and breaks the paths package.json gives for them.
   */
  readonly rootless: boolean;
}

export function configReach(texts: ReadonlyMap<string, string>): ConfigReach {
  const configs = new Map<string, Record<string, unknown> | undefined>();
  for (const [path, text] of texts)
    if (isProjectConfig(path)) configs.set(path, configObject(text));
  const pointedAt = new Set<string>();
  for (const [path, config] of configs)
    for (const target of (config && referenced(texts, path, config)) ?? []) pointedAt.add(target);
  const scopes: Scope[] = [];
  let frozen = false;
  for (const [path, config] of configs) {
    // It finds no file itself, and only points at configs the project holds.
    const shell =
      config !== undefined &&
      !pointedAt.has(path) &&
      findsNothing(config) &&
      referenced(texts, path, config) !== undefined;
    const scope = config && scopeOf(path, config, shell);
    // A shell finds no file, but what it leaves out and builds into, the configs that extend it
    // inherit.
    if (scope) scopes.push(scope);
    else frozen = true;
  }
  return {
    frozen,
    same: (path, near) => scopes.every((scope) => reachOf(scope, path) === reachOf(scope, near)),
    rootless: scopes.some((scope) => scope.rootless),
  };
}
