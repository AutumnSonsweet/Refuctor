/**
 * Files in odd places, for Python: a module moves a folder or two down inside its package, into
 * packages made for it, under its own name or one from the pool, and every import of it follows,
 * relative or absolute, `import a.b` and the `a.b.x` after it too.
 *
 * A Python module's place is part of what it is: its `__name__`, the `__module__` of what it
 * defines, the file `__file__` names. So a module moves only where nothing could tell:
 * - it is no entry, test, `__init__`, `__main__` or file a tool runs by name; the project imports
 *   it, and not on a cycle; its package is a regular one that may take a package more;
 * - where the project is packaged for others to install, some part of its dotted name below the
 *   import root starts with an underscore: code outside may import any public module by name;
 * - it reads nothing of its own name or place (`__name__`, `__file__`, `__spec__`, `__path__`, a
 *   `__module__`), no file beside it (`importlib.resources`, `pkgutil`, `pkg_resources`), no
 *   frame or traceback, and runs no code it cannot be read for (`exec`, `eval`, `globals()`);
 * - it defines no class and makes none (`namedtuple`, `NewType`, `Enum("...")`), as the repr of
 *   a class, its pickle and its errors name the module; it warns with nothing that says where
 *   from, and logs nothing when a logging format of the project prints the module or the file;
 * - no string of the project and no text that could load a module says its name, no file next to
 *   it shares its stem (a stub, its data), and its dotted name and path are nowhere (the `named`
 *   entries);
 * - every import of it can be rewritten, and it stays its package's attribute by its name when
 *   anything reads that attribute: the package binds it by name.
 * Nothing moves in a project whose layout is frozen, that pickles, that reads the `__module__` of
 * what it is handed or the file of a frame, that lists its packages for setuptools by name, or
 * whose pytest collects more than tests.
 *
 * The folders made for it get an empty `__init__.py`, so packaging finds them as it finds their
 * package. Their names, and a new name of its own, are names nothing in the project says, since
 * importing a module makes it its package's attribute.
 */
import type { Rng } from '../random.ts';
import { runByName } from './entries.ts';
import { packagedRoots } from './layout.ts';
import {
  collectsMore,
  holdsNewModules,
  type NewFileContext,
  numberedStems,
  TEST_NAME,
  usable,
} from './new-files.ts';
import { parsePython } from './parse.ts';
import { fileNameOf, folderOf, inFolder, stemOf } from './paths.ts';
import { type Binding, moduleLevelNames, type Scopes } from './scopes.ts';
import {
  fieldOf,
  isDocstring,
  literalText,
  namedChildren,
  type PyNode,
  textOf,
  walk,
} from './tree.ts';

/** Names a module reads its own name or place by. */
const OWN_PLACE = new Set([
  '__name__',
  '__file__',
  '__spec__',
  '__path__',
  '__package__',
  '__loader__',
  '__cached__',
  '__module__',
]);
/** Modules that find files beside a module, or tell where code is; loguru writes it every time. */
const PLACE_MODULES =
  /^(?:inspect|traceback|warnings|pkgutil|pkg_resources|importlib\.resources|importlib_resources|site|runpy|doctest|loguru)(?:\.|$)/;
