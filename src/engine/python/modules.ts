/**
 * The modules of a Python project and what imports what, read statically. Every import statement
 * counts, in a function, under `try` or `if TYPE_CHECKING:` too. An import is looked for where
 * Python could look for it: in the project's import roots, in its own folder, and in the folder
 * a script or a test next to the importer would be run from. One that finds no file of the
 * project finds a module from elsewhere, the standard library's or an installed package's, and
 * leads nowhere here.
 */
import { languageOf } from '../../languages.ts';
import { cycles } from '../cycles.ts';
import type { ProjectFile } from '../types.ts';
import { importRoots } from './layout.ts';
import { parsePython } from './parse.ts';
import { fileNameOf, folderOf, inFolder } from './paths.ts';
import { buildScopes, moduleLevelNames, type Scopes } from './scopes.ts';
import { fieldOf, namedChildren, type PyNode, statementsOf, textOf, walk } from './tree.ts';

const IDENTIFIER = /^[\p{ID_Start}_][\p{ID_Continue}]*$/u;

const isPythonFile = (path: string) => languageOf(path) === 'python';

interface PyModuleFile {
  path: string;
  /**
   * Its name as the first import root it is in imports it (the deepest, `src` before the
   * project's own folder); undefined when no import can name it.
   */
  name?: string;
  /** An `__init__.py`, which is its folder's package. */
  init: boolean;
  /** The code as the engine reads it, when it parses. */
  parsed?: { source: string; root: PyNode };
}

/** A `from X import a, b` statement and where it leads. */
interface FromImport {
  node: PyNode;
  /** The file of X: a module or a package's `__init__.py`; undefined when X is from elsewhere. */
  target?: string;
  /** The names taken from X, as X has them, without their `as`. `*` takes all. */
  names: string[];
  /** The folder X is looked for in, and X's parts from there, when it is the project's. */
  base?: { folder: string; parts: readonly string[] };
  /** Whether it is right in the module's body, not in a function, a `try` or an `if`. */
  top: boolean;
}

export interface ModuleGraph {
  roots: readonly string[];
  files: ReadonlyMap<string, PyModuleFile>;
  /** The module or package a dotted name finds from the importer, if it is a file of the project. */
  resolve(importer: string, dotted: string): string | undefined;
  /** The same, and the folder it is found in: an import root, the project's, or a script's. */
  locate(importer: string, dotted: string): { file: string; folder: string } | undefined;
  /** Every `from ... import` of a module, where its X leads. */
  fromImports(path: string): readonly FromImport[];
  /** The project files a module imports, as far as reading it tells. */
  importsOf(path: string): ReadonlySet<string>;
  /** Whether a module imports itself, by way of others or not. */
  inCycle(path: string): boolean;
  /**
   * The names a module binds by importing a module of the project: `from pkg import sub` where
   * sub is a module of pkg's and pkg itself binds nothing by that name.
   */
  boundModules(path: string): ReadonlySet<string>;
  /** The module file a name of `boundModules` holds. */
  boundModule(path: string, name: string): string | undefined;
  /** A module's scopes, worked out when first asked; undefined when it does not read. */
  scopes(path: string): Scopes | undefined;
}

function scopesOf(module: PyModuleFile | undefined): Scopes | undefined {
  if (!module?.parsed) return undefined;
  const built = buildScopes(module.parsed.source, module.parsed.root);
  return built.ok ? built.scopes : undefined;
}

/** The name the file has in a folder Python imports from, if every part of it is a name. */
function moduleName(path: string, folder: string): string | undefined {
  const inside = folder
    ? path.startsWith(`${folder}/`)
      ? path.slice(folder.length + 1)
      : ''
    : path;
  if (!inside) return undefined;
  const parts = inside.split('/');
  const file = (parts.pop() as string).replace(/\.pyw?$/i, '');
  if (file !== '__init__') parts.push(file);
  return parts.length > 0 && parts.every((part) => IDENTIFIER.test(part))
    ? parts.join('.')
    : undefined;
}

/** The dotted paths an `import` statement names, each as its parts. */
function importedPaths(source: string, node: PyNode): string[][] {
  return node.children
    .filter((child) => child.field === 'name')
    .flatMap((name) => {
      const dotted = name.type === 'aliased_import' ? fieldOf(name, 'name') : name;
      return dotted ? [textOf(source, dotted).replace(/\s/g, '').split('.')] : [];
    });
}

