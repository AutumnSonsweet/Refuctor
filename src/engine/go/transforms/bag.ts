/**
 * The bag: one variable at the file's top level, a struct whose fields hold what should have been
 * variables of their own (`bag.total`), and counts nobody reads. The global bag puts it in place
 * of the first variable it takes; code that only writes, after the imports, if there is none yet.
 * Each file of a package gets a bag of its own, under a name no file of the package spells.
 *
 * It is laid out as gofmt lays it out, `var g struct { ... }`, or with the values its fields
 * start with, `var g = struct { ... }{ ... }`: names, types and comments in columns, as
 * text/tabwriter lines them up (`tabulate`).
 */
import { lineStart } from '../lines.ts';
import { fieldOf, fieldsOf, type GoNode, textOf } from '../tree.ts';
import { tabulate } from './top-level.ts';
import type { GoContext } from './types.ts';

/** A field of the bag, with the comments that go with it. */
export interface Field {
  name: string;
  type: string;
  /** What it starts with, when not its type's zero value. */
  value?: string;
  /** Lines of comment above it, `//` and all. */
  docs?: readonly string[];
  /** A comment at the end of its line, `//` and all. */
  comment?: string;
}

/** The lines of fields in a struct type, a tab in, each with its line break. */
function fieldLines(fields: readonly Field[]): string {
  const rows: string[][] = [];
  for (const field of fields) {
    for (const doc of field.docs ?? []) rows.push([doc]);
    const { name, type, comment } = field;
    rows.push(comment ? [name, type, comment] : [name, type]);
  }
  return tabulate(rows)
    .map((line) => `\t${line}\n`)
    .join('');
}

/**
 * The declaration of a bag with these fields, its last line's break left out. gofmt lines up the
 * values of a literal's keys only when there are two or more.
 */
export function bagText(name: string, fields: readonly Field[]): string {
  const struct = `struct {\n${fieldLines(fields)}}`;
  const valued = fields.filter((field) => field.value !== undefined);
  if (valued.length === 0) return `var ${name} ${struct}`;
  const rows = valued.map(({ name: key, value }) =>
    valued.length > 1 ? [`${key}:`, `${value},`] : [`${key}: ${value},`],
  );
  const body = tabulate(rows)
    .map((line) => `\t${line}\n`)
    .join('');
  return `var ${name} = ${struct}{\n${body}}`;
}

/** The spec that declares the bag, if the file has it. */
function bagSpec(ctx: GoContext): GoNode | undefined {
  const name = ctx.bag.name;
  const specs = ctx.root.children
    .filter((declaration) => declaration.type === 'var_declaration')
    .flatMap((declaration) => declaration.children.filter((child) => child.type === 'var_spec'));
  return specs.find((spec) => {
    const [declared] = fieldsOf(spec, 'name');
    return name !== undefined && declared !== undefined && textOf(ctx.source, declared) === name;
  });
}

/** The fields of the bag's struct type, and the names of the fields, if the file has the bag. */
function bagType(ctx: GoContext): { type: GoNode; fields: Set<string> } | undefined {
  const spec = bagSpec(ctx);
  const value = spec && fieldOf(spec, 'value')?.children.find((child) => child.named);
  const literal = value?.type === 'composite_literal' ? fieldOf(value, 'type') : undefined;
  const type = (spec && fieldOf(spec, 'type')) ?? literal;
  const list = type?.type === 'struct_type' ? type.children.find((c) => c.named) : undefined;
  if (!list) return undefined;
  const fields = new Set<string>();
  for (const field of list.children) {
    for (const named of fieldsOf(field, 'name')) fields.add(textOf(ctx.source, named));
  }
  return { type: list, fields };
}

/** Where a new declaration goes at the top: after the imports, or the package clause. */
function topAnchor(ctx: GoContext): number {
  const { root, source } = ctx;
  const imports = root.children.filter((child) => child.type === 'import_declaration');
  const anchor = imports.at(-1) ?? root.children.find((child) => child.type === 'package_clause');
  if (!anchor) return source.length;
  const lineEnd = source.indexOf('\n', anchor.end);
  return lineEnd === -1 ? source.length : lineEnd;
}

/**
 * The names of the bag's fields: none while the file has no bag, undefined when it has one that
 * fields cannot be added to (`addToBag`).
 */
export function bagFields(ctx: GoContext): Set<string> | undefined {
  if (!ctx.bag.name) return new Set();
  const found = bagType(ctx);
  return found?.type.children.at(-1)?.type === '}' ? found.fields : undefined;
}

/**
 * Adds fields to the file's bag, after a blank line, or puts a new bag with them after the
 * imports, under `name`. `bagFields` must have found the bag, if there is one.
 */
export function addToBag(ctx: GoContext, name: string, fields: readonly Field[]): void {
  const close = ctx.bag.name ? bagType(ctx)?.type.children.at(-1) : undefined;
  if (close) {
    ctx.edits.insert(lineStart(ctx.source, close.start), `\n${fieldLines(fields)}`);
    return;
  }
  ctx.edits.insert(topAnchor(ctx), `\n\n${bagText(name, fields)}`);
  ctx.bag.name = name;
}

