/**
 * TypeScript to the JavaScript tsc compiles it to, for the sandbox to run. Types go, imports that
 * only types use go with them, and enums and parameter properties become the code tsc emits for
 * them. A namespace that holds code, `export =` and `import x =` have no form in a plain
 * JavaScript module, and decorators run only through helpers tsc writes in, so a file that uses
 * any of these is refused instead.
 */
import type { Binding, NodePath } from '@babel/traverse';
import * as t from '@babel/types';
import { parseSnippet, print, programPath } from './ast.ts';
import { isDeclared, isInstantiated, isThisParameter, readAsValue } from './typescript.ts';

/** What stripping cannot turn into JavaScript, as the code spells it. */
export type Untranslatable = 'namespace' | 'export =' | 'import =' | 'decorator';

export type Stripped = { ok: true } | { ok: false; construct: Untranslatable };

/** Fields of plain JavaScript nodes that hold types. */
const TYPE_FIELDS = [
  'typeAnnotation',
  'typeParameters',
  'typeArguments',
  'superTypeArguments',
  'returnType',
  'implements',
] as const;
/** Modifiers that only the type checker reads. */
const MODIFIERS = ['accessibility', 'override', 'readonly', 'definite', 'abstract'] as const;
/** Nodes where `optional` is a `?` for the type checker, not part of an optional chain. */
const MAY_BE_OPTIONAL = new Set([
  'Identifier',
  'ObjectPattern',
  'ArrayPattern',
  'RestElement',
  'AssignmentPattern',
  'ClassProperty',
  'ClassPrivateProperty',
  'ClassAccessorProperty',
  'ClassMethod',
  'ClassPrivateMethod',
]);

/** The first construct in the file that has no JavaScript form, outside `declare`d code. */
function untranslatable(program: NodePath<t.Program>): Untranslatable | undefined {
  let found: Untranslatable | undefined;
  program.traverse({
    enter(path) {
      const { node } = path;
      if (isDeclared(node)) path.skip();
      else if (t.isTSExportAssignment(node)) found = 'export =';
      else if (t.isTSImportEqualsDeclaration(node) && node.importKind !== 'type')
        found = 'import =';
      else if (t.isTSModuleDeclaration(node) && isInstantiated(node)) found = 'namespace';
      else if (t.isDecorator(node)) found = 'decorator';
      if (found) path.stop();
    },
  });
  return found;
}

/**
 * Statements that leave nothing behind: types, overload signatures, and what `declare` says
 * exists elsewhere. A `declare const enum` is the exception, as tsc puts its values in place of
 * every use, so it becomes an object like any enum.
 */
function isTypeOnly(node: t.Node): boolean {
  if (t.isTSEnumDeclaration(node)) return isDeclared(node) && !node.const;
  return (
    t.isTSInterfaceDeclaration(node) ||
    t.isTSTypeAliasDeclaration(node) ||
    t.isTSDeclareFunction(node) ||
    t.isTSNamespaceExportDeclaration(node) ||
    t.isTSModuleDeclaration(node) ||
    t.isTSImportEqualsDeclaration(node) ||
    isDeclared(node)
  );
}

/** Whether an import stays: read as a value, or bound to nothing Babel saw, to be safe. */
function keptAsValue(binding: Binding | undefined): boolean {
  return !binding || readAsValue(binding);
}

/** Drops imports that bring in types only, as tsc does, so no module is asked for a type. */
function elideImports(program: NodePath<t.Program>): void {
  for (const statement of program.get('body')) {
    if (!statement.isImportDeclaration()) continue;
    const { node } = statement;
    if (node.importKind === 'type' || node.importKind === 'typeof') {
      statement.remove();
      continue;
    }
    if (node.specifiers.length === 0) continue;
    const kept = node.specifiers.filter(
      (spec) =>
        !(t.isImportSpecifier(spec) && spec.importKind === 'type') &&
        keptAsValue(program.scope.getBinding(spec.local.name)),
    );
    if (kept.length === 0) statement.remove();
    else node.specifiers = kept;
  }
}

