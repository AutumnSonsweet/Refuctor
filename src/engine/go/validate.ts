/**
 * What the Go compiler refuses that tree-sitter-go lets through, and what tree-sitter-go cannot
 * read. tree-sitter recovers from errors and does not know where a declaration may stand, so
 * without these checks a snippet with no package clause, or statements outside any function,
 * would pass for Go.
 *
 * Supported is what both Go and the grammar read: Go up to 1.23 or so. Newer syntax the grammar
 * cannot parse is refused, with a message that says so where it can be told apart: generic type
 * aliases (Go 1.24), `new` of a value (Go 1.26) and generic methods (Go 1.27). The grammar also
 * fails on two older forms, a generic function named with more than one type argument or with an
 * array type argument and not called, and a call of a `new` declared by the code with no
 * arguments; those are syntax errors like any other.
 *
 * Errors the type checker finds (an unused variable, a `break` outside a loop) are not looked
 * for: verification compiles the original first, which reports them.
 */
import { positionOf, walk } from '../tree-sitter.ts';
import type { SyntaxProblem } from '../types.ts';
import { fieldOf, type GoNode } from './tree.ts';

/** What a file may hold after its package clause and imports. */
const DECLARATIONS = new Set([
  'function_declaration',
  'method_declaration',
  'const_declaration',
  'var_declaration',
  'type_declaration',
]);

/** Taken as the first letter of an identifier, and the ones after it. */
const NAME = '[\\p{L}_][\\p{L}\\p{Nd}_]*';

/** Syntax from Go releases the grammar predates, recognised on the line where it fails. */
const NEWER: readonly { pattern: RegExp; message: string }[] = [
  {
    // type Set[K comparable] = map[K]bool, alone or in a group.
    pattern: new RegExp(
      `^\\s*(type\\s+)?${NAME}\\s*\\[\\s*${NAME}(\\s*,\\s*${NAME})*\\s+[^\\]]+\\]\\s*=(?!=)`,
      'u',
    ),
    message: 'generic type aliases (Go 1.24) are not supported yet',
  },
  {
    // func (r *Rand) N[Int intType](n Int) Int
    pattern: new RegExp(`^\\s*func\\s*\\([^)]*\\)\\s*${NAME}\\s*\\[`, 'u'),
    message: 'generic methods (Go 1.27) are not supported yet',
  },
  {
    // new(42), new("key"), new(int64(-64)): a value where a type used to be.
    pattern: new RegExp(`\\bnew\\(\\s*([0-9"'\`(+\\-!^&]|${NAME}(\\.${NAME})*\\s*\\()`, 'u'),
    message: 'new with a value, such as new(42) (Go 1.26), is not supported yet',
  },
];

function lineAt(source: string, offset: number): string {
  const start = source.lastIndexOf('\n', offset - 1) + 1;
  const end = source.indexOf('\n', offset);
  return source.slice(start, end === -1 ? source.length : end);
}

/** Why the grammar failed at a node: newer syntax it cannot read, or a plain syntax error. */
function errorMessage(source: string, node: GoNode): string {
  const line = lineAt(source, node.start);
  const newer = NEWER.find(({ pattern }) => pattern.test(line));
  return newer?.message ?? 'syntax error';
}

/** Problems with what stands at the top of the file, and where they are. */
function layoutProblems(root: GoNode, report: (at: number, message: string) => void): void {
  const top = root.children.filter((child) => child.named && child.type !== 'comment');
  const [first, ...rest] = top;
  if (first?.type !== 'package_clause') {
    report(first?.start ?? 0, 'Go code starts with a package clause, such as package main');
    return;
  }
  let imports = true;
  for (const node of rest) {
    if (node.type === 'ERROR') continue;
    if (node.type === 'import_declaration') {
      if (!imports) report(node.start, 'imports must come before other declarations');
    } else if (DECLARATIONS.has(node.type)) {
      imports = false;
    } else if (node.type === 'package_clause') {
      report(node.start, 'a file has one package clause');
    } else {
      report(node.start, 'statements must be inside a function');
    }
  }
}

/** The first thing the Go compiler would refuse in this tree, or the grammar could not read. */
export function problemIn(source: string, root: GoNode): SyntaxProblem | undefined {
  let first: { at: number; message: string } | undefined;
  const report = (at: number, message: string) => {
    if (!first || at < first.at) first = { at, message };
  };
  // What the grammar could not read comes first: it says more than where things stand.
  walk(root, (node) => {
    if (node.type === 'ERROR' || node.missing) report(node.start, errorMessage(source, node));
  });
  layoutProblems(root, report);
  walk(root, (node) => {
    if (node.type === 'range_clause') {
      const left = fieldOf(node, 'left');
      if (left && left.children.filter((child) => child.named).length > 2) {
        report(left.start, 'range permits at most two iteration variables');
      }
    }
    // A type's list without names is an array's length: tree-sitter reads type A [pkg.N]int so.
    const owner = node.parent?.type;
    const ofFunction = owner === 'function_declaration' || owner === 'method_declaration';
    if (node.type === 'type_parameter_list' && ofFunction) {
      for (const parameter of node.children) {
        if (parameter.type === 'parameter_declaration' && !fieldOf(parameter, 'name')) {
          report(parameter.start, 'a type parameter needs a constraint, such as any');
        }
      }
    }
  });
  if (!first) return undefined;
  return { message: first.message, ...positionOf(source, first.at) };
}
