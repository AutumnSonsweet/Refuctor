import type { Binding, NodePath, Scope } from '@babel/traverse';
import * as t from '@babel/types';
import { namesInType, walk } from './ast.ts';
import { isBrowserGlobal } from './browser-globals.ts';
import { EN } from './pools/en.ts';
import { ZH } from './pools/zh.ts';
import { TypeUses } from './typescript.ts';

const RESERVED = new Set(
  (
    'break case catch class const continue debugger default delete do else enum export extends ' +
    'false finally for function if import in instanceof new null return super switch this throw ' +
    'true try typeof var void while with yield let static implements interface package private ' +
    'protected public await async of get set undefined NaN Infinity eval arguments'
  ).split(' '),
);

/** Globals we never shadow, even where the code does not mention them. */
const GLOBALS = new Set(
  (
    'globalThis window self document console Math JSON Object Array String Number Boolean Symbol ' +
    'BigInt Map Set WeakMap WeakSet Promise Date RegExp Error TypeError RangeError SyntaxError ' +
    'Reflect Proxy Intl parseInt parseFloat isNaN isFinite setTimeout clearTimeout setInterval ' +
    'clearInterval queueMicrotask structuredClone fetch require module exports process Buffer ' +
    'navigator location history localStorage sessionStorage alert prompt confirm'
  ).split(' '),
);

/**
 * The names the global bag may take, in either language (`bags` in the pools, see
 * transforms/shared/bag.ts). No local variable may take one, or it would hide the bag from the
 * code inside it.
 */
const KEPT = new Set([...RESERVED, ...GLOBALS, ...EN.names.bags, ...ZH.names.bags]);

/** A JavaScript identifier, which zero-width non-joiner and joiner may continue. */
const IDENTIFIER_PATTERN = String.raw`[\p{ID_Start}$_][\p{ID_Continue}$\u200C\u200D]*`;
const IDENTIFIER = new RegExp(`^${IDENTIFIER_PATTERN}$`, 'u');

/** Every word in a text that could be an identifier, such as the names an HTML page uses. */
export function identifierWords(text: string): string[] {
  return text.match(new RegExp(IDENTIFIER_PATTERN, 'gu')) ?? [];
}

/** Whether the text can be written as a plain identifier, reserved words included. */
export function isIdentifierName(name: string): boolean {
  return IDENTIFIER.test(name);
}

export function isUsableName(name: string): boolean {
  return IDENTIFIER.test(name) && !KEPT.has(name);
}

/** Writes out a destructuring shorthand around `id`: ({ x } = o) is about to become ({ x: y } = o). */
function unshorthand(root: t.Node, id: t.Identifier): void {
  t.traverseFast(root, (node) => {
    if (!t.isObjectProperty(node) || !node.shorthand) return;
    const value = t.isAssignmentPattern(node.value) ? node.value.left : node.value;
    if (value !== id) return;
    node.shorthand = false;
    if (node.key === id) node.key = t.identifier(id.name);
  });
}

/**
 * Renames a binding where it is declared, used and assigned, and in TypeScript where a type names
 * it too, as `typeof total` does: `types` holds those places, read from a part of the tree that
 * contains the binding's scope.
 */
export function renameBinding(binding: Binding, name: string, types?: TypeUses): void {
  const old = binding.identifier.name;
  const typeIds = types?.of(binding) ?? [];
  if (types?.spellsElse(binding, typeIds) && inExport(binding)) babelRename(binding, name);
  else renameValue(binding, name);
  for (const id of typeIds) id.name = name;
  types?.refile(old, name);
}

/**
 * Babel's renamer, which takes anything of the old name in the binding's scope that reads like a
 * use for one, so it renames the names in types that `namesInType` tells apart too: those keep
 * their name.
 */
function babelRename(binding: Binding, name: string): void {
  const old = binding.identifier.name;
  const kept: t.Identifier[] = [];
  walk(binding.scope.block, (node, ancestors) => {
    const up = (depth: number) => ancestors[ancestors.length - depth];
    if (t.isIdentifier(node) && node.name === old && namesInType(node, up)) kept.push(node);
  });
  binding.scope.rename(old, name);
  for (const id of kept) id.name = old;
}