/** The statement itself, or what an `export` in front of it declares. */
function declarationOf(statement: t.Statement): t.Node | null | undefined {
  return t.isExportNamedDeclaration(statement) || t.isExportDefaultDeclaration(statement)
    ? statement.declaration
    : statement;
}

/** Names declared at the top of the file as types and never as values. */
function topLevelTypes(program: NodePath<t.Program>): Set<string> {
  const types = new Set<string>();
  const enums = new Set<string>();
  for (const statement of program.node.body) {
    const node = declarationOf(statement);
    if (t.isTSEnumDeclaration(node)) enums.add(node.id.name);
    else if (t.isTSInterfaceDeclaration(node) || t.isTSTypeAliasDeclaration(node))
      types.add(node.id.name);
    else if (t.isTSModuleDeclaration(node) && t.isIdentifier(node.id)) types.add(node.id.name);
  }
  return new Set(
    [...types].filter((name) => !enums.has(name) && !program.scope.hasOwnBinding(name)),
  );
}

/** Drops exports of types, which no module could import as values. */
function elideExports(program: NodePath<t.Program>): void {
  const types = topLevelTypes(program);
  for (const statement of program.get('body')) {
    const { node } = statement;
    if (t.isExportAllDeclaration(node) && node.exportKind === 'type') statement.remove();
    else if (t.isExportNamedDeclaration(node) && !node.declaration) {
      if (node.exportKind === 'type') statement.remove();
      else
        node.specifiers = node.specifiers.filter(
          (spec) =>
            !t.isExportSpecifier(spec) ||
            !(
              spec.exportKind === 'type' ||
              (!node.source && t.isIdentifier(spec.local) && types.has(spec.local.name))
            ),
        );
    } else if (
      t.isExportDefaultDeclaration(node) &&
      t.isIdentifier(node.declaration) &&
      types.has(node.declaration.name)
    )
      statement.remove();
  }
}

/** `E.A`, or `E["a b"]` for a name that is no identifier. */
function memberOf(object: string, name: string): t.MemberExpression {
  return t.isValidIdentifier(name)
    ? t.memberExpression(t.identifier(object), t.identifier(name))
    : t.memberExpression(t.identifier(object), t.stringLiteral(name), true);
}

function memberName(member: t.TSEnumMember): string {
  return t.isIdentifier(member.id) ? member.id.name : member.id.value;
}

/** An expression with the type checker's wrappers taken off: `x as T`, `x!`, `<T>x`. */
function bare(node: t.Node): t.Node {
  return t.isTSAsExpression(node) ||
    t.isTSSatisfiesExpression(node) ||
    t.isTSTypeAssertion(node) ||
    t.isTSNonNullExpression(node)
    ? bare(node.expression)
    : node;
}

/** The string members of every enum in the file, by enum name, for initializers that use them. */
type StringMembers = Map<string, Set<string>>;

/** Whether an enum initializer gives a string, which gets no reverse mapping from its value. */
function isString(node: t.Node, own: string, strings: StringMembers): boolean {
  const value = bare(node);
  if (t.isStringLiteral(value) || t.isTemplateLiteral(value)) return true;
  if (t.isBinaryExpression(value, { operator: '+' }))
    return isString(value.left, own, strings) || isString(value.right, own, strings);
  if (t.isIdentifier(value)) return strings.get(own)?.has(value.name) ?? false;
  if (t.isMemberExpression(value) && t.isIdentifier(value.object)) {
    const name = keyName(value);
    return name !== undefined && (strings.get(value.object.name)?.has(name) ?? false);
  }
  return false;
}

/** The key a member expression reads, when it is written out: `E.A` or `E["A"]`. */
function keyName(member: t.MemberExpression): string | undefined {
  const key = member.property;
  if (t.isIdentifier(key) && !member.computed) return key.name;
  return t.isStringLiteral(key) ? key.value : undefined;
}

