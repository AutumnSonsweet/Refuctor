/**
 * Guesses what each parameter of a Python function holds, from how the function uses it, the
 * way the JavaScript survey does: `x * 2` is a number, `x.upper()` a string, `x['price']` a dict
 * with that key, `x.price` an object with that attribute, `for item in x` a list of whatever
 * `item` is used as. An annotation that names a plain type outweighs the guesses; with neither,
 * a default value tells the type.
 */
import type { Analysis } from '../../engine/python/analysis.ts';
import type { Variable } from '../../engine/python/scopes.ts';
import { fieldOf, namedChildren, type PyNode, textOf } from '../../engine/python/tree.ts';
import type { Hint } from '../types.ts';

const ANY: Hint = { t: 'any' };
const NUMBER: Hint = { t: 'number' };
const STRING: Hint = { t: 'string' };
const BOOLEAN: Hint = { t: 'boolean' };
const SIZED: Hint = { t: 'sized' };
const FUNCTION: Hint = { t: 'function' };
const ARRAY: Hint = { t: 'array', of: ANY };
const DICT: Hint = { t: 'object', fields: {} };

const STRING_METHODS = new Set([
  'upper',
  'lower',
  'strip',
  'lstrip',
  'rstrip',
  'split',
  'rsplit',
  'splitlines',
  'startswith',
  'endswith',
  'replace',
  'find',
  'rfind',
  'format',
  'title',
  'capitalize',
  'casefold',
  'swapcase',
  'isdigit',
  'isalpha',
  'isalnum',
  'isspace',
  'isupper',
  'islower',
  'isnumeric',
  'zfill',
  'center',
  'ljust',
  'rjust',
  'encode',
  'partition',
  'rpartition',
  'removeprefix',
  'removesuffix',
]);
const LIST_METHODS = new Set([
  'append',
  'extend',
  'insert',
  'remove',
  'pop',
  'sort',
  'reverse',
  'copy',
  'clear',
]);
const SIZED_METHODS = new Set(['index', 'count']);
/** Dict methods whose first argument is a key. */
const KEYED_METHODS = new Set(['get', 'setdefault']);
const DICT_METHODS = new Set(['items', 'keys', 'values', 'update']);
const NUMBER_OPERATORS = new Set(['-', '*', '/', '//', '**', '<<', '>>']);
const ORDER_OPERATORS = new Set(['<', '>', '<=', '>=']);
const AUGMENTED_NUMBER = new Set(['-=', '*=', '/=', '//=', '**=', '%=', '<<=', '>>=']);

/** What builtins say about their arguments, by position and how many there are. */
const BUILTINS: Record<string, (index: number, count: number) => Hint> = {
  len: () => SIZED,
  abs: () => NUMBER,
  round: (index) => (index === 0 ? NUMBER : ANY),
  range: () => NUMBER,
  chr: () => NUMBER,
  hex: () => NUMBER,
  bin: () => NUMBER,
  oct: () => NUMBER,
  divmod: () => NUMBER,
  pow: () => NUMBER,
  ord: () => STRING,
  sum: (index) => (index === 0 ? { t: 'array', of: NUMBER } : NUMBER),
  sorted: () => ARRAY,
  list: () => ARRAY,
  tuple: () => ARRAY,
  set: () => ARRAY,
  enumerate: (index) => (index === 0 ? ARRAY : NUMBER),
  reversed: () => ARRAY,
  zip: () => ARRAY,
  any: () => ARRAY,
  all: () => ARRAY,
  map: (index) => (index === 0 ? FUNCTION : ARRAY),
  filter: (index) => (index === 0 ? ANY : ARRAY),
  min: (_, count) => (count === 1 ? { t: 'array', of: NUMBER } : NUMBER),
  max: (_, count) => (count === 1 ? { t: 'array', of: NUMBER } : NUMBER),
};

