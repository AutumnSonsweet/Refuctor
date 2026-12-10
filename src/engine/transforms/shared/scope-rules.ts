/**
 * The rules every JavaScript and TypeScript transform asks before it gives a binding another name
 * or sends a function's calls somewhere else, so they live in one place:
 * - The top level of a classic script is shared by the whole page. The files a run is given are
 *   taken for the whole page (`pageReach`): a name declared there that another file or an HTML
 *   page spells, or that code reads off the global object, keeps its name and its calls; so does
 *   every such name once some code reaches globals by names it does not spell (`window[key]`,
 *   eval, `Function`). The rest may change, if never assigned again: a renamed one keeps its old
 *   name as an alias at the end of the file, for the code that runs after it (`renameTo`). A
 *   script the run was not given that replaces `window.f` is not seen: calls to `f` that went
 *   elsewhere do not meet the replacement.
 * - Sloppy code ties some bindings to others (Annex B): a function declared in a block also sets
 *   a variable of the function around it, and a `var` in a catch block that names the catch
 *   parameter writes to the parameter. Neither side of such a pair gets another name.
 * - A file that may read a function's or a class's name, by `.name` or its text, keeps the names
 *   of its functions and classes.
 * - A function that may be running more than once at a time takes no layers and no merge, which
 *   would make each level of its recursion take more stack.
 * - Code with a tagged template is not copied: each copy would get a template object of its own.
 *
 * dead-code renames the bindings of the copies it makes without asking: a copy never runs, and
 * nothing outside it names what it declares.
 */
import type { Binding, NodePath } from '@babel/traverse';
import * as t from '@babel/types';
import { parse, programPath } from '../../ast.ts';
import { isBrowserGlobal } from '../../browser-globals.ts';
import { cycles } from '../../cycles.ts';
import { identifierWords } from '../../names.ts';
import type { SourceMode } from '../../types.ts';
import { mayRenameTyped, type TypeFacts, typeFacts } from '../../typescript.ts';
import type { TransformContext } from '../types.ts';
import { isFunctionBinding } from './bindings.ts';
import type { NamedFunction } from './functions.ts';

/** What a transform sends calls on for: layers in front of the function, doAll, or copies of it. */
type Purpose = 'layers' | 'merge' | 'copy';

/** The calls of a function a transform may send elsewhere, and what the code that takes them must do. */
export interface Redirect {
  /** Direct calls, `f(...)`. */
  readonly calls: readonly NodePath<t.Identifier>[];
  /**
   * The function is declared, so it exists before any code runs. Otherwise it is a `const`, and
   * a function that takes its calls is one too, declared right after it: code that would meet
   * it in its temporal dead zone meets the new one in its own.
   */
  readonly hoisted: boolean;
  /**
   * The function is strict and the code around it is not: a new function that passes its `this`
   * on must say 'use strict' as well, or a plain call hands it the global object for undefined.
   */
  readonly strictAlone: boolean;
}

export interface Rules {
  /** Whether a transform may give the binding another name. */
  mayRename(binding: Binding): boolean;
  /** The calls a transform may send elsewhere for the purpose; undefined when it may not touch the function. */
  redirect(target: NamedFunction, purpose: Purpose): Redirect | undefined;
  /** Whether the function may be running more than once at a time, as far as the file shows. */
  mayRecurse(fn: t.Function): boolean;
  /** Says a new function is a copy of another, which may recurse when that one may. */
  copied(original: t.Function, copy: t.Function): void;
}

/**
 * One set of rules for each transform's run over a file, worked out when first asked: before the
 * transform edits anything, so what it finds holds for the whole run.
 */
const made = new WeakMap<TransformContext, Rules>();

/**
 * The functions of each file that may recurse, worked out once, the first time a transform asks:
 * god-function asks before it merges anything. Its doAll is entered again through the functions
 * it took in, but no deeper than the code as written went, as it takes in only functions that do
 * not recurse; worked out after the merge, every doAll would seem to. Copies made later join their
 * originals (`copied`).
 */
const recursiveIn = new WeakMap<t.File, Set<t.Node>>();

export function rulesFor(ctx: TransformContext): Rules {
  let rules = made.get(ctx);
  if (!rules) {
    rules = newRules(ctx);
    made.set(ctx, rules);
  }
  return rules;
}

/** A value worked out the first time it is asked for. */
function once<T>(make: () => T): () => T {
  let value: { made: T } | undefined;
  return () => {
    value ??= { made: make() };
    return value.made;
  };
}