/** The number an initializer gives, when it is written as one: `3` or `-3`. */
function numberIn(node: t.Node): number | undefined {
  const literal = bare(node);
  if (t.isNumericLiteral(literal)) return literal.value;
  return t.isUnaryExpression(literal, { operator: '-' }) && t.isNumericLiteral(literal.argument)
    ? -literal.argument.value
    : undefined;
}

function stringMembers(file: t.File): StringMembers {
  const strings: StringMembers = new Map();
  t.traverseFast(file.program, (node) => {
    if (!t.isTSEnumDeclaration(node)) return;
    const own = node.id.name;
    const set = strings.get(own) ?? new Set<string>();
    strings.set(own, set);
    for (const member of node.body.members)
      if (member.initializer && isString(member.initializer, own, strings))
        set.add(memberName(member));
  });
  return strings;
}

/** Inside an enum, a member's bare name means the member: `B = A + 1` reads `E.A`. */
function qualifyMembers(member: NodePath<t.TSEnumMember>, own: string, names: Set<string>): void {
  const init = member.get('initializer');
  if (!init.node) return;
  if (init.isIdentifier()) {
    if (names.has(init.node.name)) init.replaceWith(memberOf(own, init.node.name));
    return;
  }
  init.traverse({
    Identifier(id) {
      const { name } = id.node;
      if (!names.has(name) || !id.isReferencedIdentifier()) return;
      if (id.scope.getBinding(name)?.path.isDescendant(init)) return;
      id.replaceWith(memberOf(own, name));
    },
  });
}

/**
 * The members of an enum, set the way tsc sets them: `E[E["A"] = 0] = "A"` for a number, which
 * maps the value back to the name, and `E["S"] = "s"` for a string. A member with no initializer
 * comes one after the one before it.
 */
function enumBody(path: NodePath<t.TSEnumDeclaration>, strings: StringMembers): t.Statement[] {
  const own = path.node.id.name;
  const members = path.get('body').get('members');
  const names = new Set(members.map((m) => memberName(m.node)));
  for (const member of members) qualifyMembers(member, own, names);
  const statements: t.Statement[] = [];
  let next: t.Expression | undefined = t.numericLiteral(0);
  for (const { node } of members) {
    const name = memberName(node);
    const value = node.initializer ?? next ?? t.unaryExpression('void', t.numericLiteral(0));
    const key = t.memberExpression(t.identifier(own), t.stringLiteral(name), true);
    const set = t.assignmentExpression('=', key, value);
    const string = node.initializer ? isString(node.initializer, own, strings) : false;
    statements.push(
      t.expressionStatement(
        string
          ? set
          : t.assignmentExpression(
              '=',
              t.memberExpression(t.identifier(own), set, true),
              t.stringLiteral(name),
            ),
      ),
    );
    const number = numberIn(value);
    next = string
      ? undefined
      : number !== undefined
        ? t.valueToNode(number + 1)
        : t.binaryExpression('+', memberOf(own, name), t.numericLiteral(1));
  }
  return statements;
}

/** Names an enum already declared in a block, where a second enum of that name merges. */
type Declared = WeakMap<t.Node, Set<string>>;

/**
 * `enum E { A }` as tsc emits it: `var E; (function (E) { E[E["A"] = 0] = "A"; })(E || (E = {}));`,
 * with `let` inside a function, and no declaration for a second enum that merges into the first.
 * `statement` is the enum, or the `export` in front of it.
 */
function lowerEnum(
  statement: NodePath,
  path: NodePath<t.TSEnumDeclaration>,
  strings: StringMembers,
  declared: Declared,
): void {
  const own = path.node.id.name;
  const exported = statement !== path;
  const block = statement.parentPath as NodePath;
  const names = declared.get(block.node) ?? new Set<string>();
  declared.set(block.node, names);
  const iife = t.expressionStatement(
    t.callExpression(
      t.functionExpression(null, [t.identifier(own)], t.blockStatement(enumBody(path, strings))),
      [
        t.logicalExpression(
          '||',
          t.identifier(own),
          t.assignmentExpression('=', t.identifier(own), t.objectExpression([])),
        ),
      ],
    ),
  );
  if (names.has(own)) {
    statement.replaceWith(iife);
    return;
  }
  names.add(own);
  const kind = block.isProgram() ? 'var' : 'let';
  const declaration = t.variableDeclaration(kind, [t.variableDeclarator(t.identifier(own))]);
  statement.replaceWithMultiple([
    exported ? t.exportNamedDeclaration(declaration) : declaration,
    iife,
  ]);
}

