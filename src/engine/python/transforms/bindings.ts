/**
 * Which Python variables the renames may touch, and how a rename keeps what callers see.
 *
 * Kept as they are: anything in a class body (attributes are reached by name), imports, classes,
 * decorated definitions (decorators may register or read names), tests that runners find by
 * name, special names, lambda parameters, and the first parameter of a method. At module level
 * only functions are renamed, and only ones a single plain `def` binds; module variables are
 * the module's interface.
 */
import type { Scope, Variable } from '../scopes.ts';
import { fieldOf, type PyNode, textOf, walk } from '../tree.ts';
import { firstInBody } from './blocks.ts';
import type { PyContext } from './types.ts';

type Binding = Variable['bindings'][number];

/** Every variable of the file, scope by scope in source order. */
export function allVariables(ctx: PyContext): Variable[] {
  return ctx.analysis.all.flatMap((scope) => [...scope.variables.values()]);
}

/** The definition, when a variable is a function bound by one `def` and nothing else. */
function definitionOf(variable: Variable): PyNode | undefined {
  const [binding, ...rest] = variable.bindings;
  return rest.length === 0 && binding?.kind === 'function' ? binding.definition : undefined;
}

export function isFunctionVariable(variable: Variable): boolean {
  return variable.bindings.some((binding) => binding.kind === 'function');
}

function isDecorated(definition: PyNode | undefined): boolean {
  return definition?.parent?.type === 'decorated_definition';
}

/** Whether a function is defined right in a class body, decorated or not. */
function isMethod(fn: PyNode): boolean {
  const statement = fn.parent?.type === 'decorated_definition' ? fn.parent : fn;
  return statement.parent?.type === 'block' && statement.parent.parent?.type === 'class_definition';
}

/** A parameter that callers may pass by keyword, so its name is part of the signature. */
function keywordParameter(variable: Variable): Binding | undefined {
  return variable.bindings.find(
    (b) => b.parameter?.kind === 'positional' || b.parameter?.kind === 'keyword-only',
  );
}

/**
 * Whether the only use of a parameter is a copy into a local at the top of the body, which an
 * earlier rename put there, then maybe a `del` of it: copying it once more would only add a step.
 */
function isCopied(variable: Variable, parameter: Binding): boolean {
  const [copy, ...rest] = variable.occurrences.filter((node) => node !== parameter.node);
  const assignment = copy?.parent;
  return (
    assignment?.type === 'assignment' &&
    fieldOf(assignment, 'right') === copy &&
    fieldOf(assignment, 'left')?.type === 'identifier' &&
    rest.length <= 1 &&
    rest.every((node) => node.parent?.type === 'delete_statement')
  );
}

/**
 * Whether a parameter copied into a local must let go of what it holds right after: when the body
 * rebinds or deletes it, what was passed may be freed there, and its `__del__` run, which the
 * parameter would put off to the end of the call. Not the first, where `super()` or `__class__`
 * may read it, as `super()` would fail with it deleted.
 */
function letsGo(variable: Variable, parameter: Binding, source: string): boolean {
  if (!variable.bindings.some((binding) => binding !== parameter)) return false;
  if (!parameter.parameter?.first) return true;
  let shown = false;
  walk(variable.scope.node, (node) => {
    shown ||= node.type === 'identifier' && ['super', '__class__'].includes(textOf(source, node));
  });
  return !shown;
}

export function mayRename(variable: Variable): boolean {
  const { scope, bindings } = variable;
  if (variable.fixed || bindings.length === 0) return false;
  if (scope.kind === 'class' || scope.kind === 'lambda') return false;
  if (bindings.some((b) => b.kind === 'import' || b.kind === 'class' || isDecorated(b.definition)))
    return false;
  if (isFunctionVariable(variable) && variable.name.startsWith('test')) return false;
  if (bindings.some((b) => b.parameter?.first && isMethod(scope.node))) return false;
  const parameter = keywordParameter(variable);
  if (parameter && (variable.occurrences.length < 2 || isCopied(variable, parameter))) return false;
  if (scope.kind !== 'module') return true;
  const declaredGlobal = variable.occurrences.some((n) => n.parent?.type === 'global_statement');
  return definitionOf(variable) !== undefined && !declaredGlobal;
}

