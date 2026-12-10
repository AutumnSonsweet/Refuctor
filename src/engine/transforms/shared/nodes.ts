import type { Scope } from '@babel/traverse';
import * as t from '@babel/types';

/** `undefined`, or `void 0` where the code has a binding of its own named undefined. */
export function undefinedIn(scope: Scope): t.Expression {
  return scope.getBinding('undefined')
    ? t.unaryExpression('void', t.numericLiteral(0))
    : t.identifier('undefined');
}

/** A deep copy without the comments, which stay with the original. */
export function bareCopy<T extends t.Node>(node: T): T {
  const copy = t.cloneNode(node, true, true);
  t.removeComments(copy);
  return copy;
}