function newRules(ctx: TransformContext): Rules {
  const facts = once((): TypeFacts => typeFacts(ctx.file));
  const reading = once(() => readNames(ctx.file.program));
  const recursive = () => {
    let found = recursiveIn.get(ctx.file);
    if (!found) {
      found = recursion(ctx.program, ctx.mode);
      recursiveIn.set(ctx.file, found);
    }
    return found;
  };
  const { reach } = ctx.project;
  const isPublic = (binding: Binding) =>
    isScriptTop(binding, ctx) && (reach.dynamic || reach.spelled.has(binding.identifier.name));
  const mayRecurse = (fn: t.Function) => recursive().has(fn);
  const readsStack = () => ctx.project.stackCaptured || reading().stackRead;
  return {
    mayRename(binding) {
      if (binding.kind === 'module' || ctx.fixed.has(binding.identifier) || isPublic(binding))
        return false;
      // Its alias holds what it holds when the file has run, so it must never change; and where
      // tsc refuses names nobody reads, it may not know of the code that reads the alias.
      if (
        isScriptTop(binding, ctx) &&
        (binding.constantViolations.length > 0 ||
          !ALIASED.has(binding.kind) ||
          ctx.refused.has('noUnusedLocals'))
      )
        return false;
      if (ctx.typed && !mayRenameTyped(binding, facts())) return false;
      // A lowercase tag would turn into a string.
      if (binding.referencePaths.some(namesTag)) return false;
      const { tied, namesRead } = reading();
      if (tied.has(binding.identifier.name)) return false;
      return !((namesRead || readsStack()) && isNamed(binding));
    },
    redirect(target, purpose) {
      if (isPublic(target.binding)) return undefined;
      // A call sent to a copy, or to doAll, runs under another name in a stack trace.
      if (readsStack()) return undefined;
      if (purpose === 'copy' ? !copiesSafely(target.fn) : mayRecurse(target.fn)) return undefined;
      const hoisted = target.statement.isFunctionDeclaration();
      const { body } = target.fn;
      return {
        // doAll is declared, and a call sent there would not wait out a `const`'s dead zone.
        calls: purpose === 'merge' && !hoisted ? [] : target.calls,
        hoisted,
        strictAlone:
          t.isBlockStatement(body) && useStrict(body.directives) && !target.anchor.isInStrictMode(),
      };
    },
    mayRecurse,
    copied(original, copy) {
      const found = recursiveIn.get(ctx.file);
      if (found?.has(original)) found.add(copy);
    },
  };
}

/** The kinds of binding a classic script declares at its top, which an alias can stand in for. */
const ALIASED = new Set<Binding['kind']>(['hoisted', 'var', 'let', 'const']);

/** Whether the binding is declared at the top of a classic script, where the page shares it. */
export function isScriptTop(binding: Binding, ctx: TransformContext): boolean {
  return ctx.mode === 'script' && binding.scope.path.isProgram();
}

function namesTag(ref: NodePath): boolean {
  return ref.isJSXIdentifier() || Boolean(ref.parentPath?.isJSXMemberExpression());
}

/** A function or a class, whose `.name` is the name it is declared under. */
function isNamed(binding: Binding): boolean {
  const { path } = binding;
  return (
    isFunctionBinding(binding) ||
    path.isClass() ||
    (path.isVariableDeclarator() && t.isClassExpression(path.node.init))
  );
}

/** Whether a copy of the code behaves as the code does: it holds no tagged template. */
export function copiesSafely(node: t.Node): boolean {
  let safe = true;
  t.traverseFast(node, (n) => {
    if (t.isTaggedTemplateExpression(n)) safe = false;
  });
  return safe;
}

/** What one walk over a file finds about its names. */
interface Reading {
  /** Names Annex B ties to a second binding: the declarations of both keep them. */
  tied: Set<string>;
  /** Whether the code may read a function's or a class's name, other than in a stack trace. */
  namesRead: boolean;
  /** Whether the code may read a stack trace, which names the functions it passes through. */
  stackRead: boolean;
}

/** Parents a function declaration stands in at the level of a function or the program. */
const FUNCTION_LEVEL = new Set([
  'Program',
  'ExportNamedDeclaration',
  'ExportDefaultDeclaration',
  'TSModuleBlock',
]);

function useStrict(directives: readonly t.Directive[]): boolean {
  return directives.some((d) => d.value.value === 'use strict');
}

/** The property a member expression names, when the code spells it out. */
function memberName(node: t.MemberExpression | t.OptionalMemberExpression): string | undefined {
  const { property } = node;
  if (t.isStringLiteral(property)) return property.value;
  if (node.computed) return undefined;
  if (t.isPrivateName(property)) return `#${property.id.name}`;
  return t.isIdentifier(property) ? property.name : undefined;
}

/** Whether a `var` in the node, outside nested functions, declares the name. */
function declaresVar(node: t.Node, name: string): boolean {
  let found = false;
  t.traverseFast(node, (n) => {
    if (t.isFunction(n)) return t.traverseFast.skip;
    if (t.isVariableDeclaration(n, { kind: 'var' }))
      for (const d of n.declarations) if (name in t.getBindingIdentifiers(d.id)) found = true;
    return undefined;
  });
  return found;
}

/** Whether the node is `Error.<name>`. */
function isErrorMember(node: t.Node, name: string): boolean {
  return (
    (t.isMemberExpression(node) || t.isOptionalMemberExpression(node)) &&
    t.isIdentifier(node.object, { name: 'Error' }) &&
    memberName(node) === name
  );
}

