/**
 * Changes to Go source, gathered by offset and applied together, which keep everything a
 * transform leaves alone (layout, comments) exactly as it was.
 *
 * Comments and statements go in on lines of their own at the indentation of the statement next to
 * them, as gofmt would put them: never on a line another statement shares, which gofmt would
 * split.
 */
import { oneLine, TextEdits } from '../text/edits.ts';
import { indentAt, startsLine } from './lines.ts';
import type { GoNode } from './tree.ts';

/**
 * Text some tool reads as an instruction even after `// `: a build constraint (`// +build`), a
 * code generator's marker (`// +kubebuilder:...`, `// +genclient`), a word and a colon such as
 * `go:generate` or `lint:ignore`, or a linter's word (`// nolint`, `// #nosec`).
 */
const DIRECTIVE_LIKE = /^(?:[+#]|[a-z][\w.-]*:\S|(?:nolint|nosec)\b)/;

/**
 * A line of a comment: `//` and a space before the text, which makes it a comment and never a
 * directive such as `//go:noinline` or `//line`. Nothing trails it, which gofmt would take away.
 */
function commentLine(text: string): string {
  const trimmed = oneLine(text).trimEnd();
  return trimmed === '' ? '//' : `// ${trimmed}`;
}

/** Whether a line of a comment could be read as an instruction to some tool. */
export function isDirectiveLike(text: string): boolean {
  return DIRECTIVE_LIKE.test(text.trimStart());
}

export class Edits extends TextEdits {
  constructor(source: string) {
    super(source, { indentAt, startsLine });
  }

  /**
   * Puts comment lines above a node that starts its line. Returns false and does nothing for one
   * that shares its line, where a comment would swallow the rest of it, and for lines a tool could
   * read as an instruction.
   */
  commentAbove(node: GoNode, lines: readonly string[]): boolean {
    if (!this.startsLine(node) || lines.some(isDirectiveLike)) return false;
    const indent = this.indentOf(node);
    this.insert(node.start, lines.map((line) => `${commentLine(line)}\n${indent}`).join(''));
    return true;
  }

  /** Puts a one-line statement right before another that starts its line; false if it does not. */
  statementBefore(node: GoNode, statement: string): boolean {
    if (!this.startsLine(node)) return false;
    this.insert(node.start, `${oneLine(statement)}\n${this.indentOf(node)}`);
    return true;
  }

  /**
   * Puts a one-line statement on the line after another, which must have its lines to itself but
   * for a line comment at the end; false if it does not.
   */
  statementAfter(node: GoNode, statement: string): boolean {
    const source = this.source;
    const lineEnd = source.indexOf('\n', node.end);
    const end = lineEnd === -1 ? source.length : lineEnd;
    const rest = source.slice(node.end, end);
    if (!this.startsLine(node) || !/^[ \t]*(\/\/.*)?$/.test(rest)) return false;
    this.insert(end, `\n${this.indentOf(node)}${oneLine(statement)}`);
    return true;
  }
}
