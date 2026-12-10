import type { Binding, NodePath, Scope } from '@babel/traverse';
import * as t from '@babel/types';
import { namesUnderDirectives } from '../directives.ts';
import { type NameBook, renameBinding } from '../names.ts';
import { isOverloaded, isThisParameter, typeNames } from '../typescript.ts';
import { bookFor } from './shared/bindings.ts';
import {
  callContext,
  declaredIn,
  isInside,
  mustKeepACall,
  type NamedFunction,
  namedFunctions,
  spelled,
} from './shared/functions.ts';
import { undefinedIn } from './shared/nodes.ts';
import { type Redirect, type Rules, rulesFor } from './shared/scope-rules.ts';
import type { Transform, TransformContext } from './types.ts';

interface Mergeable extends NamedFunction {
  fnPath: NodePath<t.Function>;
  params: string[];
  declared: Set<string>;
  spelled: Set<string>;
}

/** Whether a function, or an object method, appears anywhere in the node. */
function hasFunction(node: t.Node): boolean {
  let found = false;
  t.traverseFast(node, (n) => {
    if (t.isFunction(n)) found = true;
  });
  return found;
}

/** What the function returns, from its own return statements or its expression body. */
function returned(fn: t.Function): t.Node[] {
  if (!t.isBlockStatement(fn.body)) return [fn.body];
  const out: t.Node[] = [];
  t.traverseFast(fn.body, (node) => {
    if (t.isFunction(node)) return t.traverseFast.skip;
    if (t.isReturnStatement(node) && node.argument) out.push(node.argument);
    return undefined;
  });
  return out;
}

/**
 * Whether a TypeScript function can move into doAll, whose parameters and result are `any`. Its
 * body gets its parameters back with their types, but what TypeScript knows from outside the
 * body is lost: type parameters, overloads, `this: T`, the type of a variable holding it, and
 * the return type a returned callback takes its parameter types from. It must say its return
 * type, which the call left behind returns, and not as a type predicate, which needs a
 * parameter, nor as `never`, which the `any` from doAll is not.
 */
function typedMergeable(target: NamedFunction): boolean {
  const { fn, binding } = target;
  if (fn.typeParameters || isOverloaded(binding) || isThisParameter(fn.params[0])) return false;
  if (binding.path.isVariableDeclarator() && t.isIdentifier(binding.path.node.id))
    if (binding.path.node.id.typeAnnotation) return false;
  const returns = fn.returnType;
  if (!t.isTSTypeAnnotation(returns) || t.isTSTypePredicate(returns.typeAnnotation)) return false;
  if (t.isTSNeverKeyword(returns.typeAnnotation)) return false;
  return !returned(fn).some(hasFunction);
}

/**
 * In TypeScript, the parameters a body moved into doAll gets back, with their types, from the
 * positions doAll got them in: `let price: number = a;`. Optional ones may be undefined. Only
 * those `kept` are declared again; undefined when that is none.
 */
function typedParams(
  params: readonly t.Identifier[],
  positions: readonly string[],
  kept: readonly boolean[],
): t.Statement | undefined {
  const declarators = params.flatMap((param, p) => {
    if (!kept[p]) return [];
    const id = t.identifier(param.name);
    const annotation = param.typeAnnotation;
    if (t.isTSTypeAnnotation(annotation)) {
      const type = t.cloneNode(annotation.typeAnnotation, true);
      id.typeAnnotation = t.tsTypeAnnotation(
        param.optional ? t.tsUnionType([type, t.tsUndefinedKeyword()]) : type,
      );
    }
    return [t.variableDeclarator(id, t.identifier(positions[p] as string))];
  });
  return declarators.length ? t.variableDeclaration('let', declarators) : undefined;
}

/** Whether the function's body reads each of its parameters. */
function reads(target: Mergeable): boolean[] {
  return target.params.map(
    (param) => (target.fnPath.scope.getOwnBinding(param)?.referencePaths.length ?? 0) > 0,
  );
}

/**
 * For a project whose tsc refuses parameters nobody reads: the flags, and the positions no case
 * reads, get names that start with `_`, which tsc lets go unread.
 */
function quieted(shape: Shape, read: readonly boolean[], scope: Scope, book: NameBook): Shape {
  const quiet = new Set<string>();
  const rename = (name: string) => {
    const unread = book.takeFirst(scope, [`_${name}`]);
    quiet.add(unread);
    return unread;
  };
  return {
    ...shape,
    positions: shape.positions.map((name, p) => (read[p] ? name : rename(name))),
    flags: shape.flags.map(rename),
    quiet,
  };
}