/** Whether the node makes an error, whose stack is the one where it runs: `new Error()`. */
function makesError(node: t.Node | null | undefined): boolean {
  if (!t.isNewExpression(node) && !t.isCallExpression(node)) return false;
  return t.isIdentifier(node.callee) && node.callee.name.endsWith('Error');
}

/** The names an error is often held by: `e`, `err`, `error`, `fooError` and the like. */
const ERROR_NAME = /^(?:e|ex|exc|err|error|exception)$|(?:Err|Error|Exception)$/;

/** A call of `inspect` or `util.inspect`, which writes an error down with its stack. */
function inspected(node: t.Node): t.Node | undefined {
  if (!t.isCallExpression(node) && !t.isOptionalCallExpression(node)) return undefined;
  const { callee } = node;
  const named =
    t.isIdentifier(callee, { name: 'inspect' }) ||
    ((t.isMemberExpression(callee) || t.isOptionalMemberExpression(callee)) &&
      memberName(callee) === 'inspect');
  return named ? (node.arguments[0] ?? undefined) : undefined;
}

/**
 * Whether the code captures the stack where it runs, which names every function the run passes
 * through, in whatever file: `.stack` of an error it makes there (`new Error().stack`, or of a
 * variable that holds one, or that `Error.captureStackTrace` was given), `inspect` of one, and
 * any use of `Error.prepareStackTrace` or `console.trace`. An error class or factory that only
 * hands its error to `Error.captureStackTrace` reads nothing. Reading the stack of an error
 * caught or passed in is left to `readNames`, for the file that does it: that is far more
 * common, and mostly logs where the code failed.
 */
export function capturesStack(program: t.Program): boolean {
  let captured = false;
  // Per function: the variables that hold an error made there, and those it reads `.stack` of.
  const visit = (node: t.Node, fresh: Set<string>, read: Set<string>, written?: t.Node) => {
    if (captured) return;
    if (t.isFunction(node) || t.isProgram(node)) {
      const own = new Set<string>();
      const reads = new Set<string>();
      for (const child of childrenOf(node)) visit(child, own, reads);
      captured ||= [...reads].some((name) => own.has(name));
      return;
    }
    if (capturesHere(node, fresh, read, written)) captured = true;
    // What `x.stack = …` puts there is not read.
    const target = t.isAssignmentExpression(node, { operator: '=' }) ? node.left : undefined;
    for (const child of childrenOf(node)) visit(child, fresh, read, target);
  };
  visit(program, new Set(), new Set());
  return captured;
}

/**
 * Whether the node itself captures the stack where it runs. Otherwise notes the variables it
 * puts an error made there in, `fresh`, and those it reads `.stack` of, `read`, but not the
 * `.stack` it is `written` to.
 */
function capturesHere(
  node: t.Node,
  fresh: Set<string>,
  read: Set<string>,
  written: t.Node | undefined,
): boolean {
  if (t.isVariableDeclarator(node) && makesError(node.init)) {
    if (t.isIdentifier(node.id)) fresh.add(node.id.name);
    else if (t.isObjectPattern(node.id) && node.id.properties.some(isStackKey)) return true;
  }
  if (makesError(inspected(node))) return true;
  if (t.isCallExpression(node) && isErrorMember(node.callee, 'captureStackTrace')) {
    const [target] = node.arguments;
    if (t.isIdentifier(target)) fresh.add(target.name);
  }
  if (!t.isMemberExpression(node) && !t.isOptionalMemberExpression(node)) return false;
  const { object } = node;
  if (memberName(node) === 'stack' && node !== written) {
    if (makesError(object)) return true;
    if (t.isIdentifier(object)) read.add(object.name);
  }
  return (
    isErrorMember(node, 'prepareStackTrace') ||
    (memberName(node) === 'trace' && t.isIdentifier(object, { name: 'console' }))
  );
}

/** The nodes right under the node. */
function childrenOf(node: t.Node): t.Node[] {
  const children: t.Node[] = [];
  for (const key of t.VISITOR_KEYS[node.type] ?? []) {
    const child = (node as unknown as Record<string, unknown>)[key];
    for (const c of Array.isArray(child) ? child : [child])
      if (c && typeof (c as t.Node).type === 'string') children.push(c as t.Node);
  }
  return children;
}

/** `stack` in a pattern that takes it out of an object, as `const { stack } = error` does. */
function isStackKey(property: t.ObjectProperty | t.RestElement): boolean {
  if (!t.isObjectProperty(property)) return false;
  const { key } = property;
  return property.computed
    ? t.isStringLiteral(key, { value: 'stack' })
    : t.isIdentifier(key, { name: 'stack' }) || t.isStringLiteral(key, { value: 'stack' });
}

/**
 * What `this` is where the code runs: the class itself in a static member, an instance of a class
 * that extends another (an Error, maybe), or anything else.
 */
