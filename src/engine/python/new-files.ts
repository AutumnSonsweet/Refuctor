/**
 * The files a Python project gains: relays, modules that only pass another module's names on,
 * which imports now go through; and forgotten backups, copies of modules nothing imports.
 *
 * A relay sits in the package of the module it leads to and takes the same names from it,
 * `from .cart import total, Cart`, or `from .cart import *` when that takes them all; the import
 * that went straight to cart now names the relay. The importer gets the same objects, cart runs
 * when it did, and nothing's `__module__` changes. Importing a submodule sets an attribute of its
 * package, so a relay's name is one no file of the project uses for anything, and a relay goes
 * into no package that hides behind `__getattr__` or `__dir__`, or that someone imports `*` from
 * with no `__all__` to say what that takes. Modules on a cycle of imports get no relays: half
 * run, they could hand out other names.
 *
 * A backup is a module's final text under a name copies end up with (cart.old.py,
 * cart - 副本.py, cart_backup.py) and a note on top. Its name matches no rule pytest or unittest
 * collect tests by, and neither it nor a folder it adds is any of the project's words, so nothing
 * imports it. Entries, tests and
 * files tools run by name get none.
 */
import type { Places } from '../places.ts';
import type { Pools } from '../pools/types.ts';
import type { Rng } from '../random.ts';
import type { PyLayout } from './entries.ts';
import type { ModuleGraph } from './modules.ts';
import { isUsablePythonName } from './names.ts';
import { fileNameOf, folderOf, inFolder, stemOf } from './paths.ts';
import { moduleLevelNames } from './scopes.ts';
import { STDLIB_MODULES } from './stdlib.ts';
import { fieldOf, namedChildren, type PyNode, textOf, walk } from './tree.ts';
import type { PyTuning } from './tuning.ts';

