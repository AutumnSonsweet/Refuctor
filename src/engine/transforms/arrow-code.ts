import type { NodePath, Scope } from '@babel/traverse';
import * as t from '@babel/types';
import { programPath, replaceIn, walk } from '../ast.ts';
import { hasDirective } from '../directives.ts';
import type { Rng } from '../random.ts';
import { OUTSIDE_DECORATORS } from '../typescript.ts';
import type { Transform } from './types.ts';

/** True when every path through the statement ends in return, throw, break or continue. */
function alwaysExits(node: t.Statement): boolean {
  switch (node.type) {
    case 'ReturnStatement':
    case 'ThrowStatement':
    case 'BreakStatement':
    case 'ContinueStatement':
      return true;
    case 'BlockStatement': {
      const last = node.body.at(-1);
      return last !== undefined && alwaysExits(last);
    }
    case 'IfStatement':
      return node.alternate != null && alwaysExits(node.consequent) && alwaysExits(node.alternate);
    default:
      return false;
  }
}

/** All nodes inside the given statements, functions included. */
function nodesIn(statements: readonly t.Statement[]): Set<t.Node> {
  const nodes = new Set<t.Node>();
  for (const statement of statements) {
    t.traverseFast(statement, (node) => {
      nodes.add(node);
    });
  }
  return nodes;
}

/** True if a function declaration sits in these statements outside any nested function. */
function hasBlockFunction(statements: readonly t.Statement[]): boolean {
  return statements.some((statement) =>
    t.traverseFast(statement, (node) => {
      if (t.isFunctionDeclaration(node)) return t.traverseFast.stop;
      if (node !== statement && t.isFunction(node)) return t.traverseFast.skip;
      return undefined;
    }),
  );
}

/**
 * Whether `rest` can move into a new block. Block-scoped declarations in it must only be used
 * inside it, and no function may be declared at block level (sloppy-mode hoisting differs).
 */
function canEnclose(rest: readonly t.Statement[], scope: Scope): boolean {
  if (hasBlockFunction(rest)) return false;
  const inside = nodesIn(rest);
  for (const name of rest.flatMap(blockScopedNames)) {
    const binding = scope.getOwnBinding(name);
    if (!binding) return false;
    const uses = [...binding.referencePaths, ...binding.constantViolations];
    if (uses.some((use) => !inside.has(use.node))) return false;
  }
  return true;
}

/** The names a block-scoped declaration binds: a `let`'s, a `const`'s or a class's. */
function blockScopedNames(statement: t.Statement): string[] {
  if (t.isVariableDeclaration(statement) && statement.kind !== 'var')
    return Object.keys(t.getBindingIdentifiers(statement));
  return t.isClassDeclaration(statement) && statement.id ? [statement.id.name] : [];
}

function asBlock(statement: t.Statement): t.BlockStatement {
  return t.isBlockStatement(statement) ? statement : t.blockStatement([statement]);
}

/**
 * `if (x) return a; rest` becomes `if (x) { return a; } else { rest }`, again for every guard
 * inside rest, so each early return adds a level of nesting.
 */
function nestGuards(
  statements: t.Statement[],
  scope: Scope,
): { body: t.Statement[]; changes: number } {
  for (let i = 0; i < statements.length - 1; i++) {
    const guard = statements[i] as t.Statement;
    if (!t.isIfStatement(guard) || guard.alternate || !alwaysExits(guard.consequent)) continue;
    // The rest would go inside a line a directive stands above.
    if (hasDirective(guard)) continue;
    const rest = statements.slice(i + 1);
    if (!canEnclose(rest, scope)) return { body: statements, changes: 0 };
    const inner = nestGuards(rest, scope);
    guard.consequent = asBlock(guard.consequent);
    guard.alternate = t.blockStatement(inner.body);
    return { body: statements.slice(0, i + 1), changes: inner.changes + 1 };
  }
  return { body: statements, changes: 0 };
}

/** `if (a && b) S` becomes `if (a) { if (b) S }`. Without an else, this is always the same. */
function splitConditions(node: t.IfStatement): number {
  let changes = 0;
  // A directive above it speaks for its one line.
  if (t.isFunctionDeclaration(node.consequent) || hasDirective(node)) return 0;
  while (t.isLogicalExpression(node.test, { operator: '&&' }) && !node.alternate) {
    const test: t.LogicalExpression = node.test;
    node.consequent = t.blockStatement([t.ifStatement(test.right, node.consequent)]);
    node.test = test.left;
    changes++;
  }
  return changes;
}

/** `return c ? a : b` and `x = c ? a : b` become if/else. Order of evaluation stays the same. */
function unfoldTernary(node: t.Statement, parent: t.Node, rng: Rng, odds: number): boolean {
  if (!rng.chance(odds) || hasDirective(node)) return false;
  if (t.isReturnStatement(node) && t.isConditionalExpression(node.argument)) {
    const { test, consequent, alternate } = node.argument;
    replaceIn(
      parent,
      node,
      t.ifStatement(
        test,
        t.blockStatement([t.returnStatement(consequent)]),
        t.blockStatement([t.returnStatement(alternate)]),
      ),
    );
    return true;
  }
  if (
    t.isExpressionStatement(node) &&
    t.isAssignmentExpression(node.expression, { operator: '=' }) &&
    t.isIdentifier(node.expression.left) &&
    t.isConditionalExpression(node.expression.right)
  ) {
    const target = node.expression.left;
    const { test, consequent, alternate } = node.expression.right;
    const assign = (value: t.Expression) =>
      t.blockStatement([
        t.expressionStatement(t.assignmentExpression('=', t.cloneNode(target), value)),
      ]);
    replaceIn(parent, node, t.ifStatement(test, assign(consequent), assign(alternate)));
    return true;
  }
  return false;
}

/**
 * Arrow code: early returns turn into if/else pyramids, `&&` conditions into nested ifs, and
 * ternaries into if/else, so every function gets deeper.
 */
export const arrowCode: Transform = {
  id: 'arrow-code',
  run(ctx) {
    let changes = 0;

    // Unfolding needs no scopes, so a plain walk of the nodes finds the ternaries.
    const ternaries: { statement: t.Statement; parent: t.Node }[] = [];
    walk(ctx.file.program, (node, ancestors) => {
      const parent = ancestors.at(-1);
      if (!parent || !(t.isReturnStatement(node) || t.isExpressionStatement(node))) return;
      if (ancestors.some((a) => t.isFunction(a))) ternaries.push({ statement: node, parent });
    });
    for (const { statement, parent } of ternaries)
      if (unfoldTernary(statement, parent, ctx.rng, ctx.tuning.arrowCode.ternary)) changes++;

    const blocks: NodePath<t.BlockStatement>[] = [];
    const ifs: t.IfStatement[] = [];
    // The first pass edited nodes directly, so the scopes are rebuilt for the second.
    const after = programPath(ctx.file);
    after.traverse({
      ...OUTSIDE_DECORATORS,
      BlockStatement(path) {
        if (path.getFunctionParent()) blocks.push(path);
      },
      IfStatement(path) {
        if (path.getFunctionParent()) ifs.push(path.node);
      },
    });
    for (const block of blocks) {
      const nested = nestGuards(block.node.body, block.scope);
      block.node.body = nested.body;
      changes += nested.changes;
    }
    for (const node of ifs)
      if (ctx.rng.chance(ctx.tuning.arrowCode.splitIf)) changes += splitConditions(node);
    return changes;
  },
};
