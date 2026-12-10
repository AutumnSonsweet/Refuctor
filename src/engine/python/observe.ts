/**
 * What the rest of a program can see of one module, worked out once for a project or for a single
 * file: the words other files hold, which may name its names; the names an import may find one of
 * the program's own modules by, where the standard library has a module of that name too; whether
 * some module reads the docstrings or annotations of what it is handed (`readers.ts`); the names
 * it binds to modules of the project; the words of the modules that import it, which may call
 * into it; whether some module lists its names (`listing.ts`); and whether some file installs an
 * audit hook.
 *
 * `analysis.ts` adds what the module itself shows, each time a transform leaves it changed, and
 * the transforms ask the two of them, never the code, what the program could notice.
 */
import { languageOf } from '../../languages.ts';
import type { ProjectFile } from '../types.ts';
import type { PyLayout } from './entries.ts';
import { wordsForOthers } from './hazards.ts';
import { listingOf, type ModuleOf, mayBeOwn } from './listing.ts';
import type { ModuleGraph } from './modules.ts';
import { folderOf } from './paths.ts';
import { type Reads, readsOf } from './readers.ts';
import type { Binding, Variable } from './scopes.ts';
import { classAround, fieldOf, type PyNode, textOf, walk } from './tree.ts';

export interface ModuleFacts {
  /** Words the program's other files hold, which may name the module's names. */
  readonly elsewhere?: ReadonlySet<string>;
  /**
   * Names `import name` may find one of the program's own modules or folders by, instead of the
   * standard library's module of that name.
   */
  readonly ownModules: ReadonlySet<string>;
  /** Whether some module reads docstrings, or hands what it defines to a library that does. */
  readonly docsRead: boolean;
  /** Whether some module reads annotations, or hands what it defines to a library that does. */
  readonly hintsRead: boolean;
  /** The names the module binds to modules of the project by from-imports (`boundModules`). */
  readonly modules?: ReadonlySet<string>;
  /**
   * The words of the modules that import it, and of Python the engine cannot read: names they
   * may call its functions by, as `a.f()` or `from a import f`, and so call into it (`calls.ts`).
   */
  readonly callers?: ReadonlySet<string>;
  /**
   * Whether another module of the program defines a function or method by a name: a call `x.m()`
   * may run one of those, which may call back into this module (`calls.ts`).
   */
  readonly definedElsewhere?: { has(name: string): boolean };
  /**
   * Whether some file of the program installs an audit hook, which would see the names of renamed
   * functions put back (`keep-names.ts`): then they keep their names.
   */
  readonly auditHooked: boolean;
  /**
   * Whether code elsewhere may list the module's names, and so would see every name the
   * transforms add or give: then it gets no new name, and keeps every one it has.
   */
  readonly listed: boolean;
}

/** A pasted snippet's: nothing else of the program is known. */
export const ALONE: ModuleFacts = {
  ownModules: new Set(),
  docsRead: false,
  hintsRead: false,
  auditHooked: false,
  listed: false,
};

/**
 * A file's alone, from the names of the files and folders beside it (`LanguageOptions`):
 * each may be a module an import finds, by the name before its first dot, `json` for
 * `json.py` or `json.cpython-313-darwin.so`, and a folder a package.
 */
export function observeFile(siblings: readonly string[] = []): ModuleFacts {
  return { ...ALONE, ownModules: new Set(siblings.map((name) => name.split('.')[0] as string)) };
}

/** The statements that bind names to modules or to what modules hold. */
const IMPORTS = new Set(['import_statement', 'import_from_statement']);

/**
 * Whether a variable may hold one of the program's own modules, or something of one, whose code
 * may call back into the module: an import binds it from a relative module, or from one whose
 * first name may find a module or folder of the program (`ownModules`), or a from-import binds it
 * to a module of the project (`modules`).
 */
