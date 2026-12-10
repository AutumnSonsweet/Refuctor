/**
 * Boolean detours, as the JavaScript transform writes them, in Go's words: `if ok` becomes
 * `if ok == true` or `if !!ok`, `if !ok` becomes `if ok == false`, `a != b` becomes `!(a == b)`,
 * and `return a < b` becomes an if that returns true, and a return of false.
 *
 * Why each is safe:
 * - The condition of an if or a for is a boolean, whatever its type is called (`type flag bool`):
 *   compared with the untyped constant true it gives itself, with false its negation.
 * - `==` and `!=` are each other's exact negation for every type, floats with NaN included.
 * - A return of a comparison, or of comparisons joined by `&&`, `||` and `!`, returns an untyped
 *   boolean, as `true` and `false` are: in whatever result type takes it (bool, a named bool, an
 *   interface) they become the same values.
 * - Every expression keeps its text and is evaluated once, as before.
 *
 * Nothing changes in a file that sees a true or a false of its own, or its package's.
 *
 * gofmt spaces the operators of an expression by how deep it sits (go/printer's depth), so an
 * expression moves only where it sits as deep as before: a condition in parentheses, which count
 * one level less, or one with no operators of its own.
 */
import { Claims } from '../../text/claims.ts';
import { walk } from '../../tree-sitter.ts';
import { isMultiline } from '../lines.ts';
import { fieldOf, type GoNode, textOf } from '../tree.ts';
import { indentOf, isStatement, mayResize, standsAlone } from './blocks.ts';
import { isPredeclared } from './predeclared.ts';
import type { GoContext, GoTransform } from './types.ts';

const COMPARISONS = new Set(['==', '!=', '<', '<=', '>', '>=']);
const LOGICAL = new Set(['&&', '||']);

/** Operands that need no parentheses next to `==`. */
const PRIMARY = new Set([
  'identifier',
  'selector_expression',
  'call_expression',
  'index_expression',
  'slice_expression',
  'type_assertion_expression',
  'parenthesized_expression',
  'nil',
  'int_literal',
  'float_literal',
  'rune_literal',
  'interpreted_string_literal',
  'raw_string_literal',
]);

/** Whether an expression has no binary operators in it, whose spacing gofmt sets by depth. */
function flat(node: GoNode): boolean {
  let found = false;
  walk(node, (inner) => {
    if (inner.type === 'binary_expression') found = true;
  });
  return !found;
}

const operatorOf = (source: string, node: GoNode) => {
  const operator = fieldOf(node, 'operator');
  return operator ? textOf(source, operator) : undefined;
};

/** The conditions of the file's ifs and fors. */
function conditions(root: GoNode): GoNode[] {
  const found: GoNode[] = [];
  walk(root, (node) => {
    if (node.type === 'if_statement' || node.type === 'for_clause') {
      const condition = fieldOf(node, 'condition');
      if (condition) found.push(condition);
    } else if (node.type === 'for_statement') {
      // `for x < y {`: the condition is the one child that is neither body nor clause.
      const condition = node.children.find(
        (child) =>
          child.named &&
          child.field === undefined &&
          !['for_clause', 'range_clause', 'comment'].includes(child.type),
      );
      if (condition) found.push(condition);
    }
  });
  return found;
}

/** A longer way to ask whether a condition holds. */
function detour(ctx: GoContext, condition: GoNode): string | undefined {
  const { source, rng } = ctx;
  const text = textOf(source, condition);
  if (condition.type === 'true' || condition.type === 'false') return undefined;
  if (condition.type === 'binary_expression') {
    return rng.chance(ctx.tuning.booleanDetour.equalsTrue) ? `(${text}) == true` : `!!(${text})`;
  }
  if (condition.type === 'unary_expression' && operatorOf(source, condition) === '!') {
    const operand = fieldOf(condition, 'operand');
    if (!operand || !PRIMARY.has(operand.type)) return undefined;
    if (operand.type !== 'parenthesized_expression' && !flat(operand)) return undefined;
    return `${textOf(source, operand)} == false`;
  }
  if (!PRIMARY.has(condition.type)) return undefined;
  return flat(condition) && rng.chance(ctx.tuning.booleanDetour.equalsTrue)
    ? `${text} == true`
    : `!!${text}`;
}