/** Numbered names tried after the drawn one is taken. */
const VARIANTS = 5;
/** Copies Python projects end up with besides those of JavaScript's. */
const PYTHON_COPIES = ['{name}_backup', '{name}_v2_final', '{name}_copy'];
/** File names pytest and unittest collect tests from by default. */
export const TEST_NAME = /^test|_tests?\.py$/i;
/** Config that has pytest collect other files: its own patterns, or doctests in every module. */
const COLLECTS_MORE = /\bpython_files\b|doctest-modules|doctest_modules/;
const CONFIGS = /(?:^|\/)(?:pyproject\.toml|setup\.cfg|tox\.ini|pytest\.ini)$/;
/** A shebang, and an encoding declaration, which must stay on the first two lines. */
const HEAD_LINE = /^(?:#!|[ \t\f]*#.*?coding[:=])/;

export interface NewFile {
  path: string;
  /** The file it is for: the importer a relay serves, the module a backup copies. */
  from: string;
  code: string;
}

export interface Relayed {
  /** The importer's code with its imports pointing at the relays. */
  code: string;
  /** The edits that make that code of the importer's source. */
  edits: { start: number; end: number; text: string }[];
  relays: NewFile[];
  changes: number;
}

/** Everything the project shares that relays and backups must keep clear of. */
export interface NewFileContext {
  graph: ModuleGraph;
  layout: PyLayout;
  places: Places;
  /** Every word of every file of the project. */
  words: ReadonlySet<string>;
  /** Modules a tool generated, which stay as they are, and where they are. */
  generated: ReadonlySet<string>;
  /** How far the level goes (`tuning.ts`). */
  tuning: PyTuning;
  pools: Pools;
  /** Modules that move, by the path they had: no relay leads to one. */
  moved?: ReadonlyMap<string, unknown>;
  /** Import statements the moves rewrite, which no relay takes. */
  rewritten?: ReadonlySet<PyNode>;
}

/**
 * Whether a module sets `__all__` anywhere, and the names it lists when it sets it once, at its
 * top level, to a list or tuple of plain strings.
 */
export function allOf(source: string, root: PyNode): { has: boolean; names?: Set<string> } {
  const sets: PyNode[] = [];
  walk(root, (node) => {
    const left = node.type.endsWith('assignment') ? fieldOf(node, 'left') : undefined;
    if (left && textOf(source, left) === '__all__') sets.push(node);
  });
  const [only] = sets;
  if (!only) return { has: false };
  const right = fieldOf(only, 'right');
  const top = only.parent?.parent === root;
  if (sets.length > 1 || only.type !== 'assignment' || !top) return { has: true };
  if (right?.type !== 'list' && right?.type !== 'tuple') return { has: true };
  const names = new Set<string>();
  for (const item of namedChildren(right)) {
    const parts = namedChildren(item);
    if (item.type === 'comment') continue;
    if (item.type !== 'string' || parts.some((p) => p.type === 'interpolation'))
      return { has: true };
    names.add(
      parts
        .filter((p) => p.type === 'string_content')
        .map((p) => textOf(source, p))
        .join(''),
    );
  }
  return { has: true, names };
}

/**
 * Whether `from X import *` takes every one of the names from the module X, the target: never,
 * when X's names cannot be told.
 */
function starTakes(graph: ModuleGraph, target: string, names: readonly string[]): boolean {
  const parsed = graph.files.get(target)?.parsed;
  const scopes = graph.scopes(target);
  if (!parsed || !scopes) return false;
  const all = allOf(parsed.source, parsed.root);
  if (all.has) return all.names !== undefined && names.every((n) => all.names?.has(n));
  const bound = moduleLevelNames(parsed.source, scopes);
  return names.every((name) => !name.startsWith('_') && bound.has(name));
}

/** Whether a module defines what hides or lists its attributes another way. */
function hidesAttributes(source: string, root: PyNode): boolean {
  let hides = false;
  for (const statement of root.children) {
    const fn =
      statement.type === 'decorated_definition' ? fieldOf(statement, 'definition') : statement;
    const name = fn?.type === 'function_definition' ? fieldOf(fn, 'name') : undefined;
    if (name && /^__(?:getattr|dir)__$/.test(textOf(source, name))) hides = true;
  }
  return hides;
}

/**
 * The importer's top-level from-imports of the project's modules routed through new relays, at
 * the level's share of them; one or two in a row at summit.
 */
export function relayImports(path: string, ctx: NewFileContext, rng: Rng): Relayed | undefined {
  const share = ctx.tuning.relayFiles.relay;
  const module = ctx.graph.files.get(path);
  if (!share || ctx.layout.frozen || !module?.parsed) return undefined;
  const { source } = module.parsed;
  const edits: { start: number; end: number; text: string }[] = [];
  const relays: NewFile[] = [];
  for (const imported of ctx.graph.fromImports(path)) {
    const edit = relayImport(imported, { path, source, share, relays }, ctx, rng);
    if (edit) edits.push(edit);
  }
  if (edits.length === 0) return undefined;
  let code = source;
  for (const edit of [...edits].sort((a, b) => b.start - a.start))
    code = code.slice(0, edit.start) + edit.text + code.slice(edit.end);
  return { code, edits, relays, changes: edits.length };
}

type FromImport = ReturnType<ModuleGraph['fromImports']>[number];

/** The importer relays are drawn for, and the relays drawn so far. */
interface Importer {
  path: string;
  source: string;
  /** How likely an import is to go through relays. */
  share: number;
  relays: NewFile[];
}

/**
 * Sends one `from X import ...` through a chain of relays next to X, as the draws say: the edit
 * that makes the import name the last of them, if any was made.
 */
function relayImport(
  imported: FromImport,
  importer: Importer,
  ctx: NewFileContext,
  rng: Rng,
): { start: number; end: number; text: string } | undefined {
  const { target, names, top, node } = imported;
  if (!top || !target || names.includes('*') || ctx.rewritten?.has(node)) return undefined;
  const there = ctx.graph.files.get(target);
  const folder = folderOf(target);
  if (!there?.parsed || !relayable(target, folder, ctx) || !rng.chance(importer.share))
    return undefined;
  const moduleNode = fieldOf(node, 'module_name') as PyNode;
  const written = textOf(importer.source, moduleNode).replace(/\s/g, '');
  const star = starTakes(ctx.graph, target, names);
  const most = ctx.tuning.relayFiles.depth;
  const depth = most > 1 ? 1 + rng.int(most) : 1;
  let next = there.init ? '.' : `.${stemOf(target)}`;
  let stem: string | undefined;
  for (let i = 0; i < depth; i++) {
    const drawn = rng.pick(ctx.pools.files.relays);
    // Drawn every time, found or not, so the draws for the next import stay where they were.
    const found = numberedStems(drawn).find(
      (s) => usable(s, ctx) && ctx.places.free(inFolder(folder, `${s}.py`)),
    );
    if (!found) continue;
    const relayPath = inFolder(folder, `${found}.py`);
    ctx.places.take(relayPath);
    // A relay passes on a relay's names by name, unless they are all public.
    const all = i === 0 ? star : names.every((n) => !n.startsWith('_'));
    const list = all ? '*' : names.join(', ');
    importer.relays.push({
      path: relayPath,
      from: importer.path,
      code: `from ${next} import ${list}\n`,
    });
    next = `.${found}`;
    stem = found;
  }
  if (!stem) return undefined;
  const text = there.init
    ? `${written}${written.endsWith('.') ? '' : '.'}${stem}`
    : written.replace(/[^.]+$/, stem);
  return { start: moduleNode.start, end: moduleNode.end, text };
}

/** The variants of a stem that ends in a digit, which another digit would make a version. */
const WORDED = ['_new', '_bak', '_old', '_copy'];

/**
 * The stem and its numbered variants: zhongzhuan, zhongzhuan2, zhongzhuan3. A stem that ends in a
 * digit gets words instead, v2_new and v2_bak, as v22 would read as version 22.
 */
export const numberedStems = (stem: string) => [
  stem,
  ...(/\d$/.test(stem)
    ? WORDED.slice(0, VARIANTS - 1).map((word) => `${stem}${word}`)
    : Array.from({ length: VARIANTS - 1 }, (_, i) => `${stem}${i + 2}`)),
];

/** A name a new module may have: one nothing in the project says, nor the standard library. */
export const usable = (stem: string, ctx: NewFileContext) =>
  isUsablePythonName(stem) && !ctx.words.has(stem) && !STDLIB_MODULES.has(stem);

/**
 * Whether the module's package may hold a relay to it: one that may take new modules, where the
 * module stays, and that the module is on no cycle of imports with.
 */
function relayable(target: string, folder: string, ctx: NewFileContext): boolean {
  if (ctx.graph.inCycle(target) || ctx.moved?.has(target)) return false;
  return holdsNewModules(folder, ctx);
}

/**
 * Whether a folder's package may take new modules, which become its attributes once imported: a
 * regular package, not an import root, whose attributes nothing hides or lists.
 */
export function holdsNewModules(folder: string, ctx: NewFileContext): boolean {
  const init = ctx.graph.files.get(inFolder(folder, '__init__.py'));
  if (!init?.parsed || !init.name) return false;
  const { source, root } = init.parsed;
  if (hidesAttributes(source, root)) return false;
  // `from package import *` with no __all__ would take the relay too.
  if (allOf(source, root).has) return true;
  for (const path of ctx.graph.files.keys())
    for (const imported of ctx.graph.fromImports(path))
      if (imported.target === init.path && imported.names.includes('*')) return false;
  return true;
}

/** A copy's path by one of the pool's patterns: `{name}` is the stem, `{file}` the whole name. */
function copyPath(path: string, pattern: string): string {
  const name = pattern.includes('{file}')
    ? pattern.replace('{file}', fileNameOf(path))
    : `${pattern.replace('{name}', stemOf(path))}${fileNameOf(path).slice(stemOf(path).length)}`;
  return inFolder(folderOf(path), name);
}

/** Whether pytest is told to collect more than its usual test files, which a copy could be. */
export function collectsMore(files: readonly { path: string; code: string }[]): boolean {
  return files.some(({ path, code }) => CONFIGS.test(path) && COLLECTS_MORE.test(code));
}

/**
 * Whether a copy's path says a name the project uses: its stem, or a folder it adds, which an
 * import of that name would find as a namespace package.
 */
function namesUsed(copy: string, path: string, ctx: NewFileContext): boolean {
  const folder = folderOf(path);
  const added = copy.slice(folder ? folder.length + 1 : 0).split('/');
  return added.some((part, i) => ctx.words.has(i === added.length - 1 ? stemOf(part) : part));
}

/** Whether a module has a relative import, which a copy in another folder would break. */
function importsRelatively(root: PyNode): boolean {
  let relative = false;
  walk(root, (node) => {
    relative ||= node.type === 'relative_import';
  });
  return relative;
}

/**
 * A forgotten backup of the module, at the level's share of the modules that may have one: `code`
 * is the module as it ends up, which the copy takes with a note on top, beside where it ends up,
 * `at`.
 */
export function backupOf(
  path: string,
  code: string,
  ctx: NewFileContext,
  rng: Rng,
  at = path,
): NewFile | undefined {
  const share = ctx.tuning.deadFiles;
  const module = ctx.graph.files.get(path);
  if (!share || ctx.layout.frozen || !module?.parsed || module.init) return undefined;
  if (
    ctx.layout.entries.has(path) ||
    ctx.layout.tests.has(path) ||
    fileNameOf(path) === '__main__.py'
  )
    return undefined;
  if (!rng.chance(share)) return undefined;
  // The drawn pattern first, then the others in order.
  const copies = [...ctx.pools.files.copies, ...PYTHON_COPIES];
  const drawn = rng.int(copies.length);
  const order = copies.map((_, i) => copies[(drawn + i) % copies.length] as string);
  const relative = importsRelatively(module.parsed.root);
  const copy = order
    .filter((pattern) => !(relative && pattern.includes('/')))
    .map((pattern) => copyPath(at, pattern))
    .find((p) => !TEST_NAME.test(fileNameOf(p)) && !namesUsed(p, at, ctx) && ctx.places.free(p));
  const note = rng.pick(ctx.pools.files.copyNotes);
  if (!copy) return undefined;
  ctx.places.take(copy);
  const lines = code.split('\n');
  let line = 0;
  while (line < 2 && HEAD_LINE.test(lines[line] ?? '')) line++;
  lines.splice(line, 0, `# ${note}`);
  return { path: copy, from: path, code: lines.join('\n') };
}
