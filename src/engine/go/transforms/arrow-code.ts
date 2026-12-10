/**
 * Arrow code, Go's own kind: early returns turned inside out. An `if` that returns is followed by
 * an `else` it does not need, and a guard (`if err != nil { return err }`) is turned round so the
 * rest of the block moves into it, one level deeper, and the return ends up in an `else` far
 * below.
 *
 * Why each is safe:
 * - `if C { ...; return } return y` and `if C { ...; return } else { return y }` run the same
 *   code: the if's body ends in a return either way. The if's own variables (`if v := f(); C`)
 *   are seen in its else, so the return may name none of them; nor may a bare `return`, which
 *   names the function's results unseen, stand where one of them hides a result.
 * - `if C { return x }; S` runs S exactly when C is false, as `if !C { S } else { return x }`
 *   does. S moves into a block of its own, which changes nothing for it but where its
 *   declarations end, and nothing follows S in its block. Not when:
 *   - S declares with `:=` a variable it shares with code before it: in a block of its own, `:=`
 *     would declare a new one instead of setting that one;
 *   - S holds a label, or its function a goto: a goto may not jump into a block;
 *   - S ends a case with fallthrough, which must stay the last statement of the case;
 *   - S names a variable of the guard's own (`if err := f(); err != nil`), which it would see,
 *     or has a bare `return` and the guard declares a name of the function's results;
 *   - S holds a raw string or a block comment over several lines, whose text the new indentation
 *     would change.
 * - The new condition is the old one's exact negation: `==` for `!=`, or a `!` before it.
 *
 * gofmt leaves the result as it is: lines with comments at their ends are left alone, as gofmt
 * lines those up with their neighbours, and a condition keeps the depth gofmt spaces it by.
 */
import { Claims } from '../../text/claims.ts';
import { walk } from '../../tree-sitter.ts';
import { isMultiline } from '../lines.ts';
import { spelledNames } from '../names.ts';
import { fieldOf, type GoNode, namedChildren, textOf } from '../tree.ts';
import { functionAround, holdsVerbatim, indentOf, isStatement, STATEMENT_LISTS } from './blocks.ts';
import type { GoContext, GoTransform } from './types.ts';

/** A stretch of source and the text that takes its place. */
interface Rewrite {
  start: number;
  end: number;
  text: string;
}

/** Conditions that need no parentheses after `!`. */
const PRIMARY = new Set([
  'identifier',
  'selector_expression',
  'call_expression',
  'index_expression',
  'type_assertion_expression',
  'parenthesized_expression',
]);

/** The statements of a block or case, without the comments between them. */
const statementsOf = (list: GoNode) => namedChildren(list).filter(isStatement);

/**
 * The composite literals in parentheses around a condition, outside parentheses of their own,
 * as go/printer looks for them: with one of a named type, `if (Point{x, y}.In(r)) {`, whose
 * brace would start the body without them, gofmt keeps the parentheses. One of a generic type
 * needs them as much, but gofmt does not look for those.
 */
function literalsIn(parenthesized: GoNode): 'named' | 'generic' | undefined {
  let found: 'named' | 'generic' | undefined;
  const visit = (node: GoNode) => {
    if (node.type === 'parenthesized_expression') return;
    if (node.type !== 'composite_literal') {
      for (const child of node.children) visit(child);
      return;
    }
    const type = fieldOf(node, 'type')?.type;
    if (type === 'type_identifier' || type === 'qualified_type') found = 'named';
    else if (type === 'generic_type') found ??= 'generic';
  };
  for (const child of parenthesized.children) visit(child);
  return found;
}