type This = 'class' | 'subclassed' | 'other';

/** A class's own method, which runs with an instance of it as `this` unless it is static. */
function isMethod(node: t.Node): boolean {
  return t.isClassMethod(node) || t.isClassPrivateMethod(node);
}

/** A class member that runs with the class itself as `this`. */
function isStaticMember(node: t.Node): boolean {
  return t.isStaticBlock(node) || ('static' in node && node.static === true);
}

/**
 * Walks the file once, keeping track of strict mode and of where `this` is a class:
 * - Annex B ties: a function declared in a block of sloppy code, and a catch parameter that a
 *   `var` in its block names again.
 * - Reads of a name: `.name` or `.toString` of a function or class the file declares or calls,
 *   of `x.constructor`, `new.target`, `arguments.callee`, or of `this` in a static member;
 *   `Function.prototype.toString`; and a function or class turned into a string by `String(f)`,
 *   `'' + f` or a template. Names the code only passes around, such as `handler.name` of a
 *   parameter it never calls, are taken for data: `user.name` is far more common.
 * - A stack trace, which names the functions it passes through: `.stack` of any object, as an
 *   error goes by any name (so a parser's `state.stack` counts too, which costs only the
 *   renames), but `this` in a class that extends none, which is no error; and `inspect` of what
 *   looks like an error. A trace of the stack where the code runs
 *   names functions of other files too (`capturesStack`). `console.log(error)` prints the stack
 *   as well, but taken for a read of names it would keep them in nearly every file.
 */
function readNames(program: t.Program): Reading {
  const found: Found = {
    tied: new Set(),
    callable: new Set(),
    textOf: new Set(),
    caught: new Set(),
    namesRead: false,
    stackRead: false,
  };
  const visit = (
    node: t.Node,
    parent: t.Node | undefined,
    grand: t.Node | undefined,
    strict: boolean,
    self: This,
  ): void => {
    annexB(found, node, parent, grand, strict);
    nameReads(found, node, self);
    stackReads(found, node, self);
    const inner = strictWithin(node, strict);
    const innerThis = thisWithin(node, self);
    for (const child of childrenOf(node)) visit(child, node, parent, inner, innerThis);
  };
  visit(program, undefined, undefined, program.sourceType === 'module', 'other');
  const textRead = [...found.textOf].some((name) => found.callable.has(name));
  return { tied: found.tied, namesRead: found.namesRead || textRead, stackRead: found.stackRead };
}

/** What `readNames` finds as it walks a file. */
interface Found {
  tied: Set<string>;
  /** The functions and classes the file declares or calls. */
  callable: Set<string>;
  /** Names the file turns into a string. */
  textOf: Set<string>;
  /** The names catch clauses give what they catch. */
  caught: Set<string>;
  namesRead: boolean;
  stackRead: boolean;
}

/** Annex B ties: a function declared in a block of sloppy code; a catch parameter a `var` names. */
function annexB(
  found: Found,
  node: t.Node,
  parent: t.Node | undefined,
  grand: t.Node | undefined,
  strict: boolean,
): void {
  if (t.isFunctionDeclaration(node) && node.id) {
    const atFunctionLevel =
      !parent ||
      FUNCTION_LEVEL.has(parent.type) ||
      (t.isBlockStatement(parent) && t.isFunction(grand));
    if (!strict && !atFunctionLevel) found.tied.add(node.id.name);
  }
  if (
    t.isCatchClause(node) &&
    t.isIdentifier(node.param) &&
    declaresVar(node.body, node.param.name)
  )
    found.tied.add(node.param.name);
}

/** Reads of a name, `.name` or `.toString`, and the functions and classes that may be read so. */
function nameReads(found: Found, node: t.Node, self: This): void {
  const readText = (of: t.Node | null | undefined) => {
    if (t.isIdentifier(of)) found.textOf.add(of.name);
  };
  callables(found, node);
  if (isCall(node) && t.isIdentifier(node.callee, { name: 'String' })) readText(node.arguments[0]);
  if (t.isMemberExpression(node) || t.isOptionalMemberExpression(node)) {
    const name = memberName(node);
    if (name === 'name' || name === 'toString') {
      if (namesItsOwn(node.object, self)) found.namesRead = true;
      readText(node.object);
    }
  }
  if (t.isTemplateLiteral(node)) for (const e of node.expressions) readText(e);
  if (t.isBinaryExpression(node, { operator: '+' })) {
    readText(node.left);
    readText(node.right);
  }
}

const isCall = (node: t.Node) =>
  t.isCallExpression(node) || t.isNewExpression(node) || t.isOptionalCallExpression(node);

/** The functions and classes the node declares or calls by name. */
function callables(found: Found, node: t.Node): void {
  if ((t.isFunction(node) || t.isClass(node)) && 'id' in node && node.id)
    found.callable.add(node.id.name);
  if (t.isVariableDeclarator(node) && t.isIdentifier(node.id))
    if (t.isFunction(node.init) || t.isClass(node.init)) found.callable.add(node.id.name);
  if (isCall(node) && t.isIdentifier(node.callee)) found.callable.add(node.callee.name);
}

