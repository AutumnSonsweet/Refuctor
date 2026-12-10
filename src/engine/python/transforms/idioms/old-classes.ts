/**
 * Classes as Python 2 wrote them: `class Shape(object):`, and `super(Square, self).area()` for
 * `super().area()`.
 */

import type { Claims } from '../../../text/claims.ts';
import { nameOf, type Variable } from '../../scopes.ts';
import { fieldOf, namedChildren, type PyNode, textOf, walk } from '../../tree.ts';
import { innermostScope, isBuiltin, scopeOf, staysBound } from '../facts.ts';
import type { PyContext } from '../types.ts';

/**
 * `class Shape(object):` for `class Shape:`. Both give `(object,)` as the bases and the same
 * method resolution order, so only a file that rebinds `object` could tell.
 */
export function objectBases(ctx: PyContext, claims: Claims): number {
  if (!isBuiltin(ctx, 'object')) return 0;
  let changes = 0;
  walk(ctx.root, (node) => {
    if (node.type !== 'class_definition' || fieldOf(node, 'type_parameters')) return;
    const name = fieldOf(node, 'name');
    const bases = fieldOf(node, 'superclasses');
    if (!name || (bases && !/^\(\s*\)$/.test(textOf(ctx.source, bases)))) return;
    const [start, end] = bases ? [bases.start, bases.end] : [name.end, name.end];
    if (!ctx.rng.chance(ctx.tuning.oldIdioms.objectBase) || !claims.take(start, end)) return;
    ctx.edits.replace(start, end, '(object)');
    changes++;
  });
  return changes;
}

/** Builtin classes whose subclasses run nothing of their own while being made. */
const QUIET_BUILTINS = new Set([
  'object',
  'dict',
  'list',
  'set',
  'frozenset',
  'tuple',
  'str',
  'bytes',
  'bytearray',
  'int',
  'float',
  'complex',
  'type',
  'property',
]);

/** The module-level class a variable names, if one plain `class` statement binds it and nothing else. */
function classOf(variable: Variable | undefined): PyNode | undefined {
  const [binding, ...rest] = variable?.bindings ?? [];
  const definition = binding?.kind === 'class' ? binding.definition : undefined;
  return !rest.length && definition?.parent?.type === 'module' ? definition : undefined;
}

/** Whether a class defines `__init_subclass__`, which runs for every subclass as it is made. */
function hooksSubclasses(ctx: PyContext, definition: PyNode): boolean {
  const body = fieldOf(definition, 'body');
  return !!body && /\b__init_subclass__\b/.test(textOf(ctx.source, body));
}

/**
 * Whether the class's own methods can only run once its name is bound: no metaclass, decorator
 * or base of its own runs any of them while the class is being made. An Enum does, making its
 * members, and so may a base with `__init_subclass__`.
 */
function madeQuietly(ctx: PyContext, definition: PyNode, seen = new Set<PyNode>()): boolean {
  if (seen.has(definition)) return false;
  seen.add(definition);
  const bases = fieldOf(definition, 'superclasses');
  return (bases ? namedChildren(bases) : []).every((base) => {
    if (base.type !== 'identifier') return false;
    const variable = ctx.analysis.variableAt.get(base);
    const name = textOf(ctx.source, base);
    if (!variable) return isBuiltin(ctx, name) && (/^[A-Z]/.test(name) || QUIET_BUILTINS.has(name));
    const parent = classOf(variable);
    return !!parent && !hooksSubclasses(ctx, parent) && madeQuietly(ctx, parent, seen);
  });
}

/** The first parameter of a method, when it is a plain one that nothing unbinds. */
function firstParameter(ctx: PyContext, method: PyNode): PyNode | undefined {
  const parameters = fieldOf(method, 'parameters');
  const [first] = parameters ? namedChildren(parameters) : [];
  const identifier = first?.type === 'typed_parameter' ? namedChildren(first)[0] : first;
  if (identifier?.type !== 'identifier') return undefined;
  const variable = ctx.analysis.variableAt.get(identifier);
  return variable && staysBound(variable) ? identifier : undefined;
}

/**
 * `super(Square, self)` for `super()` in a method of a class the module binds once. Both read the
 * method's first argument as it is when called; the class comes from the module, which holds the
 * same class once it is made, and only methods that cannot run before then are changed.
 */
export function explicitSuper(ctx: PyContext, claims: Claims): number {
  if (!isBuiltin(ctx, 'super')) return 0;
  let changes = 0;
  for (const variable of ctx.analysis.module.variables.values()) {
    const definition = classOf(variable);
    const body = definition && fieldOf(definition, 'body');
    if (!definition || !body || !madeQuietly(ctx, definition)) continue;
    const className = textOf(ctx.source, fieldOf(definition, 'name') as PyNode);
    for (const method of namedChildren(body)) {
      if (method.type !== 'function_definition') continue;
      const self = firstParameter(ctx, method);
      const scope = scopeOf(ctx, method);
      // The method must find the class in the module, not in a local of the same name.
      if (
        !self ||
        !scope ||
        scope.variables.has(nameOf(ctx.source, fieldOf(definition, 'name') as PyNode))
      )
        continue;
      walk(method, (call) => {
        const fn = call.type === 'call' ? fieldOf(call, 'function') : undefined;
        const args = call.type === 'call' ? fieldOf(call, 'arguments') : undefined;
        if (fn?.type !== 'identifier' || textOf(ctx.source, fn) !== 'super') return;
        if (!args || textOf(ctx.source, args) !== '()' || innermostScope(ctx, call) !== method)
          return;
        if (call.start < (fieldOf(method, 'body') as PyNode).start) return;
        if (
          !ctx.rng.chance(ctx.tuning.oldIdioms.explicitSuper) ||
          !claims.take(args.start, args.end)
        )
          return;
        ctx.edits.replace(args.start, args.end, `(${className}, ${textOf(ctx.source, self)})`);
        changes++;
      });
    }
  }
  return changes;
}
