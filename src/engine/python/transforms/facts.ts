/**
 * What the transforms can prove about a Python value from the code alone: that an expression is
 * a bool, that a builtin still means the builtin, that a local always holds a collection of some
 * kind or a number, that a parameter is never unbound. Each answer errs towards no: a transform that
 * cannot prove a fact does nothing there.
 */
import type { Scope, Variable } from '../scopes.ts';
import { fieldOf, namedChildren, type PyNode, textOf, walk } from '../tree.ts';
import type { PyContext } from './types.ts';

/** Builtins that never return anything but a bool. */
const BOOL_BUILTINS = new Set(['bool', 'callable', 'hasattr', 'isinstance', 'issubclass']);

/** Comparisons that always give a bool, whatever the operands: `in` makes a bool of its answer. */
const BOOL_OPERATORS = new Set(['is', 'is not', 'in', 'not in']);

/** Displays and comprehensions that build a list, a tuple or a string, which count from 0. */
const SEQUENCES = new Set(['list', 'tuple', 'string', 'concatenated_string', 'list_comprehension']);

/** Displays and comprehensions that build a dict. */
const DICTS = new Set(['dictionary', 'dictionary_comprehension']);

/** Displays and comprehensions that build a collection `len` can measure. */
const SIZED = new Set([...SEQUENCES, ...DICTS, 'set', 'set_comprehension']);

/** Arithmetic that keeps ints ints and floats floats, or makes floats. `**` can give a complex. */
const NUMERIC_OPERATORS = new Set(['+', '-', '*', '/', '//', '%']);

/** Builtins that give an int or a float. */
const NUMERIC_BUILTINS = new Set(['len', 'int', 'float', 'abs', 'round']);

/**
 * Whether a builtin keeps its meaning throughout the file: nothing binds the name, no star import
 * could, and the file reaches no names at run time.
 */
export function isBuiltin(ctx: PyContext, name: string): boolean {
  if (ctx.analysis.blind || hasStarImport(ctx.root)) return false;
  return !boundNames(ctx.analysis).has(name);
}

/**
 * What the file's scopes know, worked out once for each analysis: transforms ask for every
 * statement and every type they could write, and a big file has thousands of scopes.
 */
interface Index {
  /** The names some scope binds. */
  bound: Set<string>;
  /** The scope each def, lambda, class or comprehension opens. */
  scopes: Map<PyNode, Scope>;
}

const indexes = new WeakMap<PyContext['analysis'], Index>();

function indexOf(analysis: PyContext['analysis']): Index {
  let index = indexes.get(analysis);
  if (!index) {
    index = { bound: new Set(), scopes: new Map() };
    for (const scope of analysis.all) {
      for (const name of scope.variables.keys()) index.bound.add(name);
      if (!index.scopes.has(scope.node)) index.scopes.set(scope.node, scope);
    }
    indexes.set(analysis, index);
  }
  return index;
}

const boundNames = (analysis: PyContext['analysis']) => indexOf(analysis).bound;

const starImports = new WeakMap<PyNode, boolean>();

function hasStarImport(root: PyNode): boolean {
  let starred = starImports.get(root);
  if (starred === undefined) {
    starred = false;
    walk(root, (node) => {
      starred ||= node.type === 'wildcard_import';
    });
    starImports.set(root, starred);
  }
  return starred;
}

/** The operators of a comparison: `is not` for `a is not b`. */
function comparisonOperators(node: PyNode): string[] {
  return [...new Set(node.children.filter((c) => c.field === 'operators').map((c) => c.type))];
}

/** Whether an expression always evaluates to True or False. */
export function isSurelyBool(ctx: PyContext, node: PyNode): boolean {
  switch (node.type) {
    case 'true':
    case 'false':
    case 'not_operator':
      return true;
    case 'comparison_operator':
      return comparisonOperators(node).every((op) => BOOL_OPERATORS.has(op));
    case 'parenthesized_expression': {
      const [inner, ...rest] = namedChildren(node);
      return inner !== undefined && rest.length === 0 && isSurelyBool(ctx, inner);
    }
    case 'boolean_operator': {
      const left = fieldOf(node, 'left');
      const right = fieldOf(node, 'right');
      return !!left && !!right && isSurelyBool(ctx, left) && isSurelyBool(ctx, right);
    }
    case 'call': {
      const fn = fieldOf(node, 'function');
      const name = fn?.type === 'identifier' ? textOf(ctx.source, fn) : '';
      return BOOL_BUILTINS.has(name) && isBuiltin(ctx, name);
    }
    default:
      return false;
  }
}

/** The value an assignment to the identifier stores, or undefined if it is not a plain `=`. */
function assignedValue(identifier: PyNode): PyNode | undefined {
  const assignment = identifier.parent;
  if (assignment?.type !== 'assignment' || fieldOf(assignment, 'left') !== identifier) return;
  return fieldOf(assignment, 'right');
}

