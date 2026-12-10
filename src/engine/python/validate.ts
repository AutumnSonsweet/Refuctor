/**
 * What CPython refuses that tree-sitter-python lets through. tree-sitter recovers from errors and
 * knows nothing of indentation levels or of where a statement may stand, so without these checks
 * Python 2 code, a misindented line or a `return` outside a function would pass for Python.
 * Rules that depend on which names a scope binds live with the scope analysis.
 *
 * The checks cover what an edit could get wrong (indentation, where a statement stands, string
 * prefixes, nesting limits) and Python 2 code, which people paste and which deserves a message.
 * The grammar also reads some other code CPython refuses, such as arguments out of order or a
 * starred name where none may stand. No transform writes such code, and verification runs the
 * original under CPython first, which refuses it there.
 *
 * Supported is what both CPython 3.10 or later and the grammar read. Newer syntax the grammar
 * cannot parse is refused, with a message that says so where it can be told apart.
 */
import type { SyntaxProblem } from '../types.ts';
import { indentationProblems } from './indentation.ts';
import { placementProblems } from './placement.ts';
import { nodeProblem } from './tokens.ts';
import { type PyNode, positionOf, walk } from './tree.ts';

/** Takes a problem found at an offset in the source. */
export type Report = (at: number, message: string) => void;

/** The first thing CPython would refuse in this tree, if anything. */
export function problemIn(source: string, root: PyNode): SyntaxProblem | undefined {
  let first: { at: number; message: string } | undefined;
  const report: Report = (at, message) => {
    if (!first || at < first.at) first = { at, message };
  };
  walk(root, (node) => {
    const message = nodeProblem(source, node);
    if (message) report(node.start, message);
  });
  placementProblems(source, root, report);
  indentationProblems(source, root, report);
  if (!first) return undefined;
  return { message: first.message, ...positionOf(source, first.at) };
}
