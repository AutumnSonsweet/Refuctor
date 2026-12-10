/**
 * Which Go declarations the renames may touch: local variables and constants, parameters,
 * results, receivers and labels. None of them can be seen from outside the function, by name or
 * by reflection, so a new name changes nothing a caller sees.
 *
 * Kept as they are: everything at package level, types and type parameters, imports, names that
 * start with an upper-case letter, names that hide a predeclared one (`len := 3`), the parameters
 * of a function with no body (written in assembly, or linked from elsewhere), and whatever the
 * analysis froze.
 */
import { isExported, PREDECLARED } from '../names.ts';
import type { Variable, VariableKind } from '../scopes.ts';
import { fieldOf, namedChildren } from '../tree.ts';
import type { GoContext } from './types.ts';

const RENAMED: ReadonlySet<VariableKind> = new Set([
  'var',
  'const',
  'parameter',
  'result',
  'receiver',
  'label',
]);

/** Every declaration of the file, scope by scope in source order, labels after the rest. */
export function allVariables(ctx: GoContext): Variable[] {
  return ctx.analysis.all.flatMap((scope) => [
    ...scope.variables.values(),
    ...scope.labels.values(),
  ]);
}

export function mayRename(variable: Variable): boolean {
  const { name, kind, scope } = variable;
  if (variable.frozen || !RENAMED.has(kind) || isExported(name) || PREDECLARED.has(name)) {
    return false;
  }
  if (scope.kind === 'package' || scope.kind === 'file') return false;
  const bodiless = scope.kind === 'function' && !fieldOf(scope.node, 'body');
  return !bodiless;
}

/** Whether a variable holds a function literal it was declared with: `check := func() ...`. */
export function isFunctionVariable(variable: Variable): boolean {
  if (variable.kind !== 'var') return false;
  const list = variable.declaration.parent;
  const holder = list?.type === 'expression_list' ? list.parent : list;
  if (!list || !holder) return false;
  const names =
    list === holder
      ? holder.children.filter((c) => c.field === 'name' && c.named)
      : namedChildren(list);
  const values = fieldOf(holder, holder.type === 'short_var_declaration' ? 'right' : 'value');
  const value = values ? namedChildren(values)[names.indexOf(variable.declaration)] : undefined;
  return value?.type === 'func_literal';
}

/** Renames through the name book, trying each candidate in turn; undefined if none was free. */
export function renameTo(
  variable: Variable,
  candidates: readonly string[],
  ctx: GoContext,
): string | undefined {
  const name = ctx.book.rename(variable, candidates, ctx.edits);
  if (name) ctx.renamed.add(name);
  return name;
}
