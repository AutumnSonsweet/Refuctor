/**
 * Which functions may be running more than once at a time, found on a graph of the module that
 * errs towards seeing recursion, as the JavaScript engine's does. Its nodes are every `def`,
 * lambda and class, and two that stand for many functions at once. A function leads to:
 * - every function, lambda or class defined in it, and a class to its methods and the classes
 *   here it derives from (any other base or metaclass but a builtin leads to the escape below);
 * - every function, lambda or class it names, called or not, since one handed along may be
 *   called by whatever gets it;
 * - every method named `m`, for each `.m` it reads, every definition a class body assigns to `m`
 *   (`m = property(f)`, `m = f`), every class for `.__class__`, and every method named `keys` for
 *   each `**x` that unpacks a mapping, which calls it. A call `x.m()` leads nowhere
 *   else, as in the JavaScript engine, but for the cases below: a library that calls back a
 *   function it was handed earlier, as event dispatch and visitors do, is not seen;
 * - every function that escapes, when it calls what the graph cannot follow: a parameter, an
 *   import or any other name not bound to a definition here, a subscript, the result of a call,
 *   a decorator that is no builtin, or an attribute whose code may call back into this module: of
 *   one of the program's own modules (`import b; b.g()`), or one another module of the program
 *   defines a function or method by (`x.visit()`, where some other module has a visit). So does
 *   a function that hands what may be such a function (anything but literals, lambdas,
 *   definitions and builtins) to a call that may call it out of sight: a method of something the
 *   graph cannot see, or the argument of map, filter, sorted's key and the like that the builtin
 *   calls. A method of a literal, or of a function's local bound once to a literal list, dict,
 *   set or string, calls nothing it is handed (but `sort(key=)` and `update`), and a function of
 *   the standard library in `STDLIB_CALLS` only the arguments listed there, `re.sub`'s repl for
 *   one; calling it by a name imported from there is no escape either. Whatever calls back only by
 *   special methods (`str(x)`, `"".join(x)`) leads on through every function Python may call on
 *   its own, below.
 *   A function escapes when code may reach it other than by a direct call of its name:
 *   methods and classes, lambdas not called on the spot, functions used as values or decorated,
 *   and module-level ones whose name some string, or a module of the program that imports this
 *   one, spells, or any of a file read alone, which any module may import: as each module has a
 *   graph of its own, a call from one into another and back goes through the escape on each side;
 * - every function Python may call on its own: special methods but those that build an
 *   instance (naming the class leads to them), decorated methods such as properties, functions a
 *   class body wraps as one (`depth = property(f)`), and the bodies of generators and coroutines,
 *   which run whenever something iterates or awaits them.
 *
 * A function on a cycle may recurse. Not on the graph: the function god-function made, which
 * runs the body of one of the functions it took on each call, and took none that could recurse;
 * with all their bodies in one node, it would close cycles the code does not have. Not followed:
 * a lazy iterator (`map`, a generator expression) handed out of the function that made it calls
 * its functions from wherever it is iterated.
 */
import { cycles } from '../cycles.ts';
import { isPythonBuiltin } from './names.ts';
import type { Binding, Scopes, Variable } from './scopes.ts';
import { STDLIB_MODULES } from './stdlib.ts';
import {
  classAround,
  fieldOf,
  hasToken,
  namedChildren,
  type PyNode,
  textOf,
  walk,
} from './tree.ts';

/** Stands for every function that code the engine cannot follow may call. */
const ESCAPED = Symbol('escaped');
/** Stands for every function Python may call on its own. */
const IMPLICIT = Symbol('implicit');
type Node = PyNode | typeof ESCAPED | typeof IMPLICIT;

/** Builtins that run code given as text, which may call anything. */
const RUNS_TEXT = new Set(['eval', 'exec']);
/**
 * Builtins that call what they are handed, or a method of it that is no special method, by the
 * place or the keyword of that argument: the others reach code of the program only by special
 * methods, which Python calls on its own. `dict(x)` calls `x.keys()`.
 */
