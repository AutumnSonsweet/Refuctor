/**
 * What a Python project's layout lets the engine do: which modules others reach from outside it
 * (entries, which keep their place and get no copies), which are tests, and whether any file may
 * appear at all. Read from the files alone, as the page and the command line both have them.
 *
 * Entries: modules a packaging config names (`pkg.cli:main`), `__main__.py`, scripts (a
 * `if __name__ == "__main__":` block or a shebang), each import root's top-level packages, the
 * ones `--entry` gives, and any module some text of the project names by its dotted name or its
 * path, as a Procfile, a CI config, a template or a string in the code may.
 *
 * No file appears anywhere when the project finds modules some way the engine cannot follow:
 * imports it computes, a `sys.path` it changes, plugins it looks up, a framework that loads
 * modules by their folder, compiled extensions, or Python the engine cannot read. Nor does any
 * when a Go program embeds Python of the project (`//go:embed`), to run as it is: a module moved
 * or copied, or importing from a new place, would no longer be what the program embeds.
 */
import { isAvoided } from '../places.ts';
import { isTestPath } from './layout.ts';
import type { ModuleGraph } from './modules.ts';
import { searchPathChange } from './search-path.ts';
import { fieldOf, literalText, namedChildren, type PyNode, textOf, walk } from './tree.ts';

/** Files tools run by their names: setup.py, conftest.py, a Django site's, Sphinx's conf.py. */
const RUN_BY_NAME =
  /(?:^|\/)(?:setup|conftest|manage|wsgi|asgi|noxfile|tasks|fabfile)\.py$|(?:^|\/)docs?\/(?:[^/]+\/)*conf\.py$/;

export const runByName = (path: string) => RUN_BY_NAME.test(path);

/** Why a module is an entry. Those of the first three kinds are what an entry call imports. */
type EntryKind = 'config' | 'package' | 'given' | 'main' | 'script' | 'named';

/** Calls that load modules by a name or a path the code works out while it runs. */
const LOADERS = new Set([
  'import_module',
  '__import__',
  'find_spec',
  'spec_from_file_location',
  'SourceFileLoader',
  'load_source',
  'run_path',
  'run_module',
]);
/** Calls that list modules to load, or the plugins installed packages offer. */
const FINDERS = new Set(['iter_modules', 'walk_packages', 'entry_points', 'iter_entry_points']);
/** Frameworks that load modules by the folder they are in: models, migrations, spiders, DAGs. */
const AUTO_LOADING = new Set(['django', 'celery', 'scrapy', 'alembic', 'airflow']);
/** Files that only frameworks of that kind have. */
const AUTO_LOADING_FILES = /(?:^|\/)(?:manage\.py|alembic\.ini|scrapy\.cfg)$/;
const EXTENSIONS = /\.(?:so|pyd|pyx|pxd)$/i;
const SHEBANG = /^#!/;

export interface PyLayout {
  entries: ReadonlyMap<string, EntryKind>;
  tests: ReadonlySet<string>;
  /** Why no file may appear anywhere, when none may. */
  frozen?: string;
}

/** Whether a module's top level has an `if __name__ == "__main__":` block. */
function hasMainBlock(source: string, root: PyNode): boolean {
  return namedChildren(root).some((statement) => {
    const test = statement.type === 'if_statement' ? fieldOf(statement, 'condition') : undefined;
    return (
      test !== undefined &&
      /^__name__\s*==\s*["']__main__["']$|^["']__main__["']\s*==\s*__name__$/.test(
        textOf(source, test),
      )
    );
  });
}

/**
 * Why the way the code loads modules is beyond following, if it is. `known`: the folders imports
 * look in already, which the code may put on `sys.path` again.
 */
function loadsUnseen(
  source: string,
  root: PyNode,
  path: string,
  known: ReadonlySet<string>,
): string | undefined {
  let reason: string | undefined;
  walk(root, (node) => {
    if (reason) return;
    if (node.type === 'call') {
      const callee = fieldOf(node, 'function');
      const name = callee?.type === 'attribute' ? fieldOf(callee, 'attribute') : callee;
      const called = name?.type === 'identifier' ? textOf(source, name) : '';
      const [first] = namedChildren(fieldOf(node, 'arguments') ?? node);
      if (FINDERS.has(called)) reason = `calls ${called}`;
      else if (LOADERS.has(called) && (!first || literalText(source, first) === undefined))
        reason = `loads a module by a computed name (${called})`;
    } else if (node.type === 'import_statement' || node.type === 'import_from_statement') {
      const module =
        node.type === 'import_statement'
          ? node.children.find((child) => child.field === 'name')
          : fieldOf(node, 'module_name');
      const dotted = module?.type === 'aliased_import' ? fieldOf(module, 'name') : module;
      const top = dotted?.type === 'dotted_name' ? namedChildren(dotted)[0] : undefined;
      const name = top ? textOf(source, top) : '';
      if (AUTO_LOADING.has(name)) reason = `uses ${name}`;
    }
  });
  if (reason) return reason;
  return searchPathChange(source, root, path, known);
}

