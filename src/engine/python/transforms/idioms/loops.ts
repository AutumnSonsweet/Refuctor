/**
 * Loops as people coming from C write them: `for i in range(len(xs)):` with `x = xs[i]` first
 * thing in the body, for `for x in xs:` and `for i, x in enumerate(xs):`; and `d.keys()` where a
 * dict is looped over or asked whether it holds a key.
 */

import type { Claims } from '../../../text/claims.ts';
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
import { functionOf } from '../blocks.ts';
import { isBuiltin, isSurelyDict, isSurelySequence, scopeOf } from '../facts.ts';
import type { PyContext } from '../types.ts';

/**
 * Whether a use of a list keeps it to itself, so that nothing else can change it behind a loop's
 * back: assigned to, looped over (enumerated too), measured, indexed, tested with `in`, or its own
 * method called.
 * Passing it anywhere else, or assigning it to another name, would share it.
 */
function keepsToItself(source: string, node: PyNode): boolean {
  const parent = node.parent;
  if (!parent) return false;
  switch (parent.type) {
    case 'assignment':
    case 'augmented_assignment':
      return node.field === 'left';
    case 'for_statement':
      return node.field === 'right';
    case 'subscript':
      return node.field === 'value';
    case 'comparison_operator': {
      const operators = parent.children.filter((child) => child.field === 'operators');
      const [only, ...more] = operators;
      const membership = only?.type === 'in' || only?.type === 'not in';
      return membership && !more.length && node === namedChildren(parent).at(-1);
    }
    case 'attribute': {
      const call = parent.parent;
      const called = call?.type === 'call' && fieldOf(call, 'function') === parent;
      return node.field === 'object' && called;
    }
    case 'argument_list': {
      const call = parent.parent;
      const fn = call?.type === 'call' ? fieldOf(call, 'function') : undefined;
      const name = fn?.type === 'identifier' ? textOf(source, fn) : '';
      // `enumerate(xs)` hands the list to nothing but the loop it heads.
      const counted =
        name === 'enumerate' && call?.field === 'right' && call.parent?.type === 'for_statement';
      return (name === 'len' || counted) && namedChildren(parent).length === 1;
    }
    default:
      return false;
  }
}

/** Whether every use of the variable keeps it to itself, and none is inside the node. */
function untouchedBy(source: string, variable: Variable, node: PyNode): boolean {
  return variable.occurrences.every(
    (use) => (use.start < node.start || use.end > node.end) && keepsToItself(source, use),
  );
}

/** The parts of a loop that goes over a list: the list, the target, and an index name if given. */
function indexable(
  ctx: PyContext,
  loop: PyNode,
): { list: PyNode; target: PyNode; index?: PyNode } | undefined {
  const left = fieldOf(loop, 'left');
  let right = fieldOf(loop, 'right');
  if (!left || !right || hasToken(loop, 'async')) return undefined;
  let target = left;
  let index: PyNode | undefined;
  if (right.type === 'call') {
    // `for i, x in enumerate(xs):`, which the index takes over.
    const fn = fieldOf(right, 'function');
    const args = fieldOf(right, 'arguments');
    const parts = namedChildren(left);
    const [list, ...more] = args ? namedChildren(args) : [];
    const pattern = left.type === 'pattern_list' || left.type === 'tuple_pattern';
    if (fn?.type !== 'identifier' || textOf(ctx.source, fn) !== 'enumerate') return undefined;
    if (!isBuiltin(ctx, 'enumerate') || !list || more.length || !pattern || parts.length !== 2) {
      return undefined;
    }
    if (parts[0]?.type !== 'identifier') return undefined;
    index = parts[0];
    target = parts[1] as PyNode;
    right = list;
  }
  if (right.type !== 'identifier' || !isSurelySequence(ctx, right)) return undefined;
  if (textOf(ctx.source, target).includes('\n')) return undefined;
  return { list: right, target, index };
}

/**
 * `for i in range(len(xs)):` and `x = xs[i]` for `for x in xs:`. Only for a local that only ever
 * holds a list, tuple or string and never leaves where it is, and that the loop does not touch:
 * a loop over the list itself would see items appended in its body, one by index would not.
 */
export function indexedLoops(ctx: PyContext, claims: Claims): number {
  if (!isBuiltin(ctx, 'range') || !isBuiltin(ctx, 'len')) return 0;
  let changes = 0;
  walk(ctx.root, (loop) => {
    if (loop.type !== 'for_statement') return;
    const fn = functionOf(loop);
    const scope = fn && scopeOf(ctx, fn);
    const parts = scope && indexable(ctx, loop);
    const body = fieldOf(loop, 'body');
    const [first] = body ? statementsOf(body) : [];
    if (!scope || !parts || !body || !first) return;
    const variable = ctx.analysis.variableAt.get(parts.list);
    if (
      !variable ||
      !untouchedBy(ctx.source, variable, body) ||
      !ctx.rng.chance(ctx.tuning.oldIdioms.indexedLoop)
    )
      return;
    const name =
      parts.index !== undefined
        ? textOf(ctx.source, parts.index)
        : ctx.pyPools.names.indexes.find((candidate) => ctx.book.isFree(scope, candidate));
    const left = fieldOf(loop, 'left') as PyNode;
    const right = fieldOf(loop, 'right') as PyNode;
    if (!name || !claims.free(left.start, right.end) || !claims.free(first.start)) return;
    if (parts.index === undefined) ctx.book.take(scope, name);
    claims.take(left.start, right.end);
    claims.take(first.start);
    const list = textOf(ctx.source, parts.list);
    ctx.edits.replace(left.start, right.end, `${name} in range(len(${list}))`);
    ctx.edits.statementBefore(first, `${textOf(ctx.source, parts.target)} = ${list}[${name}]`);
    changes++;
  });
  return changes;
}

/**
 * `d.keys()` for a dict looped over or tested with `in`. A keys view finds and walks the keys
 * exactly as the dict does, and complains the same way if the dict changes size during the loop.
 */
export function keysViews(ctx: PyContext, claims: Claims): number {
  let changes = 0;
  walk(ctx.root, (node) => {
    if (node.type !== 'identifier') return;
    const parent = node.parent;
    const looped = parent?.type === 'for_statement' && fieldOf(parent, 'right') === node;
    const operators =
      parent?.type === 'comparison_operator'
        ? parent.children.filter((child) => child.field === 'operators')
        : [];
    const tested =
      operators.length > 0 &&
      operators.every((op) => op.type === 'in' || op.type === 'not in') &&
      namedChildren(parent as PyNode).length === 2 &&
      namedChildren(parent as PyNode)[1] === node;
    // Where it is is quick to see; what it holds takes reading every binding.
    if (!looped && !tested) return;
    if (
      !isSurelyDict(ctx, node) ||
      !ctx.rng.chance(ctx.tuning.oldIdioms.keysView) ||
      !claims.take(node.start, node.end)
    ) {
      return;
    }
    ctx.edits.replace(node.start, node.end, `${textOf(ctx.source, node)}.keys()`);
    changes++;
  });
  return changes;
}
