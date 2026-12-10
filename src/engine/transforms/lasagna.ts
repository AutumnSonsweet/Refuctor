import * as t from '@babel/types';
import { fillName } from '../identifiers.ts';
import type { NameBook } from '../names.ts';
import { isOverloaded, isThisParameter, mayInferPredicate, typeNames } from '../typescript.ts';
import { bookFor } from './shared/bindings.ts';
import { share } from './shared/budget.ts';
import { callContext, type NamedFunction, namedFunctions } from './shared/functions.ts';
import { type Redirect, rulesFor } from './shared/scope-rules.ts';
import type { Transform, TransformContext } from './types.ts';

function layerNames(name: string, ctx: TransformContext): string[] {
  const patterns = ctx.rng.shuffle(ctx.pools.names.layers).map((p) => fillName(p, name));
  return [...patterns, ...ctx.rng.shuffle(ctx.pools.suffixes).map((s) => name + s)];
}

/**
 * The parameter names a layer can copy, or undefined when it has to pass `arguments` on instead:
 * for rest parameters and destructuring, and for functions that read `arguments` themselves.
 */
function forwardable(target: NamedFunction): string[] | undefined {
  if (callContext(target.fn).args) return undefined;
  const names: string[] = [];
  for (const param of target.fn.params) {
    const id = t.isAssignmentPattern(param) ? param.left : param;
    if (!t.isIdentifier(id)) return undefined;
    names.push(id.name);
  }
  return new Set(names).size === names.length ? names : undefined;
}

/** What a layer declares, and how it passes its call on to the next one down. */
interface Pass {
  params(): t.FunctionDeclaration['params'];
  call(next: string): t.Expression;
  /** Types for the layer to declare: its type parameters and return type. */
  types?(): Pick<t.FunctionDeclaration, 'typeParameters' | 'returnType'>;
}

/** `(a, b) => next(a, b)`. */
function byName(names: readonly string[]): Pass {
  return {
    params: () => names.map((p) => t.identifier(p)),
    call: (next) =>
      t.callExpression(
        t.identifier(next),
        names.map((p) => t.identifier(p)),
      ),
  };
}

/** `next.apply(this, arguments)`, for parameters a layer cannot copy. */
const BY_ARGUMENTS: Pass = {
  params: () => [],
  call: (next) =>
    t.callExpression(t.memberExpression(t.identifier(next), t.identifier('apply')), [
      t.thisExpression(),
      t.identifier('arguments'),
    ]),
};

/**
 * A layer of a TypeScript function, which callers must be able to call as they call it. With
 * every parameter typed, it copies them, a default becoming `?`, and the type parameters and
 * return type. Otherwise, unless the function is generic or says or may infer a type predicate
 * about a parameter it no longer names, it takes `...args: Parameters<typeof f>` and passes them
 * on, where the file declares no `Parameters` of its own, and says `never` if the function does.
 * Overloads and a `this: T` parameter
 * survive neither, so those functions get no layers.
 */
function typedPass(target: NamedFunction, copy: boolean, ownParameters: boolean): Pass | undefined {
  const { fn } = target;
  const original = target.binding.identifier.name;
  if (isOverloaded(target.binding) || isThisParameter(fn.params[0])) return undefined;
  const ids = fn.params.map((param) => (t.isAssignmentPattern(param) ? param.left : param));
  const names = ids.map((id) => (t.isIdentifier(id) ? id.name : ''));
  const typed =
    ids.every((id) => t.isIdentifier(id) && id.typeAnnotation) &&
    !names.includes(original) &&
    new Set(names).size === names.length;
  if (copy && typed) {
    return {
      ...byName(names),
      params: () =>
        fn.params.map((param) => {
          const id = t.cloneNode(
            (t.isAssignmentPattern(param) ? param.left : param) as t.Identifier,
            true,
          );
          if (t.isAssignmentPattern(param)) id.optional = true;
          return id;
        }),
      types: () => ({
        typeParameters: fn.typeParameters && t.cloneNode(fn.typeParameters, true),
        returnType: fn.returnType && t.cloneNode(fn.returnType, true),
      }),
    };
  }
  if (fn.typeParameters || ownParameters) return undefined;
  const returns = fn.returnType;
  const predicate = t.isTSTypeAnnotation(returns) && t.isTSTypePredicate(returns.typeAnnotation);
  if (predicate || mayInferPredicate(fn)) return undefined;
  const rest = original === 'args' ? 'params' : 'args';
  // tsc knows a call ends the code after it only when the function says it returns `never`;
  // a layer that leaves it to be inferred would end nothing.
  const never = t.isTSTypeAnnotation(returns) && t.isTSNeverKeyword(returns.typeAnnotation);
  return {
    ...(never && { types: () => ({ returnType: t.cloneNode(returns, true) }) }),
    params: () => {
      const args = t.restElement(t.identifier(rest));
      args.typeAnnotation = t.tsTypeAnnotation(
        t.tsTypeReference(
          t.identifier('Parameters'),
          t.tsTypeParameterInstantiation([t.tsTypeQuery(t.identifier(original))]),
        ),
      );
      return [args];
    },
    call: (next) => t.callExpression(t.identifier(next), [t.spreadElement(t.identifier(rest))]),
  };
}

