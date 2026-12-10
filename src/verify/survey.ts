import type { Binding, NodePath } from '@babel/traverse';
import * as t from '@babel/types';
import { modeOf, parseSnippet, programPath } from '../engine/ast.ts';
import { stripTypes } from '../engine/strip.ts';
import type { ScriptLanguage } from '../engine/types.ts';
import { isThisParameter } from '../engine/typescript.ts';
import { COMMONJS_PARAMETERS } from './run.ts';
import type { Entry, Hint, Loading, Survey } from './types.ts';

const ARRAY_METHODS = new Set([
  'map',
  'filter',
  'forEach',
  'reduce',
  'reduceRight',
  'some',
  'every',
  'find',
  'findIndex',
  'findLast',
  'push',
  'pop',
  'shift',
  'unshift',
  'splice',
  'sort',
  'reverse',
  'flat',
  'flatMap',
  'fill',
  'join',
  'entries',
]);
const STRING_METHODS = new Set([
  'toLowerCase',
  'toUpperCase',
  'trim',
  'trimStart',
  'trimEnd',
  'split',
  'charAt',
  'charCodeAt',
  'codePointAt',
  'padStart',
  'padEnd',
  'startsWith',
  'endsWith',
  'replace',
  'replaceAll',
  'match',
  'matchAll',
  'substring',
  'substr',
  'repeat',
  'localeCompare',
  'normalize',
  'search',
]);
const SIZED_METHODS = new Set(['slice', 'indexOf', 'lastIndexOf', 'includes', 'concat', 'at']);
const NUMBER_OPERATORS = new Set([
  '-',
  '*',
  '/',
  '%',
  '**',
  '<',
  '>',
  '<=',
  '>=',
  '|',
  '&',
  '^',
  '<<',
  '>>',
  '>>>',
]);
const EQUALITY_OPERATORS = new Set(['===', '!==', '==', '!=']);
const LOGICAL_ASSIGNMENTS = new Set(['&&=', '||=', '??=']);
/** How far one guess follows values through other bindings and functions. */
const MAX_DEPTH = 4;
/** Longer strings are prose, not values worth passing in. */
const MAX_LITERAL_LENGTH = 40;
/** Bigger numbers are ids or timestamps rather than thresholds, and make loops slow. */
const MAX_LITERAL_NUMBER = 1e6;

const ANY: Hint = { t: 'any' };
const NUMBER: Hint = { t: 'number' };
const STRING: Hint = { t: 'string' };
const SIZED: Hint = { t: 'sized' };
const BOOLEAN: Hint = { t: 'boolean' };
const FUNCTION: Hint = { t: 'function' };
const ARRAY: Hint = { t: 'array', of: ANY };

/** Combines two guesses about the same value. */
export function merge(a: Hint, b: Hint): Hint {
  if (a.t === 'any') return b;
  if (b.t === 'any') return a;
  if (a.t === 'object' && b.t === 'object') {
    const fields = { ...a.fields };
    for (const [key, hint] of Object.entries(b.fields))
      fields[key] = merge(fields[key] ?? ANY, hint);
    return { t: 'object', fields };
  }
  if (a.t === 'array' && b.t === 'array') return { t: 'array', of: merge(a.of, b.of) };
  if (a.t === b.t) return a;
  return strongerOf(a, b) ?? strongerOf(b, a) ?? ANY;
}

/**
 * `a`, when it is the stronger of two guesses of different kinds: an array or a string over
 * something with a size, and an array over an object, as a field read on an array-like is still
 * mostly an array.
 */
function strongerOf(a: Hint, b: Hint): Hint | undefined {
  if (b.t === 'sized' && (a.t === 'array' || a.t === 'string')) return a;
  if (a.t === 'array' && b.t === 'object') return a;
  return undefined;
}

/** A TypeScript file's own interfaces and type aliases, by name. */
type Types = ReadonlyMap<string, t.TSInterfaceDeclaration | t.TSTypeAliasDeclaration>;

