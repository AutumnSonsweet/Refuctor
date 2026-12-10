/**
 * The string literals that load other modules, and new specifiers written in the style of old
 * ones, for transforms that move files or route imports through new ones.
 */
import * as t from '@babel/types';
import { dirname, resolveIn, resolvesAsTypeScript } from './paths.ts';

/** A string literal in the code that names a module to load. */
interface ModuleRef {
  literal: t.StringLiteral;
  /**
   * `static`: an import or an export from; `call`: import() or require(); `resolve`:
   * require.resolve() or import.meta.resolve(), which hand the code the file's path.
   */
  kind: 'static' | 'call' | 'resolve';
}

export interface ModuleRefs {
  refs: ModuleRef[];
  /**
   * The file also loads modules by paths it computes, or by globs (import.meta.glob,
   * require.context): which files those are cannot be known.
   */
  computed: boolean;
}

const isRequire = (node: t.Node) => t.isIdentifier(node, { name: 'require' });
const isImportMeta = (node: t.Node) =>
  t.isMetaProperty(node) && node.meta.name === 'import' && node.property.name === 'meta';

/** The kind of a call that takes one specifier, if it is one. */
function callKind(callee: t.Node): ModuleRef['kind'] | undefined {
  if (isRequire(callee)) return 'call';
  if (!t.isMemberExpression(callee) || !t.isIdentifier(callee.property)) return undefined;
  const { object, property } = callee;
  const resolves = property.name === 'resolve' && (isRequire(object) || isImportMeta(object));
  return resolves ? 'resolve' : undefined;
}

/** require.context() and import.meta.glob() load whatever matches. */
function loadsByPattern(callee: t.Node): boolean {
  if (!t.isMemberExpression(callee) || !t.isIdentifier(callee.property)) return false;
  const { object, property } = callee;
  return (
    (isRequire(object) && property.name === 'context') ||
    (isImportMeta(object) && /^glob/.test(property.name))
  );
}

/** The literal a declaration names a module by, if it is one that does. */
function staticSource(node: t.Node): t.StringLiteral | undefined {
  if (
    (t.isImportDeclaration(node) ||
      t.isExportAllDeclaration(node) ||
      t.isExportNamedDeclaration(node)) &&
    node.source
  )
    return node.source;
  // type T = import('./a').A
  if (t.isTSImportType(node)) return node.source;
  // import a = require('./a')
  if (t.isTSExternalModuleReference(node)) return node.expression;
  // declare module './a' { ... } adds to what ./a declares.
  return t.isTSModuleDeclaration(node) && t.isStringLiteral(node.id) ? node.id : undefined;
}

export function moduleRefs(file: t.File): ModuleRefs {
  const refs: ModuleRef[] = [];
  let computed = false;
  const add = (argument: t.Node | undefined, kind: ModuleRef['kind']) => {
    if (t.isStringLiteral(argument)) refs.push({ literal: argument, kind });
    else computed = true;
  };
  t.traverseFast(file.program, (node) => {
    const source = staticSource(node);
    if (source) {
      refs.push({ literal: source, kind: 'static' });
    } else if (t.isImportExpression(node)) {
      add(node.source, 'call');
    } else if (t.isCallExpression(node)) {
      const kind = callKind(node.callee);
      if (kind) add(node.arguments[0], kind);
      else if (loadsByPattern(node.callee)) computed = true;
    }
  });
  return { refs, computed };
}

const SUFFIX = /[?#].*$/;
/** A code file's extension, a declaration file's whole: .d.ts, not .ts. */
const EXTENSION = /\.d\.[cm]?ts$|\.[cm]?[jt]sx?$/i;

/** A query or hash, as in ./a.js?raw or ?url: bundlers then hand over the file's source or address. */
export const hasQuery = (specifier: string) => SUFFIX.test(specifier);

/** A relative path from one folder to a file, starting with ./ or ../ the way specifiers do. */
export function relativePath(fromDir: string, to: string): string {
  const from = fromDir ? fromDir.split('/') : [];
  const target = to.split('/');
  let shared = 0;
  while (shared < from.length && shared < target.length - 1 && from[shared] === target[shared])
    shared++;
  const up = from.length - shared;
  const rest = target.slice(shared).join('/');
  return up === 0 ? `./${rest}` : `${'../'.repeat(up)}${rest}`;
}

/**
 * The specifier a file in `fromDir` uses for `target`, in the style of `like`, the specifier it
 * replaces: root-relative or relative, with its query, and with the extension it wrote, if any.
 * That may not be the target's own: TypeScript writes `./a.js` for a.ts.
 */
export function specifierFor(fromDir: string, target: string, like: string): string {
  const suffix = like.match(SUFFIX)?.[0] ?? '';
  const bare = like.replace(SUFFIX, '');
  // Extensionless specifiers rely on a bundler, require() or tsc to add it back.
  const path = target.replace(EXTENSION, '') + (bare.match(EXTENSION)?.[0] ?? '');
  const written = bare.startsWith('/') ? `/${path}` : relativePath(fromDir, path);
  return written + suffix;
}

/** Points the literal at another specifier, so the printer writes the new value. */
export function retarget(literal: t.StringLiteral, specifier: string): void {
  literal.value = specifier;
  literal.extra = undefined;
}

/**
 * The project file a specifier written in `from` loads, when it is relative or root-relative
 * and the file exists. Bare specifiers name packages.
 */
export function resolveFrom(
  paths: ReadonlySet<string>,
  from: string,
  specifier: string,
): string | undefined {
  const typed = resolvesAsTypeScript(from);
  if (specifier.startsWith('/')) return resolveIn(paths, '', specifier.slice(1), typed);
  if (!isRelative(specifier)) return undefined;
  return resolveIn(paths, dirname(from), specifier, typed);
}

/** ./a, ../a, . and .. are relative to the file; /a to the project root. */
export function isRelative(specifier: string): boolean {
  return /^\.\.?(?:\/|$)/.test(specifier) || specifier.startsWith('/');
}