export function holdsOwnModule(source: string, facts: ModuleFacts, variable: Variable): boolean {
  if (variable.scope.kind === 'module' && facts.modules?.has(variable.name)) return true;
  return variable.bindings.some(({ kind, node }) => {
    if (kind !== 'import') return false;
    let statement = node.parent;
    while (statement && !IMPORTS.has(statement.type)) statement = statement.parent;
    const from =
      statement?.type === 'import_from_statement' ? fieldOf(statement, 'module_name') : undefined;
    const parent = node.parent;
    const dotted = from ?? (parent?.type === 'aliased_import' ? fieldOf(parent, 'name') : parent);
    const path = dotted ? textOf(source, dotted).replace(/\s/g, '') : '';
    return path.startsWith('.') || facts.ownModules.has(path.split('.')[0] as string);
  });
}

/** Any word code could spell, as the strings of a module are read for them. */
const WORD = /[\p{ID_Start}_][\p{ID_Continue}]*/gu;

/** Every word of some code, as Python reads identifiers. */
const wordsOf = (code: string) => (code.match(WORD) ?? []).map((word) => word.normalize('NFKC'));

const isPythonFile = (path: string) => languageOf(path) === 'python';

/** Entries some tool may run as a script, with their own folder first on `sys.path`. */
const SCRIPT_KINDS = new Set(['script', 'main', 'given', 'named']);

/**
 * The names `import name` may find a module of the project by instead of the standard library's,
 * from wherever it runs: the modules and folders right in a folder that may be on `sys.path`. Those
 * are the project's folder and its import roots, a folder that holds a script, and any folder that
 * is no package, as pytest puts a test's first folder up with no `__init__.py` there. Inside a
 * package, `import json` finds the standard library's. Every name of every folder and module, when
 * the project changes `sys.path` or has Python the engine cannot read.
 */
function moduleNames(files: readonly ProjectFile[], graph: ModuleGraph, layout: PyLayout) {
  const paths = files.map((f) => f.path).filter(isPythonFile);
  const packages = new Set(paths.filter((p) => /(?:^|\/)__init__\.pyw?$/i.test(p)).map(folderOf));
  const scripts = new Set(
    [...layout.entries].flatMap(([path, kind]) => (SCRIPT_KINDS.has(kind) ? [folderOf(path)] : [])),
  );
  const onPath = (folder: string) =>
    layout.frozen !== undefined ||
    folder === '' ||
    !packages.has(folder) ||
    graph.roots.includes(folder) ||
    scripts.has(folder);
  const names = new Set<string>();
  for (const path of paths) {
    const parts = path.split('/');
    parts.forEach((part, i) => {
      if (onPath(parts.slice(0, i).join('/'))) names.add(part.replace(/\.pyw?$/i, ''));
    });
  }
  return names;
}

/**
 * What the files of a project could reach each other by: every word that may name a module-level
 * name from another file, and whether any module could read docstrings, and annotations, itself
 * or by a module from outside the project it imports, which may get any module's functions. A
 * file the engine cannot read gives all its words, and a module of those might read anything.
 */
function acrossFiles(
  files: readonly ProjectFile[],
  unreadable: readonly ProjectFile[],
  graph: ModuleGraph,
  ownModules: ReadonlySet<string>,
): { words: Set<string>; reads: Reads } {
  const words = new Set<string>();
  const allWordsOf = (code: string) => {
    for (const word of code.match(WORD) ?? []) words.add(word.normalize('NFKC'));
  };
  let docs = unreadable.length > 0;
  let hints = docs;
  for (const { path, code } of files) {
    const module = graph.files.get(path);
    const parsed = module?.parsed;
    if (parsed) {
      const { source, root } = parsed;
      const scopes = graph.scopes(path);
      for (const word of wordsForOthers(source, root, scopes, graph.boundModules(path)))
        words.add(word);
      const own = (name: string) =>
        name === '.' || ownModules.has(name) || graph.resolve(path, name) !== undefined;
      const reads = readsOf(source, root, own);
      docs ||= reads.docs || reads.outside;
      hints ||= reads.hints || reads.outside;
    } else {
      allWordsOf(code);
      docs ||= module !== undefined;
      hints ||= module !== undefined;
    }
  }
  for (const { code } of unreadable) allWordsOf(code);
  return { words, reads: { docs, hints } };
}

/**
 * The words of the modules that import each module of a project (`ModuleFacts.callers`), by
 * its path, with every word of Python the engine cannot read, which may import any of them, and
 * those of the modules that import one that takes all its names (`passOnStars`).
 */
