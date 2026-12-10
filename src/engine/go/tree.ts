/**
 * Go syntax trees: tree-sitter-go parses, and each tree is copied into plain objects
 * (`../tree-sitter.ts`).
 *
 * The grammar loads once, from wherever the host keeps the wasm files: loadGo() must have
 * finished before anything here parses.
 */
import { Grammar, type RuntimeWasm } from '../text/grammar.ts';
import { type SyntaxNode, type TreeOutcome, textOf } from '../tree-sitter.ts';

export { fieldOf, namedChildren, textOf } from '../tree-sitter.ts';

/** One node of a Go syntax tree. Offsets index the source string; `end` is exclusive. */
export type GoNode = SyntaxNode;

/** The runtime and the grammar, by the names tree-sitter's packages give them. */
export type GoWasm = RuntimeWasm | 'tree-sitter-go.wasm';

const GO = new Grammar('tree-sitter-go.wasm', 'loadGo');

/** Loads the runtime and the grammar once. A failed load is forgotten, so a later call retries. */
export function loadGo(locate: (file: GoWasm) => string): Promise<void> {
  return GO.load(locate);
}

/** Parses Go source into a plain tree. Errors are in the tree as ERROR and missing nodes. */
export function readTree(source: string): TreeOutcome {
  return GO.readTree(source);
}

/** The named children that fill a field, which Go's lists of names fill more than once. */
export function fieldsOf(node: GoNode, field: string): GoNode[] {
  return node.children.filter((child) => child.named && child.field === field);
}

/**
 * The nodes that stand for a name. `true`, `false`, `nil` and `iota` have node types of their
 * own, but they are only predeclared names: code may declare its own.
 */
export const NAME_TYPES: ReadonlySet<string> = new Set([
  'identifier',
  'type_identifier',
  'package_identifier',
  'field_identifier',
  'label_name',
  'true',
  'false',
  'nil',
  'iota',
]);

/** The spelling of a name node. */
export function nameOf(source: string, node: GoNode): string {
  return textOf(source, node);
}
