/**
 * Path helpers for project files. Paths are relative to the project root, use forward slashes and
 * never start with `./`.
 */
import { languageOf, projectLanguageOf } from '../../languages.ts';
import type { Syntax } from '../types.ts';

/** a.d.ts, a.d.mts, a.d.cts, and a.d.css.ts for a.css: types for code that lies elsewhere. */
export function isDeclarationFile(path: string): boolean {
  return /\.d(?:\.[^./]+)?\.[cm]?ts$/i.test(path);
}

/** How a file of a language the engine reads is parsed, from its extension. */
export function syntaxOf(path: string): Syntax | undefined {
  switch (projectLanguageOf(path)) {
    case 'javascript':
      return 'js';
    case 'typescript':
      return /\.tsx$/i.test(path) ? 'tsx' : 'ts';
    default:
      return undefined;
  }
}

/** Joins path parts with slashes, leaving out empty ones. Unlike join, it resolves nothing. */
export function joinParts(...parts: string[]): string {
  return parts.filter(Boolean).join('/');
}

export function dirname(path: string): string {
  const slash = path.lastIndexOf('/');
  return slash === -1 ? '' : path.slice(0, slash);
}

/**
 * Joins a relative path onto a folder and resolves `.` and `..`. Returns undefined when the result
 * would leave the project.
 */
export function join(dir: string, relative: string): string | undefined {
  const parts = dir ? dir.split('/') : [];
  for (const part of relative.split('/')) {
    if (part === '' || part === '.') continue;
    if (part === '..') {
      if (parts.length === 0) return undefined;
      parts.pop();
    } else parts.push(part);
  }
  return parts.join('/');
}

/** Extensions JavaScript may leave out, in the order Node and bundlers add them. */
const JS_EXTENSIONS = ['.js', '.mjs', '.cjs', '.jsx'];
/** TypeScript a bundler also finds for JavaScript that leaves the extension out. */
const BUNDLED_TS = ['.ts', '.tsx', '.mts', '.cts'];
/** Extensions TypeScript may leave out, in the order tsc adds them, then JavaScript's. */
const TS_EXTENSIONS = ['.ts', '.tsx', '.d.ts', '.js', '.jsx'];
/** What tsc reads for a JavaScript file a specifier names: `./a.js` may well be a.ts. */
const TS_FOR_JS: Record<string, readonly string[]> = {
  '.js': ['.ts', '.tsx', '.d.ts'],
  '.jsx': ['.tsx', '.d.ts'],
  '.mjs': ['.mts', '.d.mts'],
  '.cjs': ['.cts', '.d.cts'],
};

/** Whether imports in the file resolve as TypeScript resolves them. */
export const resolvesAsTypeScript = (path: string) => languageOf(path) === 'typescript';

/**
 * Where a specifier written in `dir` could point, in the order Node and bundlers try them, or
 * tsc for a TypeScript file: there `./a.js` names a.ts, or a.js when there is no a.ts.
 */
export function candidates(dir: string, specifier: string, typed = false): string[] {
  const base = join(dir, specifier.replace(/[?#].*$/, ''));
  if (base === undefined) return [];
  const index = (extensions: readonly string[]) =>
    extensions.map((ext) => (base ? `${base}/index${ext}` : `index${ext}`));
  if (!typed) {
    const extensions = [...JS_EXTENSIONS, ...BUNDLED_TS];
    return base
      ? [base, ...extensions.map((ext) => base + ext), ...index(extensions)]
      : index(extensions);
  }
  const written = base.match(/\.[cm]?jsx?$/i)?.[0];
  const instead = written ? TS_FOR_JS[written.toLowerCase()] : undefined;
  if (written && instead) {
    const stem = base.slice(0, -written.length);
    return [...instead.map((ext) => stem + ext), base];
  }
  if (/\.(?:[cm]?ts|tsx)$/i.test(base)) return [base];
  const own = base ? TS_EXTENSIONS.map((ext) => base + ext) : [];
  return [...own, ...(base ? [base] : []), ...index(TS_EXTENSIONS)];
}

/** The first candidate that is a file of the project. */
export function resolveIn(
  files: ReadonlySet<string>,
  dir: string,
  specifier: string,
  typed = false,
): string | undefined {
  return candidates(dir, specifier, typed).find((path) => files.has(path));
}
