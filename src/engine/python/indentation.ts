/**
 * Indentation the way CPython's tokenizer sees it: every statement of a block that starts its own
 * line has the same leading whitespace, longer than and starting with that of the line the
 * block's header is on, and clauses such as `else:` line up with their statement. Stricter than
 * CPython only for mixes of tabs and spaces that CPython would have to measure to accept.
 */
import { continuedLines, indentAt, startsLine } from './lines.ts';
import { type PyNode, statementsOf } from './tree.ts';
import type { Report } from './validate.ts';

/** CPython's limit on levels of indentation. */
const MAX_INDENTS = 99;

/** Parts of a compound statement that line up with the statement itself. */
const CLAUSES = new Set([
  'elif_clause',
  'else_clause',
  'finally_clause',
  'except_clause',
  'except_group_clause',
]);

const deeper = (indent: string, than: string) =>
  indent.startsWith(than) && indent.length > than.length;

export function indentationProblems(source: string, root: PyNode, report: Report): void {
  const continued = continuedLines(root);
  const lineStarting = (node: PyNode) => startsLine(source, node.start, continued);
  /** The indentation of the last line checked; statements are checked in source order. */
  let previous = '';

  /** Reports a line that should have been indented by `expected`, as CPython words it. */
  const misplaced = (line: PyNode, indent: string, expected: string) => {
    if (indent !== expected) {
      const message = deeper(indent, previous)
        ? 'unexpected indent'
        : 'unindent does not match any outer indentation level';
      report(line.start, message);
    }
    previous = indent;
  };

  /** Checks a module or block whose header line is indented by `outer`. */
  function checkStatements(node: PyNode, outer: string, levels: number): void {
    let first = node.type === 'module' ? '' : undefined;
    for (const statement of statementsOf(node)) {
      if (!lineStarting(statement)) continue;
      const indent = indentAt(source, statement.start);
      if (first === undefined) {
        first = indent;
        if (!deeper(indent, outer)) report(statement.start, 'expected an indented block');
        else if (levels > MAX_INDENTS) report(statement.start, 'too many levels of indentation');
        previous = indent;
      } else {
        misplaced(statement, indent, first);
      }
      visit(statement, indent, levels + 1);
    }
  }

  function visit(node: PyNode, outer: string, levels: number): void {
    if (node.type === 'module' || node.type === 'block') {
      checkStatements(node, outer, levels);
      return;
    }
    // A compound statement's blocks are measured against the line it starts on.
    const own = lineStarting(node) ? indentAt(source, node.start) : outer;
    const { children } = node;
    for (let i = 0; i < children.length; i++) {
      const child = children[i] as PyNode;
      if (!child.named) continue;
      if (CLAUSES.has(child.type) && lineStarting(child)) {
        misplaced(child, indentAt(source, child.start), own);
      }
      visit(child, own, levels);
    }
  }

  visit(root, '', 0);
}