interface Infer {
  depth: number;
  seen: Set<Binding>;
  types: Types;
}

/** Guesses a binding's shape from every place that reads or updates it. */
function inferBinding(binding: Binding, ctx: Infer): Hint {
  if (ctx.depth > MAX_DEPTH || ctx.seen.has(binding)) return ANY;
  ctx.seen.add(binding);
  let hint = ANY;
  for (const ref of binding.referencePaths)
    hint = merge(hint, inferUse(ref, { ...ctx, depth: ctx.depth + 1 }));
  for (const violation of binding.constantViolations) hint = merge(hint, fromUpdate(violation));
  ctx.seen.delete(binding);
  return hint;
}

/**
 * The binding a parameter's identifier declares. Babel gives a parameter list with defaults or
 * patterns a scope of its own, so the identifier's scope may not be the function's.
 */
function paramBinding(id: NodePath<t.Identifier>): Binding | undefined {
  const binding = id.scope.getBinding(id.node.name);
  return binding?.kind === 'param' ? binding : undefined;
}

/** What the place where an expression is used says about the expression's value. */
function inferUse(path: NodePath, ctx: Infer): Hint {
  const parent = path.parentPath;
  if (!parent) return ANY;
  const node = path.node;
  // `x as T`, `x!` and `<T>x` are still x.
  if (parent.isTSAsExpression() || parent.isTSNonNullExpression() || parent.isTSTypeAssertion())
    return inferUse(parent, ctx);
  if (parent.isMemberExpression({ object: node })) return fromMember(parent, ctx);
  if (parent.isForOfStatement({ right: node })) return fromForOf(parent, ctx);
  if (parent.isBinaryExpression()) return fromBinary(parent.node, node);
  if (parent.isCallExpression()) return fromCall(parent, node, ctx);
  if (parent.isUpdateExpression()) return NUMBER;
  return ANY;
}

/** `x++` and `x -= 1` are numeric; `x += 's'` joins strings; `x = …` says nothing. */
function fromUpdate(path: NodePath): Hint {
  if (path.isUpdateExpression()) return NUMBER;
  if (!path.isAssignmentExpression()) return ANY;
  const { operator, right } = path.node;
  if (operator === '+=') {
    if (t.isNumericLiteral(right)) return NUMBER;
    return t.isStringLiteral(right) ? STRING : ANY;
  }
  return operator === '=' || LOGICAL_ASSIGNMENTS.has(operator) ? ANY : NUMBER;
}

/** `x.length`, `x[0]`, `x.map(...)`, `x.trim()`, `x.price`. */
function fromMember(member: NodePath<t.MemberExpression>, ctx: Infer): Hint {
  const { property, computed } = member.node;
  if (computed) return t.isStringLiteral(property) ? ANY : ARRAY;
  if (!t.isIdentifier(property)) return ANY;
  const name = property.name;
  if (name === 'length') return SIZED;
  if (member.parentPath.isCallExpression({ callee: member.node })) {
    if (ARRAY_METHODS.has(name)) return { t: 'array', of: elementFromCallback(member, ctx) };
    if (STRING_METHODS.has(name)) return STRING;
    if (SIZED_METHODS.has(name)) return SIZED;
  }
  return { t: 'object', fields: { [name]: inferUse(member, ctx) } };
}

/** `for (const item of x)`: an array of whatever `item` is used as. */
function fromForOf(loop: NodePath<t.ForOfStatement>, ctx: Infer): Hint {
  const left = loop.node.left;
  const id = t.isVariableDeclaration(left) ? left.declarations[0]?.id : left;
  const binding = t.isIdentifier(id) ? loop.scope.getBinding(id.name) : undefined;
  return { t: 'array', of: binding ? inferBinding(binding, ctx) : ANY };
}

