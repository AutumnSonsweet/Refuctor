import type { NodePath } from '@babel/traverse';
import * as t from '@babel/types';
import { upperFirst } from '../identifiers.ts';
import { OUTSIDE_DECORATORS } from '../typescript.ts';
import { bagFor, field, isThin } from './shared/bag.ts';
import { share } from './shared/budget.ts';
import type { Transform, TransformContext } from './types.ts';

type Fn = NodePath<t.Function>;

/** What the function goes by: its name, the variable or key holding it, or else the file name. */
function ownerName(fn: Fn, ctx: TransformContext): string {
  const node = fn.node;
  if ((t.isFunctionDeclaration(node) || t.isFunctionExpression(node)) && node.id)
    return node.id.name;
  const parent = fn.parentPath;
  if (parent?.isVariableDeclarator() && t.isIdentifier(parent.node.id)) return parent.node.id.name;
  if (parent?.isObjectProperty() && t.isIdentifier(parent.node.key) && !parent.node.computed)
    return parent.node.key.name;
  if (
    (t.isObjectMethod(node) || t.isClassMethod(node)) &&
    t.isIdentifier(node.key) &&
    !node.computed
  ) {
    return node.key.name;
  }
  const file = ctx.path.slice(ctx.path.lastIndexOf('/') + 1);
  return file.replace(/\.[^.]+$/, '') || 'main';
}

/** `G['cart.calls'] = (G['cart.calls'] || 0) + 1;` */
function counter(bag: string, key: string): t.Statement {
  return t.expressionStatement(
    t.assignmentExpression(
      '=',
      field(bag, key),
      t.binaryExpression(
        '+',
        t.logicalExpression('||', field(bag, key), t.numericLiteral(0)),
        t.numericLiteral(1),
      ),
    ),
  );
}

function assign(bag: string, key: string, value: t.Expression): t.Statement {
  return t.expressionStatement(t.assignmentExpression('=', field(bag, key), value));
}

/** The bag's name, taken the first time it is asked for; undefined when the file can have none. */
type Into = () => string | undefined;

/**
 * A variable a declaration gives a value to, picked to have it written down right after. In
 * TypeScript only one declared with a value: tsc will not let a variable be read before it is
 * assigned.
 */
function writtenDown(statement: NodePath<t.VariableDeclaration>, ctx: TransformContext) {
  const ids = statement.node.declarations
    .filter((d) => d.init || !ctx.typed)
    .map((d) => d.id)
    .filter((id): id is t.Identifier => t.isIdentifier(id));
  return ids.length ? ctx.rng.pick(ids) : undefined;
}

/**
 * Makes one function write to the bag: the last values of some of its variables, a mark before
 * it returns, a counter. `stop` once the file turns out to have no bag.
 */
function writesIn(fn: Fn, ctx: TransformContext, into: Into): { changes: number; stop: boolean } {
  const odds = ctx.tuning.writeOnly;
  const owner = ownerName(fn, ctx);
  const body = fn.get('body') as NodePath<t.BlockStatement>;
  const statements = body.get('body');
  let changes = 0;
  // After declarations, last to first so earlier paths stay where they are.
  for (const statement of [...statements].reverse()) {
    if (!statement.isVariableDeclaration() || !ctx.rng.chance(odds.last)) continue;
    const id = writtenDown(statement, ctx);
    if (!id) continue;
    const bag = into();
    if (!bag) return { changes, stop: true };
    statement.insertAfter(
      assign(bag, `${owner}.last${upperFirst(id.name)}`, t.identifier(id.name)),
    );
    changes++;
  }
  const last = statements.at(-1);
  if (last?.isReturnStatement() && ctx.rng.chance(odds.mark)) {
    const bag = into();
    if (!bag) return { changes, stop: true };
    last.insertBefore(
      assign(bag, `${owner}.${ctx.rng.pick(ctx.pools.names.marks)}`, t.booleanLiteral(true)),
    );
    changes++;
  }
  if (ctx.rng.chance(odds.counter)) {
    const bag = into();
    if (!bag) return { changes, stop: true };
    body.unshiftContainer(
      'body',
      counter(bag, `${owner}.${ctx.rng.pick(ctx.pools.names.counters)}`),
    );
    changes++;
  }
  return { changes, stop: false };
}

/**
 * Side effects nobody reads: functions bump a call counter, keep the last value of a variable or
 * set a flag in global fields, G['cart.lastTotal'] = total. Nothing in the project reads them,
 * but proving that takes a search of every file, so nobody dares delete them.
 *
 * The fields' keys have a dot, which no variable name has, so they never meet the global bag's
 * variables. A write only reads a local variable right after its declaration, or a literal; in
 * TypeScript only one declared with a value. Where tsc refuses locals nobody reads, the file
 * gets the bag only when a field is written to it.
 */
export const writeOnly: Transform = {
  id: 'write-only',
  run(ctx) {
    const { program } = ctx;
    const fns: Fn[] = [];
    program.traverse({
      ...OUTSIDE_DECORATORS,
      Function(path) {
        if (t.isBlockStatement(path.node.body) && !isThin(path.node)) fns.push(path);
      },
    });
    const scale = share(ctx, 0.1);
    const odds = ctx.tuning.writeOnly;
    let bag: string | undefined;
    const into = () => {
      bag ??= bagFor(ctx, program);
      return bag;
    };
    // Where tsc refuses locals nobody reads, the bag waits for the first field written to it.
    const early = !ctx.refused.has('noUnusedLocals');
    let changes = 0;
    for (const fn of fns.reverse()) {
      if (!ctx.rng.chance(odds.function * scale)) continue;
      if (early && !into()) return changes;
      const written = writesIn(fn, ctx, into);
      changes += written.changes;
      if (written.stop) return changes;
    }
    return changes;
  },
};
