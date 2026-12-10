import type { Binding, NodePath } from '@babel/traverse';
import * as t from '@babel/types';
import { namesUnderDirectives } from '../directives.ts';
import { fillName } from '../identifiers.ts';
import type { NameBook } from '../names.ts';
import { inDecorator, mayInferPredicate, OUTSIDE_DECORATORS } from '../typescript.ts';
import { bagFor, field, isThin } from './shared/bag.ts';
import { bookFor } from './shared/bindings.ts';
import { share } from './shared/budget.ts';
import { callContext, declaredIn } from './shared/functions.ts';
import { undefinedIn } from './shared/nodes.ts';
import { numericBindings } from './shared/numeric.ts';
import { rulesFor } from './shared/scope-rules.ts';
import type { Transform, TransformContext } from './types.ts';

type Fn = NodePath<t.Function>;
const EQUALITY = new Set(['===', '!==', '==', '!=']);
/** Globals and methods whose calls narrow nothing they are handed. */
const PLAIN_GLOBALS = new Set([
  'String',
  'Number',
  'Boolean',
  'parseInt',
  'parseFloat',
  'isNaN',
  'isFinite',
]);
const PLAIN_OBJECTS = new Set(['console', 'Math', 'JSON']);
const PLAIN_METHODS = new Set([
  'push',
  'unshift',
  'includes',
  'indexOf',
  'lastIndexOf',
  'join',
  'concat',
]);
/**
 * In TypeScript, the type a variable's reads say again once it is a field of the bag, which is
 * `any`; undefined for a variable that may not go in. Undefined for every variable of plain
 * JavaScript, where nothing is said.
 */
type TypeOf = (binding: Binding) => t.TSType | undefined;

/**
 * Types that need no narrowing, as `G.x as T` gets none: number, string, boolean, bigint and
 * any, and arrays of them.
 */
function needsNoNarrowing(type: t.TSType): boolean {
  if (t.isTSArrayType(type)) return needsNoNarrowing(type.elementType);
  return (
    t.isTSNumberKeyword(type) ||
    t.isTSStringKeyword(type) ||
    t.isTSBooleanKeyword(type) ||
    t.isTSBigIntKeyword(type) ||
    t.isTSAnyKeyword(type)
  );
}

/** Calls that hand an argument to a function that is no type guard, as `x is T` would be. */
function guardsNothing(call: NodePath<t.CallExpression>): boolean {
  const callee = call.get('callee');
  if (callee.isMemberExpression() && !callee.node.computed) {
    const { object, property } = callee.node;
    return (
      (t.isIdentifier(object) &&
        PLAIN_OBJECTS.has(object.name) &&
        !call.scope.hasBinding(object.name)) ||
      (t.isIdentifier(property) && PLAIN_METHODS.has(property.name))
    );
  }
  if (!callee.isIdentifier()) return false;
  const binding = call.scope.getBinding(callee.node.name);
  if (!binding) return PLAIN_GLOBALS.has(callee.node.name);
  const path = binding.path;
  const init = path.isVariableDeclarator() ? path.get('init') : path;
  if (!init.isFunction() || binding.constantViolations.length > 0) return false;
  const { returnType } = init.node;
  if (!returnType) return !mayInferPredicate(init.node);
  return !(t.isTSTypeAnnotation(returnType) && t.isTSTypePredicate(returnType.typeAnnotation));
}

/**
 * Whether TypeScript may narrow the variable where code reads it, as `x === 'a'` narrows a
 * string to 'a' and `isUnit(x)` to a Unit, which a read of the bag would not be: it is compared
 * with `===`, `!==`, `==` or `!=`, switched on, or handed to a call that may be a type guard.
 */
function mayNarrow(binding: Binding): boolean {
  return binding.referencePaths.some((ref) => {
    const parent = ref.parentPath;
    if (parent?.isBinaryExpression()) return EQUALITY.has(parent.node.operator);
    if (parent?.isSwitchStatement()) return parent.node.discriminant === ref.node;
    if (parent?.isCallExpression() && parent.node.callee !== ref.node)
      return !guardsNothing(parent);
    return false;
  });
}

/**
 * A variable of a TypeScript file goes in the bag only with a type its reads can say again: one
 * written in its declaration that needs no narrowing, or a number TypeScript infers, and only
 * when nothing may narrow it further. Optional parameters may be undefined, which takes
 * narrowing, and `this: T` is no variable. Nor is one used where a directive stands above: the
 * bag takes any value, so a line that had to be an error might be one no longer.
 */