/** The path of an import spec, without its quotes. */
function pathOf(ctx: GoContext, spec: GoNode): string {
  const path = fieldOf(spec, 'path');
  return path ? textOf(ctx.source, path).slice(1, -1) : '';
}

/** Whether an import path is the standard library's: no dot in its first element. */
const isStandard = (path: string) => !(path.split('/')[0] ?? '').includes('.');

/** The comment lines right above a line, where gofmt keeps an import spec's doc. */
function docStart(source: string, start: number): number {
  let at = start;
  while (at > 0) {
    const above = lineStart(source, at - 1);
    if (
      !source
        .slice(above, at - 1)
        .trimStart()
        .startsWith('//')
    )
      break;
    at = above;
  }
  return at;
}

/** The file's import declarations. */
const importsOf = (ctx: GoContext) =>
  ctx.root.children.filter((child) => child.type === 'import_declaration');

/**
 * The name the file imports a package under, if it does: undefined if it does not, null if it
 * does only as `_` or `.`.
 */
function importedAs(ctx: GoContext, path: string, name: string): string | null | undefined {
  const imported = importsOf(ctx)
    .flatMap((d) => {
      const list = d.children.find((child) => child.type === 'import_spec_list');
      return (list ?? d).children.filter((child) => child.type === 'import_spec');
    })
    .filter((spec) => pathOf(ctx, spec) === path);
  for (const spec of imported) {
    const alias = fieldOf(spec, 'name');
    const as = alias ? textOf(ctx.source, alias) : name;
    if (as !== '_' && as !== '.') return as;
  }
  return imported.length > 0 ? null : undefined;
}

/**
 * Imports a package of the standard library, unless the file does already, and returns the name
 * the file refers to it by: the name it is imported under, or `name`, which must be the
 * package's own, when it is free. Undefined, editing nothing, where the file imports it only as
 * `_` or `.`, or the name is taken.
 */
export function importStandard(ctx: GoContext, path: string, name: string): string | undefined {
  const as = importedAs(ctx, path, name);
  if (as !== undefined) return as ?? undefined;
  if (ctx.packageNames.has(name) || !ctx.book.take(ctx.analysis.file, name)) return undefined;
  addImport(ctx, path);
  return name;
}

/** Runs of an import group's specs, which blank lines part and gofmt sorts each on its own. */
function runsOf(source: string, specs: readonly GoNode[]): GoNode[][] {
  const runs: GoNode[][] = [];
  for (const spec of specs) {
    const run = runs.at(-1);
    const previous = run?.at(-1);
    const gap = previous ? source.slice(previous.end, lineStart(source, spec.start)) : '';
    if (run && previous && !/\n[ \t]*\n/.test(gap)) run.push(spec);
    else runs.push([spec]);
  }
  return runs;
}

/**
 * Adds an import of a package of the standard library where gofmt would have it: in order among
 * the specs of the first run of the first import group that has the standard library's, or in a
 * run of its own at the top of a group that has none. Without a group, the file's one import
 * becomes a group with it (`groupInstead`), or it goes in a declaration of its own after the
 * last.
 */
function addImport(ctx: GoContext, path: string): void {
  const { source, edits } = ctx;
  const declarations = importsOf(ctx);
  const group = declarations
    .map((d) => d.children.find((child) => child.type === 'import_spec_list'))
    .find((list) => list !== undefined);
  const specs = group?.children.filter((child) => child.type === 'import_spec') ?? [];
  const standard = runsOf(source, specs).find((run) =>
    run.some((spec) => isStandard(pathOf(ctx, spec))),
  );
  const quoted = JSON.stringify(path);
  const after = standard?.find((spec) => pathOf(ctx, spec) > path);
  const last = standard?.at(-1);
  if (after) edits.insert(docStart(source, lineStart(source, after.start)), `\t${quoted}\n`);
  else if (last) {
    const lineEnd = source.indexOf('\n', last.end);
    edits.insert(lineEnd === -1 ? source.length : lineEnd, `\n\t${quoted}`);
  } else if (specs[0]) {
    edits.insert(docStart(source, lineStart(source, specs[0].start)), `\t${quoted}\n\n`);
  } else if (!groupInstead(ctx, declarations, path)) {
    edits.insert(topAnchor(ctx), `\n\nimport ${quoted}`);
  }
}

/**
 * Makes the file's one import, written alone on its line, a group with the import of `path` in
 * order beside it, as a programmer adding one would. False, editing nothing, for any other
 * imports.
 */
function groupInstead(ctx: GoContext, declarations: readonly GoNode[], path: string): boolean {
  const [only] = declarations;
  const spec = only?.children.find((child) => child.type === 'import_spec');
  if (declarations.length !== 1 || !only || !spec) return false;
  const { source } = ctx;
  const lineEnd = source.indexOf('\n', only.end);
  const rest = source.slice(only.end, lineEnd === -1 ? source.length : lineEnd);
  if (!/^[ \t]*$/.test(rest) || !ctx.edits.startsLine(only)) return false;
  const lines = [textOf(source, spec), JSON.stringify(path)];
  if (pathOf(ctx, spec) > path) lines.reverse();
  ctx.edits.replace(only.start, only.end, `import (\n${lines.map((l) => `\t${l}\n`).join('')})`);
  return true;
}
