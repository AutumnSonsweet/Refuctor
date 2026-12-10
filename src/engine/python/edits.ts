/**
 * Changes to Python source, gathered by offset and applied together, which keep everything a
 * transform leaves alone (layout, comments, quotes) exactly as it was.
 *
 * Statements and comments go in on lines of their own at the indentation of the statement next
 * to them, or on the same line joined by a semicolon where that statement shares its line.
 */
import { oneLine, TextEdits } from '../text/edits.ts';
import { continuedLines, indentAt, startsLine } from './lines.ts';
import type { PyNode } from './tree.ts';

export class Edits extends TextEdits {
  /**
   * Edits to `source`, whose tree is `root`. A line that goes on from a backslash starts no
   * logical line of its own.
   */
  constructor(source: string, root: PyNode) {
    const continued = continuedLines(root);
    super(source, { indentAt, startsLine: (text, offset) => startsLine(text, offset, continued) });
  }

  /** Puts a one-line statement right before another, in the same block. */
  statementBefore(node: PyNode, statement: string): void {
    const text = oneLine(statement);
    if (this.startsLine(node)) this.insert(node.start, `${text}\n${this.indentOf(node)}`);
    else this.insert(node.start, `${text}; `);
  }

  /** Puts a one-line statement right after another, compound statements included. */
  statementAfter(node: PyNode, statement: string): void {
    const text = oneLine(statement);
    if (this.startsLine(node)) this.insert(node.end, `\n${this.indentOf(node)}${text}`);
    else this.insert(node.end, `; ${text}`);
  }

  /**
   * Puts comment lines above a statement that starts its line, `#` added. Returns false and does
   * nothing for a statement that shares its line, where a comment would swallow the rest of it.
   */
  commentAbove(node: PyNode, lines: readonly string[]): boolean {
    if (!this.startsLine(node)) return false;
    const indent = this.indentOf(node);
    const comments = lines.map((line) => (line === '' ? '#' : `# ${oneLine(line)}`));
    this.insert(node.start, comments.map((comment) => `${comment}\n${indent}`).join(''));
    return true;
  }
}
