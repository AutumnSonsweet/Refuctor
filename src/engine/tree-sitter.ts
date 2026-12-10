/**
 * Syntax trees from tree-sitter, for the engines of the languages it reads. Each tree is copied
 * at once into plain objects and freed. web-tree-sitter hands out a new object every time a node
 * is read, so its nodes cannot key a map, and its trees live in wasm memory that must be freed by
 * hand; the copy has neither problem and costs about 20 ms per 200 KB of source. A big file has
 * millions of nodes, so the copy keeps them small: the leaves share one empty list of children,
 * and every other list is cut to the children it has.
 *
 * The runtime starts once for every grammar: initRuntime() must have finished before a grammar
 * loads.
 */
import Parser from 'web-tree-sitter';

/** One node of a syntax tree. Offsets index the source string; `end` is exclusive. */
export interface SyntaxNode {
  readonly type: string;
  /** The field it fills in its parent, such as `name` or `body`. */
  readonly field: string | undefined;
  /** False for keywords and punctuation. */
  readonly named: boolean;
  /** Put in by the parser to recover from an error: a `)` or `:` the source lacks. */
  readonly missing: boolean;
  readonly start: number;
  readonly end: number;
  readonly children: readonly SyntaxNode[];
  readonly parent: SyntaxNode | undefined;
}

export type { Parser };

let runtime: Promise<void> | undefined;

/**
 * Starts the tree-sitter runtime once, from the wasm file at `path`. A failed start is
 * forgotten, so a later call retries.
 */
export function initRuntime(path: string): Promise<void> {
  runtime ??= Parser.init({ locateFile: () => path }).catch((error: unknown) => {
    runtime = undefined;
    throw error;
  });
  return runtime;
}

/** A parser for the grammar in the wasm file at `path`, once initRuntime() has finished. */
export async function parserFor(path: string): Promise<Parser> {
  const language = await Parser.Language.load(path);
  const parser = new Parser();
  parser.setLanguage(language);
  return parser;
}

/** A tree, or the offset where it nests deeper than the limit it was read with. */
export type TreeOutcome = { ok: true; root: SyntaxNode } | { ok: false; at: number };

interface Building {
  type: string;
  field: string | undefined;
  named: boolean;
  missing: boolean;
  start: number;
  end: number;
  children: Building[];
  parent: Building | undefined;
}

/** The children of every leaf: frozen, so nothing can add to all of them at once. */
const NO_CHILDREN: Building[] = Object.freeze([]) as unknown as Building[];

function nodeAt(cursor: Parser.TreeCursor, parent: Building | undefined): Building {
  const node: Building = {
    type: cursor.nodeType,
    field: cursor.currentFieldName || undefined,
    named: cursor.nodeIsNamed,
    missing: cursor.nodeIsMissing,
    start: cursor.startIndex,
    end: cursor.endIndex,
    children: NO_CHILDREN,
    parent,
  };
  if (parent?.children === NO_CHILDREN) parent.children = [node];
  else parent?.children.push(node);
  return node;
}

/**
 * A node whose children have all been read: a list that grew past one child has room for more,
 * which a copy of it leaves out.
 */
function finish(node: Building): void {
  if (node.children.length > 1) node.children = node.children.slice();
}

/** Copies the tree under the cursor without recursing, so a deep tree cannot overflow the stack. */
function copy(cursor: Parser.TreeCursor, maxDepth: number): TreeOutcome {
  const root = nodeAt(cursor, undefined);
  let current = root;
  let depth = 0;
  for (;;) {
    if (cursor.gotoFirstChild()) {
      depth++;
      current = nodeAt(cursor, current);
      if (depth > maxDepth) return { ok: false, at: current.start };
      continue;
    }
    for (;;) {
      if (cursor.gotoNextSibling()) {
        current = nodeAt(cursor, current.parent);
        break;
      }
      if (!cursor.gotoParent()) return { ok: true, root };
      current = current.parent as Building;
      finish(current);
      depth--;
    }
  }
}

/**
 * Parses source into a plain tree that nests at most `maxDepth` deep: the walks over a tree
 * recurse, so anything deeper is refused instead of overflowing the stack. Errors are in the
 * tree as ERROR and missing nodes.
 */
export function readTree(parser: Parser, source: string, maxDepth: number): TreeOutcome {
  const tree = parser.parse(source);
  const cursor = tree.walk();
  try {
    return copy(cursor, maxDepth);
  } finally {
    cursor.delete();
    tree.delete();
  }
}

/** The text a node covers. */
export function textOf(source: string, node: SyntaxNode): string {
  return source.slice(node.start, node.end);
}

/** The child that fills a field, such as a function's `name`. */
export function fieldOf(node: SyntaxNode, field: string): SyntaxNode | undefined {
  return node.children.find((child) => child.field === field);
}

export function namedChildren(node: SyntaxNode): SyntaxNode[] {
  return node.children.filter((child) => child.named);
}

/** Whether a keyword or punctuation token, such as `async`, is among the node's children. */
export function hasToken(node: SyntaxNode, token: string): boolean {
  return node.children.some((child) => !child.named && child.type === token);
}

/**
 * Calls `visit` on the node and everything under it, parents before children. Every check of a
 * big file walks millions of nodes, so the loop counts instead of making an iterator for each.
 */
export function walk(node: SyntaxNode, visit: (node: SyntaxNode) => void): void {
  visit(node);
  const { children } = node;
  for (let i = 0; i < children.length; i++) walk(children[i] as SyntaxNode, visit);
}

/** 1-based line and column of an offset, as SyntaxProblem reports them. */
export function positionOf(source: string, offset: number): { line: number; column: number } {
  let line = 1;
  let lineStart = 0;
  for (let i = source.indexOf('\n'); i !== -1 && i < offset; i = source.indexOf('\n', i + 1)) {
    line++;
    lineStart = i + 1;
  }
  return { line, column: offset - lineStart + 1 };
}