/** `x * 2`, `x === 'CN'`, `x + 1`. */
function fromBinary(binary: t.BinaryExpression, node: t.Node): Hint {
  const { operator, left, right } = binary;
  const other = left === node ? right : left;
  if (NUMBER_OPERATORS.has(operator)) return NUMBER;
  const equality = EQUALITY_OPERATORS.has(operator);
  if (equality && t.isStringLiteral(other)) return STRING;
  if ((equality || operator === '+') && t.isNumericLiteral(other)) return NUMBER;
  return ANY;
}

/** `x()`, `Math.max(x)`, `/re/.test(x)`, `helper(x)`. */
function fromCall(call: NodePath<t.CallExpression>, node: t.Node, ctx: Infer): Hint {
  const { callee, arguments: args } = call.node;
  if (callee === node) return FUNCTION;
  if (t.isMemberExpression(callee) && t.isIdentifier(callee.property)) {
    const known = fromBuiltin(callee.object, callee.property.name);
    if (known) return known;
  }
  const index = args.indexOf(node as t.Expression);
  if (t.isIdentifier(callee) && index >= 0)
    return fromCallee(call.scope.getBinding(callee.name), index, ctx);
  return ANY;
}

/** What a well-known global's method says about the values passed to it. */
function fromBuiltin(object: t.Expression | t.Super, method: string): Hint | undefined {
  if (t.isIdentifier(object, { name: 'Math' }) || t.isIdentifier(object, { name: 'Number' }))
    return NUMBER;
  if (t.isIdentifier(object, { name: 'Array' }) && method === 'isArray') return ARRAY;
  if (t.isRegExpLiteral(object) && method === 'test') return STRING;
  return undefined;
}

/** For `list.map(item => item.price)`, the shape of `item`. */
function elementFromCallback(member: NodePath<t.MemberExpression>, ctx: Infer): Hint {
  const call = member.parentPath as NodePath<t.CallExpression>;
  const callback = call.get('arguments')[0];
  if (!callback || !(callback.isArrowFunctionExpression() || callback.isFunctionExpression()))
    return ANY;
  const first = callback.node.params[0];
  if (!t.isIdentifier(first)) return ANY;
  const binding = callback.scope.getOwnBinding(first.name);
  return binding ? inferBinding(binding, ctx) : ANY;
}

/** For a value passed to a local function, what that function does with the parameter. */
function fromCallee(binding: Binding | undefined, index: number, ctx: Infer): Hint {
  const fn = binding ? functionOf(binding) : undefined;
  if (!fn) return ANY;
  const param = paramsOf(fn)[index];
  return param ? inferParam(param, ctx) : ANY;
}

function inferParam(param: NodePath, ctx: Infer): Hint {
  return merge(fromAnnotation(param.node, ctx), fromUses(param, ctx));
}

/** What a parameter's type annotation says it holds, as far as a hint can say. */
function fromAnnotation(node: t.Node, ctx: Infer): Hint {
  const annotation = 'typeAnnotation' in node ? node.typeAnnotation : undefined;
  if (t.isTSTypeAnnotation(annotation)) return fromType(annotation.typeAnnotation, ctx, 0);
  if (t.isAssignmentPattern(node)) return fromAnnotation(node.left, ctx);
  return ANY;
}

/** `number`, `'a' | 'b'`, `Item[]`, `{ price: number }`, or an interface of the file. */
function fromType(type: t.TSType, ctx: Infer, depth: number): Hint {
  if (depth > MAX_DEPTH) return ANY;
  switch (type.type) {
    case 'TSNumberKeyword':
      return NUMBER;
    case 'TSStringKeyword':
    case 'TSTemplateLiteralType':
      return STRING;
    case 'TSBooleanKeyword':
      return BOOLEAN;
    case 'TSFunctionType':
      return FUNCTION;
    case 'TSLiteralType':
      return fromLiteralType(type.literal);
    case 'TSArrayType':
      return { t: 'array', of: fromType(type.elementType, ctx, depth + 1) };
    case 'TSTypeOperator':
      return type.operator === 'readonly' ? fromType(type.typeAnnotation, ctx, depth) : ANY;
    case 'TSTypeLiteral':
      return fromMembers(type.members, ctx, depth);
    case 'TSUnionType':
      return fromUnion(type.types, ctx, depth);
    case 'TSTypeReference':
      return fromReference(type, ctx, depth);
    default:
      return ANY;
  }
}