/** Loggers that write where a record came from only when the project's format asks for it. */
const LOGGING_MODULES = /^(?:logging|structlog)(?:\.|$)/;
/** Calls a module's logger takes a record by, which knows the module and file it came from. */
const LOG_CALLS = new Set([
  'debug',
  'info',
  'warning',
  'warn',
  'error',
  'exception',
  'critical',
  'log',
  'getLogger',
]);
/** Calls that run code the engine cannot read, or hand it the module's namespace. */
const UNSEEN = new Set(['exec', 'eval', 'globals', 'locals', '__import__']);
/** Calls that make a class, whose `__module__` is the caller's. */
const CLASS_MAKERS = new Set([
  'namedtuple',
  'NamedTuple',
  'TypedDict',
  'NewType',
  'make_dataclass',
  'new_class',
  'Enum',
  'IntEnum',
  'StrEnum',
  'Flag',
  'IntFlag',
]);
/** Modules that write down where a function is, by its module's name. */
const PICKLES = /^(?:pickle|cPickle|_pickle|copyreg|copy_reg|shelve|dill|cloudpickle|joblib)$/;
/** Names that tell which module or file a piece of code is in. */
const FRAMES = new Set([
  '_getframe',
  'currentframe',
  'getframeinfo',
  'getouterframes',
  'getinnerframes',
  'f_globals',
  'f_code',
  'f_back',
  'tb_frame',
  'co_filename',
  'getmodule',
  'getfile',
  'getsourcefile',
  'getabsfile',
  'getmodulename',
  'extract_tb',
  'extract_stack',
  'walk_tb',
  'walk_stack',
  'StackSummary',
  'FrameSummary',
]);
/** A logging format's field that prints where a record came from. */
const PLACE_FIELDS =
  /%\(\s*(?:module|filename|pathname)\s*\)|\{(?:module|filename|pathname)[}:!]|\$\{?(?:module|filename|pathname)\b/;
/** Text that cannot load a module, so a name in it holds no module in place. */
const PROSE =
  /\.(?:md|markdown|txt|rst|log|lock)$|(?:^|\/)(?:license|licence|changelog|history|authors|contributors|notice)[^/]*$/i;
/** Packaging configs that may list packages by name, or find them by patterns. */
const SETUP = /(?:^|\/)setup\.py$/;
const SETUP_CFG = /(?:^|\/)setup\.cfg$/;
const PYPROJECT = /(?:^|\/)pyproject\.toml$/;

const plain = (source: string, node: PyNode) => textOf(source, node).replace(/\s/g, '');

/** An edit of a module's source: the text between two offsets replaced. */
export interface Edit {
  start: number;
  end: number;
  text: string;
}

/** The source with the edits made, none of which overlap. */
export function edited(source: string, edits: readonly Edit[]): string {
  let code = source;
  for (const edit of [...edits].sort((a, b) => b.start - a.start))
    code = code.slice(0, edit.start) + edit.text + code.slice(edit.end);
  return code;
}

/** A module's move. */
export interface Move {
  to: string;
  /** The `__init__.py` of each folder made for it, which no module before it made. */
  inits: string[];
  /** The folders it went down by: its relative imports start that many levels further up. */
  levels: number;
}

export interface Moves {
  /** The modules that move, by the path they had. */
  moves: ReadonlyMap<string, Move>;
  /** Each module's edits to its imports of modules that move, on its source as it was. */
  edits: ReadonlyMap<string, readonly Edit[]>;
  /** The import statements those edits rewrite, which no relay takes. */
  rewritten: ReadonlySet<PyNode>;
}

type FromImport = ReturnType<NewFileContext['graph']['fromImports']>[number];

/** Each import of a module, by where it is. */
interface Sites {
  /** `from X import ...`, X the module. */
  froms: { importer: string; at: FromImport }[];
  /** `from P import m`, m the module, by the name in the statement. */
  members: { importer: string; at: FromImport; child: PyNode }[];
  /** `import a.m` or `import a.m as x`, by the dotted name and the folder it is found in. */
  imports: {
    importer: string;
    dotted: PyNode;
    aliased: boolean;
    folder: string;
    parts: string[];
  }[];
  /** An import goes through it to something in it, `import a.m.x`, which nothing could follow. */
  through: boolean;
}

/** What reading the whole project once tells about every module. */
interface Survey {
  sites: Map<string, Sites>;
  /** Attribute reads by the name read, as `pkg.m` reads m. */
  attributes: Map<string, { path: string; node: PyNode }[]>;
  /** The strings of the code and the text of other files that could load a module. */
  mentions: string;
  /** Why nothing moves, if nothing does. */
  frozen?: string;
  /** Whether a logging format prints the module or the file a record came from. */
  placeLogged: boolean;
  /** Modules whose name or place another module reads: `m.__name__`, `pkg.m.__file__`. */
  readOf: Set<string>;
}

/** The modules an import statement names in full: `a.b` and `a.b.c` for `from a.b import c`. */
function importedNames(source: string, node: PyNode): string[] {
  if (node.type === 'import_statement')
    return node.children
      .filter((child) => child.field === 'name')
      .flatMap((name) => {
        const dotted = name.type === 'aliased_import' ? fieldOf(name, 'name') : name;
        return dotted ? [plain(source, dotted)] : [];
      });
  const module = fieldOf(node, 'module_name');
  if (module?.type !== 'dotted_name') return [];
  const from = plain(source, module);
  const names = node.children
    .filter((child) => child.field === 'name')
    .map((name) => (name.type === 'aliased_import' ? fieldOf(name, 'name') : name))
    .flatMap((name) => (name ? [`${from}.${plain(source, name)}`] : []));
  return [from, ...names];
}

/** The name a call calls: `f` for `f()`, `g` for `a.b.g()`. */
function calledName(source: string, call: PyNode): string {
  const callee = fieldOf(call, 'function');
  const name = callee?.type === 'attribute' ? fieldOf(callee, 'attribute') : callee;
  return name?.type === 'identifier' ? textOf(source, name) : '';
}

const argumentCount = (call: PyNode) => {
  const args = fieldOf(call, 'arguments');
  return args ? namedChildren(args).filter((a) => a.type !== 'comment').length : 0;
};

/** Whether what `__module__` is read of can only be a class: `cls`, `x.__class__`, `type(x)`. */
function isClass(source: string, node: PyNode | undefined): boolean {
  if (!node) return false;
  if (node.type === 'identifier')
    return /^(?:cls|klass|kls|mcs|metacls)$/.test(textOf(source, node));
  if (node.type === 'attribute')
    return plain(source, fieldOf(node, 'attribute') ?? node) === '__class__';
  return node.type === 'call' && calledName(source, node) === 'type' && argumentCount(node) === 1;
}

/** Why setuptools would not package a new package of the project, if it would not. */
function packagesListed(files: readonly { path: string; code: string }[]): boolean {
  return files.some(({ path, code }) => {
    if (SETUP.test(path))
      return /\bpackages\s*=\s*[[(]|find_(?:namespace_)?packages\s*\([^)]*\b(?:include|exclude)\b/.test(
        code,
      );
    if (SETUP_CFG.test(path))
      return (
        /^\s*packages\s*=\s*(?!\s*find(?:_namespace)?:)\S/m.test(code) ||
        /^\s*\[options\.packages\.find\][^[]*^\s*(?:include|exclude)\s*=/m.test(code)
      );
    if (PYPROJECT.test(path))
      return (
        /^\s*\[tool\.setuptools\][^[]*^\s*packages\s*=\s*\[/m.test(code) ||
        /^\s*\[tool\.setuptools\.packages\.find\][^[]*^\s*(?:include|exclude)\s*=/m.test(code)
      );
    return false;
  });
}

function surveyOf(
  files: readonly { path: string; code: string }[],
  unreadable: readonly { path: string; code: string }[],
  ctx: NewFileContext,
): Survey {
  const survey = new SiteSurvey(ctx.graph, ctx.layout.frozen);
  if (collectsMore(files)) survey.frozenReason('collects more than tests');
  if (packagesListed(files)) survey.frozenReason('lists its packages by name');
  const placeLogged = [...files, ...unreadable].some((f) => PLACE_FIELDS.test(f.code));
  for (const { path, code } of files) survey.file(path, code);
  return survey.result(unreadable, placeLogged);
}

/** A module of the project as the survey reads it. */
interface Reading {
  path: string;
  source: string;
  /** The modules of the project the module's imports bind names to, by the name. */
  holders: Map<string, string>;
  /** The attribute reads that could read the name or place of a module it holds. */
  reads: PyNode[];
}

/** Reads the whole project once for what `Survey` tells, a file after another. */
class SiteSurvey {
  private readonly sites = new Map<string, Sites>();
  private readonly attributes = new Map<string, { path: string; node: PyNode }[]>();
  private readonly mentions: string[] = [];
  private readonly readOf = new Set<string>();

  private readonly graph: NewFileContext['graph'];
  private frozen: string | undefined;

  constructor(graph: NewFileContext['graph'], frozen: string | undefined) {
    this.graph = graph;
    this.frozen = frozen;
  }

  /** Nothing moves, for this reason unless for one found before. */
  frozenReason(reason: string): void {
    this.frozen ??= reason;
  }

  /** Reads a file: what imports what in a module, and what text of any other could load one. */
  file(path: string, code: string): void {
    const module = this.graph.files.get(path);
    if (!module) {
      if (!PROSE.test(path)) this.mentions.push(code);
      return;
    }
    if (!module.parsed) return;
    const { source, root } = module.parsed;
    const reading: Reading = { path, source, holders: new Map(), reads: [] };
    for (const at of this.graph.fromImports(path)) this.importFrom(reading, at);
    walk(root, (node) => {
      switch (node.type) {
        case 'import_statement':
          this.importStatement(reading, node);
          break;
        case 'import_from_statement':
          this.pickles(reading, node);
          break;
        case 'attribute':
          this.attribute(reading, node);
          break;
        case 'string':
          this.dynamicImport(reading, node);
          break;
        case 'identifier':
          if (FRAMES.has(textOf(source, node))) this.frozenReason(`reads ${textOf(source, node)}`);
          break;
      }
    });
    for (const read of reading.reads) {
      const object = fieldOf(read, 'object');
      if (!object) continue;
      const held =
        object.type === 'identifier'
          ? reading.holders.get(textOf(source, object))
          : this.graph.locate(path, plain(source, object))?.file;
      if (this.isModuleFile(held)) this.readOf.add(held as string);
    }
  }

  /** What the survey found, the text of the files it could not read among what could load. */
  result(unreadable: readonly { code: string }[], placeLogged: boolean): Survey {
    for (const { code } of unreadable) this.mentions.push(code);
    const { sites, attributes, readOf, frozen } = this;
    return {
      sites,
      attributes,
      mentions: this.mentions.join('\n'),
      placeLogged,
      readOf,
      ...(frozen ? { frozen } : {}),
    };
  }

  private siteOf(path: string): Sites {
    let found = this.sites.get(path);
    if (!found) {
      found = { froms: [], members: [], imports: [], through: false };
      this.sites.set(path, found);
    }
    return found;
  }

  private isModuleFile(path: string | undefined): boolean {
    return path !== undefined && this.graph.files.has(path) && !this.graph.files.get(path)?.init;
  }

  /** `from X import ...` of a module X, or `from pkg import m` of the modules m of a package. */
  private importFrom(reading: Reading, at: FromImport): void {
    if (!at.target || !at.base) return;
    if (this.isModuleFile(at.target)) {
      this.siteOf(at.target).froms.push({ importer: reading.path, at });
      return;
    }
    const folder = folderOf(at.target);
    for (const child of at.node.children.filter((c) => c.field === 'name')) {
      const name = child.type === 'aliased_import' ? fieldOf(child, 'name') : child;
      if (!name) continue;
      const stem = plain(reading.source, name);
      if (this.graph.files.has(inFolder(folder, `${stem}/__init__.py`))) continue;
      const sub = [`${stem}.py`, `${stem}.pyw`]
        .map((n) => inFolder(folder, n))
        .find((n) => this.isModuleFile(n));
      if (!sub) continue;
      this.siteOf(sub).members.push({ importer: reading.path, at, child });
      const local = child.type === 'aliased_import' ? fieldOf(child, 'alias') : name;
      if (local) reading.holders.set(plain(reading.source, local), sub);
    }
  }

  /** `import a.m` and `import a.m as x`: each module of the dotted name it finds. */
  private importStatement(reading: Reading, node: PyNode): void {
    const { path, source } = reading;
    for (const child of node.children.filter((c) => c.field === 'name')) {
      const dotted = child.type === 'aliased_import' ? fieldOf(child, 'name') : child;
      if (!dotted) continue;
      const parts = plain(source, dotted).split('.');
      for (let i = 1; i <= parts.length; i++) {
        const found = this.graph.locate(path, parts.slice(0, i).join('.'));
        if (!found || !this.isModuleFile(found.file)) continue;
        const alias = child.type === 'aliased_import' ? fieldOf(child, 'alias') : undefined;
        if (alias && i === parts.length) reading.holders.set(plain(source, alias), found.file);
        if (i < parts.length) this.siteOf(found.file).through = true;
        else
          this.siteOf(found.file).imports.push({
            importer: path,
            dotted,
            aliased: child.type === 'aliased_import',
            folder: found.folder,
            parts,
          });
      }
    }
    this.pickles(reading, node);
  }

  /** An import of a module that pickles. */
  private pickles({ source }: Reading, node: PyNode): void {
    for (const name of importedNames(source, node))
      if (PICKLES.test(name)) this.frozenReason(`uses ${name}`);
  }

  /** `x.name`: what reads a module's attribute, its frames, its name or place. */
  private attribute(reading: Reading, node: PyNode): void {
    const { path, source } = reading;
    const name = fieldOf(node, 'attribute');
    if (!name) return;
    const read = textOf(source, name);
    const list = this.attributes.get(read);
    if (list) list.push({ path, node });
    else this.attributes.set(read, [{ path, node }]);
    if (FRAMES.has(read)) this.frozenReason(`reads ${read}`);
    if (read === '__module__' && !isClass(source, fieldOf(node, 'object')))
      this.frozenReason('reads the module of what it is given');
    if (OWN_PLACE.has(read) || read === '__dict__') reading.reads.push(node);
  }

  /** A string, which could name a module that code loads by it. */
  private dynamicImport({ source }: Reading, node: PyNode): void {
    const statement = node.parent;
    if (statement && isDocstring(source, statement)) return;
    const text = literalText(source, node) ?? textOf(source, node);
    this.mentions.push(text);
    if (text === '__module__') this.frozenReason('reads the module of what it is given');
  }
}

/**
 * Whether code outside the project may import the module by its name: it is in a package under
 * the import root of a folder packaged for others to install, and no part of its dotted name
 * from there starts with an underscore.
 */
function published(path: string, roots: readonly string[]): boolean {
  return roots.some((root) => {
    const inside = root ? (path.startsWith(`${root}/`) ? path.slice(root.length + 1) : '') : path;
    const parts = inside.replace(/\.pyw?$/i, '').split('/');
    return inside !== '' && parts.length > 1 && parts.every((part) => !part.startsWith('_'));
  });
}

/** Why a module could tell it moved, by its own code, if it could. */
function knowsItsPlace(source: string, root: PyNode, placeLogged: boolean): string | undefined {
  let reason: string | undefined;
  walk(root, (node) => {
    reason ??= placeRead(source, node, placeLogged);
  });
  return reason;
}

/** How the node could tell the module moved, if it could. */
function placeRead(source: string, node: PyNode, placeLogged: boolean): string | undefined {
  switch (node.type) {
    case 'identifier': {
      // A function's `__name__` is its own; any other is the module's, or names a module.
      const name = textOf(source, node);
      const read = node.field === 'attribute' && node.parent?.type === 'attribute';
      return OWN_PLACE.has(name) && !(read && name === '__name__') ? `reads ${name}` : undefined;
    }
    case 'string':
      return OWN_PLACE.has(literalText(source, node) ?? '')
        ? 'names its own attributes'
        : undefined;
    case 'class_definition':
      return 'defines a class';
    case 'call':
      return callRead(source, node, placeLogged);
    case 'import_statement':
    case 'import_from_statement':
      return importRead(source, node, placeLogged);
  }
  return undefined;
}

/** A call that makes a class, runs code the engine cannot read, or logs where it is. */
function callRead(source: string, call: PyNode, placeLogged: boolean): string | undefined {
  const called = calledName(source, call);
  if (CLASS_MAKERS.has(called) || (called === 'type' && argumentCount(call) === 3))
    return 'makes a class';
  if (UNSEEN.has(called) || (called === 'vars' && argumentCount(call) === 0))
    return `calls ${called}`;
  return placeLogged && LOG_CALLS.has(called) ? 'logs where it is' : undefined;
}

/** An import of a module that finds files beside it or tells where code is: the last it names. */
function importRead(source: string, node: PyNode, placeLogged: boolean): string | undefined {
  let reason: string | undefined;
  for (const name of importedNames(source, node)) {
    if (PLACE_MODULES.test(name)) reason = `uses ${name}`;
    else if (placeLogged && LOGGING_MODULES.test(name)) reason = 'logs where it is';
  }
  return reason;
}

/** A binding by `import name` or `import name.sub`, without an `as`. */
function bindsByImport(binding: Binding): boolean {
  const path = binding.node.parent;
  return (
    binding.kind === 'import' &&
    path?.type === 'dotted_name' &&
    path.parent?.type === 'import_statement'
  );
}

/**
 * Whether a name is bound in the module, in any of its scopes, only by `import name...`
 * statements and declared global or nonlocal nowhere, so that every `name.x` in it reads what an
 * import put there.
 */
function onlyImported(scopes: Scopes, name: string): boolean {
  for (const scope of scopes.all) {
    const variable = scope.variables.get(name);
    if (!variable) continue;
    const declared = variable.occurrences.some(
      (node) =>
        node.parent?.type === 'global_statement' || node.parent?.type === 'nonlocal_statement',
    );
    if (declared || !variable.bindings.every(bindsByImport)) return false;
  }
  return true;
}

/** The attribute reads in a module that spell a dotted name, as `a.b.m` in `a.b.m.f()`. */
function chainsOf(source: string, root: PyNode, dotted: string): PyNode[] {
  const chains: PyNode[] = [];
  walk(root, (node) => {
    if (node.type === 'attribute' && plain(source, node) === dotted) chains.push(node);
  });
  return chains;
}

/** Whether a package's `__init__.py` binds the name by importing the module: `from . import m`. */
function bindsModule(ctx: NewFileContext, init: string, path: string): boolean {
  const parsed = ctx.graph.files.get(init)?.parsed;
  if (!parsed) return false;
  const stem = stemOf(path);
  return ctx.graph.fromImports(init).some(
    ({ node, target, top }) =>
      top &&
      target === init &&
      node.children.some((child) => {
        if (child.field !== 'name') return false;
        const name = child.type === 'aliased_import' ? fieldOf(child, 'name') : child;
        const local = child.type === 'aliased_import' ? fieldOf(child, 'alias') : child;
        return (
          name !== undefined &&
          local !== undefined &&
          textOf(parsed.source, name) === stem &&
          textOf(parsed.source, local) === stem
        );
      }),
  );
}

/**
 * The attribute reads that rewriting the module's imports takes care of, or undefined when some
 * import of it cannot be rewritten.
 */
function followable(path: string, sites: Sites, ctx: NewFileContext): Set<PyNode> | undefined {
  if (sites.through) return undefined;
  const importers = [
    ...sites.froms.map((s) => s.importer),
    ...sites.members.map((s) => s.importer),
    ...sites.imports.map((s) => s.importer),
  ];
  // Files tools run by name stay as they are, and so do the ones a tool generated.
  if (importers.length === 0 || importers.some((p) => runByName(p) || ctx.generated.has(p)))
    return undefined;
  const chains = new Set<PyNode>();
  for (const { importer, aliased, parts } of sites.imports) {
    if (aliased) continue;
    const parsed = ctx.graph.files.get(importer)?.parsed;
    const scopes = ctx.graph.scopes(importer);
    if (!parsed || !scopes || !onlyImported(scopes, parts[0] as string)) return undefined;
    for (const chain of chainsOf(parsed.source, parsed.root, parts.join('.'))) chains.add(chain);
  }
  // `from pkg import m` with a package that binds m to something else takes that instead.
  const init = inFolder(folderOf(path), '__init__.py');
  const parsed = ctx.graph.files.get(init)?.parsed;
  const scopes = ctx.graph.scopes(init);
  if (!parsed || !scopes) return undefined;
  const bound = moduleLevelNames(parsed.source, scopes).has(stemOf(path));
  if (bound && !bindsModule(ctx, init, path)) return undefined;
  return chains;
}

/** The folder of a new place, and the names of the folders made on the way, outermost first. */
interface Place {
  to: string;
  folders: string[];
  stem: string;
}

/**
 * The folders the paths are in, in lower case, and the paths by each start of theirs that ends
 * in a dot, in lower case too: `a/b.` for `a/b.pyi`.
 */
function indexPaths(paths: readonly string[]): {
  existing: Set<string>;
  byStem: Map<string, string[]>;
} {
  const existing = new Set<string>();
  const byStem = new Map<string, string[]>();
  for (const path of paths) {
    for (let dir = folderOf(path); dir; dir = folderOf(dir)) existing.add(dir.toLowerCase());
    const lower = path.toLowerCase();
    for (let i = lower.indexOf('.'); i !== -1; i = lower.indexOf('.', i + 1)) {
      const start = lower.slice(0, i + 1);
      const list = byStem.get(start);
      if (list) list.push(path);
      else byStem.set(start, [path]);
    }
  }
  return { existing, byStem };
}

/**
 * Plans every move of the project's modules: which move, where to, and the edits their importers
 * need. `streamOf` gives each module's random stream for moves, by its path; `skip` says which
 * modules keep their place whatever is drawn.
 */
export function planMoves(
  project: {
    files: readonly { path: string; code: string }[];
    unreadable: readonly { path: string; code: string }[];
    /** The paths of the files the engine has no text of. */
    others: readonly string[];
  },
  ctx: NewFileContext,
  streamOf: (path: string) => Rng,
  skip: (path: string) => boolean,
): Moves {
  const none: Moves = { moves: new Map(), edits: new Map(), rewritten: new Set() };
  const share = ctx.tuning.moveFiles.move;
  if (!share || ctx.layout.frozen) return none;
  const { files, unreadable, others } = project;
  const survey = surveyOf(files, unreadable, ctx);
  if (survey.frozen) return none;
  const { graph, layout } = ctx;
  const packaged = packagedRoots(files);
  const allPaths = [...files, ...unreadable].map((f) => f.path).concat(others);
  const { existing, byStem } = indexPaths(allPaths);
  const made = new Set<string>();

  const mentioned = (stem: string) => {
    const literal = stem.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return new RegExp(`(?<![\\p{L}\\p{N}_])${literal}(?![\\p{L}\\p{N}_])`, 'u').test(
      survey.mentions,
    );
  };
  /** Another path with the same stem in the same folder: a stub, data, a module beside a folder. */
  const companion = (path: string) => {
    const prefix = `${path.replace(/\.pyw?$/i, '')}.`.toLowerCase();
    return (byStem.get(prefix) ?? []).some((p) => p !== path);
  };

  /** Where the module may go, from what was drawn, if anywhere. */
  const placeFor = (path: string, drawn: string[], name: string | undefined): Place | undefined => {
    const folders: string[] = [];
    let folder = folderOf(path);
    for (const pick of drawn) {
      const found = numberedStems(pick).find((stem) => {
        const next = inFolder(folder, stem);
        // A folder of its own, and no module or file beside it by the name, which it would hide.
        const ours = made.has(next) || (!existing.has(next.toLowerCase()) && !companion(next));
        return (
          ours &&
          !TEST_NAME.test(`${stem}.py`) &&
          usable(stem, ctx) &&
          (made.has(next) || ctx.places.free(inFolder(next, '__init__.py')))
        );
      });
      if (!found) return undefined;
      folders.push(found);
      folder = inFolder(folder, found);
    }
    const stems = name ? numberedStems(name).filter((s) => usable(s, ctx)) : [stemOf(path)];
    const stem = stems.find(
      (s) => !TEST_NAME.test(`${s}.py`) && ctx.places.free(inFolder(folder, `${s}.py`)),
    );
    return stem ? { to: inFolder(folder, `${stem}.py`), folders, stem } : undefined;
  };

  /** Whether the module keeps its place by what it is, or by what could tell it moved. */
  const stays = (path: string, { source, root }: { source: string; root: PyNode }) =>
    fileNameOf(path) === '__main__.py' ||
    runByName(path) ||
    layout.entries.has(path) ||
    layout.tests.has(path) ||
    TEST_NAME.test(fileNameOf(path)) ||
    published(path, packaged) ||
    graph.inCycle(path) ||
    survey.readOf.has(path) ||
    !holdsNewModules(folderOf(path), ctx) ||
    knowsItsPlace(source, root, survey.placeLogged) ||
    mentioned(stemOf(path)) ||
    companion(path);
  /** Where the module goes, as drawn alike for every module that may move, as JavaScript draws. */
  const draw = (path: string): Place | undefined => {
    const rng = streamOf(path);
    if (!rng.chance(share)) return undefined;
    const { folders: pool, names } = ctx.pools.files;
    const deeper = rng.chance(ctx.tuning.moveFiles.deeper);
    const drawn = [rng.pick(pool), ...(deeper ? [rng.pick(pool)] : [])];
    const renamed = rng.chance(ctx.tuning.moveFiles.renamed);
    const name = rng.pick(names);
    return placeFor(path, drawn, renamed ? name : undefined);
  };
  /** Makes the folders on the way to the place: the `__init__.py` of each no module made yet. */
  const makeFolders = (folder: string, place: Place): string[] => {
    const inits: string[] = [];
    let dir = folder;
    for (const part of place.folders) {
      dir = inFolder(dir, part);
      if (made.has(dir)) continue;
      made.add(dir);
      const init = inFolder(dir, '__init__.py');
      ctx.places.take(init);
      inits.push(init);
    }
    return inits;
  };

  const moves = new Map<string, Move>();
  const places = new Map<string, Place>();
  const paths = [...graph.files.keys()].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  for (const path of paths) {
    const module = graph.files.get(path);
    const sites = survey.sites.get(path);
    if (!module?.parsed || !module.name || module.init || !sites || skip(path)) continue;
    if (stays(path, module.parsed)) continue;
    const chains = followable(path, sites, ctx);
    if (!chains) continue;
    const folder = folderOf(path);
    // Read as its package's attribute other than by an import that follows it.
    const read = (survey.attributes.get(stemOf(path)) ?? []).some(({ node }) => !chains.has(node));
    if (read && !bindsModule(ctx, inFolder(folder, '__init__.py'), path)) continue;
    const place = draw(path);
    if (!place) continue;
    const inits = makeFolders(folder, place);
    ctx.places.take(place.to);
    moves.set(path, { to: place.to, inits, levels: place.folders.length });
    places.set(path, place);
  }
  if (moves.size === 0) return none;
  return { moves, ...rewrites(survey, places, ctx) };
}

/** The edits that point every import of a moved module at its new place. */
function rewrites(
  survey: Survey,
  places: ReadonlyMap<string, Place>,
  ctx: NewFileContext,
): { edits: Map<string, Edit[]>; rewritten: Set<PyNode> } {
  const out = new ImportRewrites(ctx.graph);
  const members = new Map<PyNode, { importer: string; moved: Map<PyNode, [string, Place]> }>();
  for (const [path, place] of places) {
    const sites = survey.sites.get(path) as Sites;
    for (const site of sites.froms) out.fromModule(site, place);
    for (const { importer, at, child } of sites.members) {
      const entry = members.get(at.node) ?? { importer, moved: new Map() };
      entry.moved.set(child, [path, place]);
      members.set(at.node, entry);
    }
    out.imports(sites.imports, place);
  }
  for (const [node, { importer, moved }] of members) out.fromPackage(node, importer, moved);
  return { edits: out.edits, rewritten: out.rewritten };
}

/** Its dotted name from where an import found it, with the folders and the name it now has. */
const movedName = (parts: readonly string[], place: Place) =>
  [...parts.slice(0, -1), ...place.folders, place.stem].join('.');

/** The edits of each importer of moved modules, and the import statements they rewrite. */
class ImportRewrites {
  readonly edits = new Map<string, Edit[]>();
  readonly rewritten = new Set<PyNode>();
  private readonly graph: NewFileContext['graph'];

  constructor(graph: NewFileContext['graph']) {
    this.graph = graph;
  }

  /** `from X import ...`, X the module: X names its new place, as relative as it was. */
  fromModule({ importer, at }: Sites['froms'][number], place: Place): void {
    const module = fieldOf(at.node, 'module_name') as PyNode;
    const written = plain(this.sourceOf(importer), module);
    const dots = written.match(/^\.*/)?.[0] ?? '';
    const text = dots + movedName(at.base?.parts ?? [], place);
    this.add(importer, { start: module.start, end: module.end, text });
    this.rewritten.add(at.node);
  }

  /** `import a.m` and `import a.m as x`, and the `a.m.f()` after `import a.m`. */
  imports(sites: Sites['imports'], place: Place): void {
    const followed = new Set<string>();
    for (const { importer, dotted, aliased, parts } of sites) {
      const text = movedName(parts, place);
      this.add(importer, { start: dotted.start, end: dotted.end, text });
      // Once however many times the module imports it.
      const key = `${importer} ${parts.join('.')}`;
      if (aliased || followed.has(key)) continue;
      followed.add(key);
      const parsed = this.graph.files.get(importer)?.parsed;
      for (const chain of parsed ? chainsOf(parsed.source, parsed.root, parts.join('.')) : [])
        this.add(importer, { start: chain.start, end: chain.end, text });
    }
  }

  /** `from pkg import a, m`: one statement per run of names, with m's on its own. */
  fromPackage(node: PyNode, importer: string, moved: ReadonlyMap<PyNode, [string, Place]>): void {
    const source = this.sourceOf(importer);
    const from = plain(source, fieldOf(node, 'module_name') as PyNode);
    const statements: string[] = [];
    let kept: string[] = [];
    const flush = () => {
      if (kept.length > 0) statements.push(`from ${from} import ${kept.join(', ')}`);
      kept = [];
    };
    for (const child of node.children.filter((c) => c.field === 'name')) {
      const found = moved.get(child);
      if (!found) {
        kept.push(textOf(source, child).replace(/\s+/g, ' '));
        continue;
      }
      flush();
      const [path, place] = found;
      const alias = child.type === 'aliased_import' ? fieldOf(child, 'alias') : undefined;
      const local = alias ? textOf(source, alias) : stemOf(path);
      const as = local === place.stem ? '' : ` as ${local}`;
      const into = `${from}${from.endsWith('.') ? '' : '.'}${place.folders.join('.')}`;
      statements.push(`from ${into} import ${place.stem}${as}`);
    }
    flush();
    this.add(importer, { start: node.start, end: node.end, text: statements.join('; ') });
    this.rewritten.add(node);
  }

  private add(path: string, edit: Edit): void {
    const list = this.edits.get(path);
    if (list) list.push(edit);
    else this.edits.set(path, [edit]);
  }

  private sourceOf(path: string): string {
    return this.graph.files.get(path)?.parsed?.source ?? '';
  }
}

/**
 * A moved module's code with every relative import starting `levels` folders further up, as the
 * module now sits that much deeper.
 */
export function deepened(code: string, levels: number): string {
  const parsed = parsePython(code);
  if (!parsed.ok || levels === 0) return code;
  const edits: Edit[] = [];
  walk(parsed.root, (node) => {
    if (node.type !== 'import_prefix') return;
    edits.push({ start: node.start, end: node.start, text: '.'.repeat(levels) });
  });
  return edited(parsed.source, edits);
}