/** `x: any`, for doAll's own parameters and result in TypeScript. */
function anyTyped<T extends t.Identifier | t.Function>(node: T): T {
  const any = t.tsTypeAnnotation(t.tsAnyKeyword());
  if (t.isIdentifier(node)) node.typeAnnotation = any;
  else node.returnType = any;
  return node;
}

/** The parameters' names, if every one is a plain name and no two are the same. */
function plainParams(fn: t.Function): string[] | undefined {
  const params: string[] = [];
  for (const param of fn.params) {
    if (!t.isIdentifier(param)) return undefined;
    params.push(param.name);
  }
  return new Set(params).size === params.length ? params : undefined;
}

/**
 * A function whose body can move into a switch case unchanged: plain and synchronous, simple
 * parameters, no own `this`, `arguments` or directives, and never called with `new`. In
 * JavaScript its parameters take the names of doAll's, so the scope rules must let them.
 * `calls` become those the rules let doAll take.
 */
function mergeable(
  target: NamedFunction,
  redirect: Redirect,
  rules: Rules,
  typed: boolean,
): Mergeable | undefined {
  const { fn, binding, statement } = target;
  if (fn.async || fn.generator) return undefined;
  // A named function expression can call itself by a name that would not move with the body.
  if (t.isFunctionExpression(fn) && fn.id) return undefined;
  if (t.isBlockStatement(fn.body) && fn.body.directives.length > 0) return undefined;
  const context = callContext(fn);
  if (context.self || context.sup || context.args || context.meta) return undefined;
  const params = plainParams(fn);
  if (!params) return undefined;
  if (binding.referencePaths.some((ref) => ref.parentPath?.isNewExpression({ callee: ref.node })))
    return undefined;
  if (typed && !typedMergeable(target)) return undefined;
  const fnPath = statement.isFunctionDeclaration()
    ? statement
    : (binding.path.get('init') as NodePath<t.FunctionExpression | t.ArrowFunctionExpression>);
  const renamed = params.map((p) => fnPath.scope.getOwnBinding(p));
  if (!typed && !renamed.every((b) => b && rules.mayRename(b))) return undefined;
  return {
    ...target,
    calls: [...redirect.calls],
    fnPath,
    params,
    declared: declaredIn(fn),
    spelled: spelled(fn),
  };
}

/** No body declares a name another body uses: in one function they would share it. */
function compatible(a: Mergeable, b: Mergeable): boolean {
  for (const name of a.declared) if (b.spelled.has(name)) return false;
  for (const name of b.declared) if (a.spelled.has(name)) return false;
  return true;
}

function pickGroup(group: Mergeable[], ctx: TransformContext): Mergeable[] {
  const { most } = ctx.tuning.godFunction;
  const chosen: Mergeable[] = [];
  for (const candidate of ctx.rng.shuffle(group)) {
    if (chosen.length < most && chosen.every((c) => compatible(c, candidate)))
      chosen.push(candidate);
  }
  return chosen.sort((a, b) => (a.fn.start ?? 0) - (b.fn.start ?? 0));
}

interface Shape {
  name: string;
  selector: string;
  positions: string[];
  flags: string[];
  /** Parameters named to go unread, which renames leave alone. */
  quiet?: ReadonlySet<string>;
}

function shapeFor(
  scope: Scope,
  width: number,
  book: NameBook,
  ctx: TransformContext,
): Shape | undefined {
  const name = ctx.rng.shuffle(ctx.pools.godNames).find((n) => book.take(scope, n));
  const { godSelectors, godParams, godFlags } = ctx.pools.names;
  const selector = ctx.rng.shuffle(godSelectors).find((n) => book.take(scope, n));
  if (!name || !selector) return undefined;
  const style = ctx.rng.pick(godParams);
  const positions = Array.from({ length: width }, (_, i) =>
    book.takeFirst(scope, [style[i] ?? `${style[0]}${i}`]),
  );
  const flagCount = 1 + ctx.rng.int(ctx.tuning.godFunction.flags);
  const flags = ctx.rng
    .shuffle(godFlags)
    .filter((n) => book.isFree(scope, n))
    .slice(0, flagCount);
  for (const flag of flags) book.take(scope, flag);
  return { name, selector, positions, flags };
}

function depth(scope: Scope): number {
  let n = 0;
  for (let s: Scope | undefined = scope.parent; s; s = s.parent) n++;
  return n;
}

/** `doAll(...) as ReturnType<typeof f>`: what the call into f would have returned. */
function returnTypeOf(call: t.CallExpression, fn: string): t.Expression {
  return t.tsAsExpression(
    call,
    t.tsTypeReference(
      t.identifier('ReturnType'),
      t.tsTypeParameterInstantiation([t.tsTypeQuery(t.identifier(fn))]),
    ),
  );
}

