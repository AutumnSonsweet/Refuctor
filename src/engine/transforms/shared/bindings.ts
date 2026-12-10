import traverse, { type Binding, type NodePath, type Scope } from '@babel/traverse';
import * as t from '@babel/types';
import { NameBook } from '../../names.ts';
import { inDecorator } from '../../typescript.ts';
import type { TransformContext } from '../types.ts';
import { isScriptTop } from './scope-rules.ts';

/** A name book for one transform's run over a file. */
export function bookFor(ctx: TransformContext): NameBook {
  return new NameBook(ctx.project.globals, ctx.typed);
}

/**
 * Every binding in the file a transform may change, scope by scope in source order: none that a
 * decorator declares or reads, as decorators stay exactly as written. The scopes are those Babel
 * built when it last read the program's paths, found by a walk of the plain nodes: a walk of the
 * paths would meet the same scopes in the same order, at several times the cost.
 *
 * A class's own scope holds its name, copied from the scope around it; a `declare class` has
 * none there, so its scope holds the name with nothing in it.
 */
export function allBindings(program: NodePath<t.Program>): Binding[] {
  const scopes = new Set<Scope>([program.scope]);
  let decorated = false;
  t.traverseFast(program.node, (node) => {
    if (t.isDecorator(node)) {
      decorated = true;
      return t.traverseFast.skip;
    }
    const scope = t.isScopable(node) ? traverse.cache.scope.get(node) : undefined;
    if (scope) scopes.add(scope);
    return undefined;
  });
  const bindings: Binding[] = [];
  for (const scope of scopes)
    for (const binding of Object.values(scope.bindings))
      if (binding && !(decorated && binding.referencePaths.some(inDecorator)))
        bindings.push(binding);
  return bindings;
}

/** A named function: a declaration, a function bound to a variable, or a named expression. */
export function isFunctionBinding(binding: Binding): boolean {
  const path = binding.path;
  if (binding.kind === 'hoisted') return path.isFunctionDeclaration();
  if (path.isVariableDeclarator()) {
    const init = path.node.init;
    return t.isFunctionExpression(init) || t.isArrowFunctionExpression(init);
  }
  return binding.kind === 'local' && path.isFunctionExpression();
}

/**
 * Renames through the name book, trying each candidate in turn, a binding the scope rules let a
 * transform rename (`rulesFor`). Returns the new name, or undefined if none was free. At the top
 * of a classic script the binding keeps its first name too, as an alias at the end of the file,
 * for code that runs later: other scripts, inline ones and `onclick` attributes.
 *
 * Where tsc refuses names nobody reads, it still lets some go unread when they start with `_`:
 * parameters, catch and loop variables, and names a destructuring takes apart. Such a name that
 * nothing reads keeps its `_`.
 */
export function renameTo(
  binding: Binding,
  candidates: readonly string[],
  book: NameBook,
  ctx: TransformContext,
): string | undefined {
  const unread =
    ctx.refused.size > 0 &&
    binding.identifier.name.startsWith('_') &&
    binding.referencePaths.length === 0;
  const names = unread ? candidates.map((c) => (c.startsWith('_') ? c : `_${c}`)) : candidates;
  const before = binding.identifier.name;
  const name = names.find((candidate) => book.rename(binding, candidate));
  if (!name) return undefined;
  ctx.renamed.add(binding.identifier);
  // The alias keeps its name, and reads the binding's latest: Babel's scopes do not know of it
  // until the next transform, and a class's binding comes up twice, from its own scope too.
  const read = ctx.aliased.get(binding.identifier);
  if (read) read.name = name;
  else if (isScriptTop(binding, ctx)) {
    const kind = binding.kind === 'let' || binding.kind === 'const' ? binding.kind : 'var';
    const old = t.identifier(before);
    const now = t.identifier(name);
    const alias = t.variableDeclaration(kind, [t.variableDeclarator(old, now)]);
    t.addComment(alias, 'leading', ` ${ctx.pools.comments.alias}`, true);
    // Onto the end of the program's own list, not through its path: Babel would renumber every
    // path it holds of the program for each alias, and a big script has thousands. Nothing walks
    // the program while names change, and the next transform reads it afresh.
    (binding.scope.path as NodePath<t.Program>).node.body.push(alias);
    ctx.fixed.add(old);
    ctx.aliased.set(binding.identifier, now);
  }
  return name;
}
