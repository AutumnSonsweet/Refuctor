import type { Binding, NodePath } from '@babel/traverse';
import * as t from '@babel/types';
import { printNode, programPath } from '../ast.ts';
import type { Rng } from '../random.ts';
import { mayInferPredicate, OUTSIDE_DECORATORS } from '../typescript.ts';
import { bareCopy } from './shared/nodes.ts';
import { numericBindings } from './shared/numeric.ts';
import { copiesSafely } from './shared/scope-rules.ts';
import type { Transform } from './types.ts';

/** `x = x * 1;` and friends. All of them keep a number exactly as it was, -0 and NaN included. */
function identity(name: string, rng: Rng): t.Statement {
  const x = () => t.identifier(name);
  const value = rng.pick([
    () => t.binaryExpression('*', x(), t.numericLiteral(1)),
    () => t.binaryExpression('-', x(), t.numericLiteral(0)),
    () => t.binaryExpression('/', x(), t.numericLiteral(1)),
    () => t.unaryExpression('+', x()),
  ])();
  return t.expressionStatement(t.assignmentExpression('=', x(), value));
}

/** The statements after which `binding` holds a freshly written value. */
function writes(binding: Binding): NodePath<t.Statement>[] {
  const out: NodePath<t.Statement>[] = [];
  const declaration = binding.path.parentPath;
  if (declaration?.isVariableDeclaration() && binding.kind !== 'const') {
    const holder = declaration.parentPath;
    if (holder?.isBlockStatement() || holder?.isProgram()) out.push(declaration);
  }
  for (const violation of binding.constantViolations) {
    const statement = violation.parentPath;
    if (statement?.isExpressionStatement() && statement.node.expression === violation.node) {
      out.push(statement);
    }
  }
  return out;
}

/** The parameters a statement reads, by their own binding (not shadowed). */
function paramsReadBy(path: NodePath<t.Statement>): string[] {
  const fn = path.getFunctionParent();
  if (!fn) return [];
  const names = new Set<string>();
  for (const param of fn.node.params) if (t.isIdentifier(param)) names.add(param.name);
  const read: string[] = [];
  path.traverse({
    Function(inner) {
      inner.skip();
    },
    Identifier(id) {
      const name = id.node.name;
      if (!names.has(name) || !id.isReferencedIdentifier() || read.includes(name)) return;
      if (id.scope.getBinding(name) === fn.scope.getOwnBinding(name)) read.push(name);
    },
  });
  return read;
}

/** Checks that a parameter is neither null nor undefined, three ways of saying the same thing. */
const NULL_CHECKS: ((param: () => t.Expression) => t.Expression)[] = [
  (param) => t.binaryExpression('!=', param(), t.nullLiteral()),
  (param) => t.binaryExpression('!==', param(), t.identifier('undefined')),
  (param) =>
    t.binaryExpression('!==', t.unaryExpression('typeof', param()), t.stringLiteral('undefined')),
];

/**
 * Wraps a statement in null checks whose branches all do the same thing:
 * `if (x != null) { S } else { S }`. Reading a parameter has no side effects, so this is safe.
 * TypeScript would narrow a parameter that cannot be null to `never` in the else branch, so a
 * typed file checks `(x as unknown)`, which narrows nothing.
 */
function guard(path: NodePath<t.Statement>, name: string, rng: Rng, typed: boolean): boolean {
  if (path.scope.getBinding('undefined')) return false;
  const param = typed
    ? () => t.tsAsExpression(t.identifier(name), t.tsUnknownKeyword())
    : () => t.identifier(name);
  const depth = 1 + rng.int(3);
  const checks = rng.shuffle(NULL_CHECKS).slice(0, depth);
  let body: t.Statement = path.node;
  for (const check of checks.reverse()) {
    body = t.ifStatement(
      check(param),
      t.blockStatement([body]),
      t.blockStatement([bareCopy(path.node)]),
    );
  }
  path.replaceWith(body);
  return true;
}

const MAX_GUARDED_LENGTH = 200;

/**
 * Whether the statement is in a `finally` block. tsc no longer sees that a call to a function
 * returning `never` before it ends the code once the `finally` branches.
 */
function inFinally(path: NodePath): boolean {
  const found = path.findParent(
    (p) => p.isFunction() || (p.key === 'finalizer' && Boolean(p.parentPath?.isTryStatement())),
  );
  return Boolean(found?.isBlockStatement());
}

/** Whether guarding the return would turn it into two, and lose a type predicate. */
function splitsPredicate(path: NodePath<t.ReturnStatement>): boolean {
  const fn = path.getFunctionParent();
  return Boolean(fn && mayInferPredicate(fn.node));
}

/**
 * Operations that do nothing: `x = x * 1` after every write of a number, and statements wrapped
 * in repeated null checks whose branches are identical.
 */
export const uselessOps: Transform = {
  id: 'useless-ops',
  run(ctx) {
    const { program } = ctx;
    let changes = 0;

    const odds = ctx.tuning.uselessOps;
    for (const binding of numericBindings(program)) {
      let added = 0;
      for (const statement of writes(binding)) {
        if (added >= odds.most || !ctx.rng.chance(odds.identity)) continue;
        statement.insertAfter(identity(binding.identifier.name, ctx.rng));
        added++;
        changes++;
      }
    }

    const candidates: { path: NodePath<t.Statement>; name: string }[] = [];
    // The first pass edited nodes directly, so the scopes are rebuilt for the second.
    programPath(ctx.file).traverse({
      ...OUTSIDE_DECORATORS,
      'ExpressionStatement|ReturnStatement'(
        path: NodePath<t.ExpressionStatement | t.ReturnStatement>,
      ) {
        if (!path.parentPath.isBlockStatement()) return;
        if (ctx.typed && path.isReturnStatement() && splitsPredicate(path)) return;
        if (ctx.typed && inFinally(path)) return;
        // Both branches hold the statement: a tagged template in it would get two template objects.
        if (!copiesSafely(path.node)) return;
        const params = paramsReadBy(path);
        if (params.length === 0) return;
        if (printNode(path.node).length > MAX_GUARDED_LENGTH) return;
        candidates.push({ path, name: ctx.rng.pick(params) });
      },
    });
    for (const { path, name } of candidates) {
      if (ctx.rng.chance(odds.guard) && guard(path, name, ctx.rng, ctx.typed)) changes++;
    }
    return changes;
  },
};
