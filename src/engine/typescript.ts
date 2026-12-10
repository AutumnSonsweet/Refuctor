/**
 * What the engine needs to know about TypeScript's own constructs: where code is only seen by the
 * type checker, and which names the file declares as types. Babel's scopes know values only: an
 * interface is no binding, and a type annotation naming a class is no reference to it.
 */
import type { Binding, NodePath } from '@babel/traverse';
import * as t from '@babel/types';
import { ancestorsOf, namesInType } from './ast.ts';

/** Nodes whose whole subtree the type checker reads and JavaScript never runs. */
const TYPE_ONLY = new Set([
  'TSTypeAnnotation',
  'TSTypeParameterDeclaration',
  'TSTypeParameterInstantiation',
  'TSClassImplements',
  'TSInterfaceHeritage',
  'TSInterfaceDeclaration',
  'TSTypeAliasDeclaration',
  'TSDeclareFunction',
  'TSDeclareMethod',
  'TSIndexSignature',
]);

/** Something declared with `declare`: it says what exists elsewhere and emits nothing. */
export function isDeclared(node: t.Node): boolean {
  return 'declare' in node && node.declare === true;
}

/** Whether a node only exists for the type checker. */
function typeOnly(node: t.Node): boolean {
  return TYPE_ONLY.has(node.type) || t.isTSType(node) || isDeclared(node);
}

/**
 * Whether the path is where only the type checker looks: in a type, an interface, an overload
 * signature or a `declare`d statement. A reference there, as in `typeof total`, is no use at run
 * time.
 */
function inTypeContext(path: NodePath): boolean {
  return Boolean(path.find((p) => typeOnly(p.node)));
}

/** Whether the code reads the binding as a value somewhere, not only in types. */
export function readAsValue(binding: Binding): boolean {
  return binding.referencePaths.some((ref) => !inTypeContext(ref));
}

/** Whether the path sits inside a namespace, whose names belong to the namespace object. */
function inNamespace(path: NodePath): boolean {
  return Boolean(path.findParent((p) => p.isTSModuleBlock()));
}

/**
 * Every name declared as a type in the file or node, wherever it is: interfaces, type aliases,
 * enums, namespaces, classes, type parameters, `infer` and mapped-type keys, with how often. A
 * value and a type may share a name, so a rename that touches one of these names may change
 * which one a type means.
 */
export function typeNames(root: t.Node): Map<string, number> {
  const counts = new Map<string, number>();
  const add = (name: string) => counts.set(name, (counts.get(name) ?? 0) + 1);
  t.traverseFast(root, (node) => {
    if (
      (t.isTSInterfaceDeclaration(node) ||
        t.isTSTypeAliasDeclaration(node) ||
        t.isTSEnumDeclaration(node) ||
        t.isClassDeclaration(node) ||
        t.isClassExpression(node)) &&
      node.id
    ) {
      add(node.id.name);
    } else if (t.isTSModuleDeclaration(node) && t.isIdentifier(node.id)) add(node.id.name);
    else if (t.isTSTypeParameter(node)) add(node.name.name);
    else if (t.isTSMappedType(node)) add(node.key.name);
  });
  return counts;
}

/**
 * Names a rename leaves alone. Enum members and parameter properties mean something Babel's
 * scopes cannot see: an enum's own initializers use its members as bare names, and a
 * constructor body uses parameter properties as plain variables, so a binding elsewhere that
 * shares one may not be renamed, or those uses would follow it. And every name in a decorator,
 * values and types alike, as decorators stay exactly as written.
 */
function hiddenNames(file: t.File): Set<string> {
  const names = new Set<string>();
  t.traverseFast(file.program, (node) => {
    if (t.isTSEnumMember(node) && t.isIdentifier(node.id)) names.add(node.id.name);
    else if (t.isTSParameterProperty(node)) {
      const id = t.isAssignmentPattern(node.parameter) ? node.parameter.left : node.parameter;
      if (t.isIdentifier(id)) names.add(id.name);
    } else if (t.isDecorator(node)) {
      t.traverseFast(node, (inner) => {
        if (t.isIdentifier(inner)) names.add(inner.name);
      });
      return t.traverseFast.skip;
    }
    return undefined;
  });
  return names;
}

/**
 * Whether a decorator stands anywhere in the node. A function that holds one is neither copied,
 * merged nor split, as its copies would hold decorators the code never had.
 */
export function containsDecorator(node: t.Node): boolean {
  let found = false;
  t.traverseFast(node, (inner) => {
    if (!t.isDecorator(inner)) return undefined;
    found = true;
    return t.traverseFast.stop;
  });
  return found;
}

/** Whether the path lies in a decorator, which the engine leaves exactly as written. */
export function inDecorator(path: NodePath): boolean {
  return Boolean(path.findParent((p) => p.isDecorator()));
}