/** The names this pass's renames gave functions, for the qualified names of what they hold. */
const given = new WeakMap<Variable, string>();

/**
 * The qualified name Python gives a function of the name, `outer.<locals>.inner` or
 * `Shop.total.<locals>.part`, with the names its enclosing functions have now. Only functions and
 * classes enclose it (`namePutBack`).
 */
function qualifiedName(ctx: PyContext, variable: Variable, name: string): string {
  let qualified = name;
  for (let scope = variable.scope; scope.kind !== 'module'; scope = scope.parent as Scope) {
    const holder = ctx.analysis.variableAt.get(fieldOf(scope.node, 'name') as PyNode) as Variable;
    qualified =
      scope.kind === 'function'
        ? `${given.get(holder) ?? holder.name}.<locals>.${qualified}`
        : `${holder.name}.${qualified}`;
  }
  return qualified;
}

/** What a qualified name was before any rename: the first name of the deepest renamed part. */
function firstQualifiedName(kept: ReadonlyMap<string, string>, name: string): string {
  let best = '';
  for (const now of kept.keys()) {
    const inside = name === now || name.startsWith(`${now}.`);
    if (inside && now.length > best.length) best = now;
  }
  return best ? kept.get(best) + name.slice(best.length) : name;
}

/**
 * Notes the rename of a function whose name `keep-names.ts` puts back, under its qualified name
 * now: what it was first, and the same for every function inside it, whose qualified names
 * change with it.
 */
function noteKeptName(ctx: PyContext, variable: Variable, before: string, name: string): void {
  const was = qualifiedName(ctx, variable, before);
  const now = qualifiedName(ctx, variable, name);
  given.set(variable, name);
  const kept = ctx.keptNames;
  const first = firstQualifiedName(kept, was);
  for (const [key, value] of [...kept]) {
    if (key !== was && !key.startsWith(`${was}.`)) continue;
    kept.delete(key);
    kept.set(now + key.slice(was.length), value);
  }
  kept.set(now, first);
}

/**
 * Notes a copy of a module-level function whose name `keep-names.ts` puts back: the copy gets the
 * first name of the function it copies, and the functions inside it theirs.
 */
export function noteKeptCopy(ctx: PyContext, original: string, copy: string): void {
  const kept = ctx.keptNames;
  for (const [key, value] of [...kept]) {
    if (key.startsWith(`${original}.`)) kept.set(copy + key.slice(original.length), value);
  }
  kept.set(copy, firstQualifiedName(kept, original));
}

/**
 * Renames through the name book, trying each candidate in turn, and returns the new name, or
 * undefined if none was free. What callers see stays as it was:
 * - A parameter that may be passed by keyword keeps its name in the signature, and the body
 *   copies it into a local with the new name first thing, and deletes it where the body would
 *   rebind or delete it (`letsGo`).
 * - A module-level function stays reachable under its first name, bound right after the
 *   definition, for code that imports it or calls it by name.
 * - A function of a file that reads function names gets its first name back where Python keeps
 *   it, `__name__`, `__qualname__` and its code's, once all transforms are done (`keep-names.ts`).
 */
export function renameTo(
  variable: Variable,
  candidates: readonly string[],
  ctx: PyContext,
): string | undefined {
  const parameter = keywordParameter(variable);
  const before = variable.name;
  const name = ctx.book.rename(variable, candidates, ctx.edits, parameter?.node);
  if (!name) return undefined;
  ctx.renamed.add(name);
  if (variable.scope.kind === 'module' && ctx.merged.delete(before)) ctx.merged.add(name);
  if (variable.nameRead) noteKeptName(ctx, variable, before, name);
  if (parameter) {
    const release = letsGo(variable, parameter, ctx.source) ? `; del ${before}` : '';
    firstInBody(ctx.source, ctx.edits, variable.scope.node, `${name} = ${before}${release}`);
  }
  // A name the transforms gave is nobody else's: no code outside can know it.
  const definition = variable.scope.kind === 'module' ? definitionOf(variable) : undefined;
  if (definition && ctx.analysis.isInterface(before)) {
    ctx.edits.statementAfter(definition, `# ${ctx.pools.comments.alias}`);
    ctx.edits.statementAfter(definition, `${before} = ${name}`);
  }
  return name;
}