/** Type names in annotations, bare or as the head of `list[int]`. */
const ANNOTATED: Record<string, (of: Hint) => Hint> = {
  int: () => NUMBER,
  float: () => NUMBER,
  str: () => STRING,
  bool: () => BOOLEAN,
  list: (of) => ({ t: 'array', of }),
  List: (of) => ({ t: 'array', of }),
  tuple: (of) => ({ t: 'array', of }),
  Tuple: (of) => ({ t: 'array', of }),
  set: (of) => ({ t: 'array', of }),
  Set: (of) => ({ t: 'array', of }),
  Sequence: (of) => ({ t: 'array', of }),
  Iterable: (of) => ({ t: 'array', of }),
  dict: () => DICT,
  Dict: () => DICT,
  Mapping: () => DICT,
  Callable: () => FUNCTION,
  Optional: (of) => of,
};

/** How far one guess follows values through loops and other functions. */
const MAX_DEPTH = 4;

/** Combines two guesses about the same value, as the JavaScript survey does. */
function merge(a: Hint, b: Hint): Hint {
  if (a.t === 'any') return b;
  if (b.t === 'any') return a;
  if (a.t === 'object' && b.t === 'object') {
    const fields = { ...a.fields };
    for (const [key, hint] of Object.entries(b.fields))
      fields[key] = merge(fields[key] ?? ANY, hint);
    // Fields read as attributes anywhere need an object with attributes.
    return a.attributes || b.attributes
      ? { t: 'object', fields, attributes: true }
      : { t: 'object', fields };
  }
  if (a.t === 'array' && b.t === 'array') return { t: 'array', of: merge(a.of, b.of) };
  if (a.t === 'sized' && (b.t === 'array' || b.t === 'string')) return b;
  if (b.t === 'sized' && (a.t === 'array' || a.t === 'string')) return a;
  if (a.t === b.t) return a;
  if (a.t === 'array' && b.t === 'object') return a;
  if (b.t === 'array' && a.t === 'object') return b;
  return ANY;
}