function fromLiteralType(literal: t.TSLiteralType['literal']): Hint {
  if (t.isStringLiteral(literal) || t.isTemplateLiteral(literal)) return STRING;
  if (t.isNumericLiteral(literal) || t.isUnaryExpression(literal)) return NUMBER;
  if (t.isBooleanLiteral(literal)) return BOOLEAN;
  return ANY;
}

/** A union says what its members agree on; null and undefined are left to the strays. */
function fromUnion(types: t.TSType[], ctx: Infer, depth: number): Hint {
  const kept = types.filter((u) => !t.isTSNullKeyword(u) && !t.isTSUndefinedKeyword(u));
  const hints = kept.map((u) => fromType(u, ctx, depth + 1));
  const [first, ...rest] = hints;
  if (!first || hints.some((h) => h.t === 'any')) return ANY;
  return rest.reduce((all, hint) => (all.t === hint.t ? merge(all, hint) : ANY), first);
}

/** A member's name, when it is written out rather than computed. */
function memberName(member: t.TSTypeElement): string | undefined {
  if (!('key' in member) || ('computed' in member && member.computed)) return undefined;
  return keyOf(member.key, false);
}

/** `{ price: number; label?: string }`: an object with those fields. */
function fromMembers(members: t.TSTypeElement[], ctx: Infer, depth: number): Hint {
  const fields: Record<string, Hint> = {};
  for (const member of members) {
    const name = memberName(member);
    if (name === undefined) continue;
    if (t.isTSMethodSignature(member)) fields[name] = FUNCTION;
    else if (t.isTSPropertySignature(member) && member.typeAnnotation)
      fields[name] = fromType(member.typeAnnotation.typeAnnotation, ctx, depth + 1);
  }
  return { t: 'object', fields };
}

/** `Array<T>`, or an interface or type alias the file declares. */
function fromReference(type: t.TSTypeReference, ctx: Infer, depth: number): Hint {
  if (!t.isIdentifier(type.typeName)) return ANY;
  const { name } = type.typeName;
  const [argument] = type.typeArguments?.params ?? [];
  if (name === 'Array' || name === 'ReadonlyArray')
    return { t: 'array', of: argument ? fromType(argument, ctx, depth + 1) : ANY };
  const declared = ctx.types.get(name);
  if (t.isTSTypeAliasDeclaration(declared))
    return fromType(declared.typeAnnotation, ctx, depth + 1);
  if (!declared) return ANY;
  let hint = fromMembers(declared.body.body, ctx, depth);
  for (const heritage of declared.extends ?? [])
    if (t.isIdentifier(heritage.expression)) {
      const parent = t.tsTypeReference(heritage.expression);
      hint = merge(hint, fromReference(parent, ctx, depth + 1));
    }
  return hint;
}

/** What the function does with the parameter. */
function fromUses(param: NodePath, ctx: Infer): Hint {
  if (param.isAssignmentPattern()) return fromDefault(param, ctx);
  if (param.isIdentifier()) {
    const binding = paramBinding(param);
    return binding ? inferBinding(binding, ctx) : ANY;
  }
  if (param.isObjectPattern()) return fromObjectPattern(param, ctx);
  if (param.isArrayPattern()) return fromArrayPattern(param, ctx);
  if (param.isRestElement()) return ARRAY;
  return ANY;
}

/** `(x = 0)`: how `x` is used, or else the type of its default. */
function fromDefault(param: NodePath<t.AssignmentPattern>, ctx: Infer): Hint {
  const inner = fromUses(param.get('left'), ctx);
  if (inner.t !== 'any') return inner;
  const fallback = param.node.right;
  if (t.isNumericLiteral(fallback)) return NUMBER;
  if (t.isStringLiteral(fallback)) return STRING;
  return ANY;
}

