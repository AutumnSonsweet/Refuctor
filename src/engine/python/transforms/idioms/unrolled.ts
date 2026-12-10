/**
 * Comprehensions written out as the loops they stand for: `out = [f(x) for x in xs if x]` becomes
 * a list built up in a temporary with a for, an if and an append, then handed to `out`.
 */

import type { Claims } from '../../../text/claims.ts';
import { indentAt } from '../../lines.ts';
import type { PyNode } from '../../tree.ts';
import { fieldOf, hasToken, namedChildren, textOf, walk } from '../../tree.ts';
import { blockOf, functionOf, standsAlone, unitOf } from '../blocks.ts';
import { scopeOf } from '../facts.ts';
import type { PyContext } from '../types.ts';

/**
 * What a comprehension must not hold for its loop to behave the same: anything that awaits,
 * yields or binds outside it, and scopes of its own, which would see the loop's names differently.
 */
const UNSAFE = new Set([
  'await',
  'yield',
  'named_expression',
  'lambda',
  'list_comprehension',
  'set_comprehension',
  'dictionary_comprehension',
  'generator_expression',
  'comment',
]);

/** The comprehension's parts, if none of them is unsafe to move out of it. */
function clauses(comprehension: PyNode): { body: PyNode; parts: PyNode[] } | undefined {
  const body = fieldOf(comprehension, 'body');
  const parts = namedChildren(comprehension).filter((part) => part !== body);
  // One iterable per clause: `for x in a, b` makes a tuple only in a for statement.
  let safe =
    !!body &&
    parts.every(
      (part) =>
        !hasToken(part, 'async') &&
        part.children.filter((child) => child.field === 'right').length < 2,
    );
  for (const part of namedChildren(comprehension)) {
    walk(part, (node) => {
      safe &&= !UNSAFE.has(node.type);
    });
  }
  return safe && body ? { body, parts } : undefined;
}

/** A node's text with some of the identifiers in it renamed. */
function renamedText(source: string, node: PyNode, names: ReadonlyMap<PyNode, string>): string {
  const inside = [...names].filter(([id]) => id.start >= node.start && id.end <= node.end);
  inside.sort(([a], [b]) => a.start - b.start);
  let text = '';
  let at = node.start;
  for (const [id, name] of inside) {
    text += source.slice(at, id.start) + name;
    at = id.end;
  }
  return text + source.slice(at, node.end);
}

/**
 * `tmp = []`, the loop that appends to it, and `out = tmp`, for `out = [...]` in a function. The
 * loop's names are new ones, as the comprehension's never reached the function; the list is built
 * aside, so `out` keeps its old value if the loop raises, as it would have.
 */
export function unrolledComprehensions(ctx: PyContext, claims: Claims): number {
  const { source, edits, book, rng } = ctx;
  let changes = 0;
  walk(ctx.root, (statement) => {
    if (statement.type !== 'expression_statement') return;
    const [assignment, ...rest] = namedChildren(statement);
    const target = assignment?.type === 'assignment' ? fieldOf(assignment, 'left') : undefined;
    const value = assignment && fieldOf(assignment, 'right');
    if (rest.length || !target || fieldOf(assignment as PyNode, 'type')) return;
    if (value?.type !== 'list_comprehension' || target.type === 'pattern_list') return;
    const fn = functionOf(statement);
    const scope = fn && scopeOf(ctx, fn);
    const block = blockOf(statement);
    const parts = clauses(value);
    if (!scope || !block || !parts || !standsAlone(source, edits, statement)) return;
    const own = scopeOf(ctx, value);
    if (
      !own ||
      !rng.chance(ctx.tuning.oldIdioms.unrolled) ||
      !claims.free(statement.start, statement.end)
    )
      return;

    const renames = new Map<PyNode, string>();
    for (const variable of own.variables.values()) {
      const name = [`${variable.name}2`, `${variable.name}_`, `each_${variable.name}`].find((c) =>
        book.take(scope, c),
      );
      if (!name) return;
      for (const node of variable.occurrences) renames.set(node, name);
    }
    const temp = ctx.pyPools.names.temps.find((name) => book.take(scope, name));
    if (!temp) return;

    const indent = indentAt(source, statement.start);
    const unit = unitOf(source, block);
    const lines = [`${temp} = []`];
    let depth = indent;
    for (const part of parts.parts) {
      if (part.type === 'for_in_clause') {
        const left = renamedText(source, fieldOf(part, 'left') as PyNode, renames);
        const right = renamedText(source, fieldOf(part, 'right') as PyNode, renames);
        lines.push(`${depth}for ${left} in ${right}:`);
      } else {
        lines.push(`${depth}if ${renamedText(source, namedChildren(part)[0] as PyNode, renames)}:`);
      }
      depth += unit;
    }
    lines.push(`${depth}${temp}.append(${renamedText(source, parts.body, renames)})`);
    lines.push(`${indent}${textOf(source, target)} = ${temp}`);
    claims.take(statement.start, statement.end);
    edits.replace(statement.start, statement.end, lines.join('\n'));
    changes++;
  });
  return changes;
}