/** The exact negation of a condition, written as gofmt would leave it. */
function negation(source: string, condition: GoNode): string | undefined {
  const text = textOf(source, condition);
  const operator = fieldOf(condition, 'operator');
  const op = operator && textOf(source, operator);
  if (condition.type === 'binary_expression' && operator && (op === '==' || op === '!=')) {
    const swapped = op === '==' ? '!=' : '==';
    return (
      source.slice(condition.start, operator.start) +
      swapped +
      source.slice(operator.end, condition.end)
    );
  }
  if (condition.type === 'unary_expression' && op === '!') {
    const operand = fieldOf(condition, 'operand');
    if (!operand) return undefined;
    // gofmt drops the parentheses around a whole condition, `if (a && b)` is `if a && b`, but
    // for a literal they hold.
    const literals = operand.type === 'parenthesized_expression' ? literalsIn(operand) : 'none';
    if (literals === 'generic') return undefined;
    const inner = literals === undefined ? namedChildren(operand) : [];
    return inner.length === 1 && inner[0] ? textOf(source, inner[0]) : textOf(source, operand);
  }
  if (PRIMARY.has(condition.type)) return `!${text}`;
  if (condition.type === 'binary_expression') return `!(${text})`;
  return undefined;
}

/** The names an if's initializer declares. */
function ownNames(ctx: GoContext, statement: GoNode): string[] {
  const initializer = fieldOf(statement, 'initializer');
  const names: string[] = [];
  if (initializer) {
    walk(initializer, (node) => {
      if (ctx.analysis.variableAt.get(node)?.declaration === node) {
        names.push(textOf(ctx.source, node));
      }
    });
  }
  return names;
}

/** Whether the rest of a node's last line is empty. */
function endsLine(source: string, at: number): boolean {
  return source[at] === '\n' || at === source.length;
}

/** Whether any line from the one before to the one after a stretch ends in a comment. */
function nearComments(ctx: GoContext, start: number, end: number): boolean {
  const { lines, cells } = ctx.analysis;
  const first = lines.lineOf(start) - 1;
  const last = lines.lineOf(end) + 1;
  for (let line = first; line <= last; line++) if (cells.has(line)) return true;
  return false;
}

/** The return an if's body ends in, if it ends in one. */
function endsInReturn(statement: GoNode): boolean {
  const body = fieldOf(statement, 'consequence');
  return body !== undefined && statementsOf(body).at(-1)?.type === 'return_statement';
}

/** `if C { ...; return } return y` with the return in an else. */
function elseAfterReturn(ctx: GoContext, list: GoNode): Rewrite | undefined {
  const { source } = ctx;
  const statements = statementsOf(list);
  const [branch, last] = statements.slice(-2);
  if (branch?.type !== 'if_statement' || last?.type !== 'return_statement') return undefined;
  if (fieldOf(branch, 'alternative') || !endsInReturn(branch)) return undefined;
  if (!/^\n[ \t]*$/.test(source.slice(branch.end, last.start))) return undefined;
  if (isMultiline(source, last) || !endsLine(source, last.end)) return undefined;
  if (nearComments(ctx, branch.start, last.end)) return undefined;
  const names = spelledNames(source, ctx.analysis, last);
  if (ownNames(ctx, branch).some((name) => names.has(name))) return undefined;
  const indent = indentOf(source, last);
  const text = ` else {\n${indent}\t${textOf(source, last)}\n${indent}}`;
  return { start: branch.end, end: last.end, text };
}

/** Whether a function has a goto anywhere in it. */
function hasGoto(fn: GoNode | undefined): boolean {
  let found = false;
  if (fn) {
    walk(fn, (node) => {
      if (node.type === 'goto_statement') found = true;
    });
  }
  return found;
}

/** Whether a `:=` in the statements sets a variable declared before them. */
function setsEarlierVariable(ctx: GoContext, statements: readonly GoNode[]): boolean {
  const start = statements[0]?.start ?? 0;
  return statements.some((statement) => {
    if (statement.type !== 'short_var_declaration') return false;
    const left = fieldOf(statement, 'left');
    return namedChildren(left ?? statement).some((name) => {
      const variable = ctx.analysis.variableAt.get(name);
      return variable !== undefined && variable.declaration.start < start;
    });
  });
}

