import type { Binding, NodePath } from '@babel/traverse';
import * as t from '@babel/types';
import { containsDecorator } from '../../typescript.ts';
import type { TransformContext } from '../types.ts';
import { allBindings } from './bindings.ts';

/** A named function declared in a function body or at the top level, and never reassigned. */
export interface NamedFunction {
  binding: Binding;
  fn: t.FunctionDeclaration | t.FunctionExpression | t.ArrowFunctionExpression;
  /** The statement that declares the function. */
  statement: NodePath<t.FunctionDeclaration | t.VariableDeclaration>;
  /** Where new code goes after it: the declaration, or the export wrapped around it. */
  anchor: NodePath<t.Statement>;
  /**
   * Direct calls to the function, `f(...)`, the only references a transform may redirect, and
   * only as the scope rules allow (`rulesFor(ctx).redirect`).
   */
  calls: NodePath<t.Identifier>[];
}

/** The function a binding declares, as a function declaration or a `const` holding it alone. */
function declaredFunction(path: NodePath): Pick<NamedFunction, 'statement' | 'fn'> | undefined {
  if (path.isFunctionDeclaration()) return { statement: path, fn: path.node };
  if (
    !path.isVariableDeclarator() ||
    !path.parentPath.isVariableDeclaration({ kind: 'const' }) ||
    path.parentPath.node.declarations.length !== 1
  )
    return undefined;
  const init = path.node.init;
  return t.isFunctionExpression(init) || t.isArrowFunctionExpression(init)
    ? { statement: path.parentPath, fn: init }
    : undefined;
}

/** Whether a statement stands directly in the program or in a function's body. */
function atFunctionLevel(statement: NodePath<t.Statement>): boolean {
  const holder = statement.parentPath;
  return holder.isProgram() || (holder.isBlockStatement() && holder.parentPath.isFunction());
}

/**
 * Functions declared directly in a function body or the program, as a function declaration or
 * a `const` holding a function on its own, and never reassigned. Block-level declarations are
 * left alone, because sloppy mode hoists them in its own way, and so are functions that hold a
 * decorator, which stays where it is as it is.
 */
export function namedFunctions(program: NodePath<t.Program>): NamedFunction[] {
  const out: NamedFunction[] = [];
  const decorated = containsDecorator(program.node);
  for (const binding of allBindings(program)) {
    if (binding.constantViolations.length > 0) continue;
    const declared = declaredFunction(binding.path);
    if (!declared || (decorated && containsDecorator(declared.fn))) continue;
    const { statement, fn } = declared;
    const anchor: NodePath<t.Statement> = statement.parentPath.isExportNamedDeclaration()
      ? statement.parentPath
      : statement;
    if (!atFunctionLevel(anchor)) continue;
    const calls = binding.referencePaths.filter(
      (ref): ref is NodePath<t.Identifier> =>
        ref.isIdentifier() && ref.parentPath.isCallExpression({ callee: ref.node }),
    );
    out.push({ binding, fn, statement, anchor, calls });
  }
  return out;
}

/**
 * Whether a function must keep one of its calls for tsc to see it read: tsc refuses locals nobody
 * reads, and the function is only ever called. Babel counts an export of it as a reference, so an
 * exported function need not. tsc does not count the calls a function makes to itself.
 */
export function mustKeepACall(target: NamedFunction, ctx: TransformContext): boolean {
  return (
    ctx.refused.has('noUnusedLocals') &&
    target.binding.referencePaths.length === target.calls.length
  );
}

/** A class, or a function other than an arrow: inside it, `this` and the rest are its own. */
function ownsContext(node: t.Node): node is t.Class | t.Function {
  return t.isClass(node) || (t.isFunction(node) && !t.isArrowFunctionExpression(node));
}

/**
 * What of a class or a function still runs in the context around it: a class's heritage and
 * computed member keys, and a method's computed key.
 */
function outerParts(node: t.Class | t.Function): (t.Node | null | undefined)[] {
  if (t.isClass(node))
    return [
      node.superClass,
      ...node.body.body.flatMap((member) =>
        'computed' in member && member.computed ? [member.key] : [],
      ),
    ];
  return t.isObjectMethod(node) && node.computed ? [node.key] : [];
}

/**
 * What a function body reads from the call itself: `this`, `arguments`, `new.target` or `super`,
 * looking through arrow functions, which share them, but not into other functions or classes.
 */
export function callContext(fn: t.Function): {
  self: boolean;
  sup: boolean;
  args: boolean;
  meta: boolean;
} {
  const found = { self: false, sup: false, args: false, meta: false };
  const visit = (node: t.Node): typeof t.traverseFast.skip | undefined => {
    if (t.isThisExpression(node)) found.self = true;
    else if (t.isSuper(node)) found.sup = true;
    else if (t.isMetaProperty(node)) found.meta = true;
    else if (t.isIdentifier(node, { name: 'arguments' })) found.args = true;
    else if (ownsContext(node)) {
      for (const part of outerParts(node)) t.traverseFast(part, visit);
      return t.traverseFast.skip;
    }
    return undefined;
  };
  for (const param of fn.params) t.traverseFast(param, visit);
  t.traverseFast(fn.body, visit);
  return found;
}

/** Every identifier name spelled inside a node, declarations, references and property keys alike. */
export function spelled(node: t.Node): Set<string> {
  const names = new Set<string>();
  t.traverseFast(node, (n) => {
    if (t.isIdentifier(n) || t.isJSXIdentifier(n)) names.add(n.name);
  });
  return names;
}

/** True when the path sits inside the given function, its parameters included. */
export function isInside(path: NodePath, fn: t.Node): boolean {
  return Boolean(path.findParent((p) => p.node === fn));
}

/**
 * Names a function declares for itself, anywhere in its body but outside nested functions:
 * what two bodies would share if they were merged into one function.
 */
export function declaredIn(fn: t.Function): Set<string> {
  const names = new Set<string>();
  t.traverseFast(fn.body, (node) => {
    if (t.isFunction(node) || t.isClass(node)) {
      const name = declarationName(node);
      if (name) names.add(name);
      return t.traverseFast.skip;
    }
    if (t.isVariableDeclaration(node)) for (const name of variableNames(node)) names.add(name);
    return undefined;
  });
  return names;
}

/** The name a function or class declaration declares; none for an expression. */
function declarationName(node: t.Function | t.Class): string | undefined {
  return t.isFunctionDeclaration(node) || t.isClassDeclaration(node) ? node.id?.name : undefined;
}

/** The names a variable declaration declares, destructured ones included. */
function variableNames(node: t.VariableDeclaration): string[] {
  return node.declarations.flatMap((d) => Object.keys(t.getBindingIdentifiers(d.id)));
}