/** A plain string literal's text: no prefix but r or u, no escapes, nothing interpolated. */
export function stringValue(source: string, node: PyNode | undefined): string | undefined {
  if (node?.type !== 'string') return undefined;
  const [start, ...rest] = node.children;
  if (!start || !/^[rRuU]?['"]/.test(textOf(source, start))) return undefined;
  const content = rest.filter((child) => child.type === 'string_content');
  if (rest.length !== content.length + 1 || content.some((c) => c.children.length > 0)) {
    return undefined;
  }
  return content.map((c) => textOf(source, c)).join('');
}

/** A number literal's value, unless it is imaginary. */
export function numberValue(source: string, node: PyNode | undefined): number | undefined {
  if (node?.type !== 'integer' && node?.type !== 'float') return undefined;
  const text = textOf(source, node).replaceAll('_', '');
  return /[jJ]$/.test(text) ? undefined : Number(text);
}

interface Infer {
  source: string;
  analysis: Analysis;
  /** Identifiers that name builtins. */
  builtins: ReadonlySet<PyNode>;
  depth: number;
  seen: Set<Variable>;
}

/** Parameters that can be passed by position, unless they are `*args` with an annotation. */
const POSITIONAL = new Set([
  'identifier',
  'typed_parameter',
  'default_parameter',
  'typed_default_parameter',
]);

/** Whether a parameter collects the rest, as `*args` or `**kwargs` do, annotated or not. */
export function isCollector(param: PyNode): boolean {
  const inner = param.type === 'typed_parameter' ? namedChildren(param)[0] : param;
  return inner?.type === 'list_splat_pattern' || inner?.type === 'dictionary_splat_pattern';
}

/** The parameters that can be given by position, up to `*`, `*args` or `**kwargs`. */
function positionalParameters(parameters: PyNode | undefined): PyNode[] {
  const out: PyNode[] = [];
  for (const param of parameters ? namedChildren(parameters) : []) {
    if (param.type === 'positional_separator' || param.type === 'comment') continue;
    if (!POSITIONAL.has(param.type) || isCollector(param)) break;
    out.push(param);
  }
  return out;
}

/** The identifier a parameter binds. */
function parameterName(param: PyNode): PyNode | undefined {
  if (param.type === 'identifier') return param;
  return fieldOf(param, 'name') ?? namedChildren(param).find((c) => c.type === 'identifier');
}

/** The identifiers that name builtins, by analysis: every function of the file asks. */
const builtinsOf = new WeakMap<Analysis, ReadonlySet<PyNode>>();

/** A guess for each positional parameter of a function definition. */
export function parameterHints(source: string, analysis: Analysis, fn: PyNode): Hint[] {
  let builtins = builtinsOf.get(analysis);
  if (!builtins) {
    builtins = new Set(analysis.unbound);
    builtinsOf.set(analysis, builtins);
  }
  const ctx: Infer = { source, analysis, builtins, depth: 0, seen: new Set() };
  return positionalParameters(fieldOf(fn, 'parameters')).map((p) => parameterHint(p, ctx));
}

function parameterHint(param: PyNode, ctx: Infer): Hint {
  const annotated = fromAnnotation(ctx.source, fieldOf(param, 'type'));
  const name = parameterName(param);
  const variable = name && ctx.analysis.variableAt.get(name);
  const used = variable ? inferVariable(variable, ctx) : ANY;
  if (annotated.t !== 'any') {
    const both = merge(annotated, used);
    return both.t === 'any' ? annotated : both;
  }
  return used.t === 'any' ? fromDefault(ctx.source, fieldOf(param, 'value')) : used;
}

/** Guesses a variable's shape from every place that names it. */
function inferVariable(variable: Variable, ctx: Infer): Hint {
  if (ctx.depth > MAX_DEPTH || ctx.seen.has(variable)) return ANY;
  ctx.seen.add(variable);
  let hint = ANY;
  for (const node of variable.occurrences)
    hint = merge(hint, inferUse(node, { ...ctx, depth: ctx.depth + 1 }));
  ctx.seen.delete(variable);
  return hint;
}

/** What the place where an expression is used says about its value. */
function inferUse(node: PyNode, ctx: Infer): Hint {
  const parent = node.parent;
  switch (parent?.type) {
    case 'attribute':
      return node.field === 'object' ? fromAttribute(parent, ctx) : ANY;
    case 'subscript':
      return node.field === 'value' ? fromSubscript(parent, ctx) : ANY;
    case 'for_statement':
    case 'for_in_clause':
      return node.field === 'right' ? fromLoop(parent, ctx) : ANY;
    case 'binary_operator':
      return fromBinary(parent, node, ctx.source);
    case 'comparison_operator':
      return fromComparison(parent, node, ctx.source);
    case 'unary_operator':
      return NUMBER;
    case 'augmented_assignment':
      return node.field === 'left' ? fromAugmented(parent, ctx.source) : ANY;
    case 'call':
      return node.field === 'function' ? FUNCTION : ANY;
    case 'argument_list':
      return parent.parent?.type === 'call' ? fromArgument(parent.parent, node, ctx) : ANY;
    default:
      return ANY;
  }
}

/** `x.upper()`, `x.append(…)`, `x.get('key')`, `x.price`. */
function fromAttribute(attribute: PyNode, ctx: Infer): Hint {
  const nameNode = fieldOf(attribute, 'attribute');
  const name = nameNode ? textOf(ctx.source, nameNode) : '';
  const call = attribute.parent;
  if (call?.type === 'call' && attribute.field === 'function') {
    if (STRING_METHODS.has(name)) return STRING;
    if (LIST_METHODS.has(name)) return ARRAY;
    if (SIZED_METHODS.has(name)) return SIZED;
    if (DICT_METHODS.has(name)) return DICT;
    if (KEYED_METHODS.has(name)) {
      const args = fieldOf(call, 'arguments');
      const key = stringValue(ctx.source, args ? namedChildren(args)[0] : undefined);
      return key === undefined ? DICT : { t: 'object', fields: { [key]: inferUse(call, ctx) } };
    }
  }
  return { t: 'object', fields: { [name]: inferUse(attribute, ctx) }, attributes: true };
}

/** `x['key']`, `x[1:]`, `x[0]`. */
function fromSubscript(subscript: PyNode, ctx: Infer): Hint {
  const indexes = subscript.children.filter((child) => child.field === 'subscript');
  const key = indexes.length === 1 ? stringValue(ctx.source, indexes[0]) : undefined;
  if (key !== undefined) return { t: 'object', fields: { [key]: inferUse(subscript, ctx) } };
  if (indexes[0]?.type === 'slice') return SIZED;
  return { t: 'array', of: inferUse(subscript, ctx) };
}

/** `for item in x`: a list of whatever `item` is used as. */
function fromLoop(loop: PyNode, ctx: Infer): Hint {
  const target = fieldOf(loop, 'left');
  const variable = target && ctx.analysis.variableAt.get(target);
  return { t: 'array', of: variable ? inferVariable(variable, ctx) : ANY };
}

function isNumberLiteral(node: PyNode | undefined): boolean {
  return node?.type === 'integer' || node?.type === 'float';
}

function isStringLiteral(node: PyNode | undefined): boolean {
  return node?.type === 'string' || node?.type === 'concatenated_string';
}

/** `x * 2`, `x + 'px'`, `x % 2`. */
function fromBinary(binary: PyNode, node: PyNode, source: string): Hint {
  const operatorNode = fieldOf(binary, 'operator');
  const operator = operatorNode ? textOf(source, operatorNode) : '';
  const other = fieldOf(binary, node.field === 'left' ? 'right' : 'left');
  if (NUMBER_OPERATORS.has(operator)) return NUMBER;
  if (operator === '%') return node.field === 'left' && isNumberLiteral(other) ? NUMBER : ANY;
  if (operator !== '+') return ANY;
  if (isNumberLiteral(other)) return NUMBER;
  if (isStringLiteral(other)) return STRING;
  return other?.type === 'list' ? ARRAY : ANY;
}

/** `x < 3`, `x == 'CN'`, `key in x`. */
function fromComparison(comparison: PyNode, node: PyNode, source: string): Hint {
  const operands = namedChildren(comparison).filter((child) => child.type !== 'comment');
  const at = operands.indexOf(node);
  const between = (left: PyNode, right: PyNode) =>
    comparison.children
      .filter((child) => !child.named && child.start >= left.end && child.end <= right.start)
      .map((child) => textOf(source, child))
      .join(' ');
  for (const side of [at - 1, at + 1]) {
    const other = operands[side];
    if (!other) continue;
    const operator = side < at ? between(other, node) : between(node, other);
    if (ORDER_OPERATORS.has(operator)) return isStringLiteral(other) ? STRING : NUMBER;
    if (operator === '==' || operator === '!=') {
      if (isStringLiteral(other)) return STRING;
      if (isNumberLiteral(other)) return NUMBER;
    }
    if ((operator === 'in' || operator === 'not in') && side < at) return SIZED;
  }
  return ANY;
}

/** `x += 1`, `x += 's'`, `x -= 1`. */
function fromAugmented(assignment: PyNode, source: string): Hint {
  const operatorNode = fieldOf(assignment, 'operator');
  const operator = operatorNode ? textOf(source, operatorNode) : '';
  if (AUGMENTED_NUMBER.has(operator)) return NUMBER;
  if (operator !== '+=') return ANY;
  const right = fieldOf(assignment, 'right');
  if (isNumberLiteral(right)) return NUMBER;
  if (isStringLiteral(right)) return STRING;
  return right?.type === 'list' ? ARRAY : ANY;
}

/** `len(x)`, `math.sqrt(x)`, `', '.join(x)`, `helper(x)`. */
function fromArgument(call: PyNode, node: PyNode, ctx: Infer): Hint {
  const args = fieldOf(call, 'arguments');
  const all = args ? namedChildren(args).filter((child) => child.type !== 'comment') : [];
  const index = all.indexOf(node);
  const plain = (arg: PyNode) =>
    arg.type !== 'keyword_argument' && arg.type !== 'list_splat' && arg.type !== 'dictionary_splat';
  // After `*rest` or a keyword, positions are unknown.
  if (!all.slice(0, index).every(plain)) return ANY;
  const positional = all.filter(plain).length;
  const callee = fieldOf(call, 'function');
  if (callee?.type === 'identifier') {
    if (ctx.builtins.has(callee)) {
      return BUILTINS[textOf(ctx.source, callee)]?.(index, positional) ?? ANY;
    }
    const definition = ctx.analysis.variableAt.get(callee)?.bindings[0]?.definition;
    if (definition?.type !== 'function_definition') return ANY;
    const param = positionalParameters(fieldOf(definition, 'parameters'))[index];
    return param ? parameterHint(param, { ...ctx, depth: ctx.depth + 1 }) : ANY;
  }
  if (callee?.type !== 'attribute') return ANY;
  const object = fieldOf(callee, 'object');
  const methodNode = fieldOf(callee, 'attribute');
  const method = methodNode ? textOf(ctx.source, methodNode) : '';
  const module = object?.type === 'identifier' ? textOf(ctx.source, object) : '';
  if (module === 'math') return NUMBER;
  if (module === 're' && index >= 1) return STRING;
  if (module === 'json' && method === 'loads') return STRING;
  if (isStringLiteral(object) && method === 'join') return { t: 'array', of: STRING };
  return ANY;
}

/** What an annotation says, when it names a plain type. */
function fromAnnotation(source: string, annotation: PyNode | undefined): Hint {
  const node = annotation?.type === 'type' ? namedChildren(annotation)[0] : annotation;
  if (!node) return ANY;
  switch (node.type) {
    case 'identifier':
    case 'attribute':
      return ANNOTATED[lastName(source, node)]?.(ANY) ?? ANY;
    case 'generic_type': {
      const [head, parameters] = namedChildren(node);
      const of = fromAnnotation(source, parameters ? namedChildren(parameters)[0] : undefined);
      return head ? (ANNOTATED[lastName(source, head)]?.(of) ?? ANY) : ANY;
    }
    case 'subscript': {
      const head = fieldOf(node, 'value');
      const of = fromAnnotation(source, fieldOf(node, 'subscript'));
      return head ? (ANNOTATED[lastName(source, head)]?.(of) ?? ANY) : ANY;
    }
    case 'binary_operator': {
      // `int | None`: whatever is not None.
      const sides = [fieldOf(node, 'left'), fieldOf(node, 'right')].filter(
        (side) => side && side.type !== 'none',
      );
      return sides.length === 1 ? fromAnnotation(source, sides[0]) : ANY;
    }
    default:
      return ANY;
  }
}

/** `List` for `typing.List`. */
function lastName(source: string, node: PyNode): string {
  return textOf(source, node.type === 'attribute' ? (fieldOf(node, 'attribute') ?? node) : node);
}

/** `price=0`: the type of the default. */
function fromDefault(source: string, value: PyNode | undefined): Hint {
  const number = value?.type === 'unary_operator' ? fieldOf(value, 'argument') : value;
  if (numberValue(source, number) !== undefined) return NUMBER;
  if (isStringLiteral(value)) return STRING;
  switch (value?.type) {
    case 'true':
    case 'false':
      return BOOLEAN;
    case 'list':
      return ARRAY;
    case 'dictionary':
      return DICT;
    default:
      return ANY;
  }
}