/**
 * `if C { return x }; S` as `if !C { S } else { return x }`, with a guard further down S turned
 * round already: `inner`, which runs to the end of S.
 */
function invertedGuard(
  ctx: GoContext,
  list: GoNode,
  guard: GoNode,
  rest: readonly GoNode[],
  inner: Rewrite | undefined,
): Rewrite | undefined {
  const { source } = ctx;
  const condition = fieldOf(guard, 'condition');
  const body = fieldOf(guard, 'consequence');
  const last = rest.at(-1);
  if (!condition || !body || !last || fieldOf(guard, 'alternative')) return undefined;
  const inBody = statementsOf(body);
  if (inBody.length !== 1 || inBody[0]?.type !== 'return_statement') return undefined;
  if (isMultiline(source, condition) || !endsLine(source, guard.end)) return undefined;
  if (!endsLine(source, last.end) || nearComments(ctx, guard.start, last.end)) return undefined;
  if (rest.some((s) => s.type === 'fallthrough_statement') || setsEarlierVariable(ctx, rest)) {
    return undefined;
  }
  let labeled = false;
  for (const statement of rest) {
    walk(statement, (node) => {
      if (node.type === 'labeled_statement') labeled = true;
    });
    if (holdsVerbatim(source, statement)) return undefined;
  }
  if (labeled || hasGoto(functionAround(list))) return undefined;
  const names = new Set(
    rest.flatMap((statement) => [...spelledNames(source, ctx.analysis, statement)]),
  );
  if (ownNames(ctx, guard).some((name) => names.has(name))) return undefined;
  const negated = negation(source, condition);
  if (negated === undefined) return undefined;

  const indent = indentOf(source, guard);
  const header =
    source.slice(guard.start, condition.start) + negated + source.slice(condition.end, body.start);
  // The lines after the guard's, one tab deeper.
  const after = inner
    ? source.slice(guard.end + 1, inner.start) + inner.text
    : source.slice(guard.end + 1, last.end);
  const moved = after
    .split('\n')
    .map((line) => (line === '' ? line : `\t${line}`))
    .join('\n');
  const otherwise = source.slice(body.start + 1, body.end - 1);
  const text = `${header}{\n${moved}\n${indent}} else {${otherwise}}`;
  return { start: guard.start, end: last.end, text };
}

export const arrowCode: GoTransform = {
  id: 'arrow-code',
  movesLines: true,
  run(ctx) {
    const { root, rng, edits } = ctx;
    const odds = ctx.tuning.arrowCode;
    const claims = new Claims();
    const take = ({ start, end, text }: Rewrite) => {
      if (!claims.take(start, end)) return 0;
      edits.replace(start, end, text);
      return 1;
    };
    const lists: GoNode[] = [];
    walk(root, (node) => {
      if (STATEMENT_LISTS.has(node.type)) lists.push(node);
    });

    let changes = 0;
    for (const list of lists) {
      const statements = statementsOf(list);
      // From the last guard up, each turned round around what the ones below it became: a run
      // of guards becomes a pyramid.
      let inverted: Rewrite | undefined;
      let count = 0;
      for (let i = statements.length - 2; i >= 0; i--) {
        const guard = statements[i] as GoNode;
        if (guard.type !== 'if_statement' || !rng.chance(odds.invertGuard)) continue;
        const rewrite = invertedGuard(ctx, list, guard, statements.slice(i + 1), inverted);
        if (rewrite) {
          inverted = rewrite;
          count++;
        }
      }
      if (inverted) {
        if (take(inverted)) changes += count;
        continue;
      }
      const rewrite = rng.chance(odds.elseAfterReturn) ? elseAfterReturn(ctx, list) : undefined;
      if (rewrite) changes += take(rewrite);
    }
    return changes;
  },
};
