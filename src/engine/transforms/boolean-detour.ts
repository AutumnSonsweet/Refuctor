import type { NodePath } from '@babel/traverse';
import * as t from '@babel/types';
import { replaceIn, walk } from '../ast.ts';
import type { Rng } from '../random.ts';
import { OUTSIDE_DECORATORS } from '../typescript.ts';
import type { Transform } from './types.ts';

const COMPARISONS = new Set(['===', '!==', '==', '!=', '<', '>', '<=', '>=', 'instanceof', 'in']);

/** Expressions whose value is always a boolean. */
function isBooleanValued(node: t.Node): boolean {
  return (
    t.isBooleanLiteral(node) ||
    (t.isUnaryExpression(node) && node.operator === '!') ||
    (t.isBinaryExpression(node) && COMPARISONS.has(node.operator))
  );
}

/**
 * Expressions that are only ever tested for truthiness: conditions of if, loops and ternaries,
 * operands of `!`, and the operands of && and || inside such a condition.
 */
function truthinessOnly(program: NodePath<t.Program>): NodePath<t.Expression>[] {
  const found: NodePath<t.Expression>[] = [];
  const add = (path: NodePath<t.Expression | null>) => {
    if (!path.node) return;
    const expression = path as NodePath<t.Expression>;
    found.push(expression);
    if (expression.isLogicalExpression()) {
      if (expression.node.operator !== '??') add(expression.get('left'));
      add(expression.get('right'));
    }
  };
  program.traverse({
    ...OUTSIDE_DECORATORS,
    'IfStatement|WhileStatement|DoWhileStatement|ForStatement|ConditionalExpression'(
      path: NodePath<
        | t.IfStatement
        | t.WhileStatement
        | t.DoWhileStatement
        | t.ForStatement
        | t.ConditionalExpression
      >,
    ) {
      add(path.get('test') as NodePath<t.Expression | null>);
    },
    UnaryExpression(path) {
      if (path.node.operator === '!') add(path.get('argument'));
    },
  });
  return found;
}

/**
 * A longer way to write the truthiness of `e`. TypeScript narrows types through `!!e` alone: a
 * ternary or Boolean() loses what the test proves, and `!!e === true` fails to type-check where
 * TypeScript knows `e` is always falsy, so a typed file only gets `!!e`.
 */
function detour(e: t.Expression, path: NodePath, rng: Rng, typed: boolean): t.Expression {
  const not = (x: t.Expression) => t.unaryExpression('!', x);
  if (typed) return not(not(e));
  const variants: (() => t.Expression)[] = [
    () => not(not(e)),
    () => t.conditionalExpression(e, t.booleanLiteral(true), t.booleanLiteral(false)),
    () => t.binaryExpression('===', not(not(e)), t.booleanLiteral(true)),
    () => not(t.binaryExpression('===', not(not(e)), t.booleanLiteral(false))),
  ];
  if (!path.scope.getBinding('Boolean')) {
    variants.push(() =>
      t.binaryExpression(
        '===',
        t.callExpression(t.identifier('Boolean'), [e]),
        t.booleanLiteral(true),
      ),
    );
  }
  return rng.pick(variants)();
}

/** Already a detour we wrote, or too plain to bother with. */
function skip(node: t.Expression): boolean {
  return (
    t.isBooleanLiteral(node) ||
    (t.isUnaryExpression(node, { operator: '!' }) &&
      t.isUnaryExpression(node.argument, { operator: '!' }))
  );
}

/**
 * TypeScript infers a type predicate from a function that returns a test, such as
 * `return x !== undefined`, and an if/else returning true or false would lose it. So in a typed
 * file the return only splits where the function says what it returns.
 */
function mayBranch(ancestors: readonly t.Node[], typed: boolean): boolean {
  if (!typed) return true;
  const fn = [...ancestors].reverse().find((node) => t.isFunction(node));
  return Boolean(fn && 'returnType' in fn && fn.returnType);
}

/**
 * Boolean detours: `if (x)` becomes `if (!!x === true)` or `if (x ? true : false)`, and
 * `return a === b` becomes an if/else returning true or false. Only where the value is either
 * used for its truthiness alone or is a boolean already, so nothing observable changes.
 */
export const booleanDetour: Transform = {
  id: 'boolean-detour',
  run(ctx) {
    const { program } = ctx;
    let changes = 0;

    // Innermost first, so wrapping an outer test keeps the inner rewrite inside it.
    for (const path of truthinessOnly(program).reverse()) {
      if (skip(path.node) || !ctx.rng.chance(ctx.tuning.booleanDetour.test)) continue;
      path.replaceWith(detour(path.node, path, ctx.rng, ctx.typed));
      changes++;
    }

    // The second pass needs no scopes, so a plain walk of the nodes finds the returns.
    const returns: { node: t.ReturnStatement; parent: t.Node }[] = [];
    walk(ctx.file.program, (node, ancestors) => {
      const parent = ancestors.at(-1);
      if (!parent || !t.isReturnStatement(node)) return;
      const argument = node.argument;
      if (argument && isBooleanValued(argument) && !t.isBooleanLiteral(argument))
        if (mayBranch(ancestors, ctx.typed)) returns.push({ node, parent });
    });
    for (const { node, parent } of returns) {
      if (!ctx.rng.chance(ctx.tuning.booleanDetour.returned)) continue;
      const test = node.argument as t.Expression;
      replaceIn(
        parent,
        node,
        t.ifStatement(
          test,
          t.blockStatement([t.returnStatement(t.booleanLiteral(true))]),
          t.blockStatement([t.returnStatement(t.booleanLiteral(false))]),
        ),
      );
      changes++;
    }
    return changes;
  },
};
