/**
 * Whether the names a file declares stay read once some of its type annotations are gone, as tsc
 * counts reads where it refuses names nobody reads. Babel's scopes list reads of values only, so
 * the reads types make are found here by name: type references, `typeof`, heritage clauses and
 * exports. So are reads of what enums and namespaces hold, which Babel's scopes do not know
 * either: `S` in `S.A`. Where this cannot tell, it says a name would be left unread.
 */
import type { NodePath } from '@babel/traverse';
import * as t from '@babel/types';
import { walk } from '../../ast.ts';
import { allBindings } from './bindings.ts';

/** One declaration of a name. */
interface Declaration {
  /** What declares the name: tsc does not count a declaration reading itself. */
  readonly node: t.Node;
  /** Where the name means this declaration. */
  readonly scope: t.Node;
  /** Read as a value, or exported: it stays read whatever becomes of the types. */
  readonly read: boolean;
}

/** The nodes around a read, from the program down to the read itself. */
type Read = readonly t.Node[];

/** The name a type, `typeof` or heritage clause starts from: `a` in `a.b.c`. */
function leftmost(node: t.Node | null | undefined): t.Identifier | undefined {
  if (t.isIdentifier(node)) return node;
  if (t.isTSQualifiedName(node)) return leftmost(node.left);
  if (t.isMemberExpression(node)) return leftmost(node.object);
  return undefined;
}

/** The name a node reads where Babel's scopes do not see it. */
function readAt(node: t.Node, parent: t.Node | undefined): t.Identifier | undefined {
  if (t.isTSTypeReference(node)) return leftmost(node.typeName);
  if (t.isTSTypeQuery(node)) return leftmost(node.exprName);
  if (t.isTSClassImplements(node) || t.isTSInterfaceHeritage(node))
    return leftmost(node.expression);
  // `export { a }`, but not `export { a } from './b'`, which reads another file's.
  if (t.isExportSpecifier(node) && t.isExportNamedDeclaration(parent) && !parent.source)
    return t.isIdentifier(node.local) ? node.local : undefined;
  return undefined;
}

/**
 * `S` in `S.A` or `S[key]`. It reads an enum or a namespace called S, and nothing else Babel's
 * scopes miss: a value of another kind is a binding of Babel's, or a global, as `Event` in
 * `Event.prototype` is, which a local interface Event does not make read.
 */
function memberOf(node: t.Node): t.Identifier | undefined {
  const member = t.isMemberExpression(node) || t.isOptionalMemberExpression(node);
  return member && t.isIdentifier(node.object) ? node.object : undefined;
}

/** Whether a declaration holds values that Babel's scopes do not know of. */
const holdsValues = (node: t.Node) => t.isTSEnumDeclaration(node) || t.isTSModuleDeclaration(node);

/** Adds a read under its name. */
function add(reads: Map<string, Read[]>, name: string, read: Read): void {
  const list = reads.get(name);
  if (list) list.push(read);
  else reads.set(name, [read]);
}

/**
 * A type declaration's name, and where it means that declaration; failing that, the declaration
 * itself, where no read counts.
 */
function typeDeclared(
  node: t.Node,
  ancestors: readonly t.Node[],
): { id: t.Identifier; scope: t.Node } | undefined {
  // A type parameter is seen in what it is declared on.
  if (t.isTSTypeParameter(node)) return { id: node.name, scope: ancestors.at(-2) ?? node };
  if (t.isTSMappedType(node)) return { id: node.key, scope: node };
  const id =
    t.isTSInterfaceDeclaration(node) ||
    t.isTSTypeAliasDeclaration(node) ||
    t.isTSEnumDeclaration(node) ||
    (t.isTSModuleDeclaration(node) && t.isIdentifier(node.id))
      ? (node.id as t.Identifier)
      : undefined;
  if (!id) return undefined;
  const exported = t.isExportDeclaration(ancestors.at(-1));
  return { id, scope: ancestors.at(exported ? -2 : -1) ?? node };
}

export class TypeReads {
  private readonly declared = new Map<string, Declaration[]>();
  private readonly reads = new Map<string, Read[]>();
  /** `S` in `S.A`, by name, which counts for enums and namespaces only. */
  private readonly members = new Map<string, Read[]>();

  constructor(program: NodePath<t.Program>) {
    const seen = new Set<t.Identifier>();
    const declare = (id: t.Identifier, declaration: Declaration) => {
      if (seen.has(id)) return;
      seen.add(id);
      const list = this.declared.get(id.name);
      if (list) list.push(declaration);
      else this.declared.set(id.name, [declaration]);
    };
    for (const binding of allBindings(program)) {
      const node = binding.path.node;
      const read = binding.referencePaths.some((ref) => !ref.findParent((p) => p.node === node));
      declare(binding.identifier, { node, scope: binding.scope.block, read });
    }
    walk(program.node, (node, ancestors) => {
      const id = readAt(node, ancestors.at(-1));
      if (id) add(this.reads, id.name, [...ancestors, node]);
      const object = memberOf(node);
      if (object) add(this.members, object.name, [...ancestors, node]);
      const type = typeDeclared(node, ancestors);
      if (type)
        declare(type.id, {
          node,
          scope: type.scope,
          read: t.isExportDeclaration(ancestors.at(-1)),
        });
    });
  }

  /**
   * Whether taking `annotation` away, with those in `gone`, leaves a name the file declares
   * unread: one the annotation reads that nothing else reads, as a value, by an export or in a
   * type in its scope. A name declared twice counts as left, as which one a read means is not
   * looked into.
   */
  leavesUnread(annotation: t.Node, gone: ReadonlySet<t.Node>): boolean {
    const names = new Set<string>();
    walk(annotation, (node, ancestors) => {
      const id = readAt(node, ancestors.at(-1));
      if (id) names.add(id.name);
    });
    const away = (read: Read) => read.some((node) => node === annotation || gone.has(node));
    for (const name of names) {
      const declared = this.declared.get(name);
      if (!declared) continue;
      const [only] = declared;
      if (declared.length > 1 || !only) return true;
      if (only.read) continue;
      const reads = [
        ...(this.reads.get(name) ?? []),
        ...(holdsValues(only.node) ? (this.members.get(name) ?? []) : []),
      ];
      const kept = reads.some(
        (read) => read.includes(only.scope) && !read.includes(only.node) && !away(read),
      );
      if (!kept) return true;
    }
    return false;
  }
}