/** The augmented assignment the identifier is the target of, such as `n += 1`. */
function augmentation(identifier: PyNode): PyNode | undefined {
  const parent = identifier.parent;
  return parent?.type === 'augmented_assignment' && fieldOf(parent, 'left') === identifier
    ? parent
    : undefined;
}

/** Answers of isPrivateLocal: each analysis has variables of its own. */
const privateLocals = new WeakMap<Variable, boolean>();

/**
 * A local of one function that no other scope touches and no declaration hands to another: its
 * every occurrence is in its own scope.
 */
export function isPrivateLocal(ctx: PyContext, variable: Variable): boolean {
  let known = privateLocals.get(variable);
  if (known === undefined) {
    known =
      variable.scope.kind === 'function' &&
      variable.bindings.length > 0 &&
      variable.occurrences.every((node) => {
        const declaration = node.parent?.type;
        if (declaration === 'global_statement' || declaration === 'nonlocal_statement')
          return false;
        return innermostScope(ctx, node) === variable.scope.node;
      });
    privateLocals.set(variable, known);
  }
  return known;
}

/**
 * The node of the innermost scope an identifier stands in: the def, lambda, class or
 * comprehension it is written in. A default or a decorator stands in its function's node, though
 * it is evaluated outside: a local named there does not count as private.
 */
export function innermostScope(ctx: PyContext, node: PyNode): PyNode | undefined {
  const { scopes } = indexOf(ctx.analysis);
  let at = node.parent;
  while (at && !scopes.has(at)) at = at.parent;
  return at;
}

/** The scope a def, lambda, class or comprehension opens. */
export function scopeOf(ctx: PyContext, node: PyNode): Scope | undefined {
  return indexOf(ctx.analysis).scopes.get(node);
}

/**
 * Whether the identifier names a private local that only ever holds what one of the displays
 * builds: every binding builds one, or works on it in place with a value that keeps its type or
 * raises (`augmentsInKind`). `seen`: the locals the question has asked about so far, along every
 * binding: one asked about again counts as holding anything. That ends a cycle, and otherwise
 * only says no more often than it could: the second `u += t` of `u += t; u += t` asks about `t`
 * again.
 */
function holdsOnly(
  ctx: PyContext,
  identifier: PyNode,
  displays: ReadonlySet<string>,
  seen = new Set<Variable>(),
): boolean {
  const variable = ctx.analysis.variableAt.get(identifier);
  if (!variable || seen.has(variable) || !isPrivateLocal(ctx, variable)) return false;
  seen.add(variable);
  return variable.bindings.every(({ node }) => {
    const value = assignedValue(node);
    if (value !== undefined) return displays.has(value.type);
    const augmented = augmentation(node);
    return augmented !== undefined && augmentsInKind(ctx, augmented, seen);
  });
}

/**
 * Whether `x op= value` leaves a builtin collection in `x` a collection of its kind, or raises:
 * the value is a display, an int, or a local that only holds displays. Any other value may be an
 * object whose `__radd__`, `__ror__` and the like Python asks first, which may give anything.
 */
function augmentsInKind(ctx: PyContext, augmented: PyNode, seen: Set<Variable>): boolean {
  const value = fieldOf(augmented, 'right');
  if (!value) return false;
  if (SIZED.has(value.type) || value.type === 'integer') return true;
  return value.type === 'identifier' && holdsOnly(ctx, value, SIZED, seen);
}

/** Whether the identifier names a local that only ever holds a list, dict, set, tuple or string. */
export function isSurelySized(ctx: PyContext, identifier: PyNode): boolean {
  return holdsOnly(ctx, identifier, SIZED);
}

/** Whether the identifier names a local that only ever holds a list, tuple or string. */
export function isSurelySequence(ctx: PyContext, identifier: PyNode): boolean {
  return holdsOnly(ctx, identifier, SEQUENCES);
}

/** Whether the identifier names a local that only ever holds a dict. */
export function isSurelyDict(ctx: PyContext, identifier: PyNode): boolean {
  return holdsOnly(ctx, identifier, DICTS);
}

/** The loop a binding is the plain target of, as `x` is of `for x in xs:`. */
function loopOf(identifier: PyNode): PyNode | undefined {
  const loop = identifier.parent;
  return loop?.type === 'for_statement' && identifier.field === 'left' ? loop : undefined;
}

/**
 * Whether nothing ever unbinds a variable once bound: it is only a parameter, assigned, or a
 * loop's target. `del` would unbind it, and so would an `except ... as` of the same name, which
 * deletes it after the handler.
 */
function neverUnbound(variable: Variable): boolean {
  return variable.bindings.every(
    ({ node, kind }) =>
      kind === 'parameter' ||
      assignedValue(node) !== undefined ||
      augmentation(node) !== undefined ||
      loopOf(node) !== undefined,
  );
}

/** Whether a variable is bound from the moment its function starts until it returns. */
export function staysBound(variable: Variable): boolean {
  return variable.bindings.some(({ kind }) => kind === 'parameter') && neverUnbound(variable);
}

/**
 * Whether an identifier is surely bound where it is read: a parameter that stays bound, or the
 * target of a loop it is read in the body of, which nothing unbinds.
 */
