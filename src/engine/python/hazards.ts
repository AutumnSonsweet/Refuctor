/**
 * What keeps names from being followed safely. Code that reaches variables by name while it runs
 * (eval, frames, the table of loaded modules) makes the whole file blind, and renames skip it.
 * Some variables must keep their names though the rest of the file is clear: one named in a
 * string, one an f-string prints by name, functions when the code reads their names, and names
 * a class reaches through name mangling.
 */
import type { Words } from './analysis.ts';
import { type Binding, nameOf, type Scope, type Scopes, type Variable } from './scopes.ts';
import {
  fieldOf,
  hasToken,
  importedModules,
  literalText,
  namedChildren,
  type PyNode,
  textOf,
  walk,
} from './tree.ts';

/** Builtins that read or write variables by name. */
const BLIND_BUILTINS = new Set([
  'eval',
  'exec',
  'compile',
  'globals',
  'locals',
  '__import__',
  'breakpoint',
  '__builtins__',
]);
/** Builtins that list the caller's variables when called with nothing. */
const BLIND_WITHOUT_ARGUMENTS = new Set(['vars', 'dir']);
/** Modules whose use alone can reach frames, source text or builtins by name. */
const BLIND_MODULES = new Set(['inspect', 'builtins']);
/**
 * What sys offers that reaches loaded modules or frames, and what reads any of its attributes by
 * name, `sys.__dict__["modules"]`.
 */
const SYS_HOOKS = new Set([
  'modules',
  '_getframe',
  'settrace',
  'setprofile',
  '_current_frames',
  '__dict__',
  '__getattribute__',
]);
/**
 * Attributes of frames, tracebacks, generators and coroutines that lead to variables, and of
 * functions that lead to their code, which lists the names of their variables.
 */
const FRAME_ATTRIBUTES = new Set([
  '__code__',
  'f_locals',
  'f_globals',
  'f_builtins',
  'f_back',
  'f_code',
  'tb_frame',
  'gi_frame',
  'cr_frame',
  'ag_frame',
]);
/** Attributes that read a function's own name, and the logging field that prints it. */
const NAME_READERS = new Set(['__name__', '__qualname__', 'funcName']);
/** What installs an audit hook, which sees a function's name and code set (`keep-names.ts`). */
const AUDIT_HOOK = 'addaudithook';

/**
 * The names an import binding makes hold modules, as the attributes the code reads names from:
 * `a`, `a.b` and `a.b.c` for the `a` of `import a.b.c`; `c` for `import d as c`; for a name a
 * from-import binds, the name, when `modules` says it is a module of the project. Undefined for
 * any other binding.
 */
function modulesHeld(
  source: string,
  binding: Binding,
  modules: ReadonlySet<string>,
): string[] | undefined {
  if (binding.kind !== 'import') return undefined;
  const name = nameOf(source, binding.node);
  const parent = binding.node.parent;
  const statement = parent?.type === 'aliased_import' ? parent.parent : parent?.parent;
  if (statement?.type === 'import_statement') {
    if (parent?.type === 'aliased_import') return [name];
    const parts = namedChildren(parent as PyNode).map((part) => nameOf(source, part));
    return parts.map((_, i) => parts.slice(0, i + 1).join('.'));
  }
  return modules.has(name) ? [name] : undefined;
}

/**
 * Whether an expression surely holds a module, as the name it starts with is bound only by
 * imports of modules (`modulesHeld`), and the attributes after it lead through modules those
 * imports name: `json` after `import json`, `a.b` after `import a.b`.
 */
function holdsModule(
  source: string,
  node: PyNode,
  scopes: Scopes | undefined,
  modules: ReadonlySet<string>,
): boolean {
  const parts: string[] = [];
  let head: PyNode | undefined = node;
  while (head?.type === 'attribute') {
    const attribute = fieldOf(head, 'attribute');
    if (!attribute) return false;
    parts.unshift(nameOf(source, attribute));
    head = fieldOf(head, 'object');
  }
  const variable = head?.type === 'identifier' ? scopes?.variableAt.get(head) : undefined;
  if (!head || !variable || variable.bindings.length === 0) return false;
  const chain = [nameOf(source, head), ...parts].join('.');
  const held = variable.bindings.map((binding) => modulesHeld(source, binding, modules));
  return held.every((chains) => chains !== undefined) && held.some((c) => c?.includes(chain));
}

