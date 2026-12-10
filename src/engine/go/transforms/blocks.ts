/**
 * Where Go statements stand, and which of them a transform may rewrite in place without making
 * gofmt lay the lines around them out anew.
 */
import { walk } from '../../tree-sitter.ts';
import { indentAt, isMultiline, startsLine } from '../lines.ts';
import type { GoNode } from '../tree.ts';
import type { GoContext } from './types.ts';

/** What holds statements: blocks, and the cases of switches and selects. */
export const STATEMENT_LISTS: ReadonlySet<string> = new Set([
  'block',
  'expression_case',
  'type_case',
  'default_case',
  'communication_case',
]);

export const FUNCTIONS: ReadonlySet<string> = new Set([
  'function_declaration',
  'method_declaration',
  'func_literal',
]);

/** Whether a node is a statement of a block or a case, not a part of some other statement. */
export function isStatement(node: GoNode): boolean {
  return (
    node.named &&
    node.type !== 'comment' &&
    node.field === undefined &&
    node.parent !== undefined &&
    STATEMENT_LISTS.has(node.parent.type)
  );
}

/** The top-level declaration a node is in. */
export function declarationAround(node: GoNode): GoNode | undefined {
  let at: GoNode | undefined = node;
  while (at?.parent && at.parent.type !== 'source_file') at = at.parent;
  return at;
}

/** The innermost function a node is in. */
export function functionAround(node: GoNode): GoNode | undefined {
  for (let at = node.parent; at; at = at.parent) if (FUNCTIONS.has(at.type)) return at;
  return undefined;
}

/**
 * Whether a statement has its lines to itself: it starts its first line, and nothing but a line
 * comment follows it on its last.
 */
export function standsAlone(source: string, node: GoNode): boolean {
  if (!startsLine(source, node.start)) return false;
  const lineEnd = source.indexOf('\n', node.end);
  const rest = source.slice(node.end, lineEnd === -1 ? source.length : lineEnd);
  return /^[ \t]*(\/\/.*)?$/.test(rest);
}

/** The indentation of the line a node starts on. */
export function indentOf(source: string, node: GoNode): string {
  return indentAt(source, node.start);
}

/**
 * Whether text may change length within a node: not where any of it stands in a column gofmt
 * lines up (`../columns.ts`), nor in a function gofmt keeps on one line while it is short.
 */
export function mayResize(ctx: GoContext, node: GoNode): boolean {
  const { columns, oneLiners } = ctx.analysis;
  if (columns.overlaps(node.start, node.end)) return false;
  return !oneLiners.some((one) => one.node.start <= node.start && node.end <= one.node.end);
}

/** Directives a line above a declaration may hold. */
const DIRECTIVE = /^\/\/(go:|line |export |extern )/;

/** Whether a declaration has a directive in the comments right above it. */
export function hasDirective(source: string, node: GoNode): boolean {
  let end = source.lastIndexOf('\n', node.start - 1);
  while (end > 0) {
    const start = source.lastIndexOf('\n', end - 1) + 1;
    const line = source.slice(start, end).trimStart();
    if (!line.startsWith('//')) return false;
    if (DIRECTIVE.test(line)) return true;
    end = start - 1;
  }
  return false;
}

/**
 * Whether a node holds text that is read as it is written, over several lines: a raw string or a
 * block comment. A new indentation would change that text, and a copy of its lines would carry
 * it out of where it stands as written.
 */
export function holdsVerbatim(source: string, node: GoNode): boolean {
  let found = false;
  walk(node, (inner) => {
    const verbatim = inner.type === 'raw_string_literal' || inner.type === 'comment';
    if (verbatim && isMultiline(source, inner)) found = true;
  });
  return found;
}