function typesIn(program: NodePath<t.Program>): TypeOf {
  const numeric = numericBindings(program);
  const kept = namesUnderDirectives(program.node);
  return (binding) => {
    const id = binding.identifier;
    if (id.optional || id.name === 'this' || mayNarrow(binding) || kept.has(id.name))
      return undefined;
    const annotation = id.typeAnnotation;
    if (t.isTSTypeAnnotation(annotation))
      return needsNoNarrowing(annotation.typeAnnotation) ? annotation.typeAnnotation : undefined;
    return numeric.has(binding) ? t.tsNumberKeyword() : undefined;
  };
}

/** The function or class a path runs in: a class body runs later, like a nested function. */
function contextOf(path: NodePath): t.Node | undefined {
  return path.findParent((p) => p.isFunction() || p.isClass())?.node;
}

/**
 * Plain synchronous functions with a block body that do not read `arguments`. Functions that only
 * return a call, such as pass-through layers, are left thin.
 */
function owners(program: NodePath<t.Program>): Fn[] {
  const out: Fn[] = [];
  program.traverse({
    ...OUTSIDE_DECORATORS,
    Function(path) {
      const fn = path.node;
      if (fn.async || fn.generator || !t.isBlockStatement(fn.body) || isThin(fn)) return;
      if (t.isClassMethod(fn) && fn.kind === 'constructor') return;
      if (callContext(fn).args) return;
      out.push(path);
    },
  });
  return out;
}

/** Every place the variable is used or assigned, as the identifiers to replace. */
function uses(binding: Binding): NodePath<t.Identifier>[] | undefined {
  const out: NodePath<t.Identifier>[] = [];
  for (const ref of binding.referencePaths) {
    if (!ref.isIdentifier() || inDecorator(ref)) return undefined;
    out.push(ref);
  }
  for (const violation of binding.constantViolations) {
    const plain =
      violation.isAssignmentExpression() ||
      violation.isUpdateExpression() ||
      violation.isForInStatement() ||
      violation.isForOfStatement();
    if (!plain) return undefined;
    const ids = violation.getBindingIdentifierPaths(true) as Record<
      string,
      NodePath<t.Identifier>[]
    >;
    for (const id of ids[binding.identifier.name] ?? []) out.push(id);
  }
  return out;
}

/**
 * Whether the variable can live in the bag: every use runs in this function itself, none is a
 * `delete`, and a `let` or `const` is never used before its declaration. A field named
 * `__proto__` would set the bag's prototype, and `{ __proto__: G.__proto__ }` an object's.
 */
function bagable(binding: Binding, fn: Fn, simpleParams: boolean, declared: Set<string>): boolean {
  if (binding.identifier.name === '__proto__') return false;
  if (binding.scope.getFunctionParent()?.path.node !== fn.node) return false;
  const found = uses(binding);
  if (!found || !usedOnlyIn(fn, binding, found)) return false;
  if (binding.kind === 'param') {
    return simpleParams && binding.path.isIdentifier() && !declared.has(binding.identifier.name);
  }
  return variableBagable(binding, found);
}

/** Every use and write of the variable runs in the function itself, and none deletes it. */
function usedOnlyIn(fn: Fn, binding: Binding, found: readonly NodePath<t.Identifier>[]): boolean {
  for (const use of [...found, ...binding.constantViolations]) {
    if (contextOf(use) !== fn.node) return false;
  }
  return !found.some((use) => use.parentPath.isUnaryExpression({ operator: 'delete' }));
}

/**
 * A `var`, or a `let` or `const` never used before its declaration, declared under its own name
 * and not in a switch case, nor in a for-in or for-of head that also sets it.
 */
function variableBagable(binding: Binding, found: readonly NodePath<t.Identifier>[]): boolean {
  if (binding.kind !== 'let' && binding.kind !== 'const' && binding.kind !== 'var') return false;
  const declarator = binding.path;
  if (!declarator.isVariableDeclarator() || !t.isIdentifier(declarator.node.id)) return false;
  const holder = declarator.parentPath.parentPath;
  if (!holder || holder.isSwitchCase()) return false;
  if ((holder.isForInStatement() || holder.isForOfStatement()) && declarator.node.init)
    return false;
  if (binding.kind === 'var') return true;
  if (binding.kind === 'const' && binding.constantViolations.length > 0) return false;
  const end = declarator.node.end;
  if (end == null) return false;
  return found.every((use) => use.node.start != null && use.node.start > end);
}

/** Whether the use writes the variable rather than reads it. */
function isWrite(use: NodePath<t.Identifier>): boolean {
  const parent = use.parentPath;
  const { node } = use;
  return (
    parent.isAssignmentExpression({ left: node }) ||
    parent.isUpdateExpression() ||
    parent.isForInStatement({ left: node }) ||
    parent.isForOfStatement({ left: node }) ||
    parent.isAssignmentPattern({ left: node }) ||
    parent.isArrayPattern() ||
    parent.isRestElement() ||
    (parent.isObjectProperty() && parent.parentPath.isObjectPattern())
  );
}