/** The arguments of a call into the merged function: the job number, then every position filled. */
function argumentsFor(
  code: number,
  given: readonly t.Expression[],
  own: number,
  shape: Shape,
  scope: Scope,
  flags: readonly boolean[],
): t.Expression[] {
  const args: t.Expression[] = [t.numericLiteral(code), ...given];
  // Parameters the caller left out stay undefined; positions the job never reads get null.
  while (args.length - 1 < own) args.push(undefinedIn(scope));
  while (args.length - 1 < shape.positions.length) args.push(t.nullLiteral());
  for (const flag of flags.slice(Math.max(0, args.length - 1 - shape.positions.length))) {
    args.push(t.booleanLiteral(flag));
  }
  return args;
}

/**
 * A function's body as doAll's case `code`. In TypeScript the body declares its parameters again,
 * typed, those in `kept`; in JavaScript it reads doAll's positions in their place.
 */
function caseFor(
  target: Mergeable,
  code: number,
  shape: Shape,
  kept: readonly boolean[],
  typed: boolean,
): t.SwitchCase {
  const fn = target.fn;
  const declared = typed
    ? typedParams(fn.params as t.Identifier[], shape.positions, kept)
    : undefined;
  if (!typed)
    target.params.forEach((param, p) => {
      const binding = target.fnPath.scope.getOwnBinding(param) as Binding;
      renameBinding(binding, shape.positions[p] as string);
    });
  const statements = [
    ...(declared ? [declared] : []),
    ...(t.isBlockStatement(fn.body) ? fn.body.body : [t.returnStatement(fn.body)]),
  ];
  const last = statements.at(-1);
  const exits = t.isReturnStatement(last) || t.isThrowStatement(last);
  return t.switchCase(t.numericLiteral(code), [
    t.blockStatement(exits ? statements : [...statements, t.breakStatement()]),
  ]);
}

/**
 * What is left of the function once its body is a case: one call into doAll with its own
 * parameters. Returns the flags it passes, which calls sent to doAll pass too.
 */
function leaveCall(
  target: Mergeable,
  code: number,
  shape: Shape,
  scope: Scope,
  ctx: TransformContext,
): boolean[] {
  const fn = target.fn;
  const own = fn.params as t.Identifier[];
  const flags = shape.flags.map(() => ctx.rng.chance(ctx.tuning.godFunction.flag));
  const params = target.params.map((p) => t.identifier(p));
  const call = t.callExpression(
    t.identifier(shape.name),
    argumentsFor(code, params, params.length, shape, scope, flags),
  );
  fn.params = ctx.typed
    ? own.map((p) => t.cloneNode(p, true))
    : params.map((p) => t.identifier(p.name));
  fn.body = t.isArrowFunctionExpression(fn) ? call : t.blockStatement([t.returnStatement(call)]);
  return flags;
}

/**
 * Sends some of the calls the scope rules let go to doAll directly, with the number of its case.
 * Where tsc refuses locals nobody reads, a function only ever called keeps one call.
 */
function redirectCalls(
  target: Mergeable,
  code: number,
  shape: Shape,
  flags: readonly boolean[],
  cast: boolean,
  ctx: TransformContext,
): void {
  const keepOne = mustKeepACall(target, ctx);
  for (const ref of target.calls) {
    if (keepOne && ref === target.calls.at(-1)) continue;
    const site = ref.parentPath.node as t.CallExpression;
    const given = site.arguments;
    if (
      !given.every((a): a is t.Expression => t.isExpression(a)) ||
      !ctx.rng.chance(ctx.tuning.godFunction.call)
    )
      continue;
    // A callback passed to doAll would get no parameter types from it.
    if (ctx.typed && (!cast || given.some(hasFunction))) continue;
    site.callee = t.identifier(shape.name);
    site.arguments = argumentsFor(code, given, target.params.length, shape, ref.scope, flags);
    if (ctx.typed) ref.parentPath.replaceWith(returnTypeOf(site, target.binding.identifier.name));
  }
}

/** doAll itself: a switch on its selector over the cases. */
function doAllOf(
  shape: Shape,
  cases: t.SwitchCase[],
  ctx: TransformContext,
): t.FunctionDeclaration {
  const declaration = t.functionDeclaration(
    t.identifier(shape.name),
    [shape.selector, ...shape.positions, ...shape.flags].map((n) => {
      const param = t.identifier(n);
      if (shape.quiet?.has(n)) ctx.fixed.add(param);
      return ctx.typed ? anyTyped(param) : param;
    }),
    t.blockStatement([t.switchStatement(t.identifier(shape.selector), cases)]),
  );
  if (ctx.typed) anyTyped(declaration);
  ctx.fixed.add(declaration.id as t.Identifier);
  return declaration;
}

