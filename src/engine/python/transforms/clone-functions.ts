/**
 * Copy-paste functions, as the JavaScript transform makes them: some calls to a module-level
 * function get a copy of their own, `total_v2`, `total_final`, `total_copy`, defined right after
 * the original. Only direct calls are redirected, so no code can tell the copies apart, and
 * fuck-u-code counts the duplication. In a file that reads function names, a copy gets the first
 * name of the function it copies back (`keep-names.ts`), so what it logs or raises reads the same.
 */
import { shareOf } from '../../growth.ts';
import { fieldOf, hasToken, isDocstring, type PyNode, statementsOf, textOf } from '../tree.ts';
import { noteKeptCopy } from './bindings.ts';
import {
  copiesExactly,
  directCalls,
  gapAfter,
  isGenerator,
  isOpened,
  lineEnd,
  moduleFunctions,
} from './module-functions.ts';
import type { PyContext, PyTransform } from './types.ts';

/** Statements that branch or loop, which make even a one-statement function worth a copy. */
const LOGIC = new Set([
  'if_statement',
  'for_statement',
  'while_statement',
  'try_statement',
  'with_statement',
  'match_statement',
]);

/** Two statements or more besides the docstring, or one that branches or loops. */
function hasLogic(source: string, body: PyNode): boolean {
  const statements = statementsOf(body).filter((s) => !isDocstring(source, s));
  const [first, second] = statements;
  return second !== undefined || (first !== undefined && LOGIC.has(first.type));
}

/** A function worth copying, and its direct calls. */
interface Target {
  readonly fn: PyNode;
  readonly calls: PyNode[];
  /** Whether its name is put back, and so must be its copies'. */
  readonly named: boolean;
}

/**
 * Module-level functions that one plain `def` binds, not async and not a generator, that nothing
 * opens up or finds by name, called directly at least once, with some logic in them. Tests keep
 * their one copy, since a runner would collect a second.
 */
function targets(ctx: PyContext): Target[] {
  const out: Target[] = [];
  for (const { variable, fn } of moduleFunctions(ctx, true)) {
    const body = fieldOf(fn, 'body');
    if (!body || !hasLogic(ctx.source, body)) continue;
    if (hasToken(fn, 'async') || isGenerator(fn) || !copiesExactly(fn)) continue;
    if (isOpened(variable, ctx.source)) continue;
    const calls = directCalls(variable);
    if (calls.length > 0) out.push({ fn, calls, named: variable.nameRead === true });
  }
  return out;
}

export const cloneFunctions: PyTransform = {
  id: 'clone-functions',
  run(ctx) {
    const { source, rng, edits, book } = ctx;
    const module = ctx.analysis.module;
    const odds = ctx.tuning.cloneFunctions;
    const scale = shareOf(source.length, 0.6);
    let changes = 0;
    for (const { fn, calls, named } of targets(ctx)) {
      const name = fieldOf(fn, 'name') as PyNode;
      const original = book.bareName(textOf(source, name));
      const copies: string[] = [];
      for (const call of calls) {
        if (copies.length >= odds.most || !rng.chance(odds.copy * scale)) continue;
        const candidates = [
          ...rng.shuffle(ctx.pools.suffixes).map((suffix) => original + suffix),
          `${original}2`,
          `${original}_new`,
          `${original}_copy`,
        ];
        const copy = book.bind(module, candidates);
        if (!copy) continue;
        copies.push(source.slice(fn.start, name.start) + copy + source.slice(name.end, fn.end));
        edits.replace(call.start, call.end, copy);
        if (named) noteKeptCopy(ctx, textOf(source, name), copy);
        changes++;
      }
      const end = lineEnd(source, fn.end);
      const gap = gapAfter(source, end);
      for (const copy of copies) edits.insert(end, `${gap}${copy}`);
    }
    return changes;
  },
};
