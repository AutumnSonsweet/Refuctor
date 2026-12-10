/**
 * Go's predeclared names, `true`, `any`, `int`, `len`…, which a file or another file of its
 * package may declare again: then they are names like any other, in the whole file or a part.
 */
import type { Analysis } from '../analysis.ts';
import { type GoNode, textOf } from '../tree.ts';
import type { GoContext } from './types.ts';

const declared = new WeakMap<Analysis, ReadonlySet<string>>();

/** The names the file declares, in any of its scopes. */
function declaredIn(analysis: Analysis): ReadonlySet<string> {
  let names = declared.get(analysis);
  if (!names) {
    names = new Set(analysis.all.flatMap((scope) => [...scope.variables.keys()]));
    declared.set(analysis, names);
  }
  return names;
}

/** Whether a name is Go's own all over the file: neither the file nor its package declares it. */
export function isPredeclared(ctx: GoContext, name: string): boolean {
  return !ctx.packageNames.has(name) && !declaredIn(ctx.analysis).has(name);
}

/** Whether a name of the file stands for Go's own where it is. */
export function meansPredeclared(ctx: GoContext, node: GoNode): boolean {
  return !ctx.analysis.variableAt.has(node) && !ctx.packageNames.has(textOf(ctx.source, node));
}