function callersOf(
  files: readonly ProjectFile[],
  unreadable: readonly ProjectFile[],
  graph: ModuleGraph,
): (path: string) => ReadonlySet<string> {
  const unread = unreadable.filter(({ path }) => isPythonFile(path));
  const anyone = new Set(unread.flatMap(({ code }) => wordsOf(code)));
  const byModule = new Map<string, Set<string>>();
  for (const { path, code } of files) {
    const targets = [...graph.importsOf(path)].filter((target) => target !== path);
    const words = targets.length > 0 ? wordsOf(code) : [];
    for (const target of targets) {
      const found = byModule.get(target) ?? new Set(anyone);
      for (const word of words) found.add(word);
      byModule.set(target, found);
    }
  }
  passOnStars(files, graph, byModule, anyone);
  return (path) => byModule.get(path) ?? anyone;
}

/**
 * A module that takes every name of another, `from .impl import *`, hands it on to the modules
 * that import it, and with it their words: theirs are words of the other's callers too.
 */
function passOnStars(
  files: readonly ProjectFile[],
  graph: ModuleGraph,
  byModule: Map<string, Set<string>>,
  anyone: ReadonlySet<string>,
): void {
  const stars = files.flatMap(({ path }) =>
    graph
      .fromImports(path)
      .filter(({ target, names }) => target && target !== path && names.includes('*'))
      .map(({ target }) => [path, target as string] as const),
  );
  for (let more = stars.length > 0; more; ) {
    more = false;
    for (const [from, to] of stars) {
      const words = byModule.get(from) ?? [];
      const found = byModule.get(to) ?? new Set(anyone);
      const before = found.size;
      for (const word of words) found.add(word);
      byModule.set(to, found);
      more ||= found.size > before;
    }
  }
}

/** A function definition, as code the engine cannot read spells one. */
const DEF = /\bdef\s+([\p{ID_Start}_][\p{ID_Continue}]*)/gu;

/**
 * The names of the functions and methods each module of a project defines, nested ones too and
 * those a class body assigns (`visit = _count`), and whether another module defines one by a
 * name (`ModuleFacts.definedElsewhere`). Code the engine cannot read defines what its `def`s spell.
 */
function definitionsOf(
  files: readonly ProjectFile[],
  unreadable: readonly ProjectFile[],
  graph: ModuleGraph,
): (path: string) => { has(name: string): boolean } {
  const byModule = new Map<string, Set<string>>();
  const counts = new Map<string, number>();
  const add = (path: string, names: Iterable<string>) => {
    const own = new Set(names);
    byModule.set(path, own);
    for (const name of own) counts.set(name, (counts.get(name) ?? 0) + 1);
  };
  for (const { path, code } of [...files, ...unreadable]) {
    if (!isPythonFile(path)) continue;
    const parsed = graph.files.get(path)?.parsed;
    if (!parsed)
      add(
        path,
        [...code.matchAll(DEF)].map((match) => match[1] as string),
      );
    else add(path, namesDefined(parsed.source, parsed.root));
  }
  return (path) => {
    const own = byModule.get(path);
    return { has: (name) => (counts.get(name) ?? 0) > (own?.has(name) ? 1 : 0) };
  };
}

/** The names of functions, and of what class bodies assign, `visit = _count` as a method. */
function namesDefined(source: string, root: PyNode): string[] {
  const names: string[] = [];
  walk(root, (node) => {
    const name =
      node.type === 'function_definition'
        ? fieldOf(node, 'name')
        : node.type === 'assignment' && classAround(node)
          ? fieldOf(node, 'left')
          : undefined;
    if (name?.type === 'identifier') names.push(textOf(source, name).normalize('NFKC'));
  });
  return names;
}

/** What lists every module there is: a pytest run that collects the doctests of all of them. */
const DOCTEST_MODULES = /--doctest-modules\b|\bdoctest_modules\b/;
/** What code the engine cannot read may list modules by. */
const MAY_LIST =
  /\b(?:vars|dir|getmembers|__dict__|modules|import_module|__import__|globals|__main__|__globals__|f_globals|f_locals)\b/;

