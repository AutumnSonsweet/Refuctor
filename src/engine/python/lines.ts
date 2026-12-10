/**
 * Lines of Python source. Indentation means something in Python, but only at the start of a
 * logical line: a line that goes on from a backslash, or sits inside brackets or a string, has
 * no indentation of its own. Sources reach here with LF line endings.
 */
import { type PyNode, walk } from './tree.ts';

function lineStart(source: string, offset: number): number {
  return source.lastIndexOf('\n', offset - 1) + 1;
}

/** The whitespace before the first character of the line the offset is on. */
export function indentAt(source: string, offset: number): string {
  const start = lineStart(source, offset);
  return /^[ \t\f]*/.exec(source.slice(start, offset))?.[0] ?? '';
}

/**
 * Where each logical line that goes on from a backslash continues: the start of the next
 * physical line. A backslash at the end of a comment is part of the comment, which is why this
 * asks the tree rather than the text.
 */
export function continuedLines(root: PyNode): Set<number> {
  const continued = new Set<number>();
  walk(root, (node) => {
    if (node.type === 'line_continuation') continued.add(node.end);
  });
  return continued;
}

/** Whether a logical line starts at the offset: nothing but whitespace before it on its line. */
export function startsLine(source: string, offset: number, continued: Set<number>): boolean {
  const start = lineStart(source, offset);
  return !continued.has(start) && /^[ \t\f]*$/.test(source.slice(start, offset));
}
