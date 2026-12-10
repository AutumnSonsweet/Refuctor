import type { NodePath } from '@babel/traverse';
import * as t from '@babel/types';
import { replaceIn } from '../ast.ts';
import type { Rng } from '../random.ts';
import { isDeclared, isThisParameter, OUTSIDE_DECORATORS } from '../typescript.ts';
import {
  generic,
  isKeywordType,
  type KeywordType,
  ownTypeNames,
  typeSlots,
} from './shared/type-slots.ts';
import type { Transform } from './types.ts';

/** For `Extract<number | string, number>`: a keyword the union adds, and Extract takes out. */
const OTHER: Record<KeywordType['type'], () => KeywordType> = {
  TSNumberKeyword: t.tsStringKeyword,
  TSStringKeyword: t.tsNumberKeyword,
  TSBooleanKeyword: t.tsStringKeyword,
};

/** The same keyword type, the long way round, as long as the file has no type by that name. */
const WRAPS: readonly { name: string; wrap: (k: KeywordType) => t.TSType }[] = [
  { name: 'NonNullable', wrap: (k) => generic('NonNullable', k) },
  {
    name: 'Exclude',
    wrap: (k) =>
      generic('Exclude', t.tsUnionType([k, t.tsUndefinedKeyword()]), t.tsUndefinedKeyword()),
  },
  {
    name: 'Extract',
    wrap: (k) =>
      generic('Extract', t.tsUnionType([k, OTHER[k.type]()]), t.cloneNode(k, true, true)),
  },
];

const isReadonlyArray = (node: t.Node): node is t.TSTypeOperator =>
  t.isTSTypeOperator(node, { operator: 'readonly' }) && t.isTSArrayType(node.typeAnnotation);

const isDoll = (node: t.Node): node is KeywordType | t.TSArrayType | t.TSTypeOperator =>
  isKeywordType(node) || t.isTSArrayType(node) || isReadonlyArray(node);

/**
 * The doll a type gets, if the file leaves room for one: for a keyword type, a wrap drawn from
 * those the file does not shadow.
 */
function dollFor(
  node: t.Node,
  wraps: typeof WRAPS,
  own: ReadonlySet<string>,
  rng: Rng,
): t.TSType | undefined {
  if (isKeywordType(node)) return wraps.length ? rng.pick(wraps).wrap(node) : undefined;
  if (t.isTSArrayType(node))
    return own.has('Array') ? undefined : generic('Array', node.elementType);
  if (isReadonlyArray(node) && !own.has('ReadonlyArray'))
    return generic('ReadonlyArray', (node.typeAnnotation as t.TSArrayType).elementType);
  return undefined;
}

/**
 * Keyword types wrapped in what gives them back (`NonNullable<number>`), and `T[]` written
 * `Array<T>`, `readonly T[]` `ReadonlyArray<T>`. Innermost first, so a wrapped element sits in
 * the array that holds it.
 */
function wrapTypes(file: t.File, rng: Rng, odds: number): number {
  const own = ownTypeNames(file);
  const wraps = WRAPS.filter(({ name }) => !own.has(name));
  const slots = typeSlots(file, isDoll).filter(
    // `readonly Array<T>` is no type: a read-only array changes as a whole.
    ({ node, parent }) => !(t.isTSArrayType(node) && isReadonlyArray(parent)),
  );
  let changes = 0;
  for (const { node, parent } of slots.reverse()) {
    if (!rng.chance(odds)) continue;
    const doll = dollFor(node, wraps, own, rng);
    if (!doll) continue;
    replaceIn(parent, node, doll);
    changes++;
  }
  return changes;
}

/**
 * `items!.length`: a non-null assertion on a variable or parameter that is no `null` at that
 * point anyway, or reading a member of it would not type-check. It changes no type tsc sees
 * there, not even one narrowed. Outside generic code, where `x!` is `T & {}` and not `T`.
 */
function assertNonNull(program: NodePath<t.Program>, rng: Rng, odds: number): number {
  const objects: t.MemberExpression[] = [];
  program.traverse({
    ...OUTSIDE_DECORATORS,
    MemberExpression(path) {
      const { object } = path.node;
      if (!t.isIdentifier(object) || path.node.computed) return;
      const binding = path.scope.getBinding(object.name);
      if (!binding || !(binding.kind === 'param' || binding.path.isVariableDeclarator())) return;
      if (
        isThisParameter(binding.identifier) ||
        isDeclared(binding.path.parent ?? binding.path.node)
      )
        return;
      const inGeneric = path.find(
        (p) =>
          Boolean((p.node as { typeParameters?: unknown }).typeParameters) ||
          p.isTSEnumDeclaration(),
      );
      if (!inGeneric) objects.push(path.node);
    },
  });
  let changes = 0;
  for (const member of objects) {
    if (!rng.chance(odds)) continue;
    member.object = t.tsNonNullExpression(member.object as t.Identifier);
    changes++;
  }
  return changes;
}