/** `({ price, qty: n })`: an object with those fields. */
function fromObjectPattern(param: NodePath<t.ObjectPattern>, ctx: Infer): Hint {
  const fields: Record<string, Hint> = {};
  for (const property of param.get('properties')) {
    if (!property.isObjectProperty() || property.node.computed) continue;
    const key = property.node.key;
    const name = t.isIdentifier(key) ? key.name : t.isStringLiteral(key) ? key.value : undefined;
    if (name) fields[name] = inferParam(property.get('value'), ctx);
  }
  return { t: 'object', fields };
}

/** `([first, second])`: an array whose elements are used like each of those. */
function fromArrayPattern(param: NodePath<t.ArrayPattern>, ctx: Infer): Hint {
  let of = ANY;
  for (const element of param.get('elements'))
    if (element.node) of = merge(of, inferParam(element as NodePath, ctx));
  return { t: 'array', of };
}

/** An expression without the type checker's wrappers: `f as Handler` is f. */
function bare(path: NodePath): NodePath {
  if (path.isTSAsExpression() || path.isTSSatisfiesExpression() || path.isTSTypeAssertion())
    return bare(path.get('expression'));
  return path;
}

function functionOf(binding: Binding): NodePath<t.Function> | undefined {
  const path = binding.path;
  if (path.isFunctionDeclaration()) return path;
  if (path.isVariableDeclarator()) {
    const init = bare(path.get('init') as NodePath);
    if (init.isFunctionExpression() || init.isArrowFunctionExpression()) return init;
  }
  return undefined;
}

/** A function's parameters, without TypeScript's `this: T`, which takes no argument. */
function paramsOf(fn: NodePath<t.Function>): NodePath[] {
  return fn.get('params').filter((p) => !isThisParameter(p.node));
}

/** Interfaces and type aliases at the top of the file, exported or not. */
function typesOf(program: t.Program): Types {
  const types = new Map<string, t.TSInterfaceDeclaration | t.TSTypeAliasDeclaration>();
  for (const statement of program.body) {
    const node = t.isExportNamedDeclaration(statement) ? statement.declaration : statement;
    if (t.isTSInterfaceDeclaration(node) || t.isTSTypeAliasDeclaration(node))
      types.set(node.id.name, node);
  }
  return types;
}

/** The names a top-level declaration binds: a function's, or each plain variable's. */
function declaredNames(declaration: t.Node | null | undefined): string[] {
  if (t.isFunctionDeclaration(declaration) && declaration.id) return [declaration.id.name];
  if (t.isVariableDeclaration(declaration))
    return declaration.declarations.flatMap((d) => (t.isIdentifier(d.id) ? [d.id.name] : []));
  return [];
}

/** [name callers use, local name]. */
type Named = [string, string];

const asIs = (name: string): Named => [name, name];

/** Every top-level declaration of a script. */
function scriptNames(program: t.Program): Named[] {
  return program.body.flatMap((statement) => declaredNames(statement).map(asIs));
}

function exportedNames(statement: t.Statement): Named[] {
  if (!t.isExportNamedDeclaration(statement)) return [];
  const declared = declaredNames(statement.declaration).map(asIs);
  // `export { a } from './b'` names someone else's function.
  if (statement.source) return declared;
  return [...declared, ...statement.specifiers.flatMap(specifierNames)];
}

function specifierNames(spec: t.ExportNamedDeclaration['specifiers'][number]): Named[] {
  if (!t.isExportSpecifier(spec) || !t.isIdentifier(spec.local)) return [];
  const exported = t.isIdentifier(spec.exported) ? spec.exported.name : spec.exported.value;
  return [[exported, spec.local.name]];
}

type Callable = { name: string; fn: NodePath<t.Function> };

/**
 * The callable surface: exported functions of a module, its default export among them, in the
 * order the module has them; top-level functions of a script.
 */
