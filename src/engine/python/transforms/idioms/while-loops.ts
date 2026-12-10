/**
 * Loops that step their iterator by hand, for legacy code and worse: `for x in xs:` becomes
 * `it = iter(xs)` and `while True:` that takes `x = next(it)` in a try and breaks on
 * StopIteration. A for loop's `else` runs on a flag set where the iterator runs out, so a `break`
 * in the body still skips it.
 *
 * Only `next()` is in the try, so a StopIteration the body raises goes on as it did, and only
 * plain names take the items, which runs no code. The iterator lives in a local until `del` right
 * after the loop, where the for loop would have let it go; a return or an exception that leaves
 * the loop keeps it a little longer. So only loops over a range, over a local that only holds a
 * list, tuple, string, dict or set and that the loop never binds, or over `enumerate` of one: what
 * such an iterator holds, the frame holds anyway, and nothing in it minds when it is let go.
 */

import type { Claims } from '../../../text/claims.ts';
import { indentAt } from '../../lines.ts';
import type { Variable } from '../../scopes.ts';
import {
  fieldOf,
  hasToken,
  namedChildren,
  type PyNode,
  statementsOf,
  textOf,
  walk,
} from '../../tree.ts';
import { functionOf, unitOf } from '../blocks.ts';
import { isBuiltin, isSurelySized, scopeOf } from '../facts.ts';
import type { PyContext } from '../types.ts';

/** The builtin a call to a plain name calls, if that name still means the builtin. */
function builtinCalled(ctx: PyContext, node: PyNode): string | undefined {
  const fn = node.type === 'call' ? fieldOf(node, 'function') : undefined;
  const name = fn?.type === 'identifier' ? textOf(ctx.source, fn) : undefined;
  return name && isBuiltin(ctx, name) ? name : undefined;
}

/** The only argument of a call, if it has exactly one and nothing else. */
function onlyArgument(call: PyNode): PyNode | undefined {
  const args = fieldOf(call, 'arguments');
  const [only, ...rest] = args ? namedChildren(args) : [];
  return only?.type === 'identifier' && rest.length === 0 ? only : undefined;
}

/** A local that only holds a builtin collection, which the loop never binds. */
function isQuietCollection(ctx: PyContext, node: PyNode, loop: PyNode): boolean {
  if (node.type !== 'identifier' || !isSurelySized(ctx, node)) return false;
  const variable = ctx.analysis.variableAt.get(node) as Variable;
  return variable.bindings.every(({ node: at }) => at.end <= loop.start || at.start >= loop.end);
}

/** Whether the loop goes over something quiet into plain names. */
function isQuietLoop(ctx: PyContext, loop: PyNode): boolean {
  const left = fieldOf(loop, 'left');
  const right = fieldOf(loop, 'right');
  if (!left || !right) return false;
  const named = left.type === 'identifier';
  if (builtinCalled(ctx, right) === 'range' || isQuietCollection(ctx, right, loop)) return named;
  const counted = builtinCalled(ctx, right) === 'enumerate' ? onlyArgument(right) : undefined;
  if (!counted || !isQuietCollection(ctx, counted, loop)) return false;
  // enumerate gives pairs, which unpack into two names and nothing else.
  const pair = left.type === 'pattern_list' ? namedChildren(left) : [];
  return named || (pair.length === 2 && pair.every((name) => name.type === 'identifier'));
}

/** The parts of a loop this rewrite changes. */
interface Loop {
  readonly node: PyNode;
  readonly colon: PyNode;
  readonly first: PyNode;
  /** The `else` keyword, if the loop has an else clause. */
  readonly otherwise: PyNode | undefined;
}

/** The parts of a loop in a function, on lines of its own, if this rewrite can take it. */
function loopOf(ctx: PyContext, node: PyNode): Loop | undefined {
  if (node.type !== 'for_statement' || hasToken(node, 'async') || !functionOf(node)) return;
  const colon = node.children.find((child) => child.type === ':');
  const body = fieldOf(node, 'body');
  const [first] = body ? statementsOf(body) : [];
  const clause = node.children.find((child) => child.type === 'else_clause');
  if (!colon || !first || !ctx.edits.startsLine(node) || !ctx.edits.startsLine(first)) return;
  if (clause && !ctx.edits.startsLine(clause)) return;
  return isQuietLoop(ctx, node)
    ? { node, colon, first, otherwise: clause?.children[0] }
    : undefined;
}

export function whileLoops(ctx: PyContext, claims: Claims): number {
  if (ctx.level !== 'legacy' && ctx.level !== 'summit') return 0;
  if (!['iter', 'next', 'StopIteration'].every((name) => isBuiltin(ctx, name))) return 0;
  const { source, edits, rng, book } = ctx;
  const loops: Loop[] = [];
  walk(ctx.root, (node) => {
    const loop = loopOf(ctx, node);
    if (loop) loops.push(loop);
  });

  let changes = 0;
  // Inner loops first: where loops end on the same line, the inner one's `del` goes in first.
  for (const { node, colon, first, otherwise } of loops.reverse()) {
    const lineEnd = source.indexOf('\n', node.end);
    const after = lineEnd === -1 ? source.length : lineEnd;
    const [end, endTo] = otherwise ? [otherwise.start, otherwise.end] : [after, after];
    const free = claims.free(node.start, colon.end) && claims.free(first.start);
    if (!rng.chance(ctx.tuning.oldIdioms.whileLoop) || !free || !claims.free(end, endTo)) continue;
    const scope = scopeOf(ctx, functionOf(node) as PyNode);
    const { iterators, loopFlags } = ctx.pyPools.names;
    const iterator = scope && iterators.find((name) => book.take(scope, name));
    const flag = scope && otherwise ? loopFlags.find((name) => book.take(scope, name)) : '';
    if (!iterator || flag === undefined) continue;
    claims.take(node.start, colon.end);
    claims.take(first.start);
    claims.take(end, endTo);

    const indent = indentAt(source, node.start);
    const inner = indentAt(source, first.start);
    const unit = unitOf(source, fieldOf(node, 'body') as PyNode);
    const target = textOf(source, fieldOf(node, 'left') as PyNode);
    const iterable = textOf(source, fieldOf(node, 'right') as PyNode);
    const header = [`${iterator} = iter(${iterable})`, flag && `${flag} = False`, 'while True:'];
    edits.replace(node.start, colon.end, header.filter(Boolean).join(`\n${indent}`));
    const step = [
      'try:',
      `${unit}${target} = next(${iterator})`,
      'except StopIteration:',
      flag && `${unit}${flag} = True`,
      `${unit}break`,
    ];
    edits.insert(
      first.start,
      step
        .filter(Boolean)
        .map((line) => `${line}\n${inner}`)
        .join(''),
    );
    if (otherwise) edits.replace(end, endTo, `del ${iterator}\n${indent}if ${flag}`);
    else edits.insert(after, `\n${indent}del ${iterator}`);
    changes++;
  }
  return changes;
}