const CALLS_BACK = new Map<string, number | string>([
  ['map', 0],
  ['filter', 0],
  ['iter', 0],
  ['dict', 0],
  ['sorted', 'key'],
  ['min', 'key'],
  ['max', 'key'],
  // print() calls file.write(), open() its opener.
  ['print', 'file'],
  ['open', 'opener'],
]);
/**
 * Functions of the standard library, by the name they have there, that call nothing they are
 * handed but the arguments listed, by place or keyword, and special methods, which Python calls on
 * its own: `re.sub` calls a function given as repl, `json.dumps` its default and cls.
 */
const STDLIB_CALLS = new Map<string, readonly (number | string)[]>([
  ...['fspath', 'getcwd', 'getenv', 'listdir', 'getpid', 'urandom', 'cpu_count', 'stat'].map(
    (name): [string, number[]] => [`os.${name}`, []],
  ),
  ...['match', 'search', 'fullmatch', 'split', 'findall', 'finditer', 'compile', 'escape'].map(
    (name): [string, number[]] => [`re.${name}`, []],
  ),
  ['re.sub', [1, 'repl']],
  ['re.subn', [1, 'repl']],
  ['json.dumps', ['default', 'cls']],
  [
    'json.loads',
    ['cls', 'object_hook', 'object_pairs_hook', 'parse_float', 'parse_int', 'parse_constant'],
  ],
  ['string.capwords', []],
]);
/** Modules of the standard library none of whose functions call what they are handed. */
const NEVER_CALLS = new Set(['math', 'cmath', 'os.path', 'posixpath', 'ntpath']);
/** Methods of a list, dict or set that call what they are handed: `sort(key=)`, `update(x)`. */
const CALLING_METHODS = new Set(['sort', 'update']);
/** Literals a name may be bound to, whose methods call nothing but `CALLING_METHODS`. */
const CONTAINERS = new Set(['list', 'dictionary', 'set', 'string', 'concatenated_string']);
/** Values the graph knows hold no function: literals, which no call can call. */
const LITERALS = new Set([
  'string',
  'concatenated_string',
  'integer',
  'float',
  'true',
  'false',
  'none',
  'ellipsis',
]);
/**
 * Values made of others: literals that hold them, which a call handed one may call, and operators,
 * which give back one of them or what their special methods make of them.
 */
const MADE_OF = new Set([
  'list',
  'tuple',
  'set',
  'dictionary',
  'pair',
  'expression_list',
  'binary_operator',
  'unary_operator',
  'boolean_operator',
  'conditional_expression',
]);
/** Operators that give back True or False. */
const TRUTH = new Set(['comparison_operator', 'not_operator']);
/** Special methods only building an instance calls: naming the class leads to them. */
const CONSTRUCTION = new Set(['__init__', '__new__']);

const isFunction = (node: PyNode) => node.type === 'function_definition' || node.type === 'lambda';
const isDefinition = (node: PyNode) => isFunction(node) || node.type === 'class_definition';
const isSpecial = (name: string) => name.length > 4 && name.startsWith('__') && name.endsWith('__');
const isDecorated = (definition: PyNode) => definition.parent?.type === 'decorated_definition';

/** The function or lambda whose call runs the node: a class body runs in the code around it. */
function ownerOf(node: PyNode): PyNode | undefined {
  for (let at = node.parent; at; at = at.parent) if (isFunction(at)) return at;
  return undefined;
}

/** The definition right around a definition, if any: a class holds its methods. */
function holderOf(node: PyNode): PyNode | undefined {
  for (let at = node.parent; at; at = at.parent) if (isDefinition(at)) return at;
  return undefined;
}

/** The node, out of any parentheses around it. */
function outermost(node: PyNode): PyNode {
  let at = node;
  while (at.parent?.type === 'parenthesized_expression') at = at.parent;
  return at;
}

/** The expression in a node, through any parentheses around it. */
function innermost(node: PyNode): PyNode {
  let at = node;
  while (at.type === 'parenthesized_expression') {
    const inner = namedChildren(at).find((child) => child.type !== 'comment');
    if (!inner) break;
    at = inner;
  }
  return at;
}

