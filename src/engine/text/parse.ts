/**
 * Reads source the way an engine needs it: a tree that the language's own compiler would read too,
 * or the first reason it would not.
 */
import { positionOf, type SyntaxNode, type TreeOutcome } from '../tree-sitter.ts';
import type { SyntaxProblem } from '../types.ts';

/** A tree with the source it was read from, as the language normalized it. */
export type Parsed =
  | { ok: true; source: string; root: SyntaxNode }
  | { ok: false; error: SyntaxProblem };

/** How a language reads its source. */
export interface Reading {
  /** The source as the compiler reads it, which settles its line breaks and byte order mark. */
  normalize(source: string): string;
  readTree(source: string): TreeOutcome;
  /** The first reason the compiler would refuse a tree that tree-sitter read, if there is one. */
  problemIn(source: string, root: SyntaxNode): SyntaxProblem | undefined;
}

export function parse(input: string, reading: Reading): Parsed {
  const source = reading.normalize(input);
  const tree = reading.readTree(source);
  if (!tree.ok) {
    return { ok: false, error: { message: 'too deeply nested', ...positionOf(source, tree.at) } };
  }
  const problem = reading.problemIn(source, tree.root);
  return problem ? { ok: false, error: problem } : { ok: true, source, root: tree.root };
}