/**
 * Whether `.name` or `.toString` of the object reads the name of a function or class however
 * the code calls it: of `x.constructor`, `arguments.callee`, `Function.prototype`, `new.target`,
 * or of `this` in a static member.
 */
function namesItsOwn(object: t.Node, self: This): boolean {
  const inner = t.isMemberExpression(object) ? object : undefined;
  const of = inner && memberName(inner);
  return (
    of === 'constructor' ||
    (of === 'callee' && t.isIdentifier(inner?.object, { name: 'arguments' })) ||
    (of === 'prototype' && t.isIdentifier(inner?.object, { name: 'Function' })) ||
    t.isMetaProperty(object) ||
    (self === 'class' && t.isThisExpression(object))
  );
}

/** Reads of a stack trace: `.stack`, `{ stack }`, and `inspect` of what looks like an error. */
function stackReads(found: Found, node: t.Node, self: This): void {
  if (
    (t.isMemberExpression(node) || t.isOptionalMemberExpression(node)) &&
    memberName(node) === 'stack' &&
    (!t.isThisExpression(node.object) || self === 'subclassed')
  )
    found.stackRead = true;
  if (t.isObjectPattern(node) && node.properties.some(isStackKey)) found.stackRead = true;
  if (t.isCatchClause(node) && t.isIdentifier(node.param)) found.caught.add(node.param.name);
  const shown = inspected(node);
  if (t.isIdentifier(shown) && (ERROR_NAME.test(shown.name) || found.caught.has(shown.name)))
    found.stackRead = true;
}

/** Whether the code inside the node is strict, `strict` whether the code around it is. */
function strictWithin(node: t.Node, strict: boolean): boolean {
  return (
    strict ||
    t.isClass(node) ||
    (t.isProgram(node) && useStrict(node.directives)) ||
    (t.isFunction(node) && t.isBlockStatement(node.body) && useStrict(node.body.directives))
  );
}

/** What `this` is inside the node, `self` what it is around it. */
function thisWithin(node: t.Node, self: This): This {
  if (isStaticMember(node)) return 'class';
  if (t.isClass(node)) return node.superClass ? 'subclassed' : 'other';
  if (t.isFunction(node) && !t.isArrowFunctionExpression(node) && !isMethod(node)) return 'other';
  return self;
}

/** Stands for every function that code the engine cannot follow may call. */
const ESCAPED = {};
/** Stands for every function the language may call on its own: getters, setters, `toString`. */
const IMPLICIT = {};
/** Methods the language calls without the code naming them. */
const IMPLICIT_NAMES = new Set([
  'toString',
  'valueOf',
  'toJSON',
  'then',
  'next',
  'return',
  'throw',
  'handleEvent',
]);
/** Those a Proxy's handler has, for a file that makes one. */
const TRAPS = new Set([
  'get',
  'set',
  'has',
  'apply',
  'construct',
  'deleteProperty',
  'defineProperty',
  'getOwnPropertyDescriptor',
  'ownKeys',
  'getPrototypeOf',
  'setPrototypeOf',
  'isExtensible',
  'preventExtensions',
]);
/** Globals of the language whose calls run none of the code's functions but those handed to them. */
const LANGUAGE =
  /^(?:Array|ArrayBuffer|BigInt|Boolean|DataView|Date|(?:Aggregate|Eval|Range|Reference|Syntax|Type|URI)?Error|(?:Int8|Uint8|Uint8Clamped|Int16|Uint16|Int32|Uint32|Float32|Float64|BigInt64|BigUint64)Array|Map|Number|Object|Promise|RegExp|Set|String|Symbol|WeakMap|WeakRef|WeakSet|require)$/;

function isCallee(path: NodePath): boolean {
  const parent = path.parentPath;
  if (!parent) return false;
  if (parent.isTaggedTemplateExpression()) return parent.node.tag === path.node;
  return (
    (parent.isCallExpression() || parent.isNewExpression() || parent.isOptionalCallExpression()) &&
    parent.node.callee === path.node
  );
}

/**
 * Functions that may be running more than once at a time, found on a graph of the file that
 * errs towards seeing recursion. A function leads to:
 * - every function nested in it;
 * - every function or class it names: a class leads to its members;
 * - every method, property or `x.m = function` named `m`, for each `.m` it reads or destructures;
 * - every function that escapes, when it calls what the graph cannot follow: a parameter or
 *   other variable, a computed member, `super`, the result of a call, or a global that is not the
 *   language's or the browser's. A function escapes when code may reach it other than by a direct
 *   call of its name: methods, functions handed elsewhere or exported, and in a classic script
 *   those at the top, which other scripts reach;
 * - every getter, setter, `toString` and the like, which the language calls on its own, and a
 *   Proxy handler's methods in a file that makes a Proxy.
 * A function on a cycle may recurse. A function handed to a built-in method by a variable, as in
 * `list.map(fn)` with `fn` a parameter, is not followed.
 */
