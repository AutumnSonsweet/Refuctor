/**
 * The names an entry exports that other modules of the project declare, as the entry forwards
 * them: `export * from './a'`, `export { f, g as h } from './b'`, or `export { f }` of what it
 * imports. Names resolve as ES modules resolve them (ResolveExport and GetExportedNames): an
 * entry's own export wins over a forwarded one, a named forward over `export *`, `export *` does
 * not pass `default` on, and a name two `export *` give for different bindings is not exported at
 * all. Only relative specifiers that name a file of the project are followed, not packages or
 * files outside it, and a cycle stops where it comes round. Exports only types use are left out.
 */
import * as t from '@babel/types';
import { parse } from '../engine/ast.ts';
import { syntaxOf } from '../engine/project/paths.ts';
import { resolveFrom } from '../engine/project/specifiers.ts';
import type { ProjectFile } from '../engine/types.ts';

/**
 * Where an exported name is declared: the module, when it is followed, the name it exports it
 * under there, `*` for a namespace, and the binding behind that name, which two names may share.
 */
interface Found {
  path: string | undefined;
  name: string;
  binding: string;
}

/** Where a forwarded name is declared in the project. */
export interface Origin {
  path: string;
  name: string;
}

/** A name exported from another module: its path, when it is followed, and its name there. */
interface Indirect {
  from: string | undefined;
  /** `*` for `export * as ns`, or an import of the namespace. */
  name: string;
}

/** What a module exports, by kind. */
interface Exports {
  /** Names of what it declares itself, with the binding each names. */
  own: Map<string, string>;
  indirect: Map<string, Indirect>;
  /** The modules `export *` reads, those that are followed. */
  stars: string[];
}

const nameOf = (node: t.Identifier | t.StringLiteral) =>
  t.isIdentifier(node) ? node.name : node.value;

/** Whether a declaration exists at run time, as interfaces and type aliases do not. */
function runs(declaration: t.Node): boolean {
  if ('declare' in declaration && declaration.declare) return false;
  return !t.isTSInterfaceDeclaration(declaration) && !t.isTSTypeAliasDeclaration(declaration);
}

/** The names a module imports at run time, with where they come from. */
function importsOf(program: t.Program, follow: (specifier: string) => string | undefined) {
  const imported = new Map<string, Indirect>();
  for (const statement of program.body) {
    if (!t.isImportDeclaration(statement) || statement.importKind === 'type') continue;
    const from = follow(statement.source.value);
    for (const spec of statement.specifiers) {
      if (t.isImportSpecifier(spec) && spec.importKind === 'type') continue;
      const name = t.isImportSpecifier(spec)
        ? nameOf(spec.imported)
        : t.isImportDefaultSpecifier(spec)
          ? 'default'
          : '*';
      imported.set(spec.local.name, { from, name });
    }
  }
  return imported;
}

function exportsOf(program: t.Program, follow: (specifier: string) => string | undefined): Exports {
  const exports: Exports = { own: new Map(), indirect: new Map(), stars: [] };
  const imported = importsOf(program, follow);
  for (const statement of program.body) {
    if (t.isExportDefaultDeclaration(statement)) {
      const { declaration } = statement;
      const id = 'id' in declaration && t.isIdentifier(declaration.id) ? declaration.id : undefined;
      exports.own.set('default', id?.name ?? '*default*');
    } else if (t.isExportAllDeclaration(statement)) {
      const from = follow(statement.source.value);
      if (statement.exportKind !== 'type' && from) exports.stars.push(from);
    } else if (t.isExportNamedDeclaration(statement) && statement.exportKind !== 'type')
      namedExports(exports, statement, follow, imported);
  }
  return exports;
}

/**
 * What `export const f`, `export { f, g as h }`, `export { f } from './b'` and
 * `export * as ns from './c'` export.
 */
