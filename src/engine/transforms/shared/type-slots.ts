/**
 * Where the transforms only TypeScript has may rewrite a type: anywhere a type means what it
 * says and nothing reads how it is spelled.
 */
import * as t from '@babel/types';
import { walk } from '../../ast.ts';
import { isDeclared, isDecoratedClass, typeNames } from '../../typescript.ts';

/** A type node, and the node that holds it, as replaceIn takes them. */
export interface TypeSlot<T extends t.Node = t.TSType> {
  readonly node: T;
  readonly parent: t.Node;
}

/** The keyword types these transforms write other ways: each means the same anywhere. */
export type KeywordType = t.TSNumberKeyword | t.TSStringKeyword | t.TSBooleanKeyword;

export const isKeywordType = (node: t.Node): node is KeywordType =>
  t.isTSNumberKeyword(node) || t.isTSStringKeyword(node) || t.isTSBooleanKeyword(node);

/**
 * Whether `inner`, a child of `node`, lies where a type must stay as written:
 * - in a decorated class, whose members' and constructor parameters' types tsc hands its
 *   decorators at run time under `emitDecoratorMetadata`, spelled as they are;
 * - in a type predicate or assertion signature, which tsc reads only as written;
 * - in a namespace, whose own names may hide the global ones a rewrite spells, and in anything
 *   `declare`d, which describes code elsewhere;
 * - in an index signature's key, a mapped type's keys, a template literal type or an `infer`,
 *   where tsc takes only a few spellings.
 */
function fences(node: t.Node, inner: t.Node, decorated: (node: t.Class) => boolean): boolean {
  if (t.isClass(node)) return decorated(node);
  if (t.isTSModuleDeclaration(node) || isDeclared(node)) return true;
  if (t.isTSTypePredicate(node) || t.isTSTemplateLiteralType(node) || t.isTSInferType(node))
    return true;
  if (t.isTSIndexSignature(node)) return node.parameters.includes(inner as t.Identifier);
  if (t.isTSMappedType(node)) return inner !== node.typeAnnotation;
  return false;
}

/** The nodes `wanted` picks that a type transform may rewrite, parents first, in source order. */
export function typeSlots<T extends t.Node>(
  file: t.File,
  wanted: (node: t.Node) => node is T,
): TypeSlot<T>[] {
  const slots: TypeSlot<T>[] = [];
  const classes = new Map<t.Class, boolean>();
  const decorated = (node: t.Class) => {
    let found = classes.get(node);
    if (found === undefined) {
      found = isDecoratedClass(node);
      classes.set(node, found);
    }
    return found;
  };
  walk(file.program, (node, ancestors) => {
    if (!wanted(node)) return;
    const fenced = ancestors.some((ancestor, i) =>
      fences(ancestor, ancestors[i + 1] ?? node, decorated),
    );
    if (!fenced) slots.push({ node, parent: ancestors.at(-1) as t.Node });
  });
  return slots;
}

/**
 * The names the file gives types of its own, or imports: a global type such as `Array` or
 * `NonNullable` means something else under one of them.
 */
export function ownTypeNames(file: t.File): Set<string> {
  const names = new Set(typeNames(file).keys());
  for (const statement of file.program.body) {
    if (t.isImportDeclaration(statement))
      for (const specifier of statement.specifiers) names.add(specifier.local.name);
    else if (t.isTSImportEqualsDeclaration(statement)) names.add(statement.id.name);
  }
  return names;
}

/** `Name<...args>`, a reference to a generic type. */
export function generic(name: string, ...args: t.TSType[]): t.TSTypeReference {
  return t.tsTypeReference(t.identifier(name), t.tsTypeParameterInstantiation(args));
}
