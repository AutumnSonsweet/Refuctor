/**
 * Where statements and expressions may stand: `return` and `yield` only in a function, `await`
 * only in a coroutine, `break` only in a loop, `from __future__` only at the top, and no more
 * blocks nested in one function than CPython allows. Checked by walking the tree with a context
 * that says what surrounds each node.
 */
import {
  fieldOf,
  hasToken,
  isDocstring,
  namedChildren,
  type PyNode,
  statementsOf,
} from './tree.ts';
import type { Report } from './validate.ts';

/**
 * CPython's limit on blocks nested in one function: loops, with and try statements, counted as
 * CPython 3.10 to 3.13 count them at most. CPython 3.13 allows 21 and older versions 20, so a
 * count over 20 is refused, which is never more lenient than CPython. Async comprehensions add
 * blocks too and are not counted: no transform writes them.
 */
const MAX_BLOCKS = 20;

const COMPREHENSIONS = new Set([
  'list_comprehension',
  'set_comprehension',
  'dictionary_comprehension',
  'generator_expression',
]);
const HANDLERS = new Set(['except_clause', 'except_group_clause']);
const FINALLY = new Set(['finally_clause']);

/** The innermost function around a node, with what CPython checks about it. */
interface Fn {
  async: boolean;
  generator: boolean;
}

interface Context {
  /** Undefined at module level and directly in a class body. */
  fn: Fn | undefined;
  /** Inside some def or lambda, however far out: a nonlocal can find a binding there. */
  nested: boolean;
  /** Inside a comprehension: the context around it, where its first iterable is evaluated. */
  comprehension: Context | undefined;
  loop: boolean;
  blocks: number;
}

const MODULE: Context = {
  fn: undefined,
  nested: false,
  comprehension: undefined,
  loop: false,
  blocks: 0,
};

/** The context of a function's body. Generators and coroutines start with a block of their own. */
function functionBody(fn: Fn): Context {
  const blocks = fn.async || fn.generator ? 1 : 0;
  return { fn, nested: true, comprehension: undefined, loop: false, blocks };
}

/** Whether a function body yields, not counting functions, lambdas and classes inside it. */
function yields(node: PyNode): boolean {
  if (node.type === 'yield') return true;
  if (['function_definition', 'lambda', 'class_definition'].includes(node.type)) return false;
  return node.children.some(yields);
}

/**
 * How the children of a node are visited: the context each one is checked in. None where they
 * are all checked in the node's own, as most are: then nothing is made for each node.
 */
type Descent = ((child: PyNode) => Context) | undefined;

/** Children that fill one of the fields get `inner`; the rest stay in `outer`. */
const inFields =
  (outer: Context, inner: Context, fields: readonly string[]): Descent =>
  (child) =>
    fields.includes(child.field ?? '') ? inner : outer;

/**
 * The blocks a try statement's parts are nested in, beyond those around it: the body in one for
 * the handlers and one for the finally clause, a handler in two of its own plus the finally
 * clause's, and the finally clause in one.
 */
function tryDescent(node: PyNode, ctx: Context): Descent {
  const has = (types: Set<string>) => node.children.some((child) => types.has(child.type));
  const guarded = has(FINALLY) ? 1 : 0;
  const handled = has(HANDLERS) ? 1 : 0;
  const deeper = (blocks: number) => ({ ...ctx, blocks: ctx.blocks + blocks });
  return (child) => {
    if (HANDLERS.has(child.type)) return deeper(guarded + 2);
    if (FINALLY.has(child.type)) return deeper(1);
    return deeper(guarded + (child.field === 'body' ? handled : 0));
  };
}

/** The blocks CPython nests a with statement's body in: one per item, `with a, b:` being two. */
function withItems(node: PyNode): number {
  const clause = node.children.find((child) => child.type === 'with_clause');
  const items = clause?.children.filter((child) => child.type === 'with_item').length ?? 0;
  return Math.max(items, 1);
}

/** A module docstring may come first, and comments anywhere; everything else comes after. */
function futureFirst(source: string, node: PyNode): boolean {
  if (node.parent?.type !== 'module') return false;
  const before = statementsOf(node.parent).filter((s) => s.end <= node.start);
  return before.every(
    (s, i) => s.type === 'future_import_statement' || (i === 0 && isDocstring(source, s)),
  );
}