function recursion(program: NodePath<t.Program>, mode: SourceMode): Set<t.Node> {
  const fns = new Set<object>();
  const links = new Map<object, Set<object>>();
  const link = (from: object | undefined, to: object) => {
    if (!from) return;
    const set = links.get(from) ?? new Set<object>();
    set.add(to);
    links.set(from, set);
  };
  const escaping = new Set<t.Function>();
  const members = new Map<t.Function, string | undefined>();
  const byName = new Map<string, t.Function[]>();
  const reads = new Map<object, Set<string>>();
  const unknown = new Set<object>();
  const bound = new Map<Binding, object>();
  const named: [object | undefined, Binding, boolean][] = [];
  let proxied = false;

  const owner = (path: NodePath) => path.getFunctionParent()?.node;
  const callsUnknown = (path: NodePath) => {
    const from = owner(path);
    if (from) unknown.add(from);
  };
  const read = (from: object | undefined, name: string) => {
    if (!from) return;
    const set = reads.get(from) ?? new Set<string>();
    set.add(name);
    reads.set(from, set);
  };
  const member = (fn: t.Function, key: t.Node, computed: boolean, holder: t.Node | undefined) => {
    escaping.add(fn);
    let name: string | undefined;
    if (t.isStringLiteral(key)) name = key.value;
    else if (t.isPrivateName(key)) name = `#${key.id.name}`;
    else if (!computed && t.isIdentifier(key)) name = key.name;
    members.set(fn, name);
    if (name !== undefined) {
      const fns = byName.get(name);
      if (fns) fns.push(fn);
      else byName.set(name, [fn]);
    }
    if (holder) link(holder, fn);
  };
  const escapes = (binding: Binding) =>
    binding.constantViolations.length > 0 ||
    (mode === 'script' && binding.scope.path.isProgram()) ||
    binding.referencePaths.some((ref) => !ref.parentPath?.isCallExpression({ callee: ref.node }));
  /** A function declared, or a variable's value: bound to the binding, escaping where it may. */
  const declared = (path: NodePath<t.Function>): boolean => {
    const fn = path.node;
    const parent = path.parentPath;
    const isDeclaration = path.isFunctionDeclaration();
    if (!isDeclaration && !(parent.isVariableDeclarator() && path.key === 'init')) return false;
    const id = isDeclaration ? path.node.id : (parent.node as t.VariableDeclarator).id;
    const binding = t.isIdentifier(id) ? parent.scope.getBinding(id.name) : undefined;
    const atFunctionLevel =
      !isDeclaration ||
      FUNCTION_LEVEL.has(parent.node.type) ||
      (parent.isBlockStatement() && Boolean(parent.parentPath?.isFunction()));
    if (binding && atFunctionLevel) {
      bound.set(binding, fn);
      if (escapes(binding)) escaping.add(fn);
    } else escaping.add(fn);
    return true;
  };

  program.traverse({
    Function(path) {
      const fn = path.node;
      fns.add(fn);
      link(owner(path), fn);
      if (path.isFunctionExpression() && path.node.id) {
        const own = path.scope.getOwnBinding(path.node.id.name);
        if (own) bound.set(own, fn);
      }
      if (declared(path)) return;
      const at = memberAt(path);
      if (at) {
        member(fn, at.key, at.computed, at.holder);
        if (at.accessor) members.set(fn, undefined);
      } else if (!isCallee(path)) escaping.add(fn);
    },
    Class(path) {
      const { node } = path;
      fns.add(node);
      const parent = path.parentPath;
      const id = node.id ?? (parent.isVariableDeclarator() ? parent.node.id : undefined);
      if (!t.isIdentifier(id)) return;
      for (const binding of [parent.scope.getBinding(id.name), path.scope.getOwnBinding(id.name)])
        if (binding) bound.set(binding, node);
    },
    'Identifier|JSXIdentifier'(path: NodePath<t.Identifier | t.JSXIdentifier>) {
      if (!path.isReferencedIdentifier()) return;
      const { name } = path.node;
      const binding = path.scope.getBinding(name);
      const call = isCallee(path);
      if (binding) named.push([owner(path), binding, call]);
      else {
        if (name === 'Proxy') proxied = true;
        if (call && !LANGUAGE.test(name) && !isBrowserGlobal(name)) callsUnknown(path);
      }
    },
    'MemberExpression|OptionalMemberExpression'(
      path: NodePath<t.MemberExpression | t.OptionalMemberExpression>,
    ) {
      const name = memberName(path.node);
      if (name !== undefined) read(owner(path), name);
      else if (isCallee(path)) callsUnknown(path);
    },
    ObjectPattern(path) {
      for (const property of path.node.properties)
        if (t.isObjectProperty(property) && !property.computed && t.isIdentifier(property.key))
          read(owner(path), property.key.name);
    },
    'CallExpression|NewExpression|OptionalCallExpression|TaggedTemplateExpression'(
      path: NodePath<
        t.CallExpression | t.NewExpression | t.OptionalCallExpression | t.TaggedTemplateExpression
      >,
    ) {
      const { node } = path;
      const callee = t.isTaggedTemplateExpression(node) ? node.tag : node.callee;
      const followed =
        t.isIdentifier(callee) ||
        t.isMemberExpression(callee) ||
        t.isOptionalMemberExpression(callee) ||
        t.isFunction(callee) ||
        t.isImport(callee);
      if (!followed) callsUnknown(path);
    },
  });

  for (const [from, binding, call] of named) {
    const to = bound.get(binding);
    if (to) link(from, to);
    else if (call && from) unknown.add(from);
  }
  const implicit = [...members].flatMap(([fn, name]) =>
    name === undefined || IMPLICIT_NAMES.has(name) || (proxied && TRAPS.has(name)) ? [fn] : [],
  );
  const edges = (node: object): object[] => {
    if (node === ESCAPED) return [...escaping];
    if (node === IMPLICIT) return implicit;
    const out = [...(links.get(node) ?? [])];
    for (const name of reads.get(node) ?? []) out.push(...(byName.get(name) ?? []));
    if (unknown.has(node)) out.push(ESCAPED);
    if (implicit.length > 0 && t.isFunction(node as t.Node)) out.push(IMPLICIT);
    return out;
  };
  const recursive = new Set<t.Node>();
  for (const component of cycles([...fns, ESCAPED, IMPLICIT], edges))
    for (const node of component)
      if (node !== ESCAPED && node !== IMPLICIT) recursive.add(node as t.Node);
  return recursive;
}

