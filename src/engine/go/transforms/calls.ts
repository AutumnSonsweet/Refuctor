/**
 * Calls between the functions of a file, as far as the file shows them: a function refers to
 * another of the file's by its name, and to any method of the file by the name after a dot,
 * whatever that is called on. Enough to tell the functions that may come round to themselves,
 * so that what a transform puts between a function and its callers is never one more frame at
 * every level of a recursion, where a program near its stack's limit would cross it.
 */
import { walk } from '../../tree-sitter.ts';
import type { Variable } from '../scopes.ts';
import { fieldOf, type GoNode, textOf } from '../tree.ts';
import type { GoContext } from './types.ts';

/** The file's top-level functions and methods. */
function functionsOf(root: GoNode): GoNode[] {
  return root.children.filter(
    (child) => child.type === 'function_declaration' || child.type === 'method_declaration',
  );
}

/** The functions and methods of the file each one's body refers to. */
function referred(ctx: GoContext, functions: readonly GoNode[]): Map<GoNode, Set<GoNode>> {
  const { source, analysis } = ctx;
  const byVariable = new Map<Variable, GoNode>();
  const methods = new Map<string, GoNode[]>();
  for (const fn of functions) {
    const name = fieldOf(fn, 'name');
    if (!name) continue;
    if (fn.type === 'method_declaration') {
      const text = textOf(source, name);
      methods.set(text, [...(methods.get(text) ?? []), fn]);
    }
    const variable = analysis.variableAt.get(name);
    if (variable) byVariable.set(variable, fn);
  }
  const refs = new Map<GoNode, Set<GoNode>>();
  for (const fn of functions) {
    const found = new Set<GoNode>();
    const body = fieldOf(fn, 'body');
    if (body) {
      walk(body, (node) => {
        const variable = node.type === 'identifier' ? analysis.variableAt.get(node) : undefined;
        const named = variable && byVariable.get(variable);
        if (named) found.add(named);
        if (node.type === 'field_identifier' && node.parent?.type === 'selector_expression') {
          for (const method of methods.get(textOf(source, node)) ?? []) found.add(method);
        }
      });
    }
    refs.set(fn, found);
  }
  return refs;
}

/** Whether a function calls `Helper()` on anything, as a test helper calls it on its `t`. */
export function callsHelper(source: string, fn: GoNode): boolean {
  let found = false;
  walk(fn, (node) => {
    const field = node.type === 'selector_expression' ? fieldOf(node, 'field') : undefined;
    if (field && textOf(source, field) === 'Helper' && node.parent?.type === 'call_expression')
      found = true;
  });
  return found;
}

/** The file's top-level functions and methods that may call themselves, directly or not. */
export function recursiveFunctions(ctx: GoContext): Set<GoNode> {
  const functions = functionsOf(ctx.root);
  const refs = referred(ctx, functions);
  const recursive = new Set<GoNode>();
  for (const fn of functions) {
    const seen = new Set<GoNode>();
    const next = [...(refs.get(fn) ?? [])];
    for (let at = next.pop(); at; at = next.pop()) {
      if (at === fn) {
        recursive.add(fn);
        break;
      }
      if (seen.has(at)) continue;
      seen.add(at);
      next.push(...(refs.get(at) ?? []));
    }
  }
  return recursive;
}