/** Whether the node is what a call calls. */
function isCallee(node: PyNode): boolean {
  const outer = outermost(node);
  return outer.parent?.type === 'call' && fieldOf(outer.parent, 'function') === outer;
}

/** Whether a value is a literal, or a tuple of them, whose methods call nothing they are handed. */
function isLiteral(node: PyNode): boolean {
  const value = innermost(node);
  if (value.type === 'tuple') return namedChildren(value).every(isLiteral);
  return LITERALS.has(value.type);
}

/**
 * The dotted name an import binds a name to: os for `import os.path`, os.path for
 * `import os.path as p`, os.path.join for `from os.path import join`; none for a relative one.
 */
function importedPath(source: string, binding: Binding): string | undefined {
  if (binding.kind !== 'import') return undefined;
  const parent = binding.node.parent;
  const aliased = parent?.type === 'aliased_import';
  const dotted = aliased ? fieldOf(parent, 'name') : parent;
  const statement = aliased ? parent.parent : parent?.parent;
  if (dotted?.type !== 'dotted_name') return undefined;
  const name = textOf(source, dotted).replace(/\s/g, '');
  if (statement?.type === 'import_statement') return aliased ? name : name.split('.')[0];
  const module = statement && fieldOf(statement, 'module_name');
  return module?.type === 'dotted_name'
    ? `${textOf(source, module).replace(/\s/g, '')}.${name}`
    : undefined;
}

/** The arguments of a call, but comments. */
function argumentsOf(call: PyNode): PyNode[] {
  const args = fieldOf(call, 'arguments');
  return args ? namedChildren(args).filter((arg) => arg.type !== 'comment') : [];
}

/**
 * The identifiers a plain `name = lambda ...` binds the lambda to, every one of a chain
 * `a = b = lambda ...`: none when it is bound to no name, undefined when also to something else.
 */
function boundNames(lambda: PyNode): PyNode[] | undefined {
  const names: PyNode[] = [];
  let value = outermost(lambda);
  for (let at = value.parent; at?.type === 'assignment'; at = at.parent) {
    if (fieldOf(at, 'right') !== value) break;
    const left = fieldOf(at, 'left');
    if (left?.type !== 'identifier') return undefined;
    names.push(left);
    value = at;
  }
  return names;
}

/** The identifiers that name a definition (see `boundNames` for a lambda). */
function nameNodes(definition: PyNode): PyNode[] | undefined {
  if (definition.type === 'lambda') return boundNames(definition);
  const name = fieldOf(definition, 'name');
  return name ? [name] : [];
}

/** Whether a function is a generator or a coroutine, whose body runs as it is iterated or awaited. */
function isResumed(fn: PyNode): boolean {
  if (hasToken(fn, 'async')) return true;
  let found = false;
  walk(fn, (node) => {
    found ||= node.type === 'yield' || node.type === 'await';
  });
  return found;
}

/** The definitions a variable may hold, and whether it may hold anything else. */
interface Held {
  readonly definitions: PyNode[];
  readonly other: boolean;
}

/** The graph, as it is gathered. */
class Graph {
  readonly nodes: PyNode[] = [];
  readonly escaping = new Set<PyNode>();
  readonly implicit: PyNode[] = [];
  private readonly links = new Map<PyNode, Set<PyNode>>();
  private readonly reads = new Map<PyNode, Set<string>>();
  private readonly byName = new Map<string, PyNode[]>();
  private readonly unknown = new Set<PyNode>();

  link(from: PyNode | undefined, to: PyNode): void {
    if (!from) return;
    const set = this.links.get(from) ?? new Set();
    set.add(to);
    this.links.set(from, set);
  }

  read(from: PyNode | undefined, name: string): void {
    if (!from) return;
    const set = this.reads.get(from) ?? new Set();
    set.add(name);
    this.reads.set(from, set);
  }

  member(fn: PyNode, name: string): void {
    const fns = this.byName.get(name);
    if (fns) fns.push(fn);
    else this.byName.set(name, [fn]);
  }

  callsUnknown(from: PyNode | undefined): void {
    if (from) this.unknown.add(from);
  }