function entriesOf(program: NodePath<t.Program>, script: boolean): Callable[] {
  const declared = (names: Named[]) =>
    names.flatMap(([name, local]) => {
      const binding = program.scope.getOwnBinding(local);
      const fn = binding && functionOf(binding);
      return fn ? [{ name, fn }] : [];
    });
  if (script) return declared(scriptNames(program.node));
  return program.get('body').flatMap((statement) => {
    if (!statement.isExportDefaultDeclaration()) return declared(exportedNames(statement.node));
    // `export default function () {}`, a function written there, or one declared in the file.
    const declaration = statement.get('declaration') as NodePath;
    const fn = declaration.isFunctionDeclaration() ? declaration : functionAt(declaration, program);
    return fn ? [{ name: 'default', fn }] : [];
  });
}

/** `module.exports`, or the `exports` it starts as. */
function exportsObject(node: t.Node): 'module' | 'exports' | undefined {
  if (t.isIdentifier(node, { name: 'exports' })) return 'exports';
  const member = t.isMemberExpression(node) && !node.computed ? node : undefined;
  if (member && t.isIdentifier(member.object, { name: 'module' }))
    return t.isIdentifier(member.property, { name: 'exports' }) ? 'module' : undefined;
  return undefined;
}

/** The function a value is, written there or declared at the top of the file. */
function functionAt(
  value: NodePath,
  program: NodePath<t.Program>,
): NodePath<t.Function> | undefined {
  const at = bare(value);
  if (at.isFunctionExpression() || at.isArrowFunctionExpression() || at.isObjectMethod())
    return at as NodePath<t.Function>;
  if (!at.isIdentifier()) return undefined;
  const binding = program.scope.getOwnBinding(at.node.name);
  return binding && functionOf(binding);
}

/** A property's name, unless computed. */
function keyOf(key: t.Node, computed: boolean): string | undefined {
  if (t.isIdentifier(key) && !computed) return key.name;
  return t.isStringLiteral(key) ? key.value : undefined;
}

/** Puts the functions an object literal holds, by key, in `found`; getters and setters are no calls. */
function putFunctionsOf(
  object: NodePath,
  program: NodePath<t.Program>,
  found: Map<string, NodePath<t.Function>>,
): void {
  if (!object.isObjectExpression()) return;
  for (const property of object.get('properties')) {
    if (property.isObjectMethod() && property.node.kind !== 'method') continue;
    if (!property.isObjectProperty() && !property.isObjectMethod()) continue;
    const name = keyOf(property.node.key, property.node.computed);
    const value = property.isObjectMethod() ? property : (property.get('value') as NodePath);
    const fn = functionAt(value, program);
    if (name !== undefined && fn) found.set(name, fn);
  }
}

/**
 * The functions a CommonJS module exports, as statements at its top level put them on
 * `module.exports` or `exports`: `module.exports = f` (called `default`, as an import of the
 * module names it), `module.exports = { f, g: function () {}, h() {} }`, and
 * `module.exports.f = …` or `exports.f = …`, each a function written there or declared at the
 * top of the file. A later assignment wins, and `exports.f` after `module.exports` was replaced
 * writes to an object nobody gets. Exports put there any other way are not found.
 */
function commonJsEntries(program: NodePath<t.Program>): Callable[] {
  const found = new Map<string, NodePath<t.Function>>();
  let replaced = false;
  for (const statement of program.get('body')) {
    const assignment = assignmentAt(statement);
    if (!assignment) continue;
    const { left, right } = assignment;
    if (exportsObject(left) === 'module') {
      found.clear();
      replaced = true;
      const whole = functionAt(right, program);
      if (whole) found.set('default', whole);
      putFunctionsOf(bare(right), program, found);
      continue;
    }
    const name = exportWritten(left, replaced);
    if (name === undefined) continue;
    const fn = functionAt(right, program);
    if (fn) found.set(name, fn);
    else found.delete(name);
  }
  return [...found].map(([name, fn]) => ({ name, fn }));
}

/** The two sides of a statement that is a plain `a = b`. */
function assignmentAt(statement: NodePath<t.Statement>) {
  const expression = statement.isExpressionStatement() ? statement.get('expression') : undefined;
  if (!expression?.isAssignmentExpression({ operator: '=' })) return undefined;
  return { left: expression.node.left, right: expression.get('right') };
}