/** A parameter as an overload signature writes it: no default, but optional where it had one. */
function signatureParam(param: t.Node): t.Identifier | t.RestElement | undefined {
  if (t.isAssignmentPattern(param) && t.isIdentifier(param.left)) {
    const id = t.cloneNode(param.left, true, true);
    id.optional = true;
    return t.isTSTypeAnnotation(id.typeAnnotation) ? id : undefined;
  }
  if (!t.isIdentifier(param) && !t.isRestElement(param)) return undefined;
  if (t.isRestElement(param) && !t.isIdentifier(param.argument)) return undefined;
  return t.isTSTypeAnnotation(param.typeAnnotation) ? t.cloneNode(param, true, true) : undefined;
}

/**
 * Whether a signature would write an optional parameter before a required one, which no
 * signature may: `a = 1` before `b` takes `undefined` in its place, but `a?` cannot stand there.
 */
function optionalFirst(params: readonly (t.Identifier | t.RestElement)[]): boolean {
  const required = params.map((p) => t.isIdentifier(p) && !p.optional);
  return params.some((p, i) => t.isIdentifier(p) && p.optional && required.includes(true, i + 1));
}

/**
 * The parameters of a function's overload; undefined for a function an overload cannot speak
 * for: one that leaves a type to inference, returns `never` or a predicate, or takes an optional
 * parameter first.
 */
function overloadParams(fn: t.FunctionDeclaration): (t.Identifier | t.RestElement)[] | undefined {
  const returns = t.isTSTypeAnnotation(fn.returnType) ? fn.returnType.typeAnnotation : null;
  if (!returns || t.isTSNeverKeyword(returns) || t.isTSTypePredicate(returns)) return undefined;
  const written = fn.params.map((p) =>
    isThisParameter(p) ? t.cloneNode(p as t.Identifier, true, true) : signatureParam(p),
  );
  if (written.some((p) => !p)) return undefined;
  const params = written as (t.Identifier | t.RestElement)[];
  return optionalFirst(params) ? undefined : params;
}

/**
 * The signature of a top-level function, written again above it as an overload: callers see
 * the overload in its place, the very same signature. Only for functions whose parameters and
 * return type are all written out, as an overload infers nothing; none that returns `never`, a
 * predicate or an assertion, which tsc takes only from the function itself; none under a
 * `@ts-` comment, which speaks for the line below it, and that line would be the overload.
 */
function overloadSelves(file: t.File, rng: Rng, odds: number): number {
  const { body } = file.program;
  const overloaded = new Set(
    body.flatMap((s) => {
      const inner = t.isExportNamedDeclaration(s) ? s.declaration : s;
      return t.isTSDeclareFunction(inner) && inner.id ? [inner.id.name] : [];
    }),
  );
  let changes = 0;
  for (let i = 0; i < body.length; i++) {
    const statement = body[i] as t.Statement;
    const exported = t.isExportNamedDeclaration(statement);
    const fn = exported ? statement.declaration : statement;
    if (!t.isFunctionDeclaration(fn) || !fn.id || isDeclared(fn) || overloaded.has(fn.id.name))
      continue;
    if (statement.leadingComments?.some((c) => c.value.includes('@ts-'))) continue;
    const params = overloadParams(fn);
    if (!params || !rng.chance(odds)) continue;
    const signature = t.tsDeclareFunction(
      t.cloneNode(fn.id, true, true),
      fn.typeParameters
        ? t.cloneNode(fn.typeParameters as t.TSTypeParameterDeclaration, true, true)
        : null,
      params,
      t.cloneNode(fn.returnType as t.TSTypeAnnotation, true, true),
    );
    body.splice(i, 0, exported ? t.exportNamedDeclaration(signature) : signature);
    i++;
    changes++;
  }
  return changes;
}

/**
 * Types written the long way round, as layers of code bases write over each other's types:
 * `NonNullable<number>` for `number`, `Array<T>` for `T[]`, `x!.length` where `x` is never null,
 * and a function's own signature over it as an overload. Every doll is exactly the type it
 * holds, so tsc sees what it saw, and none runs. Only where a type may change its spelling at
 * all (see typeSlots).
 */
export const typeDolls: Transform = {
  id: 'type-dolls',
  run(ctx) {
    if (!ctx.typed) return 0;
    const odds = ctx.tuning.typeDolls;
    const nonNull = assertNonNull(ctx.program, ctx.rng, odds.nonNull);
    return (
      nonNull +
      wrapTypes(ctx.file, ctx.rng, odds.type) +
      overloadSelves(ctx.file, ctx.rng, odds.overload)
    );
  },
};