/** `a != b` as `!(a == b)`, and the other way round, for operands with no operators in them. */
function negatedComparison(source: string, node: GoNode): string | undefined {
  const operator = operatorOf(source, node);
  if (operator !== '==' && operator !== '!=') return undefined;
  const [left, right] = [fieldOf(node, 'left'), fieldOf(node, 'right')];
  if (!left || !right) return undefined;
  for (const side of [left, right]) if (!PRIMARY.has(side.type) || !flat(side)) return undefined;
  const opposite = operator === '==' ? '!=' : '==';
  return `!(${textOf(source, left)} ${opposite} ${textOf(source, right)})`;
}

/**
 * Whether an expression is an untyped boolean, as `true` is: a comparison, or comparisons joined
 * by `&&`, `||` and `!`. Those of a named bool type (`!ok` with `ok flag`) are of that type, and
 * a function returning an interface would return a value of another type in its place.
 */
function untypedBoolean(source: string, node: GoNode): boolean {
  const operator = operatorOf(source, node);
  if (node.type === 'parenthesized_expression') {
    const [inner, ...rest] = node.children.filter((child) => child.named);
    return inner !== undefined && rest.length === 0 && untypedBoolean(source, inner);
  }
  if (node.type === 'unary_expression' && operator === '!') {
    const operand = fieldOf(node, 'operand');
    return operand !== undefined && untypedBoolean(source, operand);
  }
  if (node.type !== 'binary_expression' || operator === undefined) return false;
  if (COMPARISONS.has(operator)) return true;
  const [left, right] = [fieldOf(node, 'left'), fieldOf(node, 'right')];
  return (
    LOGICAL.has(operator) &&
    left !== undefined &&
    right !== undefined &&
    untypedBoolean(source, left) &&
    untypedBoolean(source, right)
  );
}

/**
 * Whether an expression holds a composite literal, `T{}`, which an if's condition reads as the
 * start of its body unless it is in parentheses.
 */
function hasLiteral(node: GoNode): boolean {
  let found = false;
  walk(node, (inner) => {
    if (inner.type === 'composite_literal') found = true;
  });
  return found;
}

/** `return a < b` as an if returning true, and a return of false. */
function branchedReturn(ctx: GoContext, statement: GoNode): string | undefined {
  const { source } = ctx;
  const values = statement.children.filter((child) => child.named);
  const list = values.length === 1 ? values[0] : undefined;
  const parts = list?.type === 'expression_list' ? list.children.filter((c) => c.named) : [];
  const value = parts.length === 1 ? parts[0] : undefined;
  if (!value || isMultiline(source, value)) return undefined;
  if (!untypedBoolean(source, value) || hasLiteral(value)) return undefined;
  if (!isStatement(statement) || !standsAlone(source, statement)) return undefined;
  if (!mayResize(ctx, statement)) return undefined;
  const indent = indentOf(source, statement);
  return [
    `if ${textOf(source, value)} {`,
    `${indent}\treturn true`,
    `${indent}}`,
    `${indent}return false`,
  ].join('\n');
}

/** Whether the file sees a true or a false other than Go's. */
function redefinesBooleans(ctx: GoContext): boolean {
  return !isPredeclared(ctx, 'true') || !isPredeclared(ctx, 'false');
}

export const booleanDetour: GoTransform = {
  id: 'boolean-detour',
  movesLines: true,
  run(ctx) {
    const { source, root, rng, edits } = ctx;
    if (redefinesBooleans(ctx)) return 0;
    const claims = new Claims();
    const rewrite = (node: GoNode, text: string | undefined) => {
      if (text === undefined || !claims.take(node.start, node.end)) return 0;
      edits.replace(node.start, node.end, text);
      return 1;
    };
    let changes = 0;

    const returns: GoNode[] = [];
    const comparisons: GoNode[] = [];
    walk(root, (node) => {
      if (node.type === 'return_statement') returns.push(node);
      if (node.type === 'binary_expression') comparisons.push(node);
    });

    for (const statement of returns) {
      if (rng.chance(ctx.tuning.booleanDetour.returned)) {
        changes += rewrite(statement, branchedReturn(ctx, statement));
      }
    }
    for (const condition of conditions(root)) {
      if (isMultiline(source, condition) || !mayResize(ctx, condition)) continue;
      if (claims.free(condition.start, condition.end) && rng.chance(ctx.tuning.booleanDetour.test))
        changes += rewrite(condition, detour(ctx, condition));
    }
    for (const node of comparisons) {
      if (!mayResize(ctx, node) || !rng.chance(ctx.tuning.booleanDetour.negate)) continue;
      changes += rewrite(node, negatedComparison(source, node));
    }
    return changes;
  },
};