/** The dotted path an `import` statement binds a name to: pkg for `import pkg.m`, pkg.m with `as`. */
function importedPath(source: string, binding: Binding): string[] | undefined {
  const parent = binding.node.parent;
  const aliased = parent?.type === 'aliased_import';
  const statement = aliased ? parent.parent : parent?.parent;
  if (statement?.type !== 'import_statement') return undefined;
  const dotted = aliased ? fieldOf(parent, 'name') : parent;
  const parts = dotted ? textOf(source, dotted).replace(/\s/g, '').split('.') : [];
  return aliased ? parts : parts.slice(0, 1);
}

/**
 * The module of the project an import binding holds, followed by the attributes read after it:
 * `import pkg.m` binds pkg, `import pkg.m as m` binds pkg.m, and `from pkg import m` binds m
 * when m is a module of pkg's (`boundModule`).
 */
function heldModule(graph: ModuleGraph, importer: string): ModuleOf {
  const source = graph.files.get(importer)?.parsed?.source ?? '';
  return (binding, attributes) => {
    let path = importedPath(source, binding);
    if (!path) {
      const local = textOf(source, binding.node);
      const name = graph.files.get(graph.boundModule(importer, local) ?? '')?.name;
      if (name === undefined) return undefined;
      path = name.split('.');
    }
    return graph.resolve(importer, [...path, ...attributes].join('.'));
  };
}

/** The modules of the project a name written out reaches: a and a.b for `__import__("a.b")`. */
function modulesNamed(graph: ModuleGraph, importer: string, name: string): string[] {
  const parts = name.split('.');
  return parts.flatMap((_, i) => graph.resolve(importer, parts.slice(0, i + 1).join('.')) ?? []);
}

/**
 * The modules of a project some code may list the names of (`listing.ts`): those another
 * module hands on or lists, or reaches by a name written out, those that list their own, and
 * every one when some code reaches modules by a name it works out, or by one written out that
 * may be the project's but names none of its modules, pytest collects doctests from all of them,
 * or code the engine cannot read might do any of that.
 */
function listedModules(
  files: readonly ProjectFile[],
  unreadable: readonly ProjectFile[],
  graph: ModuleGraph,
  ownModules: ReadonlySet<string>,
): (path: string) => boolean {
  let all = files.some(({ code }) => DOCTEST_MODULES.test(code));
  all ||= unreadable.some(({ path, code }) => isPythonFile(path) && MAY_LIST.test(code));
  const listed = new Set<string>();
  for (const [path, module] of graph.files) {
    const scopes = graph.scopes(path);
    if (!module.parsed || !scopes) {
      all ||= MAY_LIST.test(files.find((f) => f.path === path)?.code ?? '');
      continue;
    }
    const { source, root } = module.parsed;
    const listing = listingOf(source, root, scopes, heldModule(graph, path));
    all ||= listing.any;
    if (listing.own) listed.add(path);
    for (const other of listing.modules) listed.add(other);
    for (const name of listing.named) {
      const found = modulesNamed(graph, path, name);
      for (const other of found) listed.add(other);
      all ||= found.length === 0 && mayBeOwn(name, ownModules);
    }
  }
  return (path) => all || listed.has(path);
}

/**
 * What each module of a project shows the others, by its path. `unreadable`: Python the engine
 * cannot read, copied as it is.
 */
export function observeProject(
  files: readonly ProjectFile[],
  unreadable: readonly ProjectFile[],
  graph: ModuleGraph,
  layout: PyLayout,
): (path: string) => ModuleFacts {
  const ownModules = moduleNames([...files, ...unreadable], graph, layout);
  const { words: elsewhere, reads } = acrossFiles(files, unreadable, graph, ownModules);
  // A file that installs an audit hook would see the names of renamed functions put back.
  const auditHooked = [...files, ...unreadable].some(
    ({ path, code }) => isPythonFile(path) && /\baddaudithook\b/.test(code),
  );
  const listed = listedModules(files, unreadable, graph, ownModules);
  const callers = callersOf(files, unreadable, graph);
  const definitions = definitionsOf(files, unreadable, graph);
  return (path) => ({
    elsewhere,
    ownModules,
    docsRead: reads.docs,
    hintsRead: reads.hints,
    modules: graph.boundModules(path),
    callers: callers(path),
    definedElsewhere: definitions(path),
    auditHooked,
    listed: listed(path),
  });
}