export function isSurelyBound(ctx: PyContext, identifier: PyNode): boolean {
  const variable = ctx.analysis.variableAt.get(identifier);
  if (variable?.scope.kind !== 'function' || !neverUnbound(variable)) return false;
  if (staysBound(variable)) return true;
  return variable.bindings.some(({ node }) => {
    const body = loopOf(node) && fieldOf(loopOf(node) as PyNode, 'body');
    return !!body && body.start <= identifier.start && identifier.end <= body.end;
  });
}

/**
 * The locals of functions that only ever hold an int or a float, never a bool: every binding
 * stores a number literal, arithmetic on numbers and on locals like these, or what a builtin that
 * makes numbers returns, or does such arithmetic in place.
 */
export function numericLocals(ctx: PyContext): Set<Variable> {
  const candidates = new Set<Variable>();
  for (const scope of ctx.analysis.all) {
    for (const variable of scope.variables.values()) {
      if (isPrivateLocal(ctx, variable)) candidates.add(variable);
    }
  }
  const stores = (node: PyNode) => {
    const augmented = augmentation(node);
    if (!augmented) {
      const value = assignedValue(node);
      return value !== undefined && isNumeric(ctx, value, candidates);
    }
    const operator = fieldOf(augmented, 'operator');
    const value = fieldOf(augmented, 'right');
    return (
      operator !== undefined &&
      value !== undefined &&
      NUMERIC_OPERATORS.has(textOf(ctx.source, operator).slice(0, -1)) &&
      isNumeric(ctx, value, candidates)
    );
  };
  // Drop every local whose bindings need one that is gone, until nothing changes.
  for (let changed = true; changed; ) {
    changed = false;
    for (const variable of candidates) {
      if (!variable.bindings.every(({ node }) => stores(node))) {
        candidates.delete(variable);
        changed = true;
      }
    }
  }
  return candidates;
}

/** Whether an expression gives an int or a float, given the locals that hold only those. */
function isNumeric(ctx: PyContext, node: PyNode, locals: Set<Variable>): boolean {
  switch (node.type) {
    case 'integer':
    case 'float':
      return !/[jJ]$/.test(textOf(ctx.source, node));
    case 'identifier': {
      const variable = ctx.analysis.variableAt.get(node);
      return variable !== undefined && locals.has(variable);
    }
    case 'unary_operator': {
      const operand = fieldOf(node, 'argument');
      return (
        !!operand && fieldOf(node, 'operator')?.type !== '~' && isNumeric(ctx, operand, locals)
      );
    }
    case 'binary_operator': {
      const left = fieldOf(node, 'left');
      const right = fieldOf(node, 'right');
      const operator = fieldOf(node, 'operator');
      return (
        !!left &&
        !!right &&
        !!operator &&
        NUMERIC_OPERATORS.has(operator.type) &&
        isNumeric(ctx, left, locals) &&
        isNumeric(ctx, right, locals)
      );
    }
    case 'parenthesized_expression': {
      const [inner, ...rest] = namedChildren(node);
      return inner !== undefined && rest.length === 0 && isNumeric(ctx, inner, locals);
    }
    case 'call': {
      const fn = fieldOf(node, 'function');
      const name = fn?.type === 'identifier' ? textOf(ctx.source, fn) : '';
      if (!NUMERIC_BUILTINS.has(name) || !isBuiltin(ctx, name)) return false;
      // len, int and float give an int or a float of anything, or raise; abs and round of numbers.
      if (name === 'len' || name === 'int' || name === 'float') return true;
      const args = fieldOf(node, 'arguments');
      const [only, ...rest] = args ? namedChildren(args) : [];
      return only !== undefined && rest.length === 0 && isNumeric(ctx, only, locals);
    }
    default:
      return false;
  }
}

/** Literals of the values nobody can tell apart from a copy, and whose end nobody notices. */
const PLAIN_LITERALS = new Set(['string', 'concatenated_string', 'true', 'false', 'none']);

/**
 * Whether an expression always gives a number, a string, a bool or None: values that have no
 * finalizer and own nothing that has one, so keeping one longer or letting it go sooner changes
 * nothing. `numbers` are the locals that only hold numbers.
 */
export function isPlainValue(ctx: PyContext, node: PyNode, numbers: Set<Variable>): boolean {
  return PLAIN_LITERALS.has(node.type) || isSurelyBool(ctx, node) || isNumeric(ctx, node, numbers);
}

/**
 * Whether every value a variable is given is its argument, as a parameter, or a number, a string,
 * a bool or None, assigned with a plain `=` or worked out in place from a number.
 */
export function bindsPlainly(ctx: PyContext, variable: Variable, numbers: Set<Variable>): boolean {
  return variable.bindings.every(({ node, kind }) => {
    if (kind === 'parameter') return true;
    const value = assignedValue(node);
    if (value) return isPlainValue(ctx, value, numbers);
    return augmentation(node) !== undefined && numbers.has(variable);
  });
}