/** Puts the field where the variable was used; a read says its type again: `(G.x as number)`. */
function replaceUse(
  use: NodePath<t.Identifier>,
  member: t.MemberExpression,
  type?: t.TSType,
): void {
  const parent = use.parentPath;
  // { x } becomes { x: G.x }. The key keeps its own name, which a rename may have left behind.
  if (parent.isObjectProperty() && parent.node.value === use.node) {
    parent.node.shorthand = false;
    if (parent.node.key === use.node) parent.node.key = t.identifier(use.node.name);
  }
  use.replaceWith(
    type && !isWrite(use) ? t.tsAsExpression(member, t.cloneNode(type, true)) : member,
  );
}

/** Turns `let a = 1, b` into `G.a = 1, G.b = undefined`; a bare `var a` has nothing to do. */
function replaceDeclaration(
  declaration: NodePath<t.VariableDeclaration>,
  bag: string,
  keys: Map<Binding, string>,
): void {
  const holder = declaration.parentPath;
  const assignments: t.Expression[] = [];
  for (const declarator of declaration.node.declarations) {
    const key = bagKey(declaration, declarator, keys);
    if (holder.isForInStatement() || holder.isForOfStatement()) {
      declaration.replaceWith(field(bag, key));
      return;
    }
    if (declarator.init)
      assignments.push(t.assignmentExpression('=', field(bag, key), declarator.init));
    else if (declaration.node.kind !== 'var') {
      assignments.push(
        t.assignmentExpression('=', field(bag, key), undefinedIn(declaration.scope)),
      );
    }
  }
  if (holder.isForStatement()) replaceForInit(holder, declaration, assignments);
  else replaceStatement(declaration, assignments);
}

/** The field a declarator's variable goes to. */
function bagKey(
  declaration: NodePath<t.VariableDeclaration>,
  declarator: t.VariableDeclarator,
  keys: Map<Binding, string>,
): string {
  const binding = declaration.scope.getBinding((declarator.id as t.Identifier).name);
  const key = binding && keys.get(binding);
  if (key === undefined) throw new Error('declaration without a bag key');
  return key;
}

/** A for statement's head: the assignments, one or in a sequence, or no head at all. */
function replaceForInit(
  holder: NodePath<t.ForStatement>,
  declaration: NodePath<t.VariableDeclaration>,
  assignments: t.Expression[],
): void {
  if (assignments.length === 0) holder.node.init = null;
  else
    declaration.replaceWith(
      assignments.length === 1
        ? (assignments[0] as t.Expression)
        : t.sequenceExpression(assignments),
    );
}

/**
 * A statement for each assignment in a list of statements; where one statement must stand, one
 * that makes them all, or an empty one.
 */
function replaceStatement(
  declaration: NodePath<t.VariableDeclaration>,
  assignments: t.Expression[],
): void {
  const statements = assignments.map((a) => t.expressionStatement(a));
  if (Array.isArray(declaration.container)) {
    if (statements.length === 0) declaration.remove();
    else declaration.replaceWithMultiple(statements);
  } else {
    const [first] = assignments;
    declaration.replaceWith(
      first === undefined
        ? t.emptyStatement()
        : t.expressionStatement(
            assignments.length === 1 ? first : t.sequenceExpression(assignments),
          ),
    );
  }
}

/**
 * Picks the variables of one function that go into the bag, whole declarations at a time, and
 * gives each a field name. Two variables of one function never share a field. A variable that
 * goes into the bag loses its binding as a renamed one loses its name, so the scope rules must
 * allow a rename: a function it holds would get no name from a field.
 */
function chooseKeys(fn: Fn, ctx: TransformContext, typeOf?: TypeOf): Map<Binding, string> {
  const rules = rulesFor(ctx);
  const simpleParams = fn.node.params.every((p) => t.isIdentifier(p));
  const declared = declaredIn(fn.node);
  // One field per name: of two variables that share a name, the first one found gets it.
  const chosen = new Set<Binding>();
  const taken = new Set<string>();
  for (const scope of ownScopes(fn)) {
    for (const binding of Object.values(scope.bindings)) {
      const name = binding.identifier.name;
      if (!ctx.rng.chance(ctx.tuning.globalBag.variable) || taken.has(name)) continue;
      if (!bagable(binding, fn, simpleParams, declared) || !rules.mayRename(binding)) continue;
      if (typeOf && !typeOf(binding)) continue;
      chosen.add(binding);
      taken.add(name);
    }
  }
  wholeDeclarations(chosen);
  return new Map([...chosen].map((binding) => [binding, binding.identifier.name]));
}

