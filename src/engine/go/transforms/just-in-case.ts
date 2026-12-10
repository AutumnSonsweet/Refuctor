/**
 * Code written just in case: an error check made twice in a row, and `_ = x` after a variable is
 * declared, as if the compiler might complain it went unused.
 *
 * Why each is safe:
 * - `if err != nil { return ... }` returns when err is not nil. Right after it err is nil, so
 *   the copy tests a local variable nothing has touched in between, finds it nil, and does
 *   nothing. It runs no code but the comparison.
 * - `_ = x` reads a variable and drops the value. It copies the value, so x holds no lock.
 */

import { walk } from '../../tree-sitter.ts';
import { isMultiline } from '../lines.ts';
import { fieldOf, fieldsOf, type GoNode, namedChildren, textOf } from '../tree.ts';
import { indentOf, isStatement, mayResize, standsAlone } from './blocks.ts';
import { meansPredeclared } from './predeclared.ts';
import type { GoContext, GoTransform } from './types.ts';

/** `if x != nil { return ... }`, with nothing else in it, on a local variable x. */
function isGuard(ctx: GoContext, node: GoNode): boolean {
  const { source } = ctx;
  if (
    node.type !== 'if_statement' ||
    fieldOf(node, 'initializer') ||
    fieldOf(node, 'alternative')
  ) {
    return false;
  }
  const condition = fieldOf(node, 'condition');
  const left = condition?.type === 'binary_expression' ? fieldOf(condition, 'left') : undefined;
  const right = condition ? fieldOf(condition, 'right') : undefined;
  const operator = condition ? fieldOf(condition, 'operator') : undefined;
  if (left?.type !== 'identifier' || right?.type !== 'nil') return false;
  if (!operator || textOf(source, operator) !== '!=') return false;
  const variable = ctx.analysis.variableAt.get(left);
  const local = variable?.scope.kind !== 'package' && variable?.scope.kind !== 'file';
  if (!variable || !local || (variable.kind !== 'var' && variable.kind !== 'parameter')) {
    return false;
  }
  const body = fieldOf(node, 'consequence');
  const statements = body ? namedChildren(body) : [];
  return statements.length === 1 && statements[0]?.type === 'return_statement';
}

/** Values that are never a struct, so never hold a lock that go vet would see copied. */
const PLAIN_VALUES = new Set([
  'int_literal',
  'float_literal',
  'imaginary_literal',
  'rune_literal',
  'interpreted_string_literal',
  'raw_string_literal',
  'true',
  'false',
  'nil',
  'binary_expression',
  'func_literal',
]);

/** Types that are never a struct. */
const PLAIN_TYPES = new Set([
  'pointer_type',
  'slice_type',
  'map_type',
  'channel_type',
  'function_type',
  'interface_type',
]);

const PLAIN_TYPE_NAMES: ReadonlySet<string> = new Set([
  'any',
  'bool',
  'byte',
  'complex64',
  'complex128',
  'error',
  'float32',
  'float64',
  'int',
  'int8',
  'int16',
  'int32',
  'int64',
  'rune',
  'string',
  'uint',
  'uint8',
  'uint16',
  'uint32',
  'uint64',
  'uintptr',
]);

const PLAIN_BUILTINS = new Set(['make', 'new', 'len', 'cap', 'append', 'complex', 'real', 'imag']);

/** Whether a value is visibly no struct: copying it copies no lock. */
function isPlainValue(ctx: GoContext, value: GoNode): boolean {
  const { source } = ctx;
  if (PLAIN_VALUES.has(value.type)) return true;
  if (value.type === 'unary_expression') {
    const operator = fieldOf(value, 'operator');
    return operator !== undefined && ['&', '!', '-', '+', '^'].includes(textOf(source, operator));
  }
  if (value.type === 'composite_literal') {
    const type = fieldOf(value, 'type');
    return type !== undefined && (type.type === 'slice_type' || type.type === 'map_type');
  }
  if (value.type === 'call_expression') {
    const callee = fieldOf(value, 'function');
    return (
      callee?.type === 'identifier' &&
      PLAIN_BUILTINS.has(textOf(source, callee)) &&
      meansPredeclared(ctx, callee)
    );
  }
  return false;
}

/** Whether a type is visibly no struct. */
function isPlainType(ctx: GoContext, type: GoNode): boolean {
  if (PLAIN_TYPES.has(type.type)) return true;
  return (
    type.type === 'type_identifier' &&
    PLAIN_TYPE_NAMES.has(textOf(ctx.source, type)) &&
    meansPredeclared(ctx, type)
  );
}

/**
 * The variable a declaration statement declares, if it declares one new variable that holds no
 * lock: `_ = mu` would copy a sync.Mutex, which go vet reports. An `err` that a call returns
 * last is taken for an error, as Go code always means it.
 */
function declaredVariable(ctx: GoContext, statement: GoNode): string | undefined {
  let name: GoNode | undefined;
  let plain = false;
  if (statement.type === 'short_var_declaration') {
    const names = namedChildren(fieldOf(statement, 'left') ?? statement);
    const values = namedChildren(fieldOf(statement, 'right') ?? statement);
    const [value] = values;
    if (names.length === 1 && values.length === 1 && value) {
      name = names[0];
      plain = isPlainValue(ctx, value);
    } else if (values.length === 1 && value?.type === 'call_expression') {
      name = names.at(-1);
      plain = name !== undefined && textOf(ctx.source, name) === 'err';
    }
  } else if (statement.type === 'var_declaration') {
    const specs = namedChildren(statement);
    const spec = specs.length === 1 ? specs[0] : undefined;
    const names = spec?.type === 'var_spec' ? fieldsOf(spec, 'name') : [];
    const type = spec && fieldOf(spec, 'type');
    if (names.length === 1 && type) {
      name = names[0];
      plain = isPlainType(ctx, type);
    }
  }
  const variable = name && ctx.analysis.variableAt.get(name);
  if (!plain || !variable || variable.declaration !== name || variable.kind !== 'var') {
    return undefined;
  }
  return variable.name;
}

export const justInCase: GoTransform = {
  id: 'just-in-case',
  movesLines: true,
  run(ctx) {
    const { source, root, rng, edits } = ctx;
    const odds = ctx.tuning.justInCase;
    let changes = 0;
    const guards: GoNode[] = [];
    const declarations: GoNode[] = [];
    walk(root, (node) => {
      if (!isStatement(node) || !standsAlone(source, node)) return;
      if (node.type === 'if_statement') guards.push(node);
      if (node.type === 'short_var_declaration' || node.type === 'var_declaration') {
        declarations.push(node);
      }
    });

    for (const guard of guards) {
      if (!isGuard(ctx, guard) || !mayResize(ctx, guard) || !rng.chance(odds.guard)) continue;
      const lineEnd = source.indexOf('\n', guard.end);
      const at = lineEnd === -1 ? source.length : lineEnd;
      edits.insert(at, `\n${indentOf(source, guard)}${textOf(source, guard)}`);
      changes++;
    }
    for (const statement of declarations) {
      if (isMultiline(source, statement) || !mayResize(ctx, statement)) continue;
      if (!rng.chance(odds.touch)) continue;
      const name = declaredVariable(ctx, statement);
      if (name && edits.statementAfter(statement, `_ = ${name}`)) changes++;
    }
    return changes;
  },
};