/**
 * The name `module.exports.f = …` or `exports.f = …` exports, unless it writes to an `exports`
 * that `module.exports` no longer is.
 */
function exportWritten(left: t.Node, replaced: boolean): string | undefined {
  if (!t.isMemberExpression(left)) return undefined;
  const owner = exportsObject(left.object);
  if (!owner || (owner === 'exports' && replaced)) return undefined;
  return keyOf(left.property, left.computed);
}

/**
 * The modules a module imports, or re-exports from, and those its `import()` calls load as it
 * runs, which may reach the network: undefined where the code works the name out.
 */
function imported(program: t.Program): (string | undefined)[] {
  const names: (string | undefined)[] = program.body.flatMap((s) =>
    t.isImportDeclaration(s) || (t.isExportDeclaration(s) && 'source' in s && s.source)
      ? [(s.source as t.StringLiteral).value]
      : [],
  );
  t.traverseFast(program, (node) => {
    if (t.isImportExpression(node)) names.push(nameIn(node.source));
  });
  return names;
}

/** A module's name written out in a string or a template with nothing put in it. */
function nameIn(node: t.Node | undefined): string | undefined {
  if (t.isStringLiteral(node)) return node.value;
  const plain = t.isTemplateLiteral(node) && node.expressions.length === 0;
  return plain ? (node.quasis[0]?.value.cooked ?? undefined) : undefined;
}

/**
 * What CommonJS code requires: each module's name, or undefined where the code works it out.
 * Requires it goes on without (`optional`) are left out.
 */
function required(program: NodePath<t.Program>): (string | undefined)[] {
  const names: (string | undefined)[] = [];
  if (!program.scope.hasGlobal('require')) return names;
  program.traverse({
    CallExpression(path) {
      const { callee, arguments: args } = path.node;
      if (!t.isIdentifier(callee, { name: 'require' }) || path.scope.hasBinding('require')) return;
      if (optional(path)) return;
      names.push(nameIn(args[0]));
    },
  });
  return names;
}

/**
 * Whether the code goes on without what the require at the path gets: it sits in a try block
 * with a catch, or in a branch of a check of `typeof require`, `typeof module` or `typeof
 * exports`, as code written to run with and without CommonJS has it. In the same function only:
 * a function declared there may be called from anywhere.
 */
function optional(path: NodePath): boolean {
  for (let at = path; at.parentPath && !at.isFunction(); at = at.parentPath) {
    const { parentPath: parent, key } = at;
    if (parent.isTryStatement() && key === 'block' && parent.node.handler) return true;
    const branches = parent.isIfStatement() || parent.isConditionalExpression();
    if (branches && key !== 'test' && checksCommonJs(parent.node.test)) return true;
    if (parent.isLogicalExpression() && key === 'right' && checksCommonJs(parent.node.left))
      return true;
  }
  return false;
}

/** Whether the expression asks `typeof` of `require`, `module` or `exports`. */
function checksCommonJs(test: t.Expression): boolean {
  let found = false;
  t.traverseFast(test, (node) => {
    if (t.isUnaryExpression(node, { operator: 'typeof' }) && t.isIdentifier(node.argument))
      found ||= COMMONJS_CHECKED.has(node.argument.name);
  });
  return found;
}

const COMMONJS_CHECKED = new Set(['require', 'module', 'exports']);

/**
 * Why the code cannot load where it runs, if it cannot: it imports or requires a module that is
 * not built in, `builtin` telling those that are, or one whose name it works out; without
 * `builtin`, the page's, it requires any, or imports one of Node's.
 */