/**
 * A function that only passes its call on to the next one down: a declaration, or for a `const`
 * function a `const` too, which sits in the same temporal dead zone.
 */
function layer(
  name: string,
  next: string,
  pass: Pass,
  redirect: Redirect,
): { statement: t.Statement; id: t.Identifier } {
  const body = t.blockStatement([t.returnStatement(pass.call(next))]);
  if (pass === BY_ARGUMENTS && redirect.strictAlone)
    body.directives.push(t.directive(t.directiveLiteral('use strict')));
  const id = t.identifier(name);
  const fn = redirect.hoisted
    ? t.functionDeclaration(id, pass.params(), body)
    : t.functionExpression(null, pass.params(), body);
  if (pass.types) Object.assign(fn, pass.types());
  const statement = t.isFunctionDeclaration(fn)
    ? fn
    : t.variableDeclaration('const', [t.variableDeclarator(id, fn)]);
  return { statement, id };
}

/** Up to `depth` free names for layers of the function, from the outside in. */
function takeNames(
  target: NamedFunction,
  depth: number,
  book: NameBook,
  ctx: TransformContext,
): string[] {
  const names: string[] = [];
  for (const candidate of layerNames(target.binding.identifier.name, ctx)) {
    if (names.length === depth) break;
    if (book.take(target.binding.scope, candidate)) names.push(candidate);
  }
  return names;
}

/**
 * How a function's layers pass a call on, by name when the draw says to copy its parameters and
 * it can; undefined for TypeScript whose types cannot follow.
 */
function passFor(target: NamedFunction, ctx: TransformContext, ownParameters: boolean) {
  const copy = ctx.rng.chance(ctx.tuning.lasagna.copy);
  if (ctx.typed) return typedPass(target, copy, ownParameters);
  const copied = copy ? forwardable(target) : undefined;
  // A parameter named like the function would hide it from the layer's body.
  const params = copied?.includes(target.binding.identifier.name) ? undefined : copied;
  return params ? byName(params) : BY_ARGUMENTS;
}

/**
 * Lasagna: calls go through layers that only pass them on, add -> _add -> realAdd -> add, and
 * different callers enter at different layers, so none of them looks safe to delete.
 *
 * Only direct calls `f(...)` are redirected, as the scope rules allow. A layer called the same
 * way passes the same `this` and every argument on, so the function cannot tell the difference.
 * A function that may recurse gets no layers, which would take more stack on every level.
 */
export const lasagna: Transform = {
  id: 'lasagna',
  run(ctx) {
    const { program } = ctx;
    const book = bookFor(ctx);
    const rules = rulesFor(ctx);
    const chance = ctx.tuning.lasagna.layer * share(ctx, 0.3);
    let changes = 0;
    // Layers copy only type names the file already declares, so this holds for the whole run.
    const ownParameters = ctx.typed && typeNames(ctx.file).has('Parameters');
    for (const target of namedFunctions(program)) {
      const redirect = rules.redirect(target, 'layers');
      if (!redirect || redirect.calls.length === 0 || callContext(target.fn).meta) continue;
      if (!ctx.rng.chance(chance)) continue;
      const original = target.binding.identifier.name;
      const pass = passFor(target, ctx, ownParameters);
      if (!pass) continue;
      const names = takeNames(target, ctx.tuning.lasagna.fewest + ctx.rng.int(3), book, ctx);
      if (names.length === 0) continue;

      // names[0] calls the function, each later layer calls the one before it.
      const layers = names.map((name, i) =>
        layer(name, i === 0 ? original : (names[i - 1] as string), pass, redirect),
      );
      for (const { id } of layers) ctx.fixed.add(id);
      redirect.calls.forEach((call, i) => {
        call.node.name = i === 0 ? (names.at(-1) as string) : ctx.rng.pick(names);
        // Nothing inside may take the name now, or it would hide the layer from this call.
        book.mention(call.scope, [call.node.name]);
      });
      target.anchor.insertAfter(layers.map((l) => l.statement));
      changes += layers.length;
    }
    return changes;
  },
};
