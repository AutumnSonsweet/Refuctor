/**
 * Lines of Go source, as gofmt lays them out: tabs for indentation, and comments at the end of
 * lines that it lines up with the comments of the lines around them. Sources reach here with LF
 * line breaks.
 */
import { walk } from '../tree-sitter.ts';
import type { GoNode } from './tree.ts';

/** Line numbers of offsets, counted from 0. */
export class LineIndex {
  readonly #starts: number[] = [0];

  constructor(source: string) {
    for (let i = source.indexOf('\n'); i !== -1; i = source.indexOf('\n', i + 1)) {
      this.#starts.push(i + 1);
    }
  }

  lineOf(offset: number): number {
    let low = 0;
    let high = this.#starts.length - 1;
    while (low < high) {
      const middle = (low + high + 1) >> 1;
      if ((this.#starts[middle] as number) <= offset) low = middle;
      else high = middle - 1;
    }
    return low;
  }
}

/** Where the line of an offset starts. */
export function lineStart(source: string, offset: number): number {
  return source.lastIndexOf('\n', offset - 1) + 1;
}

/** The white space before the first character of the line the offset is on. */
export function indentAt(source: string, offset: number): string {
  const start = lineStart(source, offset);
  return /^[ \t]*/.exec(source.slice(start, offset))?.[0] ?? '';
}

/** Whether a node's text spans more than one line. */
export function isMultiline(source: string, node: GoNode): boolean {
  return source.slice(node.start, node.end).includes('\n');
}

/** Whether nothing but white space comes before the offset on its line. */
export function startsLine(source: string, offset: number): boolean {
  return /^[ \t]*$/.test(source.slice(lineStart(source, offset), offset));
}

/**
 * The lines that end in a comment after some code, `x := 1 // one`: a comment put on the line
 * below would join it.
 */
export function commentedLines(source: string, root: GoNode, lines: LineIndex): Set<number> {
  const found = new Set<number>();
  walk(root, (node) => {
    if (node.type === 'comment' && !startsLine(source, node.start)) {
      found.add(lines.lineOf(node.start));
    }
  });
  return found;
}

const FUNCTIONS = new Set(['function_declaration', 'method_declaration', 'func_literal']);

/**
 * Something gofmt keeps on one line only while it is short: a function written on one line, body
 * and all, or a struct or interface of one field or method, `struct{ v [n]int }`.
 */
export interface OneLiner {
  readonly node: GoNode;
  /** Its length in bytes, as gofmt measures it. */
  readonly bytes: number;
  /** The most bytes gofmt keeps on one line. */
  readonly limit: number;
}

/**
 * gofmt keeps a function's body on the line of its header while the two come to 100 bytes at
 * most (go/printer's funcBody); the function's whole text, which is never shorter, stands in.
 */
const FUNCTION_BYTES = 100;

/**
 * gofmt keeps a struct's one field or an interface's one method on the line of its braces while
 * its type comes to 30 bytes at most, and one more for any names (go/printer's
 * isOneLineFieldList). A method's type is its signature with `func` before it.
 */
const FIELD_BYTES = 30;

/** The length of a text in UTF-8 bytes. */
export function utf8Length(text: string): number {
  return new TextEncoder().encode(text).length;
}

/** The bytes of a struct's one field or an interface's one method, as gofmt counts them. */
function fieldBytes(source: string, list: GoNode): number | undefined {
  const fields = list.children.filter((child) => child.named);
  const [field] = fields;
  if (fields.length !== 1 || !field) return undefined;
  const named = field.children.some((child) => child.field === 'name');
  if (field.type === 'field_declaration') {
    const type = field.children.find((child) => child.field === 'type');
    if (!type || field.children.some((child) => child.field === 'tag')) return undefined;
    return utf8Length(source.slice(type.start, type.end)) + (named ? 1 : 0);
  }
  if (field.type === 'method_elem') {
    const parameters = field.children.find((child) => child.field === 'parameters');
    if (!parameters) return undefined;
    return 1 + utf8Length(`func${source.slice(parameters.start, field.end)}`);
  }
  if (field.type === 'type_elem') return utf8Length(source.slice(field.start, field.end));
  return undefined;
}

/** What the file has on one line that gofmt keeps so only while it is short (OneLiner). */
export function oneLiners(source: string, root: GoNode, lines: LineIndex): OneLiner[] {
  const found: OneLiner[] = [];
  const oneLine = (node: GoNode) => lines.lineOf(node.start) === lines.lineOf(node.end);
  walk(root, (node) => {
    const body = FUNCTIONS.has(node.type)
      ? node.children.find((c) => c.field === 'body')
      : undefined;
    if (body && lines.lineOf(node.start) === lines.lineOf(body.end)) {
      const bytes = utf8Length(source.slice(node.start, node.end));
      found.push({ node, bytes, limit: FUNCTION_BYTES });
    }
    if (node.type === 'field_declaration_list' || node.type === 'interface_type') {
      const bytes = oneLine(node) ? fieldBytes(source, node) : undefined;
      if (bytes !== undefined) found.push({ node, bytes, limit: FIELD_BYTES });
    }
  });
  return found;
}

/**
 * The lines with a column gofmt lines up with the lines next to them: those that end in a comment
 * after code, and functions declared on one line, whose bodies it lines up. On two such lines in
 * a row a name that changes length, or a line put in between, makes it move them.
 */
export function cellLines(
  commented: ReadonlySet<number>,
  functions: readonly OneLiner[],
  lines: LineIndex,
): Set<number> {
  const found = new Set(commented);
  for (const { node } of functions) {
    const declared = node.type === 'function_declaration' || node.type === 'method_declaration';
    if (declared) found.add(lines.lineOf(node.start));
  }
  return found;
}

/** Whether a line and the one before or after it both have a column gofmt lines up. */
export function alignedLine(cells: ReadonlySet<number>, line: number): boolean {
  return cells.has(line) && (cells.has(line - 1) || cells.has(line + 1));
}
