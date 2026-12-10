/**
 * Counts nobody reads: functions count their calls in a field of the bag (`bag.ts`) as they
 * start, `g.parseCalls.Add(1)`, and nothing ever looks. The counters are `atomic.Int64`, so
 * calls on any goroutine may count at once without a data race.
 *
 * Why it is safe: a counter's `Add` touches nothing but the counter, and the bag depends on
 * nothing, so the package initializes as before even where a variable's initializer calls a
 * function that counts. The bag's name is spelled nowhere in the package (`top-level.ts`), so
 * nothing hides it in the function. `sync/atomic` is imported under the name the file already
 * uses for it, or as `atomic`, which the package must not use for anything else.
 *
 * Left alone: files built with a Go before 1.19, which has no `atomic.Int64`, or with a Go whose
 * version is not known; functions with a directive above them (`//go:nosplit` allows no new
 * calls), and functions written on one line, which gofmt keeps so while they are short.
 */
import { shareOf } from '../../growth.ts';
import { lowerFirst, upperFirst } from '../../identifiers.ts';
import { isUsableGoName } from '../names.ts';
import { fieldOf, type GoNode, textOf } from '../tree.ts';
import { addToBag, bagFields, type Field, importStandard } from './bag.ts';
import { hasDirective } from './blocks.ts';
import { bindTopLevel, topLevelWords } from './top-level.ts';
import type { GoContext, GoTransform } from './types.ts';

/** The first Go with `atomic.Int64`. */
const ATOMIC_TYPES: readonly [number, number] = [1, 19];

/** Whether a Go version, such as `1.22` or `1.22.3`, is the one given or later. */
function isAtLeast(version: string | undefined, than: readonly [number, number]): boolean {
  const [major, minor] = (version ?? '').split('.').map(Number);
  if (major === undefined || minor === undefined || Number.isNaN(major) || Number.isNaN(minor))
    return false;
  return major > than[0] || (major === than[0] && minor >= than[1]);
}

/**
 * The functions that may count their calls: declared at top level, with a body whose brace ends
 * its line, and no directive above them.
 */
function counted(ctx: GoContext): GoNode[] {
  const { source } = ctx;
  return ctx.root.children.filter((fn) => {
    if (fn.type !== 'function_declaration' && fn.type !== 'method_declaration') return false;
    const body = fieldOf(fn, 'body');
    const open = body?.children[0];
    if (!body || open?.type !== '{' || hasDirective(source, fn)) return false;
    return source.slice(open.end, source.indexOf('\n', open.end)).trim() === '';
  });
}

/** The name of a function's counter: its name and a word for calls, never one the bag has. */
function counterName(ctx: GoContext, fn: GoNode, taken: Set<string>): string | undefined {
  const name = fieldOf(fn, 'name');
  if (!name) return undefined;
  const stem = lowerFirst(textOf(ctx.source, name));
  const words = ctx.rng.shuffle(ctx.pools.names.counters);
  const candidates = [
    ...words.map((word) => `${stem}${upperFirst(word)}`),
    ...words.map((word, i) => `${stem}${upperFirst(word)}${i + 2}`),
  ];
  const found = candidates.find((candidate) => isUsableGoName(candidate) && !taken.has(candidate));
  if (found) taken.add(found);
  return found;
}

export const writeOnly: GoTransform = {
  id: 'write-only',
  movesLines: true,
  run(ctx) {
    const words = topLevelWords(ctx);
    if (!words || !isAtLeast(ctx.goVersion, ATOMIC_TYPES)) return 0;
    const { rng, source, edits } = ctx;
    const odds = ctx.tuning.writeOnly.function * shareOf(source.length, 0.1);
    const chosen = counted(ctx).filter(() => rng.chance(odds));
    const taken = bagFields(ctx);
    const bag = ctx.bag.name ?? bindTopLevel(ctx, words, rng.shuffle(ctx.goPools.names.bags));
    if (chosen.length === 0 || !taken || !bag) return 0;
    const counters = chosen.flatMap((fn) => {
      const name = counterName(ctx, fn, taken);
      const open = fieldOf(fn, 'body')?.children[0];
      return name && open ? [{ name, open }] : [];
    });
    const atomic = counters.length > 0 && importStandard(ctx, 'sync/atomic', 'atomic');
    if (!atomic) return 0;
    for (const { name, open } of counters) edits.insert(open.end, `\n\t${bag}.${name}.Add(1)`);
    const type = `${atomic}.Int64`;
    addToBag(
      ctx,
      bag,
      counters.map(({ name }): Field => ({ name, type })),
    );
    return counters.length;
  },
};