/**
 * Whether the attribute reads a function's name, as far as anyone can tell: not the name of a
 * class, `x.__class__.__name__`, `type(x).__name__` or `cls.__name__`, which keep their names,
 * nor of a module the code holds by importing it (`holdsModule`).
 */
function readsFunctionName(
  source: string,
  node: PyNode,
  scopes: Scopes | undefined,
  modules: ReadonlySet<string>,
): boolean {
  const attribute = fieldOf(node, 'attribute');
  if (!attribute || !NAME_READERS.has(textOf(source, attribute))) return false;
  const object = fieldOf(node, 'object');
  if (object && holdsModule(source, object, scopes, modules)) return false;
  if (object?.type === 'attribute') {
    const inner = fieldOf(object, 'attribute');
    return !inner || textOf(source, inner) !== '__class__';
  }
  if (object?.type === 'call') {
    const callee = fieldOf(object, 'function');
    return callee?.type !== 'identifier' || textOf(source, callee) !== 'type';
  }
  return object?.type !== 'identifier' || textOf(source, object) !== 'cls';
}

const TYPE_PARAMETERS = 'uses type parameters (Python 3.12)';

const WORD = /[\p{ID_Start}_][\p{ID_Continue}]*/gu;

/** Whether a builtin is called with no arguments at all. */
function calledBare(node: PyNode): boolean {
  const call = node.parent;
  if (call?.type !== 'call' || fieldOf(call, 'function') !== node) return false;
  const args = fieldOf(call, 'arguments');
  return !args || namedChildren(args).every((child) => child.type === 'comment');
}

/** The names `from sys import ...` brings in. */
function namesTakenFrom(source: string, node: PyNode): string[] {
  return node.children
    .filter((child) => child.field === 'name')
    .map((name) =>
      textOf(source, name.type === 'aliased_import' ? (fieldOf(name, 'name') ?? name) : name),
    );
}

function nodeReason(source: string, node: PyNode): string | undefined {
  switch (node.type) {
    case 'type_alias_statement':
      return TYPE_PARAMETERS;
    case 'type_parameter':
      // `list[int]` in an annotation is a type_parameter too; only `def f[T]` declares one.
      return node.field === 'type_parameters' ? TYPE_PARAMETERS : undefined;
    case 'attribute':
      return attributeReason(source, node);
    case 'call':
      return getattrReason(source, node);
    case 'import_statement':
    case 'import_from_statement':
      return importReason(source, node);
  }
  return undefined;
}

function attributeReason(source: string, node: PyNode): string | undefined {
  const attribute = fieldOf(node, 'attribute');
  const object = fieldOf(node, 'object');
  const name = attribute ? textOf(source, attribute) : '';
  if (FRAME_ATTRIBUTES.has(name)) return `reads ${name}`;
  if (object && textOf(source, object) === 'sys' && SYS_HOOKS.has(name)) return `uses sys.${name}`;
  return undefined;
}

/** `getattr(sys, "modules")`, or with a name worked out, which may be any of `SYS_HOOKS`. */
function getattrReason(source: string, node: PyNode): string | undefined {
  const callee = fieldOf(node, 'function');
  const args = fieldOf(node, 'arguments');
  if (!callee || !args || textOf(source, callee) !== 'getattr') return undefined;
  const [object, name] = namedChildren(args).filter((arg) => arg.type !== 'comment');
  if (!object || !name || textOf(source, object) !== 'sys') return undefined;
  const written = literalText(source, name);
  if (written === undefined) return 'reads sys by a name worked out';
  return SYS_HOOKS.has(written) ? `uses sys.${written}` : undefined;
}

function importReason(source: string, node: PyNode): string | undefined {
  const modules = importedModules(source, node);
  const blind = modules.find((module) => BLIND_MODULES.has(module));
  if (blind) return `imports ${blind}`;
  if (node.type !== 'import_from_statement' || modules[0] !== 'sys') return undefined;
  const hook = namesTakenFrom(source, node).find((name) => SYS_HOOKS.has(name));
  return hook && `imports sys.${hook}`;
}