function unloadable(
  imports: readonly (string | undefined)[],
  requires: readonly (string | undefined)[],
  builtin: ((name: string) => boolean) | undefined,
): 'imports' | 'require' | 'node-builtins' | undefined {
  const isBuiltin = (name: string | undefined) => name !== undefined && Boolean(builtin?.(name));
  const node = (name: string | undefined) => name?.startsWith('node:') === true;
  if (imports.some((name) => !isBuiltin(name) && (builtin || !node(name)))) return 'imports';
  if (requires.some((name) => !isBuiltin(name))) return 'require';
  return imports.some((name) => !isBuiltin(name)) ? 'node-builtins' : undefined;
}

/** Whether the code holds JSX, which has to be compiled before it runs. */
function hasJsx(file: t.File): boolean {
  let found = false;
  t.traverseFast(file.program, (node) => {
    if (t.isJSXElement(node) || t.isJSXFragment(node)) found = true;
  });
  return found;
}

export interface SurveyOptions {
  /**
   * A lone snippet that imports other modules cannot run in the sandbox; a file inside a
   * project can, so a project run passes `allow`.
   */
  imports?: 'refuse' | 'allow';
  /**
   * Which modules the host has built in, as Node has `node:path`: a lone snippet may import or
   * require those. The page has none.
   */
  builtin?: (name: string) => boolean;
  language?: ScriptLanguage;
  /**
   * Whether a file with no import or export is CommonJS, as the command line knows of a file in
   * a project: it is then called through what it puts on `module.exports`, not its top-level
   * functions. Left out, a script that uses any of COMMONJS_PARAMETERS (`module`, `exports`,
   * `require`, `__filename`, `__dirname`) is taken for one, and called through its top-level
   * functions when it exports none.
   */
  commonjs?: boolean;
}

/**
 * Describes how to call the code: its entries, a guess at each parameter's shape, and the
 * literals it mentions. TypeScript's annotations add to the guesses, and it runs as the
 * JavaScript stripping gives, so an import only types use does not count, and code stripping
 * cannot translate cannot be run at all.
 */
export function survey(source: string, options: SurveyOptions = {}): Survey {
  const parsed = parseSnippet(source, options.language ?? 'javascript');
  // Only code the engine has already parsed gets here, so this is a guard, not a verdict.
  if (!parsed.ok) return { ok: false, reason: 'no-entries' };
  if (hasJsx(parsed.file)) return { ok: false, reason: 'jsx' };
  const program = programPath(parsed.file);
  const written = modeOf(parsed.file);
  const types = typesOf(program.node);
  const commonjs =
    written === 'script' &&
    (options.commonjs ?? COMMONJS_PARAMETERS.some((name) => program.scope.hasGlobal(name)));
  const exported = commonjs ? commonJsEntries(program) : [];
  const topLevel = commonjs && !options.commonjs && exported.length === 0;
  const callable = commonjs && !topLevel ? exported : entriesOf(program, written === 'script');
  const mode: Loading = commonjs ? 'commonjs' : written;
  const entries: Entry[] = callable.map(({ name, fn }) => ({
    name,
    params: paramsOf(fn).map((p) => inferParam(p, { depth: 0, seen: new Set(), types })),
  }));

  const strings = new Set<string>();
  const numbers = new Set<number>();
  program.traverse({
    StringLiteral(path) {
      const { value } = path.node;
      if (
        value.length <= MAX_LITERAL_LENGTH &&
        !path.parentPath.isObjectProperty({ key: path.node })
      )
        strings.add(value);
    },
    NumericLiteral(path) {
      if (Math.abs(path.node.value) <= MAX_LITERAL_NUMBER) numbers.add(path.node.value);
    },
  });

  if (parsed.syntax !== 'js') {
    const stripped = stripTypes(parsed.file);
    if (!stripped.ok) return { ok: false, reason: 'untranslatable', construct: stripped.construct };
  }
  if (options.imports !== 'allow') {
    const requires = commonjs ? required(program) : [];
    const reason = unloadable(imported(parsed.file.program), requires, options.builtin);
    if (reason) return { ok: false, reason };
  }
  const shape = { ok: true as const, mode, entries, strings: [...strings], numbers: [...numbers] };
  return topLevel ? { ...shape, topLevel } : shape;
}
