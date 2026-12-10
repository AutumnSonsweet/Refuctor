/** Which files the outside world reaches directly, and so must keep their place and exports. */
import type { FileRole } from '../types.ts';
import { dirname, isDeclarationFile, join, resolveIn } from './paths.ts';

const TEST_FILE = /(?:^|\/)(?:__tests__|tests?|spec)\/|\.(?:test|spec)\.[cm]?[jt]sx?$/i;
/** Folders build tools write to, which a package.json names in place of the sources. */
const BUILT = /^(?:dist|lib|build|out|esm|cjs|es|umd|types|typings)$/i;
/** What tsc compiles to the file a package.json names, in the order to look for it. */
const SOURCE_EXTENSIONS = ['.ts', '.tsx', '.mts', '.cts'];
const SCRIPT_SRC = /<script\b[^>]*?\bsrc\s*=\s*["']([^"']+)["']/gi;

/** Every string in a package.json `exports` or `bin` value, however deeply nested. */
function strings(value: unknown, out: string[] = []): string[] {
  if (typeof value === 'string') out.push(value);
  else if (value && typeof value === 'object')
    for (const v of Object.values(value)) strings(v, out);
  return out;
}

/** Turns an `exports` pattern such as `./features/*.js` into a test for project paths. */
function pattern(dir: string, target: string): RegExp | undefined {
  const base = join(dir, target.replace(/\*.*$/, ''));
  if (base === undefined) return undefined;
  const escaped = (s: string) => s.replace(/[.+?^${}()|[\]\\]/g, '\\$&');
  const tail = target.slice(target.indexOf('*') + 1);
  return new RegExp(`^${escaped(base)}.+${escaped(tail)}$`);
}

/**
 * Where the TypeScript that a build turns into `target` may be, for a package that names what
 * the build writes, as in `./dist/esm/index.js` for src/index.ts: without the build folders in
 * front, under src/ or straight in the package, and without the extension.
 */
function sourcesOf(target: string): string[] {
  const parts = target.replace(/^\.\//, '').split('/');
  let built = 0;
  while (built < parts.length - 1 && BUILT.test(parts[built] as string)) built++;
  const rest = parts
    .slice(built)
    .join('/')
    .replace(/\.d(?:\.[^./]+)?\.[cm]?ts$|\.[cm]?jsx?$/i, '');
  const stems = built ? [`src/${rest}`, rest] : [rest];
  return stems.flatMap((stem) => SOURCE_EXTENSIONS.map((ext) => stem + ext));
}

/** The code a declaration file describes: a.js or a.ts for a.d.ts, a.mjs or a.mts for a.d.mts. */
function describedBy(path: string): string[] {
  const match = path.match(/\.d\.([cm]?)ts$/i);
  if (!match) return [];
  const stem = path.slice(0, -match[0].length);
  const kind = match[1] ?? '';
  return [
    `${stem}.${kind}js`,
    `${stem}.${kind}ts`,
    ...(kind ? [] : [`${stem}.jsx`, `${stem}.tsx`]),
  ];
}

/** What a package.json names as its entries: main, module, browser, types, bin and exports. */
function manifestTargets(text: string): string[] {
  let manifest: Record<string, unknown>;
  try {
    manifest = JSON.parse(text) as Record<string, unknown>;
  } catch {
    return [];
  }
  const fields = ['main', 'module', 'browser', 'types', 'typings'].flatMap((field) => {
    const value = manifest[field];
    return typeof value === 'string' ? [value] : [];
  });
  return [...fields, ...strings(manifest.bin), ...strings(manifest.exports)];
}

/**
 * The file a target names, or the first of the `sources` a build would make it from. A path
 * starting with / means the project root, as in a Vite index.html.
 */
function resolveTarget(
  paths: ReadonlySet<string>,
  dir: string,
  target: string,
  sources: readonly string[],
): string | undefined {
  if (target.startsWith('/')) return resolveIn(paths, '', target.slice(1));
  return (
    resolveIn(paths, dir, target) ??
    sources.map((source) => join(dir, source)).find((path) => path && paths.has(path))
  );
}

/** The files the first of the patterns that matches any matches, such as `./features/*.js`. */
function firstMatching(
  paths: ReadonlySet<string>,
  dir: string,
  patterns: readonly string[],
): string[] {
  for (const target of patterns) {
    const test = pattern(dir, target);
    const found = test
      ? [...paths].filter((path) => test.test(path) && !isDeclarationFile(path))
      : [];
    if (found.length > 0) return found;
  }
  return [];
}

/**
 * The entries a target in a folder names. `built`: a package.json names it, so it may be what a
 * build writes from TypeScript.
 */
function targetEntries(
  paths: ReadonlySet<string>,
  dir: string,
  target: string,
  built: boolean,
): string[] {
  if (/^[a-z]+:|^\/\//i.test(target)) return [];
  const sources = built ? sourcesOf(target) : [];
  if (target.includes('*')) return firstMatching(paths, dir, [target, ...sources]);
  const found = resolveTarget(paths, dir, target, sources);
  // Types the package hands out describe code; that code is the entry.
  return found && !isDeclarationFile(found) ? [found] : [];
}

/**
 * Entry files declared by the project: what package.json files name in `main`, `module`,
 * `browser`, `types`, `bin` and `exports`, or the TypeScript a build makes those from; the local
 * scripts HTML files load; and code that a declaration file next to it describes.
 */
export function findEntries(files: ReadonlyMap<string, string>): string[] {
  const paths = new Set(files.keys());
  const entries = new Set<string>();
  for (const [path, text] of files)
    for (const entry of entriesNamedIn(path, text, paths)) entries.add(entry);
  return [...entries].sort();
}

/** The entries one file of the project names: a package.json, a page, or a declaration file. */
function entriesNamedIn(path: string, text: string, paths: ReadonlySet<string>): string[] {
  const dir = dirname(path);
  if (path === 'package.json' || path.endsWith('/package.json'))
    return manifestTargets(text).flatMap((target) => targetEntries(paths, dir, target, true));
  if (/\.html?$/i.test(path))
    return [...text.matchAll(SCRIPT_SRC)].flatMap((match) =>
      targetEntries(paths, dir, match[1] as string, false),
    );
  if (isDeclarationFile(path)) return describedBy(path).filter((described) => paths.has(described));
  return [];
}

export function roleOf(path: string, entries: ReadonlySet<string>): FileRole {
  if (entries.has(path)) return 'entry';
  return TEST_FILE.test(path) ? 'test' : 'internal';
}