  edges(node: Node): Node[] {
    if (node === ESCAPED) return [...this.escaping];
    if (node === IMPLICIT) return this.implicit;
    const out: Node[] = [...(this.links.get(node) ?? [])];
    for (const name of this.reads.get(node) ?? []) out.push(...(this.byName.get(name) ?? []));
    if (this.unknown.has(node)) out.push(ESCAPED);
    if (this.implicit.length > 0 && isFunction(node)) out.push(IMPLICIT);
    return out;
  }
}

/** Gathers the graph of one module (see the top of the file). */
class Gatherer {
  readonly graph = new Graph();
  private readonly held = new Map<Variable, Held>();
  private readonly bindings = new Set<PyNode>();
  private readonly unbound: ReadonlySet<PyNode>;
  private readonly source: string;
  private readonly scopes: Scopes;
  private readonly asks: Asks;

  constructor(source: string, scopes: Scopes, asks: Asks) {
    this.source = source;
    this.scopes = scopes;
    this.asks = asks;
    this.unbound = new Set(scopes.unbound);
    for (const scope of scopes.all)
      for (const variable of scope.variables.values())
        for (const binding of variable.bindings) this.bindings.add(binding.node);
  }

  visit(node: PyNode): void {
    if (isDefinition(node)) this.definition(node);
    else if (node.type === 'identifier') this.identifier(node);
    else if (node.type === 'attribute') this.attribute(node);
    else if (node.type === 'call') this.call(node);
    else if (node.type === 'decorator') this.decorator(node);
    else if (node.type === 'assignment') this.classAttribute(node);
    // `{**x}` and `f(**x)` call `x.keys()`, and `__getitem__`, which Python calls on its own.
    else if (node.type === 'dictionary_splat') this.graph.read(ownerOf(node), 'keys');
  }

  private definition(node: PyNode): void {
    const { graph } = this;
    graph.nodes.push(node);
    const holder = holderOf(node);
    graph.link(holder, node);
    const names = nameNodes(node);
    const texts = (names ?? []).map((name) => textOf(this.source, name));
    const decorated = isDecorated(node);
    const method = holder?.type === 'class_definition' && texts.length > 0;
    if (method) for (const text of texts) graph.member(node, text);
    if (method || this.escapes(node, names, decorated)) graph.escaping.add(node);
    const special = texts.some((text) => isSpecial(text) && !CONSTRUCTION.has(text));
    if (isFunction(node) && (special || (method && decorated) || isResumed(node)))
      graph.implicit.push(node);
    if (node.type === 'class_definition') {
      this.bases(node);
      // `x.__class__(n)` builds an instance of any class.
      graph.member(node, '__class__');
    }
  }

  /**
   * A class leads to the classes here it derives from, whose methods build its instances too, and
   * to the escape for any other base or metaclass but a builtin: their code runs as instances are
   * built, and as the class itself is, by the code that defines it, which leads there as well.
   */
  private bases(node: PyNode): void {
    const args = fieldOf(node, 'superclasses');
    for (const arg of args ? namedChildren(args) : []) {
      const metaclass = arg.type === 'keyword_argument' && this.keywordOf(arg) === 'metaclass';
      if (arg.type === 'comment' || (arg.type === 'keyword_argument' && !metaclass)) continue;
      const value = innermost((metaclass && fieldOf(arg, 'value')) || arg);
      if (value.type === 'identifier' && this.knownBase(node, value)) continue;
      this.graph.callsUnknown(node);
      this.graph.callsUnknown(ownerOf(node));
    }
  }

  /**
   * A name a class body assigns, `depth = property(_get_depth)` or `alias = method`: reading it
   * off an instance or the class leads to the definitions the value names. What Python calls on
   * its own leads to them too when the value is a call, as property() or staticmethod() wrap what
   * they get, or the name a special method's (`__str__ = text_of`); naming the class does, for
   * one that builds an instance (`__init__ = setup`).
   */
  private classAttribute(node: PyNode): void {
    const left = fieldOf(node, 'left');
    let value = fieldOf(node, 'right');
    while (value?.type === 'assignment') value = fieldOf(value, 'right');
    const owner = classAround(node);
    if (!owner || left?.type !== 'identifier' || !value) return;
    const name = textOf(this.source, left);
    const implicit = innermost(value).type === 'call' || isSpecial(name);
    for (const definition of this.named(value)) {
      this.graph.member(definition, name);
      if (!isFunction(definition)) continue;
      if (CONSTRUCTION.has(name)) this.graph.link(owner, definition);
      else if (implicit) this.graph.implicit.push(definition);
    }
  }