/** Where a function is a member, by the key it has. */
interface MemberAt {
  key: t.Node;
  computed: boolean;
  /** The class it is a method of. */
  holder?: t.Class;
  /** A getter or a setter, which the language calls on its own. */
  accessor: boolean;
}

/** The member a function is: a method, the value of a property, or `x.m = function`. */
function memberAt(path: NodePath<t.Function>): MemberAt | undefined {
  if (path.isObjectMethod() || path.isClassMethod() || path.isClassPrivateMethod()) {
    const holder = path.parentPath.parentPath?.node;
    const kind = 'kind' in path.node ? path.node.kind : 'method';
    return {
      key: path.node.key,
      computed: path.node.computed ?? false,
      ...(t.isClass(holder) ? { holder } : {}),
      accessor: kind === 'get' || kind === 'set',
    };
  }
  const host = path.parentPath.node;
  if (
    path.key === 'value' &&
    (t.isObjectProperty(host) ||
      t.isClassProperty(host) ||
      t.isClassPrivateProperty(host) ||
      t.isClassAccessorProperty(host))
  )
    return {
      key: host.key,
      computed: 'computed' in host && Boolean(host.computed),
      accessor: false,
    };
  if (path.key === 'right' && t.isAssignmentExpression(host) && t.isMemberExpression(host.left))
    return { key: host.left.property, computed: host.left.computed, accessor: false };
  return undefined;
}

const isPage = (path: string) => /\.html?$/i.test(path);
const isScript = (path: string) => /\.[cm]?jsx?$/i.test(path);

/** Every identifier the file spells. */
function spelledIn(file: t.File): Set<string> {
  const names = new Set<string>();
  t.traverseFast(file.program, (node) => {
    if (t.isIdentifier(node) || t.isJSXIdentifier(node)) names.add(node.name);
  });
  return names;
}

/** Adds the names of files a transform made to those the page may use as globals (`readPage`). */
export function addPageNames(names: Set<string>, files: readonly t.File[]): void {
  for (const file of files) for (const name of spelledIn(file)) names.add(name);
}

/**
 * What the page shows of how its code reaches the names at the top of its classic scripts, read
 * before any transform runs. The files a run is given are taken for the whole page: a name there
 * that nothing else spells may take another name, with an alias under the old one for code that
 * runs later (`renameTo`), and its calls may go elsewhere.
 */
export interface PageReach {
  /**
   * Some code reaches globals by names it does not spell: `window[key]`, the global object
   * handed around, eval, `Function`, a string for setTimeout, `with`. Then the top of every
   * classic script is public, as they share one global.
   */
  readonly dynamic: boolean;
  /**
   * Names the page reaches by name from outside the file that declares them: spelled by another
   * code file or an HTML page, or read off the global object, as `window.f = other` does.
   */
  readonly spelled: ReadonlySet<string>;
}

/** Names that stand for the global object where the code declares nothing of the name. */
const GLOBAL_OBJECT = new Set(['globalThis', 'window', 'self', 'frames', 'top', 'parent']);
const EVALUATORS = new Set(['eval', 'Function']);
const TIMERS = new Set(['setTimeout', 'setInterval']);

