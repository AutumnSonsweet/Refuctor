/**
 * Which files may move or get copies, and where a new file may go: the rules every transform
 * that changes a project's layout keeps.
 *
 * A file stays where it is when anything could find it other than through an import the engine
 * sees and can rewrite: an entry; a test or config file that tools look for by name; a file in a
 * folder a framework routes or serves; a file that knows its own path; one whose name appears in
 * a string, a comment, a bare specifier, a specifier with a query or another file; and where a
 * tsconfig.json builds into an output folder without a rootDir, the last TypeScript file directly
 * in the folder all of them share, which the output is laid out from. A new file
 * must not be found by anything either: no path a specifier might reach, no name a test runner
 * picks up, nothing a string mentions, no folder that differs from one in use only in case, and
 * no place where a tsconfig.json `include` or `exclude` finds it otherwise than the file it
 * comes from. Nothing moves and nothing is added when any file loads modules by computed paths
 * or globs, when one that might load modules could not be read, when the project uses a
 * framework that loads every file in certain folders, when a tsconfig.json maps module names
 * to folders or refers to other projects, or when a Go program embeds any of the code files
 * (`//go:embed`), to serve or run as they are. TypeScript that declares names beyond its
 * own module gets no copy, as tsc would find them declared twice, nor does TypeScript that
 * declares a type tsc tells from a copy of it.
 */
import * as t from '@babel/types';
import { isAvoided } from '../places.ts';
import type { ProjectContext, ProjectUnit } from '../transforms/types.ts';
import { candidates, dirname, resolvesAsTypeScript } from './paths.ts';
import { hasQuery, isRelative, type ModuleRefs, moduleRefs, resolveFrom } from './specifiers.ts';
import { configReach } from './tsconfig.ts';

/**
 * Test folders, and names such as a.test.js, test-a.js or a_spec.js that test runners pick up.
 * Wider than what counts as a test file for the transforms (roleOf): fixtures and mocks are
 * found by path too.
 */
const TEST_LIKE =
  /(?:^|\/)(?:__tests__|__mocks__|tests?|specs?|fixtures?|e2e|cypress)\/|(?:^|[/._-])(?:test|spec)(?=[._-])/i;
/** Folders frameworks route or serve by file name, build output, and hidden tool folders. */
const SPECIAL =
  /(?:^|\/)(?:pages|app|routes|api|public|static|functions|middleware|bin|dist|build|out|vendor|node_modules|\.[^/]+)\//i;
/** Files tools load by name. */
const CONFIG =
  /(?:^|\/)(?:[^/]+\.config|\.[^/]+rc|gulpfile|gruntfile|jakefile|webpack\.[^/]+|rollup\.[^/]+)\.[cm]?[jt]sx?$/i;
/** Text that cannot load a module, so a name mentioned there does not hold a file in place. */
const PROSE =
  /\.(?:md|markdown|txt|rst|log|map|lock|svg)$|(?:^|\/)(?:license|licence|changelog|history|authors|contributors|notice)[^/]*$|(?:^|\/)(?:package-lock\.json|npm-shrinkwrap\.json|pnpm-lock\.yaml)$/i;