  /** The definitions the names in an expression may hold. */
  private named(expression: PyNode): PyNode[] {
    const found: PyNode[] = [];
    walk(expression, (inner) => {
      const variable = inner.type === 'identifier' ? this.scopes.variableAt.get(inner) : undefined;
      if (variable) found.push(...this.heldBy(variable).definitions);
    });
    return found;
  }

  /** Whether a base the class names is a builtin or a class here, which the class then leads to. */
  private knownBase(node: PyNode, base: PyNode): boolean {
    const variable = this.scopes.variableAt.get(base);
    if (!variable) return isPythonBuiltin(textOf(this.source, base));
    const held = this.heldBy(variable);
    for (const definition of held.definitions) this.graph.link(node, definition);
    return !held.other;
  }

  /** Whether code may reach a definition other than by calling the name it is bound to. */
  private escapes(node: PyNode, names: PyNode[] | undefined, decorated: boolean): boolean {
    if (node.type === 'class_definition' || decorated) return true;
    if (node.type === 'lambda' && isCallee(node)) return false;
    if (!names?.length) return true;
    return names.some((name) => {
      const variable = this.scopes.variableAt.get(name);
      if (!variable || this.asks.exposed(variable)) return true;
      return variable.occurrences.some((at) => this.isReference(at) && !isCallee(at));
    });
  }

  private isReference(node: PyNode): boolean {
    const parent = node.parent?.type;
    return (
      !this.bindings.has(node) && parent !== 'global_statement' && parent !== 'nonlocal_statement'
    );
  }

  private identifier(node: PyNode): void {
    const owner = ownerOf(node);
    if (!owner) return;
    const variable = this.scopes.variableAt.get(node);
    if (variable) {
      if (!this.isReference(node)) return;
      const held = this.heldBy(variable);
      for (const definition of held.definitions) this.graph.link(owner, definition);
      // A function of the standard library that calls back nothing (`call` looks at its arguments).
      const known = held.other && isCallee(node) && this.stdlibCalls(node) !== undefined;
      if (held.other && isCallee(node) && !known) this.graph.callsUnknown(owner);
    } else if (this.unbound.has(node) && isCallee(node) && this.unknownBuiltin(node)) {
      this.graph.callsUnknown(owner);
    }
  }

  /** Whether a name bound nowhere here may run code the graph cannot follow when called. */
  private unknownBuiltin(node: PyNode): boolean {
    const name = textOf(this.source, node);
    return RUNS_TEXT.has(name) || !isPythonBuiltin(name);
  }

  private attribute(node: PyNode): void {
    const owner = ownerOf(node);
    const name = fieldOf(node, 'attribute');
    const text = name && textOf(this.source, name);
    if (text) this.graph.read(owner, text);
    // `os.path.join` is the standard library's, though another module defines a join.
    const elsewhere =
      text !== undefined && this.asks.definedElsewhere(text) && !this.stdlibCalls(node);
    if (isCallee(node) && (elsewhere || this.onOwnModule(node))) this.graph.callsUnknown(owner);
  }

  /** Whether an attribute is read off one of the program's own modules, as `b.g` or `pkg.b.g`. */
  private onOwnModule(node: PyNode): boolean {
    let object = fieldOf(node, 'object');
    while (object && innermost(object).type === 'attribute')
      object = fieldOf(innermost(object), 'object');
    const root = object && innermost(object);
    const variable = root?.type === 'identifier' ? this.scopes.variableAt.get(root) : undefined;
    return variable !== undefined && this.asks.ownModule(variable);
  }