/**
 * Whether the binding is declared in an `export`, or is a parameter of a function that is. Such
 * renames once all went through Babel's renamer, which also renames a type that only spells the
 * name, such as an interface that shares its name with a value and the types that name it. They
 * still do when a type spells the name, so the output stays as it was.
 */
function inExport(binding: Binding): boolean {
  const declaration = binding.path.find(
    (p) => p.isDeclaration() || p.isFunctionExpression() || p.isClassExpression(),
  );
  return Boolean(declaration?.parentPath?.isExportDeclaration());
}

/**
 * `export function f() {}` as `function f() {}` and `export { f }`, the way Babel's renamer
 * splits an export before renaming what it declares, so the export keeps its name. Babel's
 * scopes list the export itself as a reference of what it declares; the new specifiers take its
 * place, as a fresh crawl would have them. Returns false for an export Babel's renamer has to
 * handle: a default export of an expression.
 */
function splitExport(
  path: NodePath<t.ExportNamedDeclaration | t.ExportDefaultDeclaration>,
): boolean {
  const { declaration } = path.node;
  if (!declaration) return false;
  const named = t.isFunctionDeclaration(declaration) || t.isClassDeclaration(declaration);
  if (path.isExportDefaultDeclaration() && !(named && declaration.id)) return false;
  path.splitExportDeclaration();
  const exported = path.getSibling((path.key as number) + 1) as NodePath<t.ExportNamedDeclaration>;
  for (const specifier of exported.get('specifiers')) {
    const local = specifier.get('local') as NodePath<t.Identifier>;
    // The scope the export stands in: the declaration's own may have a parameter of that name.
    const binding = exported.scope.getBinding(local.node.name);
    if (!binding) continue;
    const before = binding.referencePaths.length;
    binding.referencePaths = binding.referencePaths.filter((ref) => ref !== path);
    if (binding.referencePaths.length < before) binding.dereference();
    binding.reference(local);
  }
  return true;
}

/** The `export` that the binding's own declaration stands in, if it stands in one. */
function exportAround(
  binding: Binding,
): NodePath<t.ExportNamedDeclaration | t.ExportDefaultDeclaration> | undefined {
  const declaration = binding.path.find(
    (p) => p.isDeclaration() || p.isFunctionExpression() || p.isClassExpression(),
  );
  const declares =
    declaration?.getOuterBindingIdentifiers()[binding.identifier.name] === binding.identifier;
  const exportPath = declares ? declaration?.parentPath : undefined;
  return exportPath?.isExportNamedDeclaration() || exportPath?.isExportDefaultDeclaration()
    ? exportPath
    : undefined;
}

/**
 * Babel's own renamer walks the whole scope for every rename, which makes renaming a big file
 * slow; the binding already lists every place, so this edits those directly. A declaration
 * inside `export` is split from the export first, and Babel's renamer handles what the binding
 * does not list plainly, and `__proto__`, which is special in object literals.
 */
function renameValue(binding: Binding, name: string): void {
  const old = binding.identifier.name;
  const exported = exportAround(binding);
  const simple = binding.referencePaths.every(
    (ref) => ref === exported || (ref.isIdentifier() && ref.node.name === old),
  );
  if (!simple || old === '__proto__' || (exported && !splitExport(exported))) {
    babelRename(binding, name);
    return;
  }
  for (const ref of binding.referencePaths) {
    const parent = ref.parent;
    // { total } becomes { total: sum }, and export { total } becomes export { sum as total }.
    if (t.isObjectProperty(parent) && parent.shorthand && parent.value === ref.node)
      parent.shorthand = false;
    (ref.node as t.Identifier).name = name;
  }
  for (const violation of binding.constantViolations) {
    const ids =
      violation.isAssignmentExpression() || violation.isForXStatement()
        ? t.getAssignmentIdentifiers(violation.node)
        : violation.getOuterBindingIdentifiers();
    const id = ids[old];
    if (!id) continue;
    unshorthand(violation.node, id);
    id.name = name;
  }
  unshorthand(binding.path.node, binding.identifier);
  binding.identifier.name = name;
  binding.scope.removeOwnBinding(old);
  binding.scope.bindings[name] = binding;
}