/**
 * Whether a module's dotted name or its path shows in a text as a whole word: the path from the
 * project's folder or from its import root, with `.py` or without.
 */
function namedIn(texts: string, name: string, path: string): boolean {
  const literal = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const paths = [path.replace(/(?:\/__init__)?\.pyw?$/i, ''), name.replace(/\./g, '/')];
  const words = [literal(name), ...paths.map((p) => `${literal(p)}(?:\\.pyw?)?`)];
  return new RegExp(`(?<![\\w.])(?:${words.join('|')})(?![\\w])`).test(texts);
}

/** The modules a packaging config names, `name = "pkg.cli:main"`, wherever it says them. */
function configEntries(
  files: readonly { path: string; code: string }[],
  graph: ModuleGraph,
  add: (path: string, kind: EntryKind) => void,
): void {
  const byName = new Map<string, string>();
  for (const module of graph.files.values()) if (module.name) byName.set(module.name, module.path);
  for (const { path, code } of files) {
    if (!/(?:^|\/)(?:pyproject\.toml|setup\.cfg|setup\.py)$/.test(path)) continue;
    for (const [, module] of code.matchAll(/(?<![\w.])([A-Za-z_][\w.]*)\s*:\s*[A-Za-z_][\w.]*/g)) {
      const found = byName.get(module as string);
      if (found) add(found, 'config');
    }
  }
}

/**
 * Reads every file for the texts but the modules' own imports that could name a module:
 * non-Python files whole, and the strings and comments of Python. Adds the modules that run as
 * programs on their own, and finds why no file may appear, when `frozen` is no reason yet.
 */
function readModules(
  files: readonly { path: string; code: string }[],
  graph: ModuleGraph,
  add: (path: string, kind: EntryKind) => void,
  frozen: string | undefined,
): { texts: string[]; frozen: string | undefined } {
  const texts: string[] = [];
  const known = new Set([...graph.roots, '']);
  for (const { path, code } of files) {
    const module = graph.files.get(path);
    if (!module) {
      texts.push(code);
      if (AUTO_LOADING_FILES.test(path)) frozen ??= `has ${path}`;
      continue;
    }
    if (!module.parsed) {
      frozen ??= `cannot read ${path}`;
      continue;
    }
    const { source, root } = module.parsed;
    if (path.endsWith('/__main__.py') || path === '__main__.py') add(path, 'main');
    else if (SHEBANG.test(source) || hasMainBlock(source, root)) add(path, 'script');
    frozen ??= loadsUnseen(source, root, path, known);
    walk(root, (node) => {
      if (node.type === 'comment') texts.push(textOf(source, node));
      const text = literalText(source, node);
      if (text !== undefined) texts.push(text);
    });
  }
  return { texts, frozen };
}

/**
 * `given`: the paths `--entry` names; `others`: the project's other files' paths, of which a
 * compiled extension may be one; `unreadable`: whether it has Python the engine cannot read;
 * `embedded`: what Go embeds (`SharedPlaces.embedded`).
 */
export function pythonLayout(
  files: readonly { path: string; code: string }[],
  graph: ModuleGraph,
  given: readonly string[] = [],
  others: readonly string[] = [],
  unreadable = false,
  embedded: ReadonlySet<string> = new Set(),
): PyLayout {
  const entries = new Map<string, EntryKind>();
  const add = (path: string, kind: EntryKind) => {
    if (graph.files.has(path) && !entries.has(path)) entries.set(path, kind);
  };
  configEntries(files, graph, add);
  for (const root of graph.roots)
    for (const module of graph.files.values())
      if (module.init && module.name && !module.name.includes('.')) {
        const prefix = root ? `${root}/` : '';
        if (module.path === `${prefix}${module.name}/__init__.py`) add(module.path, 'package');
      }
  for (const path of given) add(path, 'given');

  const read = readModules(files, graph, add, unreadable ? 'has Python it cannot read' : undefined);
  const all = read.texts.join('\n');
  let { frozen } = read;
  if (/sphinx\.ext\.autodoc/.test(all)) frozen ??= 'documents modules with autodoc';
  const extension = [...files.map((f) => f.path), ...others].find((p) => EXTENSIONS.test(p));
  if (extension) frozen ??= `has a compiled extension, ${extension}`;
  const embeddedModule = [...graph.files.keys()].find((path) => isAvoided(embedded, path));
  if (embeddedModule) frozen ??= `has ${embeddedModule}, which a Go program embeds`;

  for (const module of graph.files.values())
    if (module.name && namedIn(all, module.name, module.path)) add(module.path, 'named');

  const tests = new Set([...graph.files.keys()].filter((path) => isTestPath(path)));
  return { entries, tests, ...(frozen ? { frozen } : {}) };
}