  private call(node: PyNode): void {
    const callee = fieldOf(node, 'function');
    const inner = callee && innermost(callee);
    const followed = inner?.type === 'identifier' || inner?.type === 'attribute';
    const unknown = !followed && inner?.type !== 'lambda';
    if (unknown || (inner && this.handsOnUnknown(node, inner)))
      this.graph.callsUnknown(ownerOf(node));
  }

  /**
   * Whether a call the graph follows may call, out of sight, a value it is handed that may be a
   * function the graph cannot see (`mayHoldUnknown`): any value, for a method of something the
   * graph cannot see; the one a builtin calls (`CALLS_BACK`). A function here calls what it is
   * handed in its own body, and its own edges say where that leads.
   */
  private handsOnUnknown(call: PyNode, callee: PyNode): boolean {
    const given = argumentsOf(call);
    const known = this.stdlibCalls(callee);
    if (known) return known.some((place) => this.mayCall(given, place));
    if (callee.type === 'attribute')
      return !this.onLiteral(callee) && given.some((arg) => this.mayHoldUnknown(arg));
    const builtin = callee.type === 'identifier' && this.unbound.has(callee);
    const name = builtin ? textOf(this.source, callee) : '';
    // iter(x) iterates x; iter(f, end) calls f.
    const called = name === 'iter' && given.length < 2 ? undefined : CALLS_BACK.get(name);
    return called !== undefined && this.mayCall(given, called);
  }

  /** Whether the argument at a place, or by a keyword, may hold a function the graph cannot see. */
  private mayCall(given: readonly PyNode[], place: number | string): boolean {
    const arg =
      typeof place === 'number'
        ? given[place]
        : given.find((a) => a.type === 'keyword_argument' && this.keywordOf(a) === place);
    return arg !== undefined && this.mayHoldUnknown(arg);
  }

  /** The arguments a function of the standard library calls (`STDLIB_CALLS`), if it is one. */
  private stdlibCalls(callee: PyNode): readonly (number | string)[] | undefined {
    const name = this.stdlibName(callee);
    if (name === undefined) return undefined;
    const module = name.slice(0, name.lastIndexOf('.'));
    return STDLIB_CALLS.get(name) ?? (NEVER_CALLS.has(module) ? [] : undefined);
  }

  /**
   * The name a callee has in the standard library, `os.path.join` for `os.path.join` or for `join`
   * imported from os.path: none but for a name only imports bind, all of one module the program
   * has none of its own by.
   */
  private stdlibName(callee: PyNode): string | undefined {
    const attributes: string[] = [];
    let head: PyNode | undefined = callee;
    while (head?.type === 'attribute') {
      const attribute = fieldOf(head, 'attribute');
      if (!attribute) return undefined;
      attributes.unshift(textOf(this.source, attribute));
      head = fieldOf(head, 'object');
    }
    const variable = head?.type === 'identifier' ? this.scopes.variableAt.get(head) : undefined;
    if (!variable || variable.bindings.length === 0 || this.asks.ownModule(variable))
      return undefined;
    const paths = new Set(variable.bindings.map((binding) => importedPath(this.source, binding)));
    const [path, ...more] = paths;
    if (!path || more.length > 0 || !STDLIB_MODULES.has(path.split('.')[0] as string))
      return undefined;
    return [path, ...attributes].join('.');
  }

  /**
   * Whether a method is one of a literal, or of a function's local bound once to a literal list,
   * dict, set or string, which call nothing they are handed but `CALLING_METHODS`. A name of a
   * module or class may be bound again from outside (`shop.items = Custom()`).
   */
  private onLiteral(callee: PyNode): boolean {
    const object = fieldOf(callee, 'object');
    const name = fieldOf(callee, 'attribute');
    if (!object || !name) return false;
    if (isLiteral(object)) return true;
    const inner = innermost(object);
    const variable = inner.type === 'identifier' ? this.scopes.variableAt.get(inner) : undefined;
    if (variable?.scope.kind !== 'function') return false;
    const [binding, ...more] = variable.bindings;
    const statement = binding?.plain && more.length === 0 ? binding.node.parent : undefined;
    const value = statement ? fieldOf(statement, 'right') : undefined;
    return (
      value !== undefined &&
      CONTAINERS.has(innermost(value).type) &&
      !CALLING_METHODS.has(textOf(this.source, name))
    );
  }

