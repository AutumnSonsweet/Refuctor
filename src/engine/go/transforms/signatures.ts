/**
 * A top-level function's signature, read for writing another function that takes what it takes
 * and returns what it returns: a layer that passes its arguments on, a function that does the
 * jobs of several. Only a signature on one line, with no comment in it, is read.
 */
import { fieldOf, fieldsOf, type GoNode, textOf } from '../tree.ts';
import type { GoContext } from './types.ts';

/** Parameters declared together: `a, b int`, `xs ...string`, or a type alone, `int`. */
interface Parameters {
  /** Their names as written, none where only the type is. */
  readonly names: readonly string[];
  /** Their type, without the `...` of a variadic one. */
  readonly type: string;
  readonly variadic: boolean;
}

export interface Signature {
  readonly parameters: readonly Parameters[];
  /** The type of each result, in order. */
  readonly results: readonly string[];
  /** The results as a new function declares them: as written where none is named. */
  readonly returns: string;
}

/** The parameters or results of a list as written, if it holds nothing but them. */
function listed(ctx: GoContext, list: GoNode): Parameters[] | undefined {
  const found: Parameters[] = [];
  for (const child of list.children) {
    if (!child.named) continue;
    const type = fieldOf(child, 'type');
    const variadic = child.type === 'variadic_parameter_declaration';
    if (!type || (child.type !== 'parameter_declaration' && !variadic)) return undefined;
    const names = fieldsOf(child, 'name').map((name) => textOf(ctx.source, name));
    found.push({ names, type: textOf(ctx.source, type), variadic });
  }
  return found;
}

/**
 * The signature of a function declared at the top level, if it is on one line with no comment,
 * and the function has no type parameters.
 */
export function signatureOf(ctx: GoContext, fn: GoNode): Signature | undefined {
  const { source } = ctx;
  const params = fieldOf(fn, 'parameters');
  const body = fieldOf(fn, 'body');
  if (!params || !body || fieldOf(fn, 'type_parameters')) return undefined;
  const text = source.slice(fn.start, body.start);
  if (text.includes('\n') || /\/[/*]/.test(text)) return undefined;
  const parameters = listed(ctx, params);
  const result = fieldOf(fn, 'result');
  if (!parameters) return undefined;
  if (!result) return { parameters, results: [], returns: '' };
  if (result.type !== 'parameter_list') {
    const type = textOf(source, result);
    return { parameters, results: [type], returns: type };
  }
  const declared = listed(ctx, result);
  if (!declared) return undefined;
  const results = declared.flatMap(({ names, type }) =>
    names.length === 0 ? [type] : names.map(() => type),
  );
  const named = declared.some(({ names }) => names.length > 0);
  const [only] = results;
  const returns = !named
    ? textOf(source, result)
    : only && results.length === 1
      ? only
      : `(${results.join(', ')})`;
  return { parameters, results, returns };
}

/** How many parameters a signature has, each name counted. */
export function arity(signature: Signature): number {
  return signature.parameters.reduce((sum, { names }) => sum + Math.max(names.length, 1), 0);
}

/**
 * The parameters with a name each, as a new function declares them, and the arguments that pass
 * them on: a name the function gave a parameter stays, unless it is `_` or `avoid` holds it;
 * other parameters take the first of `fresh` that neither they nor `avoid` hold.
 */
export function namedParameters(
  signature: Signature,
  fresh: Iterable<string>,
  avoid: ReadonlySet<string>,
): { declared: string; passed: string } | undefined {
  const kept = new Set(
    signature.parameters.flatMap(({ names }) =>
      names.filter((name) => name !== '_' && !avoid.has(name)),
    ),
  );
  const spare = [...fresh].filter((name) => !kept.has(name) && !avoid.has(name));
  const declared: string[] = [];
  const passed: string[] = [];
  for (const { names, type, variadic } of signature.parameters) {
    const given = names.length > 0 ? names : [undefined];
    const mine = given.map((name) =>
      name !== undefined && name !== '_' && !avoid.has(name) ? name : spare.shift(),
    );
    if (mine.some((name) => name === undefined)) return undefined;
    declared.push(`${mine.join(', ')} ${variadic ? '...' : ''}${type}`);
    passed.push(...mine.map((name) => (variadic ? `${name}...` : (name as string))));
  }
  return { declared: `(${declared.join(', ')})`, passed: passed.join(', ') };
}
