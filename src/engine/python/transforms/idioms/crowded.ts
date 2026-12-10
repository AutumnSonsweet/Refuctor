/**
 * Lines written as if newlines cost money and parentheses were free: neighbouring statements
 * joined with semicolons, and `return (x)`, `if (ok):`, `while (busy):`.
 */

import type { Claims } from '../../../text/claims.ts';
import { fieldOf, isDocstring, type PyNode, statementsOf, textOf, walk } from '../../tree.ts';
import type { PyContext } from '../types.ts';

/** The longest line joining may make. */
const MAX_JOINED = 120;

/** Whether a statement is a simple one that can share a line: an expression or an assignment. */
function joinable(source: string, statement: PyNode): boolean {
  return (
    statement.type === 'expression_statement' &&
    !isDocstring(source, statement) &&
    !textOf(source, statement).includes('\n')
  );
}

/**
 * `a = 1; b = 2` for two simple statements on lines of their own, one right after the other, with
 * no comment or blank line between them.
 */
export function joinedLines(ctx: PyContext, claims: Claims): number {
  const { source, edits, rng } = ctx;
  let changes = 0;
  walk(ctx.root, (node) => {
    if (node.type !== 'block' && node.type !== 'module') return;
    const statements = statementsOf(node);
    for (let i = 1; i < statements.length; i++) {
      const [a, b] = [statements[i - 1] as PyNode, statements[i] as PyNode];
      const gap = source.slice(a.end, b.start);
      if (!joinable(source, a) || !joinable(source, b) || !/^\n[ \t]*$/.test(gap)) continue;
      const line = source.slice(source.lastIndexOf('\n', a.start) + 1, a.end);
      if (!edits.startsLine(a) || line.length + 2 + b.end - b.start > MAX_JOINED) continue;
      if (!rng.chance(ctx.tuning.oldIdioms.joinedLines) || !claims.free(a.start, b.end)) continue;
      claims.take(a.end, b.start);
      edits.replace(a.end, b.start, '; ');
      changes++;
    }
  });
  return changes;
}

/** Expressions that already wear parentheses, or would mean something else in them. */
const BARE_ONLY = new Set(['parenthesized_expression', 'tuple', 'yield']);

/** `return (x)` and `if (ok):`, where the parentheses change nothing. */
export function extraParentheses(ctx: PyContext, claims: Claims): number {
  const { source, edits, rng } = ctx;
  let changes = 0;
  walk(ctx.root, (node) => {
    let value: PyNode | undefined;
    if (node.type === 'return_statement') [value] = node.children.filter((c) => c.named);
    else if (['if_statement', 'elif_clause', 'while_statement'].includes(node.type)) {
      value = fieldOf(node, 'condition');
    }
    if (!value || value.type === 'comment' || BARE_ONLY.has(value.type)) return;
    // `return *a, b` keeps its star bare: `(*a)` alone would not parse.
    if (value.children.some((c) => c.type === 'list_splat')) return;
    if (!rng.chance(ctx.tuning.oldIdioms.parentheses) || !claims.take(value.start, value.end))
      return;
    edits.replace(value.start, value.end, `(${textOf(source, value)})`);
    changes++;
  });
  return changes;
}
