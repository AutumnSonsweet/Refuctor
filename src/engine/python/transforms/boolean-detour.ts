/**
 * Boolean detours, as the JavaScript transform writes them, in Python's words: `if x:` becomes
 * `if bool(x) is True:`, `if not not x:` or `if (True if x else False):`, a test that is surely a
 * bool gets `== True`, a list gets `len(xs) > 0`, and `return a in b` becomes an if/else
 * returning True or False. Also `not a is b` for `a is not b`, and the old `c and a or b` for
 * `a if c else b`.
 *
 * A detour only goes where the value is used for its truthiness alone, or is a bool already, and
 * it asks for the truthiness exactly as often as the original did: `bool(x)` and `if x` both call
 * `__bool__` once.
 */
import type { Rng } from '../../random.ts';
import { Claims } from '../../text/claims.ts';
import { indentAt } from '../lines.ts';
import { fieldOf, namedChildren, type PyNode, textOf, walk } from '../tree.ts';
import { blockOf, functionOf, standsAlone, unitOf } from './blocks.ts';
import { isBuiltin, isSurelyBool, isSurelySized } from './facts.ts';
import type { PyContext, PyTransform } from './types.ts';

/** Expressions that need no parentheses wherever an operand goes. */
const PRIMARY = new Set([
  'identifier',
  'call',
  'attribute',
  'subscript',
  'integer',
  'float',
  'string',
  'concatenated_string',
  'true',
  'false',
  'none',
  'parenthesized_expression',
  'list',
  'dictionary',
  'set',
  'tuple',
  'list_comprehension',
  'dictionary_comprehension',
  'set_comprehension',
  'generator_expression',
]);

/** The parts of an expression, without comments between them. */
const partsOf = (node: PyNode) => namedChildren(node).filter((c) => c.type !== 'comment');

/** Whether a node sits in an f-string's replacement field, where quotes and backslashes are tight. */
function inString(node: PyNode): boolean {
  for (let at = node.parent; at; at = at.parent) if (at.type === 'string') return true;
  return false;
}

/**
 * Whether a test is `__name__ == "__main__"`, which people, tools and the verifier all know on
 * sight: it stays as it is.
 */
function isMainTest(source: string, node: PyNode): boolean {
  const text = textOf(source, node)
    .replace(/[\s()]+/g, '')
    .replaceAll("'", '"');
  return text === '__name__=="__main__"' || text === '"__main__"==__name__';
}

/** Letters, digits and underscores, which run together into one word. */
const WORD = /[\p{L}\p{N}_]/u;

/** The text with a space where it would run into a word beside the node, as in `while(x):`. */
function spaced(source: string, node: PyNode, text: string): string {
  const joins = (a: string | undefined, b: string | undefined) =>
    WORD.test(a ?? '') && WORD.test(b ?? '');
  const before = joins(source[node.start - 1], text[0]) ? ' ' : '';
  const after = joins(text.at(-1), source[node.end]) ? ' ' : '';
  return `${before}${text}${after}`;
}

/** Expressions only ever tested for truthiness, outermost first. */
function truthinessOnly(source: string, root: PyNode): PyNode[] {
  const found: PyNode[] = [];
  const add = (node: PyNode | undefined) => {
    if (!node) return;
    found.push(node);
    if (node.type === 'boolean_operator') {
      add(fieldOf(node, 'left'));
      add(fieldOf(node, 'right'));
    }
    const [inner, ...rest] = node.type === 'parenthesized_expression' ? partsOf(node) : [];
    if (rest.length === 0) add(inner);
  };
  walk(root, (node) => {
    switch (node.type) {
      case 'if_statement':
      case 'elif_clause':
      case 'while_statement':
        add(fieldOf(node, 'condition'));
        break;
      case 'conditional_expression':
        add(partsOf(node)[1]);
        break;
      case 'not_operator':
        add(fieldOf(node, 'argument'));
        break;
      case 'assert_statement':
      case 'if_clause':
        add(partsOf(node)[0]);
        break;
    }
  });
  return found.filter((node) => !inString(node) && !isMainTest(source, node));
}

/** A longer way to ask whether `e` is truthy. */
function detour(ctx: PyContext, e: PyNode, rng: Rng): string | undefined {
  if (e.type === 'true' || e.type === 'false') return undefined;
  const text = textOf(ctx.source, e);
  const operand = PRIMARY.has(e.type) ? text : `(${text})`;
  const variants: (() => string)[] = [
    () => `not not ${operand}`,
    () => `(True if ${operand} else False)`,
  ];
  if (isBuiltin(ctx, 'bool')) {
    variants.push(
      () => `bool(${text}) is True`,
      () => `bool(${text}) == True`,
      () => `bool(${text}) is not False`,
    );
  }
  if (isSurelyBool(ctx, e)) {
    variants.push(
      () => `${operand} == True`,
      () => `${operand} is True`,
      () => `${operand} != False`,
    );
  }
  if (e.type === 'identifier' && isSurelySized(ctx, e) && isBuiltin(ctx, 'len')) {
    variants.push(
      () => `len(${text}) > 0`,
      () => `len(${text}) != 0`,
      () => `not len(${text}) == 0`,
    );
  }
  return rng.pick(variants)();
}