/**
 * Hands out new names that cannot capture or shadow anything.
 *
 * A binding declared in scope S may take a name N only if no identifier spelled N appears
 * anywhere inside S's block. Then every reference to the binding still resolves to it, nothing
 * that used to mean an outer N starts meaning the binding, and no inner declaration of N hides
 * it. Names can repeat across sibling functions, the way real code reuses `temp` and `data`.
 */
export class NameBook {
  private readonly seen = new Map<t.Node, Set<string>>();
  private readonly globals: Set<string> | undefined;
  private readonly typed: boolean;
  /** Where types name values in the file, read at the first rename after a change. */
  private types: TypeUses | undefined;

  /**
   * `globals` holds names other files may see or use: a name declared at the top of a script is
   * global, so it must also stay out of that set, and joins it once taken. `typed`: the file is
   * TypeScript, whose types may name a binding too.
   */
  constructor(globals?: Set<string>, typed = false) {
    this.globals = globals;
    this.typed = typed;
  }

  private isGlobal(scope: Scope): boolean {
    return scope.path.isProgram() && scope.path.node.sourceType === 'script';
  }

  /** Every identifier spelled inside a node, cached. */
  private namesIn(path: NodePath): Set<string> {
    const cached = this.seen.get(path.node);
    if (cached) return cached;
    const names = new Set<string>();
    t.traverseFast(path.node, (node) => {
      if (t.isIdentifier(node) || t.isJSXIdentifier(node)) names.add(node.name);
    });
    this.seen.set(path.node, names);
    return names;
  }

  /**
   * At the top of a script a name is global: it must not be one the page's other code uses, nor
   * one the browser has on its global object.
   */
  isFree(scope: Scope, name: string): boolean {
    if (!isUsableName(name) || this.namesIn(scope.path).has(name)) return false;
    return !this.isGlobal(scope) || !(this.globals?.has(name) || isBrowserGlobal(name));
  }

  /** Records that `name` now appears at `path`, in every cached node that contains it. */
  private claimAt(path: NodePath, name: string): void {
    for (let p: NodePath | null = path; p; p = p.parentPath) this.seen.get(p.node)?.add(name);
  }

  /** Renames a binding if the name is free in its scope. Returns whether it did. */
  rename(binding: Binding, name: string): boolean {
    if (binding.identifier.name === name || !this.isFree(binding.scope, name)) return false;
    if (this.typed) this.types ??= new TypeUses(binding.scope.getProgramParent().path);
    renameBinding(binding, name, this.types);
    if (this.isGlobal(binding.scope)) this.globals?.add(name);
    for (const p of [binding.path, ...binding.referencePaths, ...binding.constantViolations]) {
      this.claimAt(p, name);
    }
    return true;
  }

  /**
   * Reserves a name for a new declaration placed in `scope`. Returns false if it is taken.
   * After inserting code that uses the name below `scope`, call invalidate().
   */
  take(scope: Scope, name: string): boolean {
    if (!this.isFree(scope, name)) return false;
    this.claimAt(scope.path, name);
    if (this.isGlobal(scope)) this.globals?.add(name);
    return true;
  }

  /** Records names that inserted code spells inside `scope`, without forgetting the cache. */
  mention(scope: Scope, names: Iterable<string>): void {
    for (const name of names) this.claimAt(scope.path, name);
  }

  /** Forgets every cached name set. Call after inserting or moving code. */
  invalidate(): void {
    this.seen.clear();
    this.types = undefined;
  }

  /** Tries candidates in order and takes the first free one, adding a counter as a last resort. */
  takeFirst(scope: Scope, candidates: readonly string[]): string {
    for (const name of candidates) if (this.take(scope, name)) return name;
    const base = candidates[0] ?? 'tmp';
    for (let i = 2; ; i++) if (this.take(scope, `${base}${i}`)) return `${base}${i}`;
  }
}