/** What is wrong with a statement or an expression where it stands, if anything. */
function placeProblem(source: string, node: PyNode, ctx: Context): string | undefined {
  switch (node.type) {
    case 'block':
      return statementsOf(node).length === 0 ? 'expected an indented block' : undefined;
    case 'for_statement':
    case 'while_statement':
    case 'with_statement':
    case 'for_in_clause':
      return asyncProblem(node, ctx);
    case 'return_statement':
    case 'yield':
    case 'await':
      return functionProblem(node, ctx);
    case 'break_statement':
      return ctx.loop ? undefined : "'break' outside loop";
    case 'continue_statement':
      return ctx.loop ? undefined : "'continue' not properly in loop";
    case 'nonlocal_statement':
      return ctx.nested ? undefined : 'nonlocal declaration not allowed at module level';
    case 'future_import_statement':
      return futureFirst(source, node)
        ? undefined
        : 'from __future__ imports must occur at the beginning of the file';
  }
  return undefined;
}

/** `async for`, `async with` or an asynchronous comprehension outside an async function. */
function asyncProblem(node: PyNode, ctx: Context): string | undefined {
  if (ctx.fn?.async || !hasToken(node, 'async')) return undefined;
  if (node.type === 'with_statement') return "'async with' outside async function";
  if (node.type !== 'for_in_clause') return "'async for' outside async function";
  return node.parent?.type === 'generator_expression'
    ? undefined
    : 'asynchronous comprehension outside of an async function';
}

/** `return`, `yield` or `await` where no function, or none of the kind, takes it. */
function functionProblem(node: PyNode, ctx: Context): string | undefined {
  const { fn } = ctx;
  if (node.type === 'await') return fn?.async ? undefined : "'await' outside async function";
  if (!fn) return node.type === 'yield' ? "'yield' outside function" : "'return' outside function";
  if (node.type === 'return_statement')
    return fn.async && fn.generator && namedChildren(node).length > 0
      ? "'return' with value in async generator"
      : undefined;
  if (ctx.comprehension) return "'yield' inside comprehension";
  return fn.async && hasToken(node, 'from') ? "'yield from' inside async function" : undefined;
}

/** How to go on below the node: the context its children are checked in. */
function descentOf(node: PyNode, ctx: Context): Descent {
  switch (node.type) {
    case 'function_definition': {
      const body = fieldOf(node, 'body');
      const fn = { async: hasToken(node, 'async'), generator: Boolean(body && yields(body)) };
      return inFields(ctx, functionBody(fn), ['body']);
    }
    case 'lambda':
      return inFields(ctx, functionBody({ async: false, generator: false }), ['body']);
    case 'class_definition':
      return inFields(ctx, { ...MODULE, nested: ctx.nested }, ['body']);
    case 'for_statement':
    case 'while_statement':
      return inFields(ctx, { ...ctx, loop: true, blocks: ctx.blocks + 1 }, ['body']);
    case 'with_statement':
      return inFields(ctx, { ...ctx, blocks: ctx.blocks + withItems(node) }, ['body']);
    case 'try_statement':
      return tryDescent(node, ctx);
    case 'for_in_clause': {
      // A comprehension's first iterable is evaluated outside it.
      const first = node.parent?.children.find((child) => child.type === 'for_in_clause');
      return node === first ? inFields(ctx, ctx.comprehension ?? ctx, ['right']) : undefined;
    }
  }
  if (COMPREHENSIONS.has(node.type)) return () => ({ ...ctx, comprehension: ctx });
  return undefined;
}

export function placementProblems(source: string, root: PyNode, report: Report): void {
  const at = (node: PyNode, message: string) => report(node.start, message);

  /** Reports what is wrong with the node where it stands and says how to go on below it. */
  function enter(node: PyNode, ctx: Context): Descent {
    const problem = placeProblem(source, node, ctx);
    if (problem) at(node, problem);
    return descentOf(node, ctx);
  }

  function visit(node: PyNode, ctx: Context): void {
    if (ctx.blocks > MAX_BLOCKS) {
      at(node, 'too many statically nested blocks');
      return;
    }
    const descent = enter(node, ctx);
    const { children } = node;
    for (let i = 0; i < children.length; i++) {
      const child = children[i] as PyNode;
      visit(child, descent ? descent(child) : ctx);
    }
  }

  visit(root, MODULE);
}