/** Code a timer would run as text: a string, a template or a sum of them. */
const isText = (node: t.Node | undefined) =>
  t.isStringLiteral(node) ||
  t.isTemplateLiteral(node) ||
  t.isBinaryExpression(node, { operator: '+' });

/**
 * Reads how one file reaches globals: adds the names it reads off the global object to `spelled`
 * and says whether it reaches any other way.
 */
function readReach(file: t.File, spelled: Set<string>): boolean {
  const script = file.program.sourceType === 'script';
  let dynamic = false;
  /**
   * The global object as the code uses it: a property it names is spelled, and any other use
   * reaches, but `typeof` and an operator: they compare it, or look for a name in it, which an
   * alias keeps. `window?.f` reaches too: hardly any code needs it.
   */
  const use = ({ parentPath: parent, node }: NodePath) => {
    if (parent?.isMemberExpression({ object: node })) {
      const name = memberName(parent.node);
      if (name === undefined || EVALUATORS.has(name)) dynamic = true;
      else spelled.add(name);
    } else if (!parent?.isUnaryExpression({ operator: 'typeof' }) && !parent?.isBinaryExpression())
      dynamic = true;
  };
  programPath(file).traverse({
    WithStatement() {
      dynamic = true;
    },
    ThisExpression(path) {
      // Outside every function and class, `this` at the top of a script is the global object.
      const inner = (p: NodePath) =>
        (p.isFunction() && !p.isArrowFunctionExpression()) || p.isClass();
      if (script && !path.findParent(inner)) use(path);
    },
    ReferencedIdentifier(path) {
      const { name } = path.node;
      if (path.scope.getBinding(name)) return;
      if (GLOBAL_OBJECT.has(name)) use(path);
      else if (EVALUATORS.has(name)) dynamic = true;
    },
    CallExpression({ node: { callee, arguments: args } }) {
      // A function of the code's own called setTimeout counts too: hardly any code has one.
      const name = t.isMemberExpression(callee)
        ? memberName(callee)
        : (callee as t.Identifier).name;
      if (TIMERS.has(name as string) && isText(args[0])) dynamic = true;
    },
  });
  return dynamic;
}

/**
 * The code in an HTML page: its inline scripts, and its `on*` attributes as the functions the
 * browser makes of them. A script of any type is taken for code: a template or JSON does not read
 * as code, and code that does, as `text/babel`, runs in the page's global scope too.
 */
function pageCode(html: string): string[] {
  const found = [...html.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script\s*>/gi)].map(
    // A group that can match nothing is '' when it does.
    (m) => m[1] as string,
  );
  for (const [, double, single] of html.matchAll(/\son[a-z]+\s*=\s*(?:"([^"]*)"|'([^']*)')/gi))
    found.push(`(function (event) {\n${unescapeHtml((double ?? single) as string)}\n});`);
  return found;
}

/** The entities an `on*` attribute needs for its quotes, comparisons and `&&`. */
const ENTITIES = {
  quot: '"',
  apos: "'",
  '#39': "'",
  lt: '<',
  gt: '>',
  amp: '&',
};

function unescapeHtml(text: string): string {
  return text.replace(
    /&(quot|apos|#39|lt|gt|amp);/g,
    (_, entity: keyof typeof ENTITIES) => ENTITIES[entity],
  );
}

/**
 * Reads the page, from its code files and the HTML pages and scripts among `texts`, before any
 * transform runs. Adds to `names` the names its code may use as globals, which a name declared at
 * the top of a classic script must stay clear of: every identifier the code files spell, and
 * every word that could be one in the HTML pages, where inline scripts and `onclick` attributes
 * run in the same global scope, and in the scripts read as text (a Go program embeds them, so
 * they stay as they are, but they run on the page all the same); words of the markup itself come
 * along, which costs a few names at most.
 * Returns how the page reaches the top of its classic scripts.
 */
export function readPage(
  names: Set<string>,
  files: readonly t.File[],
  texts: ReadonlyMap<string, string>,
): PageReach {
  const spelled = new Set<string>();
  const seen = new Set<string>();
  let dynamic = false;
  // Only the top of a classic script asks: a page of modules has no reach to read.
  const scripts = files.some((f) => f.program.sourceType === 'script');
  for (const file of files) {
    for (const name of spelledIn(file)) {
      names.add(name);
      (seen.has(name) ? spelled : seen).add(name);
    }
    if (scripts && readReach(file, spelled)) dynamic = true;
  }
  for (const [path, text] of texts) {
    const page = isPage(path);
    // A script the run reads as text, as it does one a Go program embeds, runs all the same.
    if (!page && !isScript(path)) continue;
    for (const word of identifierWords(text)) {
      names.add(word);
      spelled.add(word);
    }
    if (scripts)
      for (const code of page ? pageCode(text) : [text]) {
        const parsed = parse(code, 'js');
        // Code that does not read as code never runs.
        if (parsed.ok && readReach(parsed.file, spelled)) dynamic = true;
      }
  }
  return { dynamic, spelled };
}