const MANIFEST = /(?:^|\/)package\.json$/;
/** Scripts, pages and components: files that can load modules. */
const LOADER = /\.(?:[cm]?[jt]sx?|html?|xhtml|vue|svelte|astro|mdx)$/i;
/** Relative paths written in comments, as JSDoc types and triple-slash references hold them. */
const PATH_IN_COMMENT = /\.{1,2}\/[^\s'"`(){}<>,;]+/g;
/** Frameworks that load every file in folders such as plugins/, composables/ or utils/. */
const AUTO_LOADING =
  /^(?:nuxt3?|@nuxt\/.+|nitropack|vitepress|vuepress|@vuepress\/.+|gatsby|@docusaurus\/core|expo-router|@sveltejs\/kit|astro|umi|@umijs\/.+|@ice\/app)$/;
const DEPENDENCY_FIELDS = [
  'dependencies',
  'devDependencies',
  'peerDependencies',
  'optionalDependencies',
] as const;
/** import.meta fields that do not depend on where the file is. */
const PLACELESS_META = new Set(['env', 'hot']);
/** Fields of `module` that do not depend on where the file is. */
const PLACELESS_MODULE = new Set(['exports', 'require']);

export const stemOf = (path: string) =>
  path.slice(path.lastIndexOf('/') + 1).replace(/\.[^.]*$/, '');
export const extensionOf = (path: string) => path.match(/\.[^./]*$/)?.[0] ?? '';
export const mayLoadModules = (path: string) => LOADER.test(path);

/** The path with a number after its name: math.js, math2.js, math3.js. */
export function numbered(path: string, count: number): string[] {
  const ext = extensionOf(path);
  const base = path.slice(0, path.length - ext.length);
  return [path, ...Array.from({ length: count - 1 }, (_, i) => `${base}${i + 2}${ext}`)];
}

/** The deepest folder that holds every path, '' for the project's own. */
function commonFolder(paths: readonly string[]): string {
  const [first, ...rest] = paths.map((path) => dirname(path).split('/'));
  if (!first) return '';
  let depth = first.length;
  for (const parts of rest) {
    let same = 0;
    while (same < depth && parts[same] === first[same]) same++;
    depth = same;
  }
  return first.slice(0, depth).join('/');
}

/** Whether tools would treat the path specially: a test, a config, a routed or hidden folder. */
function isSpecial(path: string): boolean {
  return TEST_LIKE.test(path) || SPECIAL.test(path) || CONFIG.test(path);
}

/**
 * Reads where the file is: __dirname, __filename, import.meta other than env and hot, or
 * module and require.main, whose filename, path and id say it.
 */
function knowsOwnPath(file: t.File): boolean {
  const placeless = new Set<t.Node>();
  let knows = false;
  t.traverseFast(file.program, (node) => {
    if (knows) return;
    if (t.isMemberExpression(node)) {
      knows = readsMain(node, placeless);
    } else if ((t.isObjectProperty(node) || t.isObjectMethod(node)) && !node.computed) {
      placeless.add(node.key);
    } else if (t.isMetaProperty(node)) {
      knows = node.meta.name === 'import' && !placeless.has(node);
    } else if (t.isIdentifier(node) && !placeless.has(node)) {
      knows = node.name === '__dirname' || node.name === '__filename' || node.name === 'module';
    }
  });
  return knows;
}

/**
 * Whether a member expression is `require.main`, which says where the file is. The parts of one
 * that say nothing of it go into `placeless`: the property, and the object of `import.meta.env`
 * or `module.exports`.
 */
function readsMain(node: t.MemberExpression, placeless: Set<t.Node>): boolean {
  const { object, property } = node;
  if (node.computed || !t.isIdentifier(property)) return false;
  // Not a use of `module` itself, whatever the object.
  placeless.add(property);
  if (t.isMetaProperty(object) && PLACELESS_META.has(property.name)) placeless.add(object);
  else if (t.isIdentifier(object, { name: 'module' }) && PLACELESS_MODULE.has(property.name))
    placeless.add(object);
  else return t.isIdentifier(object, { name: 'require' }) && property.name === 'main';
  return false;
}

/**
 * TypeScript that declares names outside its own module, which tsc would find declared twice in
 * a copy: a script, whose names are global, or a module with `declare global` or
 * `declare module` blocks.
 */
function declaresBeyondItself(unit: ProjectUnit): boolean {
  if (unit.syntax === 'js') return false;
  return (
    unit.mode === 'script' ||
    unit.file.program.body.some(
      (node) =>
        t.isTSModuleDeclaration(node) && (node.kind === 'global' || t.isStringLiteral(node.id)),
    )
  );
}

/**
 * TypeScript that declares a type tsc tells apart by where it is declared, not by its shape: an
 * enum, a class with private or protected members, or a unique symbol. A copy declares a second
 * such type, which the types it imports from other modules, naming the first, do not accept.
 */
function declaresNominalTypes(unit: ProjectUnit): boolean {
  if (unit.syntax === 'js') return false;
  let found = false;
  t.traverseFast(unit.file.program, (node) => {
    if (found) return;
    const { accessibility } = node as { accessibility?: string };
    found =
      t.isTSEnumDeclaration(node) ||
      t.isPrivateName(node) ||
      accessibility === 'private' ||
      accessibility === 'protected' ||
      (t.isTSTypeOperator(node) && node.operator === 'unique');
  });
  return found;
}

/** Whether a package.json lists a framework that loads files by folder. */
function usesAutoLoading(texts: ReadonlyMap<string, string>): boolean {
  for (const [path, text] of texts) {
    if (!MANIFEST.test(path)) continue;
    let manifest: Partial<Record<(typeof DEPENDENCY_FIELDS)[number], unknown>>;
    try {
      manifest = JSON.parse(text);
    } catch {
      continue;
    }
    for (const field of DEPENDENCY_FIELDS) {
      const deps = manifest?.[field];
      if (deps && typeof deps === 'object' && Object.keys(deps).some((n) => AUTO_LOADING.test(n)))
        return true;
    }
  }
  return false;
}

/**
 * Whether an existing path stands where a new one (`lower`, in lower case) would: the same path,
 * in any case, a file where it needs a folder or the other way round; or a folder on its way
 * (`folders`, exact and in lower case) spelt in another case.
 */
function clashes(
  existing: string,
  lower: string,
  folders: readonly (readonly [exact: string, lower: string])[],
): boolean {
  const other = existing.toLowerCase();
  if (other === lower || other.startsWith(`${lower}/`) || lower.startsWith(`${other}/`))
    return true;
  return folders.some(([exact, folder]) => other.startsWith(folder) && !existing.startsWith(exact));
}

export interface Layout {
  /** The literals that load project files the engine can see, by the file that holds them. */
  readonly refs: ReadonlyMap<ProjectUnit, ModuleRefs>;
  /** Whether the file may move. */
  movable(unit: ProjectUnit): boolean;
  /** Whether a forgotten copy of the file may be added. */
  copyable(unit: ProjectUnit): boolean;
  /**
   * The first of the paths a new file may take, in the same package as the file at `near` and
   * found by the same tsconfig.json patterns.
   * Transforms draw one path and list fixed variants after it, so a clash never costs another
   * draw and a file's random stream does not depend on which paths other files took.
   */
  firstFree(paths: readonly string[], near: string): string | undefined;
}

/** The package a path is in: the folder of the nearest package.json, '' for the project's. */
function packageFinder(paths: Iterable<string>): {
  packages: ReadonlySet<string>;
  packageOf: (path: string) => string;
} {
  const packages = new Set(['']);
  for (const path of [...paths]) if (MANIFEST.test(path)) packages.add(dirname(path));
  const packageOf = (path: string) => {
    for (let dir = dirname(path); ; dir = dirname(dir)) {
      if (packages.has(dir)) return dir;
      if (dir === '') return '';
    }
  };
  return { packages, packageOf };
}

/** What the project's relative imports say about where its files may go. */
interface Imports {
  /** The literals the engine can rewrite when the file they load moves. */
  rewritable: Set<t.StringLiteral>;
  /** The files those load. */
  imported: Set<string>;
  /** Files with a relative specifier that loads no file of the project. */
  unresolved: Set<ProjectUnit>;
  /** In lower case, every path a relative specifier might reach, resolved or not. */
  claimed: Set<string>;
}

/**
 * Imports the engine can rewrite, what they load, and every path a relative specifier might
 * reach, resolved or not: a new file there would change what it loads. require.resolve() hands
 * the code the file's path and a query its source or address, so those literals stay mentions,
 * which hold the file in place.
 */
function importsOf(
  refs: ReadonlyMap<ProjectUnit, ModuleRefs>,
  paths: ReadonlySet<string>,
): Imports {
  const found: Imports = {
    rewritable: new Set(),
    imported: new Set(),
    unresolved: new Set(),
    claimed: new Set(),
  };
  for (const [unit, { refs: list }] of refs)
    for (const { literal, kind } of list)
      if (isRelative(literal.value)) noteImport(found, unit, literal, kind !== 'resolve', paths);
  return found;
}

/** Notes what a relative specifier of the unit claims and loads; `loads`: not require.resolve(). */
function noteImport(
  found: Imports,
  unit: ProjectUnit,
  literal: t.StringLiteral,
  loads: boolean,
  paths: ReadonlySet<string>,
): void {
  const specifier = literal.value;
  const base = specifier.startsWith('/') ? '' : dirname(unit.path);
  const typed = resolvesAsTypeScript(unit.path);
  for (const path of candidates(base, specifier.replace(/^\//, ''), typed))
    found.claimed.add(path.toLowerCase());
  const target = resolveFrom(paths, unit.path, specifier);
  if (target === undefined) found.unresolved.add(unit);
  else if (loads && !hasQuery(specifier)) {
    found.rewritable.add(literal);
    found.imported.add(target);
  }
}

/**
 * Whether a file's stem is mentioned anywhere other than in an import the engine rewrites: in a
 * string or template, a path in a comment, or a text file other than prose.
 */
function mentionTest(
  ctx: ProjectContext,
  rewritable: ReadonlySet<t.StringLiteral>,
): (stem: string) => boolean {
  const mentions: string[] = [];
  for (const [path, text] of ctx.texts) if (!PROSE.test(path)) mentions.push(text);
  for (const unit of ctx.units) {
    t.traverseFast(unit.file.program, (node) => {
      if (t.isStringLiteral(node) && !rewritable.has(node)) mentions.push(node.value);
      else if (t.isTemplateElement(node)) mentions.push(node.value.cooked ?? node.value.raw);
    });
    for (const comment of unit.file.comments ?? [])
      mentions.push(...(comment.value.match(PATH_IN_COMMENT) ?? []));
  }
  const mentioned = mentions.join('\n');
  const seen = new Map<string, boolean>();
  return (stem: string) => {
    let found = seen.get(stem);
    if (found === undefined) {
      const escaped = stem.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      found = new RegExp(`(?<![\\w$-])${escaped}(?![\\w$-])`, 'i').test(mentioned);
      seen.set(stem, found);
    }
    return found;
  };
}

/** Scripts, TypeScript and declaration files included. */
const SCRIPT = /\.[cm]?[jt]sx?$/i;

/**
 * Whether a Go program may embed any of the project's scripts, which the engine is then given as
 * text and leaves as they are (`refuctorProject`): one moved or copied, or loading a file from a
 * new place, would no longer be what the program serves or runs, and nothing here checks it.
 */
function goEmbedsCode(ctx: ProjectContext): boolean {
  if (ctx.embedded.size === 0) return false;
  const inputs = ctx.units.flatMap((unit) => (unit.input === undefined ? [] : [unit.input]));
  return [...inputs, ...ctx.texts.keys()].some(
    (path) => SCRIPT.test(path) && isAvoided(ctx.embedded, path),
  );
}

export function layoutOf(ctx: ProjectContext): Layout {
  const refs = new Map(ctx.units.map((unit) => [unit, moduleRefs(unit.file)]));
  const reach = configReach(ctx.texts);
  const frozen =
    ctx.unseenLoads ||
    [...refs.values()].some((r) => r.computed) ||
    usesAutoLoading(ctx.texts) ||
    reach.frozen ||
    goEmbedsCode(ctx);
  const { packages, packageOf } = packageFinder(ctx.paths);
  const { rewritable, imported, unresolved, claimed } = importsOf(refs, ctx.paths);
  const isMentioned = mentionTest(ctx, rewritable);

  /** Another file next to it with the same stem, such as types or styles that go with it. */
  const hasCompanion = (path: string) => {
    const prefix = `${dirname(path) ? `${dirname(path)}/` : ''}${stemOf(path)}.`.toLowerCase();
    return [...ctx.paths].some(
      (p) => p !== path && p.toLowerCase().startsWith(prefix) && !TEST_LIKE.test(p),
    );
  };

  /**
   * In use: the path itself, a file where it needs a folder or a folder where it needs a file,
   * in any case; or a folder on its way spelt in another case, which a case-insensitive file
   * system would merge with it.
   */
  const inUse = (path: string) => {
    const lower = path.toLowerCase();
    const folders: [exact: string, lower: string][] = [];
    for (let dir = dirname(path); dir !== ''; dir = dirname(dir))
      folders.push([`${dir}/`, `${dir.toLowerCase()}/`]);
    for (const p of ctx.paths) if (clashes(p, lower, folders)) return true;
    return false;
  };

  /**
   * Whether the file is the last TypeScript file directly in the deepest folder all of them
   * share, where a tsconfig.json lays its output out from that folder: moved deeper, it could
   * make that folder deeper, and every output path with it. Tests do not count, as builds often
   * leave them out.
   */
  const holdsOutputRoot = (unit: ProjectUnit) => {
    if (!reach.rootless) return false;
    const sources = ctx.units.filter((u) => u.syntax !== 'js' && u.role !== 'test');
    const root = commonFolder(sources.map((u) => u.path));
    return (
      dirname(unit.path) === root && !sources.some((u) => u !== unit && dirname(u.path) === root)
    );
  };

  const free = (path: string, near: string) =>
    !isSpecial(path) &&
    packageOf(path) === packageOf(near) &&
    reach.same(path, near) &&
    !claimed.has(path.toLowerCase()) &&
    !isAvoided(ctx.avoid, path) &&
    !inUse(path) &&
    !isMentioned(stemOf(path));

  return {
    refs,
    movable(unit) {
      const { path } = unit;
      return (
        !frozen &&
        unit.input === path &&
        unit.role === 'internal' &&
        !unit.dynamic &&
        !isSpecial(path) &&
        !packages.has(dirname(path)) &&
        imported.has(path) &&
        !unresolved.has(unit) &&
        !knowsOwnPath(unit.file) &&
        !hasCompanion(path) &&
        !isMentioned(stemOf(path)) &&
        !holdsOutputRoot(unit)
      );
    },
    copyable(unit) {
      return (
        !frozen &&
        unit.role !== 'test' &&
        !isSpecial(unit.path) &&
        !declaresBeyondItself(unit) &&
        !declaresNominalTypes(unit)
      );
    },
    firstFree(paths, near) {
      return frozen ? undefined : paths.find((path) => free(path, near));
    },
  };
}