/** `not a is b` for `a is not b`, and `not a in b` for `a not in b`: one test, said backwards. */
function negatedComparison(source: string, node: PyNode): string | undefined {
  if (node.type !== 'comparison_operator') return undefined;
  const operators = node.children.filter((c) => c.field === 'operators');
  const [left, right, ...rest] = partsOf(node);
  const kind = operators[0]?.type;
  if (!left || !right || rest.length || operators.some((op) => op.type !== kind)) return undefined;
  const positive = kind === 'is not' ? 'is' : kind === 'not in' ? 'in' : undefined;
  if (!positive || operators.length !== 2) return undefined;
  return `not ${textOf(source, left)} ${positive} ${textOf(source, right)}`;
}

/** A literal that is always truthy and asks nothing of any object to say so. */
function isTruthyLiteral(source: string, node: PyNode): boolean {
  const text = textOf(source, node);
  switch (node.type) {
    case 'true':
      return true;
    case 'integer':
    case 'float':
      return Number(text.replaceAll('_', '')) !== 0 && !/[jJ]$/.test(text);
    case 'string':
      return !/^[rRbBuU]*(''|""|''''''|"""""")$/.test(text) && !/^[a-zA-Z]*[fF]/.test(text);
    default:
      return false;
  }
}

/** Operands that would bind differently next to `and` and `or` without parentheses. */
const LOOSE = new Set(['boolean_operator', 'conditional_expression', 'lambda', 'named_expression']);

/**
 * `c and a or b` for `a if c else b`. Only where `a` is a truthy literal, so `or` never looks at
 * anything but that literal, and `c` is surely a bool: when it is false, `or` tests it again.
 */
function andOr(ctx: PyContext, node: PyNode): string | undefined {
  if (node.type !== 'conditional_expression') return undefined;
  const [then, test, otherwise, ...rest] = partsOf(node);
  if (!then || !test || !otherwise || rest.length) return undefined;
  if (!isTruthyLiteral(ctx.source, then) || !isSurelyBool(ctx, test)) return undefined;
  const wrap = (part: PyNode) =>
    LOOSE.has(part.type) ? `(${textOf(ctx.source, part)})` : textOf(ctx.source, part);
  return `${wrap(test)} and ${textOf(ctx.source, then)} or ${wrap(otherwise)}`;
}

/** `return test` with a test that is surely a bool, as an if/else returning True or False. */
function branchedReturn(ctx: PyContext, statement: PyNode): string | undefined {
  const [value, ...rest] = partsOf(statement);
  const block = blockOf(statement);
  if (!value || rest.length || !block || value.type === 'true' || value.type === 'false') return;
  if (!functionOf(statement) || !standsAlone(ctx.source, ctx.edits, statement)) return;
  if (!isSurelyBool(ctx, value)) return;
  const indent = indentAt(ctx.source, statement.start);
  const unit = unitOf(ctx.source, block);
  return [
    `if ${textOf(ctx.source, value)}:`,
    `${indent}${unit}return True`,
    `${indent}else:`,
    `${indent}${unit}return False`,
  ].join('\n');
}

export const booleanDetour: PyTransform = {
  id: 'boolean-detour',
  run(ctx) {
    const { source, root, rng, edits } = ctx;
    const odds = ctx.tuning.booleanDetour;
    const claims = new Claims();
    const rewrite = (node: PyNode, text: string | undefined) => {
      if (text === undefined || !claims.take(node.start, node.end)) return 0;
      edits.replace(node.start, node.end, spaced(source, node, text));
      return 1;
    };
    let changes = 0;

    const comparisons: PyNode[] = [];
    const conditionals: PyNode[] = [];
    const returns: PyNode[] = [];
    walk(root, (node) => {
      if (inString(node)) return;
      if (node.type === 'comparison_operator') comparisons.push(node);
      if (node.type === 'conditional_expression') conditionals.push(node);
      if (node.type === 'return_statement') returns.push(node);
    });

    for (const node of comparisons) {
      if (rng.chance(odds.negate)) changes += rewrite(node, negatedComparison(source, node));
    }
    // Innermost first, as the JavaScript transform goes.
    for (const node of truthinessOnly(source, root).reverse()) {
      if (claims.free(node.start, node.end) && rng.chance(odds.test)) {
        changes += rewrite(node, detour(ctx, node, rng));
      }
    }
    for (const node of conditionals) {
      if (rng.chance(odds.andOr)) changes += rewrite(node, andOr(ctx, node));
    }
    for (const statement of returns) {
      if (rng.chance(odds.returned)) changes += rewrite(statement, branchedReturn(ctx, statement));
    }
    return changes;
  },
};
