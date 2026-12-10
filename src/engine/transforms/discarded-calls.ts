import type { NodePath } from '@babel/traverse';
import * as t from '@babel/types';
import type { Rng } from '../random.ts';
import { OUTSIDE_DECORATORS } from '../typescript.ts';
import { numericBindings } from './shared/numeric.ts';
import type { Transform } from './types.ts';

function json(method: 'parse' | 'stringify', arg: t.Expression): t.CallExpression {
  return t.callExpression(t.memberExpression(t.identifier('JSON'), t.identifier(method)), [arg]);
}

/** A call whose result is dropped, on a number: none of them can throw or have an effect. */
function onNumber(name: string, rng: Rng, roundTrip: number): t.Statement {
  const x = t.identifier(name);
  return t.expressionStatement(
    rng.chance(roundTrip) ? json('parse', json('stringify', x)) : json('stringify', x),
  );
}

/** A call whose result is dropped, on a literal that always parses. */
function onLiteral(rng: Rng): t.Statement {
  return t.expressionStatement(
    json('parse', t.stringLiteral(rng.pick(['{}', '[]', 'null', '0', 'true', '""']))),
  );
}

/**
 * Calls that throw their result away: JSON.parse(JSON.stringify(count)); as if someone meant to
 * deep-copy something once. fuck-u-code counts each as an ignored error.
 *
 * Only on variables that always hold a number, right after their declaration, or on literals
 * that always parse. JSON.stringify turns NaN and Infinity into "null", so nothing can throw.
 * Where the code defines its own JSON nothing is added.
 */
export const discardedCalls: Transform = {
  id: 'discarded-calls',
  run(ctx) {
    const { program } = ctx;
    const numeric = numericBindings(program);
    const plans: { after: NodePath<t.Statement>; statement: t.Statement }[] = [];
    program.traverse({
      ...OUTSIDE_DECORATORS,
      VariableDeclaration(path) {
        const holder = path.parentPath;
        if (!path.getFunctionParent() || !(holder.isBlockStatement() || holder.isProgram())) return;
        if (path.scope.getBinding('JSON')) return;
        for (const declarator of path.node.declarations) {
          if (!t.isIdentifier(declarator.id)) continue;
          const binding = path.scope.getBinding(declarator.id.name);
          if (
            !binding ||
            !numeric.has(binding) ||
            !ctx.rng.chance(ctx.tuning.discardedCalls.onNumber)
          )
            continue;
          plans.push({
            after: path,
            statement: onNumber(declarator.id.name, ctx.rng, ctx.tuning.discardedCalls.roundTrip),
          });
          return;
        }
      },
      Function(path) {
        const body = path.get('body');
        if (
          !body.isBlockStatement() ||
          path.scope.getBinding('JSON') ||
          !ctx.rng.chance(ctx.tuning.discardedCalls.onFunction)
        )
          return;
        plans.push({
          after: body as unknown as NodePath<t.Statement>,
          statement: onLiteral(ctx.rng),
        });
      },
    });
    for (const { after, statement } of plans.reverse()) {
      if (after.isBlockStatement()) after.unshiftContainer('body', statement);
      else after.insertAfter(statement);
    }
    return plans.length;
  },
};