  private keywordOf(argument: PyNode): string | undefined {
    const name = fieldOf(argument, 'name');
    return name && textOf(this.source, name);
  }

  private mayHoldUnknown(node: PyNode): boolean {
    const inner = innermost(node);
    const value = inner.type === 'keyword_argument' ? fieldOf(inner, 'value') : inner;
    if (!value || value.type === 'comment' || value.type === 'lambda') return false;
    if (LITERALS.has(value.type) || TRUTH.has(value.type)) return false;
    if (MADE_OF.has(value.type))
      return namedChildren(value).some((item) => this.mayHoldUnknown(item));
    if (value.type !== 'identifier') return true;
    const variable = this.scopes.variableAt.get(value);
    if (variable) return this.heldBy(variable).other;
    return !isPythonBuiltin(textOf(this.source, value));
  }

  /** A decorator is called with the function: one that is no builtin or definition here is unknown. */
  private decorator(node: PyNode): void {
    const expression = namedChildren(node).find((child) => child.type !== 'comment');
    const inner = expression && innermost(expression);
    if (inner?.type !== 'identifier') {
      this.graph.callsUnknown(ownerOf(node));
      return;
    }
    const variable = this.scopes.variableAt.get(inner);
    const unknown = variable ? this.heldBy(variable).other : this.unknownBuiltin(inner);
    if (unknown) this.graph.callsUnknown(ownerOf(node));
  }

  /**
   * What a variable may hold: definitions that bind it, and whether anything else does, as
   * what a decorator returns for a decorated one.
   */
  private heldBy(variable: Variable): Held {
    const known = this.held.get(variable);
    if (known) return known;
    const definitions: PyNode[] = [];
    let other = variable.bindings.length === 0;
    for (const binding of variable.bindings) {
      let value = binding.plain ? fieldOf(binding.node.parent as PyNode, 'right') : undefined;
      // `a = b = lambda ...` binds both.
      while (value?.type === 'assignment') value = fieldOf(value, 'right');
      const lambda = value ? innermost(value) : undefined;
      if (binding.definition) {
        definitions.push(binding.definition);
        other ||= isDecorated(binding.definition);
      } else if (lambda?.type === 'lambda') definitions.push(lambda);
      else other = true;
    }
    const held = { definitions, other };
    this.held.set(variable, held);
    return held;
  }
}

/** What the call graph asks about a module's variables. */
interface Asks {
  /** Whether code elsewhere may reach the value by its name, as a string or a module spells it. */
  readonly exposed: (variable: Variable) => boolean;
  /** Whether it is a function god-function made (`PyContext.merged`). */
  readonly merged: (variable: Variable) => boolean;
  /** Whether it may hold one of the program's own modules, or something of one. */
  readonly ownModule: (variable: Variable) => boolean;
  /** Whether another module of the program defines a function or method by the name. */
  readonly definedElsewhere: (name: string) => boolean;
}

/**
 * The functions, lambdas and classes of a module that may be running more than once at a time
 * (see the top of the file).
 */
export function recursiveDefinitions(
  source: string,
  root: PyNode,
  scopes: Scopes,
  asks: Asks,
): Set<PyNode> {
  const gatherer = new Gatherer(source, scopes, asks);
  walk(root, (node) => gatherer.visit(node));
  const { graph } = gatherer;
  const leftOut = new Set<Node>(
    graph.nodes.filter((node) => {
      const name = node.type === 'function_definition' ? fieldOf(node, 'name') : undefined;
      const variable = name && scopes.variableAt.get(name);
      return variable !== undefined && asks.merged(variable);
    }),
  );
  const nodes: Node[] = [...graph.nodes, ESCAPED, IMPLICIT];
  const kept = nodes.filter((node) => !leftOut.has(node));
  const recursive = new Set<PyNode>();
  for (const component of cycles(kept, (n) => graph.edges(n).filter((m) => !leftOut.has(m))))
    for (const node of component) if (typeof node !== 'symbol') recursive.add(node);
  return recursive;
}
