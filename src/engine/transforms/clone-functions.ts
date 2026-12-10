import * as t from '@babel/types';
import type { NameBook } from '../names.ts';
import { isOverloaded } from '../typescript.ts';
import { bookFor } from './shared/bindings.ts';
import { share } from './shared/budget.ts';
import { mustKeepACall, type NamedFunction, namedFunctions } from './shared/functions.ts';
import { bareCopy } from './shared/nodes.ts';
import { type Redirect, rulesFor } from './shared/scope-rules.ts';
import type { Transform, TransformContext } from './types.ts';

/** Uses `arguments.callee` or `new.target`, which notice which function object is running. */
function selfAware(fn: t.Function): boolean {
  let found = false;
  t.traverseFast(fn.body, (node) => {
    if (
      (t.isMemberExpression(node) &&
        t.isIdentifier(node.object, { name: 'arguments' }) &&
        t.isIdentifier(node.property, { name: 'callee' })) ||
      t.isMetaProperty(node)
    ) {
      found = true;
    }
  });
  return found;
}

/** Two statements or more, or one that branches or loops: one-liners are not worth a copy. */
function hasLogic(fn: t.Function): boolean {
  if (!t.isBlockStatement(fn.body)) return false;
  const [first, second] = fn.body.body;
  if (second) return true;
  return (
    t.isIfStatement(first) ||
    t.isSwitchStatement(first) ||
    t.isLoop(first) ||
    t.isTryStatement(first)
  );
}

/**
 * Functions worth copying, with the calls the scope rules let a copy take: called directly at
 * least once, with some logic in them, and not looking at which function object is running. A
 * copy of an overloaded function would lose its overload signatures, and callers the types those
 * give them.
 */
function cloneable(ctx: TransformContext): [NamedFunction, Redirect][] {
  const rules = rulesFor(ctx);
  return namedFunctions(ctx.program).flatMap((target): [NamedFunction, Redirect][] => {
    const { binding, fn } = target;
    if (!hasLogic(fn) || selfAware(fn) || (ctx.typed && isOverloaded(binding))) return [];
    const redirect = rules.redirect(target, 'copy');
    return redirect && redirect.calls.length > 0 ? [[target, redirect]] : [];
  });
}

function cloneNameCandidates(name: string, ctx: TransformContext): string[] {
  const suffixes = ctx.rng.shuffle(ctx.pools.suffixes);
  return [...suffixes.map((s) => name + s), `${name}2`, `${name}New`, `${name}Copy`];
}

/** A copy of the declaration under a new name, and the function it declares. */
function copyDeclaration(
  statement: NamedFunction['statement'],
  name: string,
): { copy: t.Statement; fn: t.Function } {
  const copy = bareCopy(statement.node);
  if (t.isFunctionDeclaration(copy)) {
    copy.id = t.identifier(name);
    return { copy, fn: copy };
  }
  const declarator = copy.declarations[0] as t.VariableDeclarator;
  declarator.id = t.identifier(name);
  return { copy, fn: declarator.init as t.Function };
}

/**
 * Gives some of a function's calls a copy of the function of their own; returns how many. `scale`
 * holds the copies back as the file nears its size cap.
 */
function cloneFor(
  target: NamedFunction,
  redirect: Redirect,
  ctx: TransformContext,
  book: NameBook,
  scale: number,
): number {
  const original = target.binding.identifier.name;
  const odds = ctx.tuning.cloneFunctions;
  const copies: t.Statement[] = [];
  const keep = mustKeepACall(target, ctx);
  /** Calls the original still has, this one and those after it included. */
  let left = redirect.calls.length;
  for (const call of redirect.calls) {
    if (keep && left === 1) break;
    if (copies.length >= odds.most || !ctx.rng.chance(odds.copy * scale)) continue;
    const name = cloneNameCandidates(original, ctx).find((c) => book.take(target.binding.scope, c));
    if (!name) continue;
    const { copy, fn } = copyDeclaration(target.statement, name);
    copies.push(copy);
    rulesFor(ctx).copied(target.fn, fn);
    call.node.name = name;
    book.mention(call.scope, [name]);
    left--;
  }
  // A copy spells only names its original already spells in this scope.
  if (copies.length) target.anchor.insertAfter(copies);
  return copies.length;
}

/**
 * Copy-paste functions: some call sites get their own copy of the function they call,
 * calcTotal2, calcTotalNew, calcTotal_bak. Identical copies are what fuck-u-code counts as
 * duplication. Only direct calls are redirected, as the scope rules allow, so no code can tell
 * the copies apart; a copy is declared the way its original is, right after it. Where tsc
 * refuses locals nobody reads, a function only ever called keeps one call, so a function called
 * once gets no copy.
 */
export const cloneFunctions: Transform = {
  id: 'clone-functions',
  run(ctx) {
    const book = bookFor(ctx);
    const scale = share(ctx, 0.6);
    let changes = 0;
    for (const [target, redirect] of cloneable(ctx))
      changes += cloneFor(target, redirect, ctx, book, scale);
    return changes;
  },
};