/** The function's scope and those of the blocks in it, outside nested functions. */
function ownScopes(fn: Fn): Set<Fn['scope']> {
  const scopes = new Set([fn.scope]);
  fn.traverse({
    ...OUTSIDE_DECORATORS,
    Scopable(path) {
      if (path.scope.getFunctionParent() === fn.scope) scopes.add(path.scope);
    },
  });
  return scopes;
}

/** Leaves out the variables of a declaration whose names do not all go: it moves whole or not at all. */
function wholeDeclarations(chosen: Set<Binding>): void {
  for (const binding of [...chosen]) {
    const declaration = binding.path.parentPath;
    if (!binding.path.isVariableDeclarator() || !declaration?.isVariableDeclaration()) continue;
    const all = declaration.node.declarations.every((d) => {
      const other = t.isIdentifier(d.id) ? declaration.scope.getBinding(d.id.name) : undefined;
      return other !== undefined && chosen.has(other);
    });
    if (!all)
      for (const d of declaration.node.declarations)
        if (t.isIdentifier(d.id)) chosen.delete(declaration.scope.getBinding(d.id.name) as Binding);
  }
}

/** `G.key = value;` */
function store(bag: string, key: string, value: t.Expression): t.Statement {
  return t.expressionStatement(t.assignmentExpression('=', field(bag, key), value));
}

/**
 * Moves the chosen variables of one function into the bag: every use becomes a field, each
 * declaration an assignment, and the body saves the fields first and restores them at the end.
 */
function moveIntoBag(
  fn: Fn,
  keys: Map<Binding, string>,
  bag: string,
  book: NameBook,
  saved: readonly string[],
  typeOf?: TypeOf,
): void {
  const saves = [...keys.values()].map(
    (key) =>
      [
        key,
        book.takeFirst(
          fn.scope,
          saved.map((pattern) => fillName(pattern, key)),
        ),
      ] as const,
  );
  const declarations = new Set<NodePath<t.VariableDeclaration>>();
  for (const [binding, key] of keys) {
    const type = typeOf?.(binding);
    for (const use of uses(binding) ?? []) replaceUse(use, field(bag, key), type);
    const declaration = binding.path.parentPath;
    if (binding.kind !== 'param' && declaration?.isVariableDeclaration())
      declarations.add(declaration);
  }
  for (const declaration of declarations) replaceDeclaration(declaration, bag, keys);

  // A parameter arrives with its value; a var starts out undefined on every call.
  const entry: t.Statement[] = [];
  for (const [binding, key] of keys) {
    if (binding.kind === 'param')
      entry.push(store(bag, key, t.identifier(binding.identifier.name)));
    else if (binding.kind === 'var') entry.push(store(bag, key, undefinedIn(fn.scope)));
  }
  const body = fn.node.body as t.BlockStatement;
  const save = t.variableDeclaration(
    'var',
    saves.map(([key, name]) => t.variableDeclarator(t.identifier(name), field(bag, key))),
  );
  const restore = saves.map(([key, name]) => store(bag, key, t.identifier(name)));
  body.body = [
    save,
    t.tryStatement(t.blockStatement([...entry, ...body.body]), null, t.blockStatement(restore)),
  ];
}

/**
 * The global bag: parameters and local variables move into fields of one global object, G.total,
 * G.items, shared by every function of every file, so nothing says where a value comes from.
 *
 * Each function saves the fields it uses on entry and puts them back in a `finally`, so a nested
 * call, recursion included, never sees or clobbers its caller's values. That is exact for
 * synchronous code, which runs one call to completion before its caller resumes; async functions,
 * generators and variables seen by closures stay as they were. A function that may recurse, as
 * the scope rules see it, is left alone too: the saved fields and the `try` would make every
 * level of it take more stack.
 */
export const globalBag: Transform = {
  id: 'global-bag',
  run(ctx) {
    const { program } = ctx;
    const book = bookFor(ctx);
    const typeOf = ctx.typed ? typesIn(program) : undefined;
    const chance = ctx.tuning.globalBag.function * share(ctx, 0.4);
    let changes = 0;
    const rules = rulesFor(ctx);
    const fns = owners(program).filter((fn) => !rules.mayRecurse(fn.node));
    // Inner functions first, so an outer one's rewrite never disturbs paths still needed.
    for (const fn of fns.reverse()) {
      if (!ctx.rng.chance(chance)) continue;
      const keys = chooseKeys(fn, ctx, typeOf);
      if (keys.size === 0) continue;
      const bag = bagFor(ctx, program);
      if (!bag) return changes;
      moveIntoBag(fn, keys, bag, book, ctx.pools.names.saved, typeOf);
      book.invalidate();
      changes += keys.size;
    }
    return changes;
  },
};
