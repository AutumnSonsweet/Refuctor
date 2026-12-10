/**
 * Python syntax trees: tree-sitter-python parses, and each tree is copied into plain objects
 * (`../tree-sitter.ts`).
 *
 * The grammar loads once, from wherever the host keeps the wasm files: loadPython() must have
 * finished before anything here parses.
 */
import { Grammar, type RuntimeWasm } from '../text/grammar.ts';
import {
  fieldOf,
  namedChildren,
  type SyntaxNode,
  type TreeOutcome,
  textOf,
} from '../tree-sitter.ts';

export {
  fieldOf,
  hasToken,
  namedChildren,
  positionOf,
  textOf,
  walk,
} from '../tree-sitter.ts';

/** One node of a Python syntax tree. Offsets index the source string; `end` is exclusive. */
export type PyNode = SyntaxNode;

/** The runtime and the grammar, by the names tree-sitter's packages give them. */
export type PythonWasm = RuntimeWasm | 'tree-sitter-python.wasm';

const PYTHON = new Grammar('tree-sitter-python.wasm', 'loadPython');

/** Loads the runtime and the grammar once. A failed load is forgotten, so a later call retries. */
export function loadPython(locate: (file: PythonWasm) => string): Promise<void> {
  return PYTHON.load(locate);
}

/** Parses Python source into a plain tree. Errors are in the tree as ERROR and missing nodes. */
export function readTree(source: string): TreeOutcome {
  return PYTHON.readTree(source);
}

/** The text of a string literal's content, when it is a plain one. */
export function literalText(source: string, node: PyNode): string | undefined {
  if (node.type !== 'string') return undefined;
  if (namedChildren(node).some((child) => child.type === 'interpolation')) return undefined;
  return namedChildren(node)
    .filter((child) => child.type === 'string_content')
    .map((child) => textOf(source, child))
    .join('');
}

/**
 * The top-level modules an import statement names: `inspect` for `from inspect import stack`,
 * `.` for an import from the code's own package.
 */
export function importedModules(source: string, node: PyNode): string[] {
  const paths =
    node.type === 'import_statement'
      ? node.children
          .filter((child) => child.field === 'name')
          .map((name) => (name.type === 'aliased_import' ? fieldOf(name, 'name') : name))
      : [fieldOf(node, 'module_name')];
  return paths.flatMap((path) => {
    if (path?.type === 'relative_import') return ['.'];
    const head = path?.type === 'dotted_name' ? namedChildren(path)[0] : undefined;
    return head ? [textOf(source, head)] : [];
  });
}

/** The statements of a module or block, without the comments between them. */
export function statementsOf(node: PyNode): PyNode[] {
  return node.children.filter(
    (child) => child.named && child.type !== 'comment' && child.type !== 'line_continuation',
  );
}

/** The class whose body runs a node, through `if`, `try` and the like: none inside a function. */
export function classAround(node: PyNode): PyNode | undefined {
  for (let at = node.parent; at; at = at.parent) {
    if (at.type === 'class_definition') return at;
    if (at.type === 'function_definition' || at.type === 'lambda') return undefined;
  }
  return undefined;
}

/** A statement that is only a string, which CPython keeps as the docstring when it comes first. */
export function isDocstring(source: string, statement: PyNode): boolean {
  const plain = (node: PyNode) =>
    node.type === 'string' && /^[rRuU]?['"]/.test(textOf(source, node));
  const [only, ...rest] = namedChildren(statement);
  return (
    statement.type === 'expression_statement' &&
    rest.length === 0 &&
    only !== undefined &&
    (plain(only) || (only.type === 'concatenated_string' && namedChildren(only).every(plain)))
  );
}