/** Why no name in the file can be followed safely, if that is so. */
export function blindReason(source: string, root: PyNode, scopes: Scopes): string | undefined {
  for (const node of scopes.unbound) {
    const name = nameOf(source, node);
    if (BLIND_BUILTINS.has(name)) return `uses ${name}`;
    if (BLIND_WITHOUT_ARGUMENTS.has(name) && calledBare(node)) return `calls ${name}()`;
  }
  let reason: string | undefined;
  walk(root, (node) => {
    reason ??= nodeReason(source, node);
  });
  return reason;
}

/** A string that is a statement of its own does nothing with its words: docstrings and the like. */
function standalone(node: PyNode): boolean {
  const parent = node.parent?.type === 'concatenated_string' ? node.parent.parent : node.parent;
  return parent?.type === 'expression_statement' && namedChildren(parent).length === 1;
}

/** Every word in the text of strings that do something, as code could name a variable. */
export function stringWords(source: string, root: PyNode): Set<string> {
  const words = new Set<string>();
  walk(root, (node) => {
    if (node.type !== 'string_content' || !node.parent || standalone(node.parent)) return;
    for (const word of textOf(source, node).match(WORD) ?? []) words.add(word.normalize('NFKC'));
  });
  return words;
}

/** Nodes that hold assignment targets, as `a, (b.c, *d)` does. */
const TARGET_LISTS = new Set([
  'pattern_list',
  'tuple_pattern',
  'list_pattern',
  'list_splat_pattern',
  'tuple',
  'list',
  'parenthesized_expression',
  'expression_list',
  'list_splat',
]);

/** The attributes a target sets on something other than `self` or `cls`, by name. */
function attributesSet(source: string, target: PyNode, out: Set<string>): void {
  if (TARGET_LISTS.has(target.type)) {
    for (const part of namedChildren(target)) attributesSet(source, part, out);
    return;
  }
  const object = target.type === 'attribute' ? fieldOf(target, 'object') : undefined;
  const attribute = target.type === 'attribute' ? fieldOf(target, 'attribute') : undefined;
  if (!object || !attribute) return;
  const owner = object.type === 'identifier' ? textOf(source, object) : '';
  if (owner !== 'self' && owner !== 'cls') out.add(textOf(source, attribute).normalize('NFKC'));
}

/**
 * The words a module gives the rest of its project, which may name another module's names: those
 * of its strings, as `mock.patch("shop.cart.total")` has them; the attributes it assigns or
 * deletes on anything but `self` and `cls`, as `cart.total = fake` replaces another module's
 * function, which the calls inside that module must keep reaching; and the attributes it reads
 * names with, as `handler.__name__` may read the name of a function another module defines.
 */
export function wordsForOthers(
  source: string,
  root: PyNode,
  scopes: Scopes | undefined,
  modules: ReadonlySet<string> = new Set(),
): Set<string> {
  const words = stringWords(source, root);
  walk(root, (node) => {
    if (node.type === 'assignment' || node.type === 'augmented_assignment') {
      const left = fieldOf(node, 'left');
      if (left) attributesSet(source, left, words);
    } else if (node.type === 'delete_statement') {
      for (const target of namedChildren(node)) attributesSet(source, target, words);
    } else if (node.type === 'attribute' && readsFunctionName(source, node, scopes, modules)) {
      words.add(textOf(source, fieldOf(node, 'attribute') as PyNode));
    }
  });
  return words;
}

/** `_Cart__total` for each `__total` written inside class Cart, as CPython mangles it. */
function mangledNames(source: string, scopes: Scopes): Set<string> {
  const names = new Set<string>();
  for (const scope of scopes.all) {
    if (scope.kind !== 'class') continue;
    const name = fieldOf(scope.node, 'name');
    const owner = name ? nameOf(source, name).replace(/^_+/, '') : '';
    if (!owner) continue;
    walk(scope.node, (node) => {
      const text = node.type === 'identifier' ? nameOf(source, node) : '';
      if (text.startsWith('__') && !text.endsWith('__')) names.add(`_${owner}${text}`);
    });
  }
  return names;
}

