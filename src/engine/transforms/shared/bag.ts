import type { NodePath } from '@babel/traverse';
import * as t from '@babel/types';
import { isBrowserGlobal } from '../../browser-globals.ts';
import { isIdentifierName } from '../../names.ts';
import type { TransformContext } from '../types.ts';

/** The bag name declared in each file, so two transforms do not declare it twice. */
const declared = new WeakMap<t.File, string>();

/**
 * The name of the global bag, declared at the top of the file if it is not yet: in a script
 * `var G = G || {}`, in a module `const G = globalThis.G || (globalThis.G = {})`. Both reach the
 * same global object, so the files of a project share one bag. In TypeScript the bag is `any`,
 * and so is globalThis where it gets one: `const G: any = (globalThis as any).G || ...`.
 *
 * Undefined when the file may be called into before its top level has run (an import cycle),
 * because the bag would not exist yet, or when no name is free across the project.
 */
export function bagFor(ctx: TransformContext, program: NodePath<t.Program>): string | undefined {
  const known = declared.get(ctx.file);
  if (known) return known;
  if (ctx.project.cyclic.has(ctx.path)) return undefined;
  if (ctx.mode === 'module' && program.scope.getBinding('globalThis')) return undefined;
  if (!ctx.project.bag) {
    const name = ctx.pools.names.bags.find(
      (n) => !ctx.project.globals.has(n) && !isBrowserGlobal(n),
    );
    if (!name) return undefined;
    ctx.project.globals.add(name);
    ctx.project.bag = name;
  }
  const name = ctx.project.bag;
  const id = () => t.identifier(name);
  const bagId = id();
  if (ctx.typed) bagId.typeAnnotation = t.tsTypeAnnotation(t.tsAnyKeyword());
  const global = () =>
    ctx.typed
      ? t.tsAsExpression(t.identifier('globalThis'), t.tsAnyKeyword())
      : t.identifier('globalThis');
  const declaration =
    ctx.mode === 'script'
      ? t.variableDeclaration('var', [
          t.variableDeclarator(bagId, t.logicalExpression('||', id(), t.objectExpression([]))),
        ])
      : t.variableDeclaration('const', [
          t.variableDeclarator(
            bagId,
            t.logicalExpression(
              '||',
              t.memberExpression(global(), id()),
              t.assignmentExpression(
                '=',
                t.memberExpression(global(), id()),
                t.objectExpression([]),
              ),
            ),
          ),
        ]);
  // Through paths, so paths a transform already holds keep pointing at the right statements.
  const after = program.get('body').find((s) => !s.isImportDeclaration());
  if (after) after.insertBefore(declaration);
  else program.pushContainer('body', declaration);
  declared.set(ctx.file, name);
  return name;
}

/** True for a function that only returns something, like a pass-through layer: those stay thin. */
export function isThin(fn: t.Function): boolean {
  return (
    !t.isBlockStatement(fn.body) ||
    (fn.body.body.length === 1 && t.isReturnStatement(fn.body.body[0]))
  );
}

/** `G.key`, or `G['some.key']` when the key is not a plain name. */
export function field(bag: string, key: string): t.MemberExpression {
  return isIdentifierName(key)
    ? t.memberExpression(t.identifier(bag), t.identifier(key))
    : t.memberExpression(t.identifier(bag), t.stringLiteral(key), true);
}
