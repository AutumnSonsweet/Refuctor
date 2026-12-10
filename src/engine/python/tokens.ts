/**
 * Problems a node shows by itself, wherever it stands: what the parser could not read, Python 2
 * syntax, string prefixes, number literals and `from __future__` features.
 */
import { hasToken, namedChildren, type PyNode, textOf } from './tree.ts';

const STRING_PREFIXES = new Set(['', 'r', 'u', 'b', 'br', 'rb', 'f', 'fr', 'rf']);

/** The features `from __future__` knows, less barry_as_FLUFL, which changes the grammar. */
const FUTURES = new Set([
  'nested_scopes',
  'generators',
  'division',
  'absolute_import',
  'with_statement',
  'print_function',
  'unicode_literals',
  'generator_stop',
  'annotations',
]);

/** Where a Python 2 tuple parameter such as `def f((a, b)):` would stand. */
const PARAMETER_LISTS = new Set(['parameters', 'lambda_parameters', 'default_parameter']);

/** A `t` prefix in front of a string: a template string, which the grammar predates. */
function templateString(source: string, error: PyNode): boolean {
  return (
    /^[rR]?[tT][rR]?$/.test(textOf(source, error).trim()) && /['"]/.test(source[error.end] ?? '')
  );
}

function stringPrefixProblem(source: string, start: PyNode): string | undefined {
  if (source[start.start] === '`') return 'Python 2 backquotes: Python 3 calls repr()';
  const prefix = /^[A-Za-z]*/.exec(textOf(source, start))?.[0] ?? '';
  return STRING_PREFIXES.has(prefix.toLowerCase()) ? undefined : 'invalid string prefix';
}

/** Decimal integers with a leading zero and longs were Python 2's; imaginary numbers may lead. */
function integerProblem(text: string): string | undefined {
  if (/[lL]$/.test(text)) return 'Python 2 long integer: Python 3 integers take no L';
  if (/^0[0-9_]*[1-9]/.test(text) && !/[jJ]$/.test(text)) {
    return 'leading zeros in decimal integer literals are not permitted: octal is written 0o777';
  }
  return undefined;
}

function futureProblem(source: string, node: PyNode): string | undefined {
  for (const name of namedChildren(node)) {
    const feature = textOf(
      source,
      name.type === 'aliased_import' ? (name.children[0] ?? name) : name,
    );
    if (feature === 'braces') return 'not a chance';
    if (!FUTURES.has(feature)) return `future feature ${feature} is not supported`;
  }
  return undefined;
}

/** `except A, B:`, which Python 3.14 reads as a tuple and earlier versions refuse. */
function exceptWithComma(node: PyNode): boolean {
  const parts = namedChildren(node).filter(
    (child) => child.type !== 'block' && child.type !== 'comment',
  );
  return parts.length > 1;
}

/** What is wrong with the node, whatever surrounds it. */
export function nodeProblem(source: string, node: PyNode): string | undefined {
  if (node.missing) return 'invalid syntax';
  switch (node.type) {
    case 'ERROR':
      return templateString(source, node)
        ? 'template strings (Python 3.14) are not supported'
        : 'invalid syntax';
    case 'print_statement':
      return 'Python 2 print statement: Python 3 calls print()';
    case 'exec_statement':
      return 'Python 2 exec statement: Python 3 calls exec()';
    case 'string_start':
      return stringPrefixProblem(source, node);
    case 'concatenated_string': {
      const bytes = namedChildren(node).map((part) => /^[a-z]*b/i.test(textOf(source, part)));
      return bytes.some((b) => b !== bytes[0])
        ? 'cannot mix bytes and nonbytes literals'
        : undefined;
    }
    case 'integer':
      return integerProblem(textOf(source, node));
    case 'comparison_operator':
      return hasToken(node, '<>') ? 'Python 2 operator <>: Python 3 writes !=' : undefined;
    case 'raise_statement':
      return namedChildren(node)[0]?.type === 'expression_list'
        ? 'Python 2 raise E, message: Python 3 writes raise E(message)'
        : undefined;
    case 'tuple_pattern':
    case 'list_pattern':
      return PARAMETER_LISTS.has(node.parent?.type ?? '')
        ? 'Python 2 tuple parameter: Python 3 unpacks it in the body'
        : undefined;
    case 'except_clause':
    case 'except_group_clause':
      return exceptWithComma(node)
        ? 'except A, B: without parentheses (Python 3.14) is not supported'
        : undefined;
    case 'future_import_statement':
      return futureProblem(source, node);
  }
  return undefined;
}