function isSuperCall(statement: t.Statement): boolean {
  return (
    t.isExpressionStatement(statement) &&
    t.isCallExpression(statement.expression) &&
    t.isSuper(statement.expression.callee)
  );
}

/**
 * `constructor(private a: number)` as tsc emits it: a field `a;` at the top of the class and
 * `this.a = a;` at the start of the constructor, or right after its `super(...)`.
 */
function lowerParameterProperties(ctor: t.ClassMethod, body: t.ClassBody): void {
  const names: string[] = [];
  ctor.params = ctor.params.map((param) => {
    if (!t.isTSParameterProperty(param)) return param;
    const id = t.isAssignmentPattern(param.parameter) ? param.parameter.left : param.parameter;
    if (t.isIdentifier(id)) names.push(id.name);
    return param.parameter;
  });
  if (names.length === 0) return;
  body.body.unshift(...names.map((name) => t.classProperty(t.identifier(name))));
  const statements = ctor.body.body;
  statements.splice(
    statements.findIndex(isSuperCall) + 1,
    0,
    ...names.map((name) =>
      t.expressionStatement(
        t.assignmentExpression(
          '=',
          t.memberExpression(t.thisExpression(), t.identifier(name)),
          t.identifier(name),
        ),
      ),
    ),
  );
}

/** Class members that emit nothing: signatures, index signatures, `declare` and abstract fields. */
function isTypeOnlyMember(member: t.ClassBody['body'][number]): boolean {
  if (t.isTSDeclareMethod(member) || t.isTSIndexSignature(member)) return true;
  const field =
    t.isClassProperty(member) ||
    t.isClassAccessorProperty(member) ||
    t.isClassPrivateProperty(member);
  return field && Boolean(member.declare || ('abstract' in member && member.abstract));
}

/**
 * `accessor x = 1`, a field of TypeScript 4.9, as tsc writes it for engines that have no such
 * fields: a private field holds the value, and a getter and a setter reach it, through the class
 * itself for a static one. An accessor with a computed name stays as it is.
 */
function lowerAccessors(node: t.Class): void {
  const { body } = node;
  const taken = new Set<string>();
  t.traverseFast(body, (n) => {
    if (t.isPrivateName(n)) taken.add(n.id.name);
  });
  body.body = body.body.flatMap((member) => {
    if (!t.isClassAccessorProperty(member) || member.computed) return [member];
    const { key } = member;
    const base = t.isIdentifier(key) ? key.name : t.isPrivateName(key) ? key.id.name : 'value';
    let storage = `${base}_accessor_storage`;
    for (let n = 2; taken.has(storage); n++) storage = `${base}_accessor_storage_${n}`;
    taken.add(storage);
    const isStatic = Boolean(member.static);
    const field = () =>
      t.memberExpression(
        isStatic && node.id ? t.identifier(node.id.name) : t.thisExpression(),
        t.privateName(t.identifier(storage)),
      );
    const get = t.blockStatement([t.returnStatement(field())]);
    const set = t.blockStatement([
      t.expressionStatement(t.assignmentExpression('=', field(), t.identifier('value'))),
    ]);
    const value = [t.identifier('value')];
    const accessors = t.isPrivateName(key)
      ? [
          t.classPrivateMethod('get', t.cloneNode(key), [], get, isStatic),
          t.classPrivateMethod('set', t.cloneNode(key), value, set, isStatic),
        ]
      : [
          t.classMethod('get', t.cloneNode(key) as t.Identifier, [], get, false, isStatic),
          t.classMethod('set', t.cloneNode(key) as t.Identifier, value, set, false, isStatic),
        ];
    const store = t.privateName(t.identifier(storage));
    return [t.classPrivateProperty(store, member.value ?? null, null, isStatic), ...accessors];
  });
}

