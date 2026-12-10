/**
 * Copy-paste functions, Go's way: a function gets a copy of a function of the file as a closure
 * at the top of its body, `parse_v2 := func(s string) (int, error) { ... }`, and calls the copy
 * instead of the original here and there. Only local names are new, so no other file of the
 * package can clash with them, and fuck-u-code counts the duplication.
 *
 * Why it is safe:
 * - The copy is a function literal with the original's parameters, results and body. At the top
 *   of the caller, before anything of its body is declared, its free names mean what they mean
 *   at package level, as long as the caller's parameters, type parameters, results and receiver
 *   are named none of the names the original spells.
 * - A call of the copy runs what a call of the original does; a recursive call in the copy calls
 *   the original, which does the same. Only direct calls are redirected, and at least one, so
 *   the copy is used.
 *
 * Left alone: methods and generic functions (a function literal has no receiver and no type
 * parameters), functions with a directive above them, and functions with a raw string or block
 * comment over several lines, whose text the copy's indentation would change. No copy goes into
 * a function with a directive or a goto, and no call in a closure calls a copy: the closure
 * would capture it, and the runtime package, for one, allows no closure on the heap. Nor does a
 * call on a line gofmt lines up with its neighbours, which a longer name would move.
 *
 * Only in the standard library can a call of a copy differ: the compiler puts code of its own in
 * place of some of its functions (intrinsics), and internal/runtime/maps reads what its own
 * return in a form their Go bodies do not.
 */
import { shareOf } from '../../growth.ts';
import { walk } from '../../tree-sitter.ts';
import { lineStart } from '../lines.ts';
import { isUsableGoName } from '../names.ts';
import type { Scope, Variable } from '../scopes.ts';
import { fieldOf, type GoNode, NAME_TYPES, namedChildren, textOf } from '../tree.ts';
import {
  declarationAround,
  functionAround,
  hasDirective,
  holdsVerbatim,
  isStatement,
  mayResize,
} from './blocks.ts';
import type { GoContext, GoTransform } from './types.ts';

/** The names a node spells. */
function spelled(source: string, node: GoNode): Set<string> {
  const names = new Set<string>();
  walk(node, (inner) => {
    if (NAME_TYPES.has(inner.type)) names.add(textOf(source, inner));
  });
  return names;
}

/** A function of the file that can be copied, and its direct calls in other functions. */
interface Donor {
  readonly fn: GoNode;
  readonly variable: Variable;
  readonly callers: Map<GoNode, GoNode[]>;
}

function donors(ctx: GoContext): Donor[] {
  const { source, root } = ctx;
  const found: Donor[] = [];
  for (const fn of root.children) {
    const name = fn.type === 'function_declaration' ? fieldOf(fn, 'name') : undefined;
    const variable = name && ctx.analysis.package.variables.get(textOf(source, name));
    if (!name || !variable || variable.declaration !== name || !fieldOf(fn, 'body')) continue;
    if (fieldOf(fn, 'type_parameters') || !isUsableGoName(variable.name)) continue;
    if (hasDirective(source, fn) || holdsVerbatim(source, fn)) continue;
    const callers = new Map<GoNode, GoNode[]>();
    for (const occurrence of variable.occurrences) {
      const call = occurrence.parent;
      if (call?.type !== 'call_expression' || fieldOf(call, 'function') !== occurrence) continue;
      const caller = declarationAround(occurrence);
      if (!caller || caller === fn || !fieldOf(caller, 'body')) continue;
      // A closure inside the caller would capture the copy, and go to the heap with it.
      if (functionAround(occurrence) !== caller || hasDirective(source, caller)) continue;
      const calls = callers.get(caller);
      if (calls) calls.push(occurrence);
      else callers.set(caller, [occurrence]);
    }
    if (callers.size > 0) found.push({ fn, variable, callers });
  }
  return found;
}

/** Whether a function has a goto anywhere in it. */
function hasGoto(fn: GoNode): boolean {
  let found = false;
  walk(fn, (node) => {
    if (node.type === 'goto_statement') found = true;
  });
  return found;
}

/** The scope of a function's parameters, results and body. */
function scopeOf(ctx: GoContext, fn: GoNode): Scope | undefined {
  return ctx.analysis.all.find((scope) => scope.kind === 'function' && scope.node === fn);
}

export const cloneFunctions: GoTransform = {
  id: 'clone-functions',
  movesLines: true,
  run(ctx) {
    const { source, rng, edits, book } = ctx;
    const scale = shareOf(source.length, 0.6);
    const odds = ctx.tuning.cloneFunctions;
    let changes = 0;
    for (const { fn, variable, callers } of donors(ctx)) {
      const names = spelled(source, fn);
      const params = fieldOf(fn, 'parameters') as GoNode;
      const body = fieldOf(fn, 'body') as GoNode;
      let copies = 0;
      for (const [caller, calls] of callers) {
        if (copies >= 2 || !rng.chance(odds.caller * scale)) continue;
        const scope = scopeOf(ctx, caller);
        const callerBody = fieldOf(caller, 'body') as GoNode;
        const first = namedChildren(callerBody).find(isStatement);
        if (!scope || !first || !ctx.edits.startsLine(first) || hasGoto(caller)) continue;
        // Not on a line gofmt lines up with its neighbours, where a longer name would move them.
        const movable = calls.filter((call) => mayResize(ctx, call));
        if (movable.length === 0) continue;
        // The caller's parameters, results and receiver, seen where the copy goes, would hide
        // what it reads; what the body declares comes after it.
        const seen = [...scope.variables.values()].filter((v) => v.from <= first.start);
        if (seen.some((v) => names.has(v.name))) continue;
        const candidates = [
          ...rng.shuffle(ctx.pools.suffixes).map((suffix) => variable.name + suffix),
          `${variable.name}2`,
          `${variable.name}Copy`,
        ];
        const copy = book.bind(scope, candidates);
        if (!copy) continue;
        const redirected = movable.filter((_, i) => i === 0 || rng.chance(odds.redirect));
        for (const call of redirected) edits.replace(call.start, call.end, copy);
        // A top-level function's statements are a tab in; a label starts its line.
        const signature = source.slice(params.start, body.start).trimEnd();
        const deeper = `func${signature} ${textOf(source, body)}`
          .split('\n')
          .map((line, i) => (i === 0 || line === '' ? line : `\t${line}`))
          .join('\n');
        edits.insert(lineStart(source, first.start), `\t${copy} := ${deeper}\n`);
        copies++;
        changes += redirected.length;
      }
    }
    return changes;
  },
};
