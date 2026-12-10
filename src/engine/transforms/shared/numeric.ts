/** Which variables only ever hold numbers, proven from their declarations and assignments. */
import type { Binding, NodePath, Scope } from '@babel/traverse';
import * as t from '@babel/types';
import { allBindings } from './bindings.ts';

const NUMERIC_BINARY = new Set(['-', '*', '/', '%', '**', '|', '&', '^', '<<', '>>', '>>>']);
const NUMERIC_COMPOUND = new Set([
  '-=',
  '*=',
  '/=',
  '%=',
  '**=',
  '|=',
  '&=',
  '^=',
  '<<=',
  '>>=',
  '>>>=',
]);

/** Math functions that return a number for any argument, or throw. */
const MATH_NUMBERS = new Set(
  (
    'abs acos acosh asin asinh atan atan2 atanh cbrt ceil clz32 cos cosh exp expm1 f16round ' +
    'floor fround hypot imul log log10 log1p log2 max min pow random round sign sin sinh sqrt ' +
    'tan tanh trunc'
  ).split(' '),
);

/**
 * Whether an expression always yields a number (or throws). BigInt is the trap: `a * b` may be a
 * BigInt, so one side must be a known number, which makes mixing with a BigInt throw instead.
 */
function isNumber(node: t.Node, scope: Scope, numeric: (b: Binding) => boolean): boolean {
  if (t.isNumericLiteral(node)) return true;
  if (t.isUnaryExpression(node)) {
    if (node.operator === '+') return true;
    if (node.operator === '-' || node.operator === '~')
      return isNumber(node.argument, scope, numeric);
    return false;
  }
  if (t.isBinaryExpression(node) && !t.isPrivateName(node.left))
    return isNumberBinary(node, scope, numeric);
  if (t.isUpdateExpression(node))
    return t.isIdentifier(node.argument) && isNumberBinding(node.argument, scope, numeric);
  if (t.isIdentifier(node)) return isNumberBinding(node, scope, numeric);
  return isMathNumber(node, scope);
}

/** `a + b` when both are numbers, other arithmetic when either is. */
function isNumberBinary(
  node: t.BinaryExpression,
  scope: Scope,
  numeric: (b: Binding) => boolean,
): boolean {
  const left = isNumber(node.left, scope, numeric);
  const right = isNumber(node.right, scope, numeric);
  if (node.operator === '+') return left && right;
  return NUMERIC_BINARY.has(node.operator) && (left || right);
}

/** A call of a Math function that always gives a number, with Math the global one. */
function isMathNumber(node: t.Node, scope: Scope): boolean {
  return (
    t.isCallExpression(node) &&
    t.isMemberExpression(node.callee) &&
    t.isIdentifier(node.callee.object, { name: 'Math' }) &&
    t.isIdentifier(node.callee.property) &&
    !node.callee.computed &&
    MATH_NUMBERS.has(node.callee.property.name) &&
    !scope.getBinding('Math')
  );
}

/**
 * Number or BigInt: arithmetic other than +. Good enough for the right side of `x += …` when x is
 * a number, because number plus BigInt throws instead of producing a BigInt.
 */
function isArithmetic(node: t.Node, scope: Scope, numeric: (b: Binding) => boolean): boolean {
  if (isNumber(node, scope, numeric)) return true;
  if (t.isBinaryExpression(node)) return NUMERIC_BINARY.has(node.operator);
  return t.isUnaryExpression(node) && (node.operator === '-' || node.operator === '~');
}

function isNumberBinding(
  id: t.Identifier,
  scope: Scope,
  numeric: (b: Binding) => boolean,
): boolean {
  const binding = scope.getBinding(id.name);
  return binding !== undefined && numeric(binding);
}

/** Finds the let/var bindings that only ever hold numbers. */
export function numericBindings(program: NodePath<t.Program>): Set<Binding> {
  const verdict = new Map<Binding, boolean>();
  const numeric = (binding: Binding): boolean => {
    const known = verdict.get(binding);
    if (known !== undefined) return known;
    verdict.set(binding, false); // Cycles count as not proven.
    const ok = provesNumeric(binding, numeric);
    verdict.set(binding, ok);
    return ok;
  };
  return new Set(allBindings(program).filter(numeric));
}

/**
 * Whether TypeScript lets the variable take any number: it has no type, or `number`. One typed
 * `1 | 2` or as an enum holds numbers only, but not every number.
 */
function takesAnyNumber(id: t.Identifier): boolean {
  const annotation = id.typeAnnotation;
  return !t.isTSTypeAnnotation(annotation) || t.isTSNumberKeyword(annotation.typeAnnotation);
}

function provesNumeric(binding: Binding, numeric: (b: Binding) => boolean): boolean {
  if (binding.kind !== 'let' && binding.kind !== 'var' && binding.kind !== 'const') return false;
  const declarator = binding.path;
  if (!declarator.isVariableDeclarator() || !t.isIdentifier(declarator.node.id)) return false;
  if (!takesAnyNumber(declarator.node.id)) return false;
  const init = declarator.node.init;
  if (!init || !isNumber(init, declarator.scope, numeric)) return false;
  return binding.constantViolations.every((violation) => {
    const node = violation.node;
    if (t.isUpdateExpression(node)) return true;
    if (!t.isAssignmentExpression(node) || !t.isIdentifier(node.left)) return false;
    if (NUMERIC_COMPOUND.has(node.operator)) return true;
    if (node.operator === '+=') return isArithmetic(node.right, violation.scope, numeric);
    if (['=', '&&=', '||=', '??='].includes(node.operator)) {
      return isNumber(node.right, violation.scope, numeric);
    }
    return false;
  });
}
