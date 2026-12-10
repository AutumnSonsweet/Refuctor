/**
 * Type hints that lie: `count: str = 0` in a function, `def total(items: dict) -> bool:`.
 *
 * Python evaluates no annotation of a local variable and keeps none, so those are always safe.
 * Parameter and return annotations are evaluated when the def runs and kept in
 * `__annotations__`, so they are only builtin type names, only on plain defs outside classes, and
 * only where nothing could read them (`readers.ts`): no dataclasses, `get_type_hints`,
 * `singledispatch`, `help()` or `__annotations__`, and no third-party imports, since pydantic,
 * typer and the like read them.
 */
import type { Variable } from '../scopes.ts';
import { fieldOf, namedChildren, type PyNode, walk } from '../tree.ts';
import { functionOf } from './blocks.ts';
import { isBuiltin, scopeOf } from './facts.ts';
import type { PyContext, PyTransform } from './types.ts';

/** The builtin types a hint may name. */
const TYPES = ['int', 'str', 'float', 'bool', 'list', 'dict', 'tuple', 'set', 'bytes'];

/** The type a literal is plainly of, which its hint must not be. */
const PLAIN_TYPES: Record<string, string> = {
  integer: 'int',
  float: 'float',
  string: 'str',
  concatenated_string: 'str',
  true: 'bool',
  false: 'bool',
  list: 'list',
  list_comprehension: 'list',
  dictionary: 'dict',
  dictionary_comprehension: 'dict',
  set: 'set',
  set_comprehension: 'set',
  tuple: 'tuple',
};

/** A builtin type name other than the one the value plainly has, if any type is free to use. */
function lie(ctx: PyContext, value: PyNode | undefined): string | undefined {
  const plain = value && PLAIN_TYPES[value.type];
  const choices = TYPES.filter((type) => type !== plain && isBuiltin(ctx, type));
  return choices.length ? ctx.rng.pick(choices) : undefined;
}

/** `x: str = 0` for the first assignment to each local of a function. */
function localHints(ctx: PyContext): number {
  const { edits, rng } = ctx;
  const hinted = new Set<Variable>();
  let changes = 0;
  walk(ctx.root, (statement) => {
    if (statement.type !== 'expression_statement') return;
    const [assignment, ...rest] = namedChildren(statement);
    if (assignment?.type !== 'assignment' || rest.length || fieldOf(assignment, 'type')) return;
    const target = fieldOf(assignment, 'left');
    const value = fieldOf(assignment, 'right');
    if (target?.type !== 'identifier' || !value || value.type === 'assignment') return;
    if (value.children.some((child) => child.type === 'list_splat')) return;
    // Only a name local to this function: one declared global or nonlocal cannot be annotated.
    const variable = ctx.analysis.variableAt.get(target);
    const fn = functionOf(statement);
    if (!fn || !variable || variable.scope !== scopeOf(ctx, fn) || hinted.has(variable)) return;
    hinted.add(variable);
    const type = rng.chance(ctx.tuning.lyingHints.variable) ? lie(ctx, value) : undefined;
    if (!type) return;
    edits.insert(target.end, `: ${type}`);
    changes++;
  });
  return changes;
}

/** Whether a node is inside a class, whose annotations dataclasses, enums and the like read. */
function inClass(node: PyNode): boolean {
  for (let at = node.parent; at; at = at.parent) if (at.type === 'class_definition') return true;
  return false;
}

/** `name: type` for plain parameters, and `-> type` for the return, of undecorated defs. */
function signatureHints(ctx: PyContext): number {
  const { edits, rng } = ctx;
  let changes = 0;
  walk(ctx.root, (fn) => {
    if (fn.type !== 'function_definition' || fn.parent?.type === 'decorated_definition') return;
    const parameters = fieldOf(fn, 'parameters');
    if (!parameters || inClass(fn)) return;
    for (const parameter of namedChildren(parameters)) {
      const name = parameter.type === 'default_parameter' ? fieldOf(parameter, 'name') : parameter;
      const value = fieldOf(parameter, 'value');
      if (name?.type !== 'identifier' || !rng.chance(ctx.tuning.lyingHints.parameter)) continue;
      const type = lie(ctx, value);
      if (!type) continue;
      if (value) edits.replace(name.end, value.start, `: ${type} = `);
      else edits.insert(name.end, `: ${type}`);
      changes++;
    }
    if (fieldOf(fn, 'return_type') || !rng.chance(ctx.tuning.lyingHints.returned)) return;
    const type = lie(ctx, undefined);
    if (!type) return;
    edits.insert(parameters.end, ` -> ${type}`);
    changes++;
  });
  return changes;
}

export const lyingHints: PyTransform = {
  id: 'lying-hints',
  run(ctx) {
    return localHints(ctx) + (ctx.analysis.hintsRead ? 0 : signatureHints(ctx));
  },
};
