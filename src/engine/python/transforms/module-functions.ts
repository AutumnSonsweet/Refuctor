/**
 * Module-level functions, for the transforms that copy them, wrap them or merge them: which ones
 * a single plain `def` binds, where they are called directly, which headers evaluate the same
 * again, and where new definitions go after them.
 */
import type { Variable } from '../scopes.ts';
import { fieldOf, namedChildren, type PyNode, textOf, walk } from '../tree.ts';
import type { PyContext } from './types.ts';

/** A function bound by one plain `def` right at the top of the module. */
export interface ModuleFunction {
  readonly variable: Variable;
  readonly fn: PyNode;
}

/**
 * The module's functions that one undecorated `def` at its top level binds, and that nothing
 * finds by name. Tests are left out: a runner collects whatever starts with `test`, so they keep
 * their one definition and nothing new may look like one. `named`: with the functions whose names
 * are read, which `keep-names.ts` gives back (`Variable.nameRead`).
 */
export function moduleFunctions(ctx: PyContext, named = false): ModuleFunction[] {
  const out: ModuleFunction[] = [];
  for (const variable of ctx.analysis.module.variables.values()) {
    const [binding, ...rest] = variable.bindings;
    const fn = binding?.kind === 'function' ? binding.definition : undefined;
    const kept = variable.fixed !== undefined || (variable.nameRead && !named);
    if (!fn || rest.length || kept || variable.name.startsWith('test')) continue;
    if (fn.parent?.type === 'module') out.push({ variable, fn });
  }
  return out;
}

/** The identifiers that call the variable directly, as `f` in `f(x)`. */
export function directCalls(variable: Variable): PyNode[] {
  return variable.occurrences.filter(
    (node) => node.parent?.type === 'call' && fieldOf(node.parent, 'function') === node,
  );
}

/** The module function whose definition holds the node, if one does. */
export function enclosingFunction(node: PyNode, fns: ReadonlySet<PyNode>): PyNode | undefined {
  for (let at = node.parent; at; at = at.parent) if (fns.has(at)) return at;
  return undefined;
}

/** Whether the function is a generator, whose objects carry its name. */
export function isGenerator(fn: PyNode): boolean {
  let found = false;
  walk(fn, (node) => {
    found ||= node.type === 'yield';
  });
  return found;
}

/** Whether some code reaches into the function object's internals, `f.__defaults__` and such. */
export function isOpened(variable: Variable, source: string): boolean {
  return variable.occurrences.some((node) => {
    const parent = node.parent;
    if (parent?.type !== 'attribute' || fieldOf(parent, 'object') !== node) return false;
    const attribute = fieldOf(parent, 'attribute');
    return attribute !== undefined && textOf(source, attribute).startsWith('__');
  });
}

/** Expressions that do something when an annotation is evaluated, beyond looking names up. */
const ACTIVE = new Set([
  'call',
  'named_expression',
  'lambda',
  'await',
  'yield',
  'list_comprehension',
  'dictionary_comprehension',
  'set_comprehension',
  'generator_expression',
]);

/**
 * A default that a header defined right after the function evaluates into the same value: a
 * constant, or a name or attribute, which it finds bound to the same object. A list or a dict
 * would be a new one, and a function that keeps state in its default would keep two.
 */
function isPlainDefault(node: PyNode): boolean {
  switch (node.type) {
    case 'integer':
    case 'float':
    case 'true':
    case 'false':
    case 'none':
    case 'ellipsis':
    case 'identifier':
      return true;
    case 'string':
    case 'concatenated_string': {
      let interpolated = false;
      walk(node, (inner) => {
        interpolated ||= inner.type === 'interpolation';
      });
      return !interpolated;
    }
    case 'unary_operator': {
      const operand = fieldOf(node, 'argument');
      return operand?.type === 'integer' || operand?.type === 'float';
    }
    case 'attribute': {
      const object = fieldOf(node, 'object');
      return (
        object?.type === 'identifier' || (object?.type === 'attribute' && isPlainDefault(object))
      );
    }
    case 'tuple':
    case 'parenthesized_expression':
      return namedChildren(node).every((part) => part.type !== 'comment' && isPlainDefault(part));
    default:
      return false;
  }
}

/**
 * Whether the function's parameters, written again right after it, evaluate the same: plain
 * defaults, and annotations that only look names up.
 */
export function copiesExactly(fn: PyNode): boolean {
  const parameters = fieldOf(fn, 'parameters');
  if (!parameters) return false;
  for (const parameter of namedChildren(parameters)) {
    const value = fieldOf(parameter, 'value');
    if (value && !isPlainDefault(value)) return false;
  }
  let quiet = true;
  for (const part of [parameters, fieldOf(fn, 'return_type')]) {
    if (!part) continue;
    walk(part, (node) => {
      quiet &&= !ACTIVE.has(node.type);
    });
  }
  return quiet;
}

/** Where the line a node ends on ends. */
export function lineEnd(source: string, offset: number): number {
  const end = source.indexOf('\n', offset);
  return end === -1 ? source.length : end;
}

/**
 * The line breaks to put before a definition added after another: as many as part that one from
 * the code after it, or two blank lines where nothing does.
 */
export function gapAfter(source: string, end: number): string {
  const breaks = /^\n*/.exec(source.slice(end))?.[0] ?? '';
  return breaks.length >= 2 && end + breaks.length < source.length ? breaks : '\n\n\n';
}
