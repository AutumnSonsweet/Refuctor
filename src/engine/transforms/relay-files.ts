/**
 * Re-export relays: an import no longer goes straight to its module but through a new file, or
 * two at summit, that only passes the same names on. Re-exports are live bindings and the relays
 * run nothing of their own, so every value and the order modules run in stay the same.
 */
import type { Scope } from '@babel/traverse';
import * as t from '@babel/types';
import { parse, programPath } from '../ast.ts';
import { isIdentifierName } from '../names.ts';
import { extensionOf, type Layout, layoutOf, numbered } from '../project/layout.ts';
import { dirname, joinParts } from '../project/paths.ts';
import {
  hasQuery,
  isRelative,
  resolveFrom,
  retarget,
  specifierFor,
} from '../project/specifiers.ts';
import type { Rng } from '../random.ts';
import { readAsValue } from '../typescript.ts';
import type { ProjectContext, ProjectTransform } from './types.ts';

/** Numbered names tried after the drawn one is taken. */
const VARIANTS = 5;

/**
 * The names an import takes, when a relay can pass them all on: a plain import of a module, with
 * named or default bindings. Namespace imports would see the relay's namespace object instead,
 * and a query such as ?raw or ?url would hand over the relay's own source or address. Types do
 * not go through relays: `import type` stays as it is, and so does an import in TypeScript of a
 * name the file only uses as a type, which may be a type, which `export { A } from` cannot pass
 * on once tsc or a bundler reads one file at a time.
 */
function relayedNames(node: t.Statement, values?: Scope): string[] | undefined {
  if (!relayable(node)) return undefined;
  const names = new Set<string>();
  for (const specifier of node.specifiers) {
    const name = relayedName(specifier, values);
    if (name === undefined) return undefined;
    names.add(name);
  }
  return [...names];
}

/** Whether an import may go through relays at all, by how it is written. */
function relayable(node: t.Statement): node is t.ImportDeclaration {
  if (!t.isImportDeclaration(node) || node.specifiers.length === 0) return false;
  if (node.importKind === 'type' || node.importKind === 'typeof' || node.phase) return false;
  const specifier = node.source.value;
  return !node.attributes?.length && isRelative(specifier) && !hasQuery(specifier);
}

/** The name a relay passes on for one specifier; undefined when the import cannot go through. */
function relayedName(
  specifier: t.ImportDeclaration['specifiers'][number],
  values?: Scope,
): string | undefined {
  if (t.isImportNamespaceSpecifier(specifier)) return undefined;
  if (values) {
    const binding = values.getBinding(specifier.local.name);
    if (!binding || !readAsValue(binding)) return undefined;
  }
  if (t.isImportDefaultSpecifier(specifier)) return 'default';
  if (specifier.importKind === 'type' || specifier.importKind === 'typeof') return undefined;
  return t.isIdentifier(specifier.imported) ? specifier.imported.name : specifier.imported.value;
}

/** `export { a, default } from './next.js';` */
function relayFile(path: string, next: string, names: readonly string[], like: string): t.File {
  const list = names.map((n) => (isIdentifierName(n) ? n : JSON.stringify(n))).join(', ');
  const specifier = JSON.stringify(specifierFor(dirname(path), next, like));
  const parsed = parse(`export { ${list} } from ${specifier};\n`, 'js');
  if (!parsed.ok) throw new Error(`relay for ${path} does not parse`);
  return parsed.file;
}

/** A free path for a relay near the module it leads to, in the same package. */
function relayPath(target: string, ctx: ProjectContext, layout: Layout, rng: Rng) {
  const { relays, folders } = ctx.pools.files;
  const nested = rng.chance(ctx.tuning.relayFiles.nested);
  const folder = rng.pick(folders);
  const path = joinParts(
    dirname(target),
    nested ? folder : '',
    rng.pick(relays) + extensionOf(target),
  );
  return layout.firstFree(numbered(path, VARIANTS), target);
}

/** The module of the project an import loads, if it is an ES module. */
function moduleAt(ctx: ProjectContext, from: string, like: string): string | undefined {
  const target = resolveFrom(ctx.paths, from, like);
  const module = ctx.units.find((u) => u.path === target);
  return target && module?.mode === 'module' ? target : undefined;
}

/** One import to send through relays: the module it loads, the names, and how it spells the path. */
interface Relayed {
  target: string;
  names: readonly string[];
  like: string;
  /** The input file the relays are added for. */
  anchor: string;
}

/**
 * Adds the relays an import goes through, each passing the names on to the one before, and
 * returns the path the import loads now: the target itself when no relay found a place.
 */
function addRelays(ctx: ProjectContext, layout: Layout, rng: Rng, relayed: Relayed): string {
  const { target, names, like, anchor } = relayed;
  let next = target;
  const most = ctx.tuning.relayFiles.depth;
  const depth = most > 1 ? 1 + rng.int(most) : 1;
  for (let i = 0; i < depth; i++) {
    const path = relayPath(target, ctx, layout, rng);
    // Drawn every time, found or not, so the draws for the next import stay where they were.
    if (!path) continue;
    ctx.add(path, relayFile(path, next, names, like), anchor);
    next = path;
  }
  return next;
}

/** Sends some of an input file's imports through relays; returns how many. */
function relayImports(ctx: ProjectContext, layout: Layout, anchor: string, rng: Rng): number {
  const unit = ctx.units.find((u) => u.input === anchor);
  if (!unit) return 0;
  let changes = 0;
  const values = unit.syntax === 'js' ? undefined : programPath(unit.file).scope;
  for (const node of unit.file.program.body) {
    const names = relayedNames(node, values);
    if (!names || !t.isImportDeclaration(node)) continue;
    const like = node.source.value;
    const target = moduleAt(ctx, unit.path, like);
    if (!target || !rng.chance(ctx.tuning.relayFiles.relay)) continue;
    const next = addRelays(ctx, layout, rng, { target, names, like, anchor });
    if (next === target) continue;
    retarget(node.source, specifierFor(dirname(unit.path), next, like));
    ctx.changed(unit);
    changes++;
  }
  return changes;
}

export const relayFiles: ProjectTransform = {
  id: 'relay-files',
  plan(ctx) {
    const share = ctx.tuning.relayFiles.relay;
    const layout = layoutOf(ctx);
    const anchors = ctx.units.flatMap((u) =>
      u.input !== undefined && u.mode === 'module' ? [u.input] : [],
    );
    return {
      anchors: share ? anchors : [],
      apply: (anchor, rng) => relayImports(ctx, layout, anchor, rng),
    };
  },
};