/** The variable a function or class scope's definition binds, as the scope around it sees it. */
function definedBy(scopes: Scopes, scope: Scope): Variable | undefined {
  const name = fieldOf(scope.node, 'name');
  return name && scopes.variableAt.get(name);
}

/** How a class body reaches the function under the one decorator a method may have. */
const HELD_BY = new Map([
  ['staticmethod', '.__func__'],
  ['classmethod', '.__func__'],
  ['property', '.fget'],
]);

/**
 * How the body of a class, right after a method's one definition, reaches the function: by the
 * method's name, through `__func__` under `staticmethod` and `classmethod`, through `fget` under
 * `property`. Undefined under any other decorator, or more than one, which may keep the function
 * where nothing can find it or make another; and where the class or the module binds the
 * decorator's name to something else.
 */
export function heldBy(source: string, scopes: Scopes, method: Variable): string | undefined {
  const [binding, ...rest] = method.bindings;
  const definition = binding?.kind === 'function' ? binding.definition : undefined;
  if (!definition || rest.length > 0) return undefined;
  const decorated = definition.parent;
  if (decorated?.type !== 'decorated_definition') return method.name;
  const decorators = namedChildren(decorated).filter((node) => node.type === 'decorator');
  const [expression] = decorators.length === 1 ? namedChildren(decorators[0] as PyNode) : [];
  if (expression?.type !== 'identifier') return undefined;
  const name = textOf(source, expression);
  const access = HELD_BY.get(name);
  if (!access || method.scope.variables.has(name) || scopes.module.variables.has(name)) {
    return undefined;
  }
  return `${method.name}${access}`;
}

/**
 * Whether a rename of the function could put its name back where Python keeps it, as
 * `keep-names.ts` does: right after the one definition of the outermost function it is in, or
 * itself, for that function and for every function defined in it, however deep. Classes may
 * stand between them: the outermost function is then a method, whose class body reaches it by
 * name (`heldBy`). What a decorator got hold of before is out of reach, at module level.
 */
function namePutBack(source: string, scopes: Scopes, variable: Variable): boolean {
  if (variable.scope.kind === 'class') return false;
  let top: Variable = variable;
  for (let scope = variable.scope; scope.kind !== 'module'; scope = scope.parent as Scope) {
    if (scope.kind !== 'function' && scope.kind !== 'class') return false;
    const bound = definedBy(scopes, scope);
    if (!bound || (scope.kind === 'class' && bound.bindings.length !== 1)) return false;
    if (scope.kind === 'function') top = bound;
  }
  if (top.occurrences.some((node) => node.parent?.type === 'global_statement')) return false;
  if (top.scope.kind !== 'module') return heldBy(source, scopes, top) !== undefined;
  const [binding, ...rest] = top.bindings;
  const definition = binding?.kind === 'function' ? binding.definition : undefined;
  return (
    definition !== undefined &&
    rest.length === 0 &&
    definition.parent?.type !== 'decorated_definition'
  );
}

/**
 * Whether a function defines a class, however deep: the class's `__qualname__`, which its repr
 * and a dataclass's print, holds the function's name, `make.<locals>.Point`.
 */
function enclosesClass(variable: Variable): boolean {
  return variable.bindings.some(({ kind, definition }) => {
    let found = false;
    if (kind === 'function' && definition)
      walk(definition, (node) => {
        found ||= node.type === 'class_definition';
      });
    return found;
  });
}

/**
 * Marks the variables that must keep their names, with the reason. `namesKept`: whether the
 * functions frozen only because the code reads function names may be renamed and their names put
 * back, which a project that installs an audit hook (`sys.addaudithook`) rules out, as putting
 * them back sets attributes the hook sees.
 */
export function freezeHazards(
  source: string,
  root: PyNode,
  scopes: Scopes,
  words: Words,
  modules: ReadonlySet<string> = new Set(),
  namesKept = true,
): void {
  const found = findingsOf(source, root, scopes, modules);
  freezeShown(scopes, words, found);
  const shown: NamesShown = {
    source,
    scopes,
    read: found.namesRead || [...NAME_READERS].some((name) => words.has(name)),
    putBack: !found.hooked && namesKept && !words.has(AUDIT_HOOK) && !found.starImport,
    mangled: mangledNames(source, scopes),
  };
  for (const variable of scopes.all.flatMap((scope) => [...scope.variables.values()])) {
    keepFunctionName(variable, shown);
    if (variable.name.startsWith('__')) freeze(variable, 'a special or private name');
    if (shown.mangled.has(variable.name)) freeze(variable, 'a class reaches it by a mangled name');
  }
}