/**
 * Merges some functions of one scope's group into a doAll, when the dice say so and names are
 * left for it; the functions it merged, or none. `cast`: a redirected call says what the
 * function would have returned, as doAll returns `any`.
 */
function mergeGroup(
  scope: Scope,
  group: Mergeable[],
  book: NameBook,
  cast: boolean,
  ctx: TransformContext,
): Mergeable[] {
  if (group.length < 2 || !ctx.rng.chance(ctx.tuning.godFunction.merge)) return [];
  const chosen = pickGroup(group, ctx);
  if (chosen.length < 2) return [];
  const width = Math.max(...chosen.map((c) => c.params.length));
  const drawn = shapeFor(scope, width, book, ctx);
  if (!drawn) return [];

  // A body declares again, in TypeScript, the parameters it reads, and every one unless tsc
  // refuses locals nobody reads. A position is read when a body reads it, or declares it.
  const read = chosen.map(reads);
  const kept = read.map((list) =>
    list.map((r) => r || (ctx.typed && !ctx.refused.has('noUnusedLocals'))),
  );
  const shape = ctx.refused.has('noUnusedParameters')
    ? quieted(
        drawn,
        Array.from({ length: width }, (_, p) => kept.some((list) => list[p])),
        scope,
        book,
      )
    : drawn;

  const codes = ctx.rng
    .shuffle(Array.from({ length: chosen.length + 3 }, (_, i) => i + 1))
    .slice(0, chosen.length);
  const cases = chosen.map((target, i) => {
    const code = codes[i] as number;
    const merged = caseFor(target, code, shape, kept[i] ?? [], ctx.typed);
    const flags = leaveCall(target, code, shape, scope, ctx);
    redirectCalls(target, code, shape, flags, cast, ctx);
    return merged;
  });
  (chosen[0] as Mergeable).anchor.insertBefore(doAllOf(shape, cases, ctx));
  return chosen;
}

/** The functions that may merge, by the scope they are declared in. */
function groupsOf(ctx: TransformContext): Map<Scope, Mergeable[]> {
  const { program } = ctx;
  const groups = new Map<Scope, Mergeable[]>();
  const rules = rulesFor(ctx);
  // A call through doAll takes anything, which a line under a directive may need it not to.
  const kept = namesUnderDirectives(program.node);
  for (const target of namedFunctions(program)) {
    // The rules leave out functions that may recurse: each level would go through doAll as well.
    const redirect = kept.has(target.binding.identifier.name)
      ? undefined
      : rules.redirect(target, 'merge');
    const found = redirect && mergeable(target, redirect, rules, ctx.typed);
    if (!found) continue;
    const list = groups.get(found.binding.scope) ?? [];
    list.push(found);
    groups.set(found.binding.scope, list);
  }
  return groups;
}

/**
 * The do-everything function: several functions of one scope move into one, doAll(type, a, b, c,
 * flag), as switch cases picked by a number. The originals stay behind as one-line calls into it,
 * so exports and every other use keep working, and some callers call doAll directly with a magic
 * number, nulls for the positions their job ignores, and flags nobody reads.
 *
 * Each body keeps its scope: doAll sits in the same scope as the functions, parameters become
 * doAll's positions, and the bodies' own declarations stay apart because no body declares a name
 * another uses. Only the calls the scope rules let go are redirected: none to a function at the
 * top of a classic script, which another script may replace, and none to a `const` function,
 * which may be called in its temporal dead zone.
 *
 * Groups go from the outside in, and a group inside a function merged before it is left alone:
 * the merge moved that body, and what was learned about its names is out of date.
 *
 * Where the project's tsc refuses names nobody reads, nothing is left unread: doAll's flags and
 * the positions no case reads start with `_`, a TypeScript body declares again only the
 * parameters it reads, and a function only ever called keeps one call.
 */
export const godFunction: Transform = {
  id: 'god-function',
  run(ctx) {
    const groups = groupsOf(ctx);
    const book = bookFor(ctx);
    const cast = ctx.typed && !typeNames(ctx.file).has('ReturnType');
    const merged: t.Function[] = [];
    let changes = 0;
    const outsideIn = [...groups].sort(([a], [b]) => depth(a) - depth(b));
    for (const [scope, group] of outsideIn) {
      if (merged.some((fn) => scope.path.node === fn || isInside(scope.path, fn))) continue;
      const chosen = mergeGroup(scope, group, book, cast, ctx);
      if (chosen.length === 0) continue;
      merged.push(...chosen.map((c) => c.fn));
      book.invalidate();
      changes += chosen.length;
    }
    return changes;
  },
};
