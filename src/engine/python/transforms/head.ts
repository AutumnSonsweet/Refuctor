/**
 * The head of a module, where the transforms put the module-level statements they need: the
 * docstring, the `from __future__` imports and the plain imports that open the file. Anything put
 * right after the head runs before any code of the file's own, so every function finds it there
 * whenever it is called.
 */
import type { Variable } from '../scopes.ts';
import { fieldOf, isDocstring, namedChildren, type PyNode, statementsOf, textOf } from '../tree.ts';
import type { PyContext } from './types.ts';

const IMPORTS = new Set(['future_import_statement', 'import_statement', 'import_from_statement']);

/** The statements that open the module: its docstring, then imports. */
function headOf(source: string, root: PyNode): PyNode[] {
  const head: PyNode[] = [];
  for (const [i, statement] of statementsOf(root).entries()) {
    if (!IMPORTS.has(statement.type) && !(i === 0 && isDocstring(source, statement))) break;
    head.push(statement);
  }
  return head;
}

/** Puts a one-line statement right after the head, before the file's own code. */
function addToHead(ctx: PyContext, statement: string): void {
  const last = headOf(ctx.source, ctx.root).at(-1);
  const [first] = statementsOf(ctx.root);
  if (last) ctx.edits.statementAfter(last, statement);
  else if (first) ctx.edits.statementBefore(first, statement);
  else throw new Error('an empty module needs nothing in its head');
}

/**
 * Puts module-level lines right after the head, a compound statement among them. The head is at
 * the module level, so the lines go in as they are; whatever shares the head's last line comes
 * after the last of them, which has to be a simple statement.
 */
export function addLinesToHead(ctx: PyContext, lines: readonly string[]): void {
  const last = headOf(ctx.source, ctx.root).at(-1);
  const [first] = statementsOf(ctx.root);
  if (last) ctx.edits.insert(last.end, lines.map((line) => `\n${line}`).join(''));
  else if (first) ctx.edits.insert(first.start, lines.map((line) => `${line}\n`).join(''));
  else throw new Error('an empty module needs nothing in its head');
}

/**
 * The module an `import` binding in the head stands for: `json` for a plain `import json`, and
 * for `import json as _json`, the form the transforms add. Any other `as`, a dotted path or a
 * `from` import binds something else, or a name somebody chose.
 */
function moduleOf(source: string, binding: Variable['bindings'][number]): string | undefined {
  if (binding.kind !== 'import') return undefined;
  const parent = binding.node.parent;
  const path = parent?.type === 'aliased_import' ? fieldOf(parent, 'name') : parent;
  if (path?.type !== 'dotted_name' || namedChildren(path).length !== 1) return undefined;
  if (parent?.parent?.type !== 'import_statement') return undefined;
  const module = textOf(source, path);
  const name = textOf(source, binding.node);
  return name === module || name === `_${module}` ? module : undefined;
}

/**
 * The module an import in the head binds to the name, when nothing else in the file binds it:
 * no other import, assignment, `del`, or assignment after a `global` declaration. `json` for
 * the name `json` of `import json` and for the name `_json` of `import json as _json`.
 */
export function moduleInHead(ctx: PyContext, name: string): string | undefined {
  const variable = ctx.analysis.module.variables.get(name);
  const [binding, ...rest] = variable?.bindings ?? [];
  if (!binding || rest.length) return undefined;
  const module = moduleOf(ctx.source, binding);
  const statement = binding.node.parent?.parent;
  return module && statement && headOf(ctx.source, ctx.root).includes(statement)
    ? module
    : undefined;
}

/** Whether a name read in the scope would find the module variable of that name. */
function findsModuleName(scope: Variable['scope'], name: string): boolean {
  for (let at: Variable['scope'] | undefined = scope; at; at = at.parent) {
    if (at.kind === 'module') return true;
    // A class body's names are not seen from the functions inside it.
    if (at.kind !== 'class' || at === scope) {
      if (at.variables.has(name)) return false;
    }
  }
  return true;
}

/**
 * A module of the standard library for code put into functions, and the name to call it by: its
 * own, when the head imports it already, or else a new one the head imports it as, `import json
 * as _json`. `usable` says whether a function's scope finds it. None when the project has a
 * module of that name, which the import may find instead: inside a package `json`, `import json`
 * finds the package itself.
 */
export function moduleForFunctions(
  ctx: PyContext,
  module: string,
): { name: string; usable(scope: Variable['scope']): boolean } | undefined {
  if (!ctx.analysis.importable(module)) return undefined;
  if (moduleInHead(ctx, module) === module) {
    return { name: module, usable: (scope) => findsModuleName(scope, module) };
  }
  const name = ctx.book.bind(ctx.analysis.module, [module]);
  if (!name) return undefined;
  addToHead(ctx, `import ${module} as ${name}`);
  return { name, usable: () => true };
}