/** The name a from-import takes from the module, `x` of `from m import x as y`. */
function takenName(source: string, name: PyNode): string {
  return textOf(source, name.type === 'aliased_import' ? (fieldOf(name, 'name') ?? name) : name);
}

/** The folders a path is in, the nearest first. */
function foldersAbove(path: string): string[] {
  const folders: string[] = [];
  for (let folder = folderOf(path); folder; folder = folderOf(folder)) folders.push(folder);
  return folders;
}

/** Where X of a from-import leads: its file, if it has one, the folder it is in and its parts. */
interface Target {
  readonly file: string | undefined;
  readonly folder: string;
  readonly parts: readonly string[];
}

function fromImport(
  source: string,
  node: PyNode,
  taken: readonly PyNode[],
  target: Target | undefined,
  top: boolean,
): FromImport {
  const star = namedChildren(node).some((c) => c.type === 'wildcard_import');
  return {
    node,
    ...(target?.file ? { target: target.file } : {}),
    ...(target ? { base: { folder: target.folder, parts: target.parts } } : {}),
    names: star ? ['*'] : taken.map((name) => takenName(source, name)),
    top,
  };
}

export function moduleGraph(files: readonly ProjectFile[]): ModuleGraph {
  const roots = importRoots(files);
  const paths = new Set(files.map((f) => f.path));
  /** Folders that hold Python, which a namespace package may be. */
  const pythonFolders = new Set(
    files.flatMap(({ path }) => (isPythonFile(path) ? foldersAbove(path) : [])),
  );
  /** Folders a top-level import may look in, the deepest first. */
  const searched = [...new Set([...roots, ''])].sort((a, b) => b.length - a.length);
  const modules = new Map<string, PyModuleFile>();
  for (const { path, code } of files) {
    if (!isPythonFile(path)) continue;
    const parsed = parsePython(code);
    const folder = searched.find((f) => moduleName(path, f) !== undefined);
    modules.set(path, {
      path,
      ...(folder === undefined ? {} : { name: moduleName(path, folder) }),
      init: fileNameOf(path) === '__init__.py',
      ...(parsed.ok ? { parsed: { source: parsed.source, root: parsed.root } } : {}),
    });
  }

  /** The module file of a dotted path in a folder, a module before a package as Python finds. */
  const fileIn = (folder: string, parts: readonly string[]) => {
    if (parts.length === 0) return [inFolder(folder, '__init__.py')].find((p) => modules.has(p));
    const base = inFolder(folder, parts.join('/'));
    return [`${base}/__init__.py`, `${base}.py`, `${base}.pyw`].find((p) => modules.has(p));
  };

  /**
   * The folder a script or a test that imports this way would be run from: the nearest one up
   * that is no package, as `python script.py` and pytest put on the path.
   */
  const baseOf = (path: string) => {
    let folder = folderOf(path);
    while (folder && paths.has(`${folder}/__init__.py`)) folder = folderOf(folder);
    return folder;
  };

  const locate = (importer: string, dotted: string) => {
    const parts = dotted.split('.');
    for (const folder of [...searched, baseOf(importer)]) {
      const file = fileIn(folder, parts);
      if (file) return { file, folder };
    }
    return undefined;
  };
  const resolve = (importer: string, dotted: string) => locate(importer, dotted)?.file;

  /** The folder `from .. import` starts in, or undefined above the project. */
  const relativeFolder = (importer: string, dots: number) => {
    let folder = folderOf(importer);
    for (let i = 1; i < dots; i++) {
      if (!folder) return undefined;
      folder = folderOf(folder);
    }
    return folder;
  };

  /** Where X of a from-import leads, and the folder and parts it is under, when it is ours. */
  const fromTarget = (importer: string, source: string, module: PyNode) => {
    if (module.type === 'relative_import') {
      const prefix = namedChildren(module).find((c) => c.type === 'import_prefix');
      const dotted = namedChildren(module).find((c) => c.type === 'dotted_name');
      const dots = prefix ? textOf(source, prefix).replace(/\s/g, '').length : 1;
      const folder = relativeFolder(importer, dots);
      if (folder === undefined) return undefined;
      const parts = dotted ? textOf(source, dotted).replace(/\s/g, '').split('.') : [];
      return { file: fileIn(folder, parts), folder, parts };
    }
    const parts = textOf(source, module).replace(/\s/g, '').split('.');
    const folders = [...searched, baseOf(importer)];
    for (const folder of folders) {
      const file = fileIn(folder, parts);
      if (file) return { file, folder, parts };
    }
    // A folder without an __init__.py is a namespace package, with no code of its own.
    const folder = folders.find((f) => pythonFolders.has(inFolder(f, parts.join('/'))));
    return folder === undefined ? undefined : { file: undefined, folder, parts };
  };

  const scopes = new Map<string, Scopes | undefined>();
  const scopesFor = (path: string) => {
    if (!scopes.has(path)) scopes.set(path, scopesOf(modules.get(path)));
    return scopes.get(path);
  };

  /**
   * The submodules of X a from-import of X takes, which it runs, each with the name it binds to
   * the module, where X binds nothing by the name itself, and has no `__getattr__`. X's names
   * aside are its own submodules; it may bind anything when they cannot be told.
   */
  const submodulesTaken = (source: string, taken: readonly PyNode[], target: Target) => {
    const own = ownNamesOf(target.file);
    return taken.flatMap((name): [string | undefined, string][] => {
      const original = takenName(source, name);
      const sub = fileIn(target.folder, [...target.parts, original]);
      if (!sub) return [];
      const local = name.type === 'aliased_import' ? fieldOf(name, 'alias') : name;
      const bound = own && !own.has(original) && local;
      return [[bound ? textOf(source, bound) : undefined, sub]];
    });
  };

  /**
   * The names X binds itself, its own submodules aside: none for a folder with no code of its
   * own, and undefined when they cannot be told, or a `__getattr__` may give any.
   */
  const ownNamesOf = (file: string | undefined): ReadonlySet<string> | undefined => {
    const there = file ? modules.get(file)?.parsed : undefined;
    if (!there || !file) return new Set();
    const theirScopes = scopesFor(file);
    if (!theirScopes || there.source.includes('__getattr__')) return undefined;
    return moduleLevelNames(there.source, theirScopes, false);
  };

  /** The modules `import a.b.c` runs: a, a.b and a.b.c. */
  const ranByImport = (path: string, source: string, node: PyNode) =>
    importedPaths(source, node).flatMap((parts) =>
      parts.flatMap((_, i) => resolve(path, parts.slice(0, i + 1).join('.')) ?? []),
    );

  const fromImports = new Map<string, FromImport[]>();
  const edges = new Map<string, Set<string>>();
  const bound = new Map<string, Map<string, string>>();
  /**
   * Reads a module's imports: the modules each runs, its from-imports, and the names they bind to
   * submodules (`boundModule`).
   */
  const readImports = (path: string, source: string, root: PyNode) => {
    const out = edges.get(path) as Set<string>;
    const top = new Set(statementsOf(root));
    walk(root, (node) => {
      if (node.type === 'import_statement')
        for (const found of ranByImport(path, source, node)) out.add(found);
      else if (node.type === 'import_from_statement')
        readFromImport(path, source, node, top.has(node));
    });
  };
  /** `top`: whether the import is right in the module's body. */
  const readFromImport = (path: string, source: string, node: PyNode, top: boolean) => {
    const moduleNode = fieldOf(node, 'module_name');
    if (!moduleNode) return;
    const taken = node.children.filter((c) => c.field === 'name');
    const target = fromTarget(path, source, moduleNode);
    fromImports.get(path)?.push(fromImport(source, node, taken, target, top));
    if (!target) return;
    const out = edges.get(path) as Set<string>;
    if (target.file) out.add(target.file);
    for (const [local, sub] of submodulesTaken(source, taken, target)) {
      out.add(sub);
      if (local !== undefined) bound.get(path)?.set(local, sub);
    }
  };
  for (const { path, parsed } of modules.values()) {
    edges.set(path, new Set());
    fromImports.set(path, []);
    bound.set(path, new Map());
    if (parsed) readImports(path, parsed.source, parsed.root);
  }

  const cyclic = new Set(cycles(edges.keys(), (node) => [...(edges.get(node) ?? [])]).flat());

  return {
    roots,
    files: modules,
    resolve,
    locate,
    fromImports: (path) => fromImports.get(path) ?? [],
    importsOf: (path) => edges.get(path) ?? new Set(),
    inCycle: (path) => cyclic.has(path),
    boundModules: (path) => new Set(bound.get(path)?.keys()),
    boundModule: (path, name) => bound.get(path)?.get(name),
    scopes: scopesFor,
  };
}