function stripClass(node: t.Class): void {
  const { body } = node;
  body.body = body.body.filter((member) => !isTypeOnlyMember(member));
  lowerAccessors(node);
  const ctor = body.body.find((m): m is t.ClassMethod =>
    t.isClassMethod(m, { kind: 'constructor' }),
  );
  if (ctor) lowerParameterProperties(ctor, body);
}

/** Takes the type checker's fields and modifiers off a JavaScript node. */
function clearTypes(node: t.Node): void {
  const fields = node as unknown as Record<string, unknown>;
  for (const key of TYPE_FIELDS) if (fields[key]) fields[key] = null;
  for (const key of MODIFIERS) delete fields[key];
  if (MAY_BE_OPTIONAL.has(node.type)) delete fields.optional;
}

/** An expression that only adds a type to the one it wraps: `x as T`, `x!`, `f<T>` and the like. */
function isTypeWrapper(
  node: t.Node,
): node is
  | t.TSAsExpression
  | t.TSSatisfiesExpression
  | t.TSTypeAssertion
  | t.TSNonNullExpression
  | t.TSInstantiationExpression {
  return (
    t.isTSAsExpression(node) ||
    t.isTSSatisfiesExpression(node) ||
    t.isTSTypeAssertion(node) ||
    t.isTSNonNullExpression(node) ||
    t.isTSInstantiationExpression(node)
  );
}

/** Takes the types off a node that stays JavaScript: annotations, modifiers, `this` parameters. */
function stripNode(node: t.Node): void {
  if (node.type.startsWith('TS')) return;
  if (t.isFunction(node) && isThisParameter(node.params[0])) node.params.shift();
  if (t.isClass(node)) stripClass(node);
  clearTypes(node);
}

/**
 * Turns a parsed TypeScript file into JavaScript in place, or says what in it has no JavaScript
 * form. The tree must then be printed and parsed again as JavaScript: its scopes are stale.
 */
export function stripTypes(file: t.File): Stripped {
  const program = programPath(file);
  const construct = untranslatable(program);
  if (construct) return { ok: false, construct };
  const module = file.program.sourceType === 'module';
  elideExports(program);
  elideImports(program);
  const strings = stringMembers(file);
  const declared: Declared = new WeakMap();
  program.traverse({
    enter(path) {
      const { node } = path;
      const declaration = path.isStatement() ? declarationOf(path.node) : undefined;
      if (declaration && isTypeOnly(declaration)) {
        path.remove();
        return;
      }
      if (t.isTSEnumDeclaration(declaration)) {
        const own = declaration === node ? path : path.get('declaration');
        lowerEnum(path, own as NodePath<t.TSEnumDeclaration>, strings, declared);
        return;
      }
      if (isTypeWrapper(node)) path.replaceWith(node.expression);
      else stripNode(node);
    },
  });
  // A module whose every import and export was a type is still a module, as tsc keeps it.
  const { body } = file.program;
  if (module && !body.some((s) => t.isImportDeclaration(s) || t.isExportDeclaration(s)))
    body.push(t.exportNamedDeclaration(null, []));
  return { ok: true };
}

export type Translated = { ok: true; code: string } | { ok: false; problem: string };

/**
 * A TypeScript snippet as JavaScript the sandbox can run. When it cannot be, `problem` says why,
 * as a load error would: what failed, in a word.
 */
export function toJavaScript(source: string): Translated {
  const parsed = parseSnippet(source, 'typescript');
  if (!parsed.ok) return { ok: false, problem: 'SyntaxError' };
  const stripped = stripTypes(parsed.file);
  if (!stripped.ok) return { ok: false, problem: stripped.construct };
  return { ok: true, code: print(parsed.file) };
}