/**
 * Babel traversal options for a transform looking for places to change: decorators are left
 * out, as the engine leaves them exactly as written, names and literals in them included.
 */
export const OUTSIDE_DECORATORS = { denylist: ['Decorator'] };

/**
 * Whether a namespace holds code that runs, and so becomes an object at run time. One with only
 * types, `declare`d things and other such namespaces inside leaves nothing behind.
 */
export function isInstantiated(node: t.TSModuleDeclaration): boolean {
  if (isDeclared(node)) return false;
  return node.body.body.some((statement) => {
    const inner = t.isExportNamedDeclaration(statement) ? statement.declaration : statement;
    if (!inner) return true;
    if (t.isTSModuleDeclaration(inner)) return isInstantiated(inner);
    return !(
      t.isTSInterfaceDeclaration(inner) ||
      t.isTSTypeAliasDeclaration(inner) ||
      t.isTSDeclareFunction(inner) ||
      isDeclared(inner)
    );
  });
}

/** Whether the file has a namespace that holds code that runs. */
export function hasInstantiatedNamespace(file: t.File): boolean {
  let found = false;
  t.traverseFast(file.program, (node) => {
    if (t.isTSModuleDeclaration(node) && isInstantiated(node)) found = true;
  });
  return found;
}

/** The name a type or `typeof` starts from: `a` in `a.b.c`. */
function leftmost(path: NodePath): NodePath<t.Identifier> | undefined {
  if (path.isIdentifier()) return path;
  if (path.isTSQualifiedName()) return leftmost(path.get('left'));
  if (path.isMemberExpression()) return leftmost(path.get('object'));
  return undefined;
}

/**
 * How a type names a value binding: `typeof total` names any value, a type reference or a
 * heritage clause names a class, and a type predicate names a parameter of its own function.
 */
type TypeUse = { kind: 'query' | 'class' | 'predicate'; id: NodePath<t.Identifier> };

function typeUseAt(path: NodePath): TypeUse | undefined {
  if (path.isTSTypeQuery()) {
    const id = leftmost(path.get('exprName') as NodePath);
    return id && { kind: 'query', id };
  }
  if (path.isTSTypePredicate()) {
    const id = path.get('parameterName');
    return id.isIdentifier() ? { kind: 'predicate', id } : undefined;
  }
  const name = path.isTSTypeReference()
    ? path.get('typeName')
    : path.isTSClassImplements() || path.isTSInterfaceHeritage()
      ? path.get('expression')
      : undefined;
  const id = name && leftmost(name as NodePath);
  return id && { kind: 'class', id };
}

/**
 * Where only the type checker reads value bindings, which Babel's scopes do not list: `typeof
 * total`, a class named as a type, and the parameter a type predicate is about. A rename has to
 * follow a binding there too. Read once from a part of the tree, by name, and kept up to date by
 * the renames made through it, so a name no type mentions costs nothing to rename. Code inserted
 * after it was read is not in it.
 */
export class TypeUses {
  private readonly byName = new Map<string, TypeUse[]>();

  constructor(root: NodePath) {
    const add = (path: NodePath) => {
      const use = typeUseAt(path);
      if (!use) return;
      const { name } = use.id.node;
      const list = this.byName.get(name);
      if (list) list.push(use);
      else this.byName.set(name, [use]);
    };
    root.traverse({
      TSTypeQuery: add,
      TSTypePredicate: add,
      TSTypeReference: add,
      TSClassImplements: add,
      TSInterfaceHeritage: add,
    });
  }

  /** The type positions that name the binding. */
  of(binding: Binding): t.Identifier[] {
    const old = binding.identifier.name;
    const uses = this.byName.get(old);
    if (!uses) return [];
    const isClass = binding.path.isClass();
    const owner = binding.kind === 'param' ? binding.path.find((p) => p.isFunction()) : undefined;
    const within = binding.scope.block;
    return uses
      .filter(({ kind, id }) => {
        if (id.node.name !== old || !id.findParent((p) => p.node === within)) return false;
        // A predicate is about a parameter of the function it is the return type of.
        if (kind === 'predicate')
          return Boolean(owner) && id.parentPath.findParent((p) => p.isFunction()) === owner;
        // A class is the only type of its name in the file, as mayRenameTyped makes sure.
        if (isClass) return true;
        // A signature has no scope: `typeof` of one of its parameters looks past it.
        return (
          kind === 'query' &&
          id.scope.getBinding(old) === binding &&
          !namesInType(id.node, ancestorsOf(id))
        );
      })
      .map(({ id }) => id.node);
  }

  /**
   * Whether a type in the binding's scope spells its name without naming the binding, as a type
   * that names an interface sharing its name with a value does.
   */
  spellsElse(binding: Binding, named: readonly t.Identifier[]): boolean {
    const old = binding.identifier.name;
    const within = binding.scope.block;
    return (this.byName.get(old) ?? []).some(
      ({ id }) =>
        id.node.name === old &&
        !named.includes(id.node) &&
        Boolean(id.findParent((p) => p.node === within)),
    );
  }

