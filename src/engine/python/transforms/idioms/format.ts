/**
 * f-strings as they were written before Python 3.6: `"{} x {!r:>5}".format(a, b)` for
 * `f"{a} x {b!r:>5}"`. Both format each value with `format(value, spec)`, after the same
 * conversion; `%` is not used, since it would spread a tuple value over its fields.
 */

import type { Claims } from '../../../text/claims.ts';
import { fieldOf, hasToken, namedChildren, type PyNode, textOf, walk } from '../../tree.ts';
import { isSurelyBound } from '../facts.ts';
import type { PyContext } from '../types.ts';

/** Constants that evaluate to themselves, without running anything. */
const CONSTANTS = new Set(['integer', 'float', 'true', 'false', 'none']);

/**
 * Whether evaluating an expression can neither run code nor fail, nor give another value after
 * the fields before it are formatted: a constant, or a local that is surely bound there and that
 * no function inside rebinds, as one that declares it `nonlocal` could while it formats a field.
 */
function isQuiet(ctx: PyContext, node: PyNode): boolean {
  if (CONSTANTS.has(node.type)) return true;
  if (node.type === 'string') return !namedChildren(node).some((c) => c.type === 'interpolation');
  if (node.type !== 'identifier' || !isSurelyBound(ctx, node)) return false;
  const variable = ctx.analysis.variableAt.get(node);
  return !variable?.occurrences.some((name) => name.parent?.type === 'nonlocal_statement');
}

/** A field's text in the format string, and the expressions it takes, or undefined if it has no plain equivalent. */
function field(
  ctx: PyContext,
  interpolation: PyNode,
): { text: string; values: PyNode[] } | undefined {
  const expression = fieldOf(interpolation, 'expression');
  const conversion = fieldOf(interpolation, 'type_conversion');
  const spec = fieldOf(interpolation, 'format_specifier');
  const known = [expression, conversion, spec].filter(Boolean).length;
  // `{x=}` prints the expression's text, and a comment has no place outside the f-string.
  if (
    !expression ||
    hasToken(interpolation, '=') ||
    namedChildren(interpolation).length !== known
  ) {
    return undefined;
  }
  if (expression.type === 'yield' || expression.type === 'expression_list') return undefined;
  const values = [expression];
  let text = `{${conversion ? textOf(ctx.source, conversion) : ''}`;
  if (spec) {
    let at = spec.start;
    for (const nested of namedChildren(spec)) {
      const [inner, ...more] = namedChildren(nested);
      if (nested.type !== 'format_expression' || !inner || more.length) return undefined;
      text += `${ctx.source.slice(at, nested.start)}{}`;
      values.push(inner);
      at = nested.end;
    }
    text += ctx.source.slice(at, spec.end);
  }
  return { text: `${text}}`, values };
}

/**
 * The `.format` call for an f-string. An f-string evaluates and formats each field in turn, and
 * `.format` evaluates every argument before it formats any; the two only agree when the fields
 * after the first can neither fail nor run code as they are evaluated.
 */
function formatCall(ctx: PyContext, string: PyNode): string | undefined {
  const pieces: string[] = [];
  const values: PyNode[] = [];
  for (const part of string.children) {
    const text = textOf(ctx.source, part);
    if (part.type === 'string_start') {
      if (!/^[a-zA-Z]*[fF]/.test(text)) return undefined;
      pieces.push(text.replace(/[fF]/, ''));
    } else if (part.type === 'string_content' || part.type === 'string_end') {
      pieces.push(text);
    } else if (part.type === 'interpolation') {
      const made = field(ctx, part);
      if (!made) return undefined;
      // The first field's values are evaluated before anything is formatted either way.
      if (values.length && !made.values.every((value) => isQuiet(ctx, value))) return undefined;
      pieces.push(made.text);
      values.push(...made.values);
    } else {
      return undefined;
    }
  }
  if (values.length === 0) return undefined;
  const args = values.map((value) => textOf(ctx.source, value)).join(', ');
  return `${pieces.join('')}.format(${args})`;
}

export function formatCalls(ctx: PyContext, claims: Claims): number {
  let changes = 0;
  walk(ctx.root, (node) => {
    if (node.type !== 'string' || node.parent?.type === 'concatenated_string') return;
    const call = formatCall(ctx, node);
    if (!call || !ctx.rng.chance(ctx.tuning.oldIdioms.format) || !claims.take(node.start, node.end))
      return;
    ctx.edits.replace(node.start, node.end, call);
    changes++;
  });
  return changes;
}