/**
 * Freezes what a module shows by name: a module variable a string names, what an f-string prints
 * by name, what annotations kept as text name, and every module variable under a star import.
 */
function freezeShown(scopes: Scopes, words: Words, found: Findings): void {
  for (const variable of scopes.module.variables.values()) {
    if (words.has(variable.name)) freeze(variable, 'named in a string');
  }
  for (const node of found.printed) freezeInside(scopes, node, 'printed by name in an f-string');
  // `from __future__ import annotations` keeps annotations as their source text.
  const kept = found.textAnnotations ? found.annotations : [];
  for (const node of kept) freezeInside(scopes, node, 'named in an annotation kept as text');
  // A star import may bind any name in the module, a new one included.
  if (!found.starImport) return;
  for (const variable of scopes.module.variables.values()) {
    freeze(variable, 'the module imports names with *');
  }
}

/** How the names of a module's functions show (`keepFunctionName`). */
interface NamesShown {
  readonly source: string;
  readonly scopes: Scopes;
  /** Whether the code reads function names. */
  readonly read: boolean;
  /** Whether a name may be put back (`namePutBack`): no audit hook and no star import. */
  readonly putBack: boolean;
  /** The names a class reaches by mangled names. */
  readonly mangled: ReadonlySet<string>;
}

/**
 * Has a function whose name shows, where the code reads function names or a class in it shows
 * it, get its name put back after a rename, or keep it.
 */
function keepFunctionName(variable: Variable, shown: NamesShown): void {
  if (!variable.bindings.some((binding) => binding.kind === 'function')) return;
  if (!shown.read && !enclosesClass(variable)) return;
  // A reason found earlier keeps the function's name for good.
  const putBack =
    shown.putBack &&
    variable.fixed === undefined &&
    !variable.name.startsWith('__') &&
    !shown.mangled.has(variable.name) &&
    namePutBack(shown.source, shown.scopes, variable);
  if (putBack) variable.nameRead = true;
  else freeze(variable, shown.read ? 'the code reads function names' : CLASS_SHOWS);
}

const CLASS_SHOWS = 'a class in it shows its name';

function freeze(variable: Variable, reason: string): void {
  variable.fixed ??= reason;
}

function freezeInside(scopes: Scopes, node: PyNode, reason: string): void {
  walk(node, (inner) => {
    const variable = scopes.variableAt.get(inner);
    if (variable) freeze(variable, reason);
  });
}

/** What one walk over a module finds that keeps names (`freezeHazards`). */
interface Findings {
  /** Whether the code reads a function's name (`readsFunctionName`). */
  namesRead: boolean;
  /** Whether it names `addaudithook`. */
  hooked: boolean;
  starImport: boolean;
  /** Whether `from __future__ import annotations` keeps annotations as text. */
  textAnnotations: boolean;
  readonly annotations: PyNode[];
  /** The f-string fields that print what they show by name, `{x=}`. */
  readonly printed: PyNode[];
}

function findingsOf(
  source: string,
  root: PyNode,
  scopes: Scopes,
  modules: ReadonlySet<string>,
): Findings {
  const found: Findings = {
    namesRead: false,
    hooked: false,
    starImport: false,
    textAnnotations: false,
    annotations: [],
    printed: [],
  };
  walk(root, (node) => {
    switch (node.type) {
      case 'interpolation':
        if (hasToken(node, '=')) found.printed.push(node);
        break;
      case 'attribute':
        found.namesRead ||= readsFunctionName(source, node, scopes, modules);
        break;
      case 'identifier':
        found.hooked ||= textOf(source, node) === AUDIT_HOOK;
        break;
      case 'wildcard_import':
        found.starImport = true;
        break;
      case 'future_import_statement':
        found.textAnnotations ||= /\bannotations\b/.test(textOf(source, node));
        break;
      case 'type':
        found.annotations.push(node);
        break;
    }
  });
  return found;
}