  /** Files the uses of one name that a rename made spell another under the new name. */
  refile(old: string, name: string): void {
    const uses = this.byName.get(old) ?? [];
    const moved = uses.filter(({ id }) => id.node.name === name);
    if (moved.length === 0) return;
    this.byName.set(
      old,
      uses.filter((use) => !moved.includes(use)),
    );
    const list = this.byName.get(name);
    if (list) for (const use of moved) list.push(use);
    else this.byName.set(name, moved);
  }
}

/** What the file declares that decides which of its bindings a rename may touch. */
export interface TypeFacts {
  types: ReadonlyMap<string, number>;
  hidden: ReadonlySet<string>;
}

export function typeFacts(file: t.File): TypeFacts {
  return { types: typeNames(file), hidden: hiddenNames(file) };
}

function hasDecorators(node: t.Node): boolean {
  return 'decorators' in node && Boolean(node.decorators?.length);
}

/**
 * Whether a decorator stands on the class, on one of its members or on one of their parameters.
 * With `emitDecoratorMetadata`, tsc hands such a class's member and constructor parameter types
 * to its decorators at run time, so they stay as written.
 */
export function isDecoratedClass(node: t.Class): boolean {
  return (
    hasDecorators(node) ||
    node.body.body.some(
      (member) =>
        hasDecorators(member) || ('params' in member && member.params.some(hasDecorators)),
    )
  );
}

/**
 * Whether a decorator may read the binding: a decorated class or parameter, or a parameter of a
 * decorated class's constructor. With `emitDecoratorMetadata`, tsc hands such a constructor's
 * parameter types to the decorator at run time, and frameworks such as Angular and NestJS find
 * what to inject by them, so they keep their names as well as their types.
 */
function decoratorMayRead(path: NodePath): boolean {
  if (path.isClass()) return isDecoratedClass(path.node);
  if (hasDecorators(path.node)) return true;
  const fn = path.parentPath;
  if (!fn?.isClassMethod({ kind: 'constructor' }) || path.listKey !== 'params') return false;
  const cls = fn.parentPath.parentPath;
  return Boolean(cls?.isClass() && isDecoratedClass(cls.node));
}

/**
 * Whether TypeScript lets a binding be renamed. Not `this: T`, which is no variable; not what
 * `declare` says exists elsewhere, nor a name inside a namespace, which is also a property; not
 * a name an enum member or a parameter property also has, as Babel takes their uses for the
 * binding's, nor one a decorator spells; not a value that shares its name with a type, as
 * `const Point = {...}` does with `interface Point` beside it, since a type named so might mean
 * either, and Babel takes the interface for the value's; not an exported function with
 * overloads; and nothing a decorator may read. A class or an enum is a type of its own name,
 * which it may share with no other.
 */
export function mayRenameTyped(binding: Binding, facts: TypeFacts): boolean {
  const { name } = binding.identifier;
  if (name === 'this' || binding.kind === 'unknown' || facts.hidden.has(name)) return false;
  if (binding.path.find((p) => isDeclared(p.node)) || inNamespace(binding.path)) return false;
  if (decoratorMayRead(binding.path) || isExportedOverload(binding)) return false;
  const own = binding.path.isClass() || binding.path.isTSEnumDeclaration() ? 1 : 0;
  return (facts.types.get(name) ?? 0) <= own;
}

/**
 * Whether TypeScript may infer a type predicate from the function, as it does for
 * `(x) => x !== undefined`: it says no return type and returns in one place. Splitting that
 * return in two loses the predicate, and the types callers get from it.
 */
export function mayInferPredicate(fn: t.Function): boolean {
  if (fn.returnType || fn.params.length === 0) return false;
  if (!t.isBlockStatement(fn.body)) return true;
  let returns = 0;
  t.traverseFast(fn.body, (node) => {
    if (t.isFunction(node)) return t.traverseFast.skip;
    if (t.isReturnStatement(node)) returns++;
    return undefined;
  });
  return returns === 1;
}

/** Whether a function has overload signatures, which callers see instead of its own. */
export function isOverloaded(binding: Binding): boolean {
  return binding.referencePaths.some((ref) => ref.parentPath?.isTSDeclareFunction());
}

/**
 * An exported function with overloads: each signature is an export of its own, and all of them
 * have to stay exported with the function, so a rename cannot split the function from its export.
 */
function isExportedOverload(binding: Binding): boolean {
  return Boolean(binding.path.parentPath?.isExportDeclaration()) && isOverloaded(binding);
}

/** `this: Window` as a function's first parameter: a type for `this`, not a parameter at all. */
export function isThisParameter(node: t.Node | null | undefined): boolean {
  return t.isIdentifier(node, { name: 'this' });
}