function namedExports(
  exports: Exports,
  statement: t.ExportNamedDeclaration,
  follow: (specifier: string) => string | undefined,
  imported: ReadonlyMap<string, Indirect>,
): void {
  const { declaration, source } = statement;
  const from = source ? follow(source.value) : undefined;
  if (declaration && runs(declaration))
    for (const name of Object.keys(t.getBindingIdentifiers(declaration)))
      exports.own.set(name, name);
  for (const spec of statement.specifiers) {
    if (t.isExportSpecifier(spec) && spec.exportKind === 'type') continue;
    const exported = nameOf(spec.exported);
    if (t.isExportNamespaceSpecifier(spec)) exports.indirect.set(exported, { from, name: '*' });
    else if (t.isExportDefaultSpecifier(spec))
      exports.indirect.set(exported, { from, name: 'default' });
    else if (source) exports.indirect.set(exported, { from, name: nameOf(spec.local) });
    else {
      // `export { f }` of an import forwards it, as `export { f } from` would.
      const local = nameOf(spec.local);
      const forwarded = imported.get(local);
      if (forwarded) exports.indirect.set(exported, forwarded);
      else exports.own.set(exported, local);
    }
  }
}

/** What `export *` makes of a name no module gives once: no export at all. */
const AMBIGUOUS = 'ambiguous';

/** The modules of a project, and how names resolve through what they forward. */
export class Forwards {
  private readonly code: ReadonlyMap<string, string>;
  private readonly paths: ReadonlySet<string>;
  private readonly parsed = new Map<string, Exports | undefined>();

  constructor(files: readonly ProjectFile[]) {
    this.code = new Map(files.map((f) => [f.path, f.code]));
    this.paths = new Set(this.code.keys());
  }

  /** A module's exports, or undefined when it does not parse. */
  private exports(path: string): Exports | undefined {
    if (this.parsed.has(path)) return this.parsed.get(path);
    const code = this.code.get(path);
    const syntax = syntaxOf(path);
    const parsed = code !== undefined && syntax ? parse(code, syntax) : undefined;
    const follow = (specifier: string) => resolveFrom(this.paths, path, specifier);
    const exports = parsed?.ok ? exportsOf(parsed.file.program, follow) : undefined;
    this.parsed.set(path, exports);
    return exports;
  }

  /** Every name a module exports, `export *` included, as GetExportedNames lists them. */
  names(path: string, seen = new Set<string>()): string[] {
    const exports = seen.has(path) ? undefined : this.exports(path);
    if (!exports) return [];
    seen.add(path);
    const names = [...exports.own.keys(), ...exports.indirect.keys()];
    for (const star of exports.stars)
      for (const name of this.names(star, seen))
        if (name !== 'default' && !names.includes(name)) names.push(name);
    return names;
  }

  /**
   * Where a name a module exports is declared, as ResolveExport finds it; undefined when it is
   * not exported, or comes round in a cycle, and `ambiguous` when two `export *` give it.
   */
  resolve(
    path: string,
    name: string,
    seen = new Set<string>(),
  ): Found | typeof AMBIGUOUS | undefined {
    const key = `${path}\0${name}`;
    const exports = seen.has(key) ? undefined : this.exports(path);
    if (!exports) return undefined;
    seen.add(key);
    const binding = exports.own.get(name);
    if (binding) return { path, name, binding };
    const indirect = exports.indirect.get(name);
    if (indirect) {
      const { from } = indirect;
      if (!from || indirect.name === '*') return { path: from, name: indirect.name, binding: '*' };
      return this.resolve(from, indirect.name, seen);
    }
    if (name === 'default') return undefined;
    let found: Found | undefined;
    for (const star of exports.stars) {
      const resolved = this.resolve(star, name, seen);
      if (resolved === AMBIGUOUS) return AMBIGUOUS;
      if (!resolved) continue;
      if (!found) found = resolved;
      else if (found.path !== resolved.path || found.binding !== resolved.binding) return AMBIGUOUS;
    }
    return found;
  }

  /**
   * The names an entry exports that it does not declare itself, each with where it is declared
   * in the project: named forwards first, then what `export *` gives, in the entry's order.
   */
  forwarded(entry: string): { name: string; origin: Origin }[] {
    const own = this.exports(entry)?.own ?? new Map();
    return this.names(entry).flatMap((name) => {
      if (own.has(name)) return [];
      const found = this.resolve(entry, name);
      if (!found || found === AMBIGUOUS || !found.path || found.name === '*') return [];
      return [{ name, origin: { path: found.path, name: found.name } }];
    });
  }
}
