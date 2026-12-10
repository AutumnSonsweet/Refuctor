import { Rng } from '../engine/random.ts';
import type { FixedCall, Hint, Plan, Survey } from './types.ts';

/** Seed for generated inputs. Fixed, so every version of the same code meets the same calls. */
const VERIFY_SEED = 20170315;

const STRINGS = [
  '',
  'a',
  'abc',
  'Hello',
  'CN',
  'US',
  'Abcdef1!',
  '  spaced  ',
  '中文',
  '0',
  'null',
];
const NUMBERS = [0, 1, -1, 2, 3, 5, 7, 10, 15, 42, 99, 100, 2.5, -0.5, 1000];
/** Character classes for random strings: lower, upper, digits, symbols, other. */
const CLASSES = ['abcxyz', 'ABCXYZ', '0123789', '!#$%&*-', ' _.中é'];
/**
 * How many stray values every kit has. Plans count their calls by it, so it is the same for
 * every language.
 */
const STRAY_COUNT = 9;

/**
 * How one language builds the values the generator picks. The generator makes the same random
 * draws whatever the kit, so a seed means the same calls in every language; a kit decides only
 * what a number, a list or an object becomes.
 */
export interface ValueKit<V> {
  /** STRAY_COUNT values that reach error paths: nullish, falsy, or the wrong type. */
  readonly strays: readonly V[];
  /** A stray for one use: lists and objects are never shared between calls. */
  fresh(stray: V): V;
  number(value: number): V;
  string(value: string): V;
  boolean(value: boolean): V;
  readonly none: V;
  /** JavaScript's undefined, or whatever stands in for it. */
  readonly undefined: V;
  /** A function that returns its argument. */
  identity(): V;
  array(items: V[]): V;
  object(fields: [string, V][], hint: Extract<Hint, { t: 'object' }>): V;
  /** A fixed call's arguments, copied so one run cannot change them for the next. */
  fixed(args: readonly unknown[]): V[];
}

// How often each kind of value comes up. Changing any of these changes every generated input.
/** A number near a literal from the code, rather than a stock or random one. */
const NEAR_LITERAL = 0.4;
/** Up to here, a stock number; past it, a random one. */
const STOCK_NUMBER = 0.75;
/** A string literal from the code, then up to STOCK_STRING a stock string, else a random one. */
const LITERAL_STRING = 0.3;
const STOCK_STRING = 0.5;
/** A nested value replaced by a stray. */
const NESTED_STRAY = 0.06;
/** An object field left out. */
const MISSING_FIELD = 0.08;
/** A whole argument replaced by a stray. */
const ARGUMENT_STRAY = 0.1;
const ARRAY_LENGTHS = [0, 1, 2, 3, 3, 4, 5];

interface Literals {
  strings: readonly string[];
  numbers: readonly number[];
}

/**
 * Values to try first, one per call: every number literal in the code and its neighbours, every
 * string literal, so comparisons are tested right at their boundaries.
 */
interface Sweep {
  numbers: readonly number[];
  strings: readonly string[];
}

function sweepOf(literals: Literals): Sweep {
  const numbers = new Set<number>();
  for (const n of literals.numbers) for (const v of [n, n - 1, n + 1]) numbers.add(v);
  return { numbers: [...numbers], strings: [...literals.strings] };
}

/** Where a value comes from in one call: the sweep while it lasts, then the generator. */
interface Source<V> {
  kit: ValueKit<V>;
  rng: Rng;
  literals: Literals;
  sweep: Sweep;
  /** Index into the sweep, or -1 once it is used up. */
  slot: number;
}

function number(src: Source<unknown>): number {
  const { rng, literals, sweep, slot } = src;
  if (slot >= 0 && slot < sweep.numbers.length) return sweep.numbers[slot] as number;
  const roll = rng.next();
  if (roll < NEAR_LITERAL && literals.numbers.length) {
    return rng.pick(literals.numbers) + rng.pick([0, 0, 1, -1]);
  }
  if (roll < STOCK_NUMBER) return rng.pick(NUMBERS);
  return rng.chance(0.5) ? rng.int(200) : Math.round(rng.next() * 20000) / 100;
}

/** A random mix of a random subset of character classes, so every combination shows up. */
function randomString(rng: Rng): string {
  const classes = CLASSES.filter(() => rng.chance(0.5));
  const pool = (classes.length ? classes : CLASSES).join('');
  const length = rng.int(15);
  let out = '';
  for (let i = 0; i < length; i++) out += pool.charAt(rng.int(pool.length));
  return out;
}

function string(src: Source<unknown>): string {
  const { rng, literals, sweep, slot } = src;
  if (slot >= 0 && slot < sweep.strings.length) return sweep.strings[slot] as string;
  const roll = rng.next();
  if (roll < LITERAL_STRING && literals.strings.length) return rng.pick(literals.strings);
  if (roll < STOCK_STRING) return rng.pick(STRINGS);
  return randomString(rng);
}

/** A value that ignores the hint. Arrays and objects are fresh each time. */
function stray<V>(src: Source<V>): V {
  const { rng, kit } = src;
  const roll = rng.int(STRAY_COUNT + 2);
  if (roll === STRAY_COUNT) return kit.number(number({ ...src, slot: -1 }));
  if (roll === STRAY_COUNT + 1) return kit.string(string({ ...src, slot: -1 }));
  return kit.fresh(kit.strays[roll] as V);
}

function generate<V>(hint: Hint, src: Source<V>, depth: number): V {
  const { rng, kit } = src;
  if (depth > 0 && rng.chance(NESTED_STRAY)) return stray(src);
  const inner = { ...src, slot: -1 };
  switch (hint.t) {
    case 'number':
      return kit.number(number(src));
    case 'string':
      return kit.string(string(src));
    case 'boolean':
      return kit.boolean(rng.chance(0.5));
    case 'function':
      return kit.identity();
    case 'sized':
      return rng.chance(0.5)
        ? kit.string(string(src))
        : generate({ t: 'array', of: { t: 'any' } }, inner, depth + 1);
    case 'array': {
      const length = rng.pick(ARRAY_LENGTHS);
      return kit.array(Array.from({ length }, () => generate(hint.of, inner, depth + 1)));
    }
    case 'object': {
      const fields: [string, V][] = [];
      for (const [key, field] of Object.entries(hint.fields)) {
        if (!rng.chance(MISSING_FIELD)) fields.push([key, generate(field, src, depth + 1)]);
      }
      return kit.object(fields, hint);
    }
    case 'any':
      return depth > 2
        ? rng.pick([kit.number(0), kit.string('x'), kit.none])
        : rng.pick<() => V>([
            () => kit.number(number(src)),
            () => kit.string(string(src)),
            () => kit.boolean(rng.chance(0.5)),
            () => kit.none,
            () => kit.undefined,
            () => generate({ t: 'array', of: { t: 'number' } }, inner, depth + 1),
          ])();
  }
}

/**
 * Arguments for the call with the given index. Early calls walk through the sweep, each
 * parameter offset a little so they don't move in lockstep; later calls are random. Now and
 * then a parameter gets a stray value instead. Built from the generator alone, so both runs of
 * a comparison build identical inputs from the same seed.
 */
function generateArgs<V>(
  params: readonly Hint[],
  index: number,
  src: Omit<Source<V>, 'slot'>,
): V[] {
  const { kit, rng, sweep } = src;
  const sweepLength = Math.max(sweep.numbers.length, sweep.strings.length);
  // After the literal sweep, each parameter in turn gets each stray value once.
  const strayIndex = index - sweepLength;
  const strayTurn = strayIndex >= 0 && strayIndex < params.length * STRAY_COUNT ? strayIndex : -1;
  return params.map((hint, i) => {
    if (strayTurn >= 0 && strayTurn % params.length === i) {
      return kit.fresh(kit.strays[Math.floor(strayTurn / params.length)] as V);
    }
    if (rng.chance(ARGUMENT_STRAY)) return stray({ ...src, slot: -1 });
    const slot = index < sweepLength ? (index + i) % sweepLength : -1;
    return generate(hint, { ...src, slot }, 0);
  });
}

/** One call a plan makes. */
export interface PlannedCall<V> {
  entry: string;
  args: V[];
}

/**
 * The calls a plan makes, in order: its fixed calls, then rounds of generated ones that call
 * every entry once each. Lazy, so each call's arguments are built just before it is made.
 */
export function* callsOf<V>(plan: Plan, kit: ValueKit<V>): Generator<PlannedCall<V>> {
  if (kit.strays.length !== STRAY_COUNT) throw new Error(`a kit needs ${STRAY_COUNT} strays`);
  for (const fixed of plan.fixed) yield { entry: fixed.call, args: kit.fixed(fixed.args) };
  const rng = new Rng(plan.seed).fork('inputs');
  const literals = { strings: plan.strings, numbers: plan.numbers };
  const src = { kit, rng, literals, sweep: sweepOf(literals) };
  for (let i = 0; i < plan.callsPerEntry; i++) {
    for (const entry of plan.entries) {
      yield { entry: entry.name, args: generateArgs(entry.params, i, src) };
    }
  }
}

/**
 * The most generated calls a plan makes in all, and the fewest it makes of each entry. A big
 * file has thousands of entries and thousands of literals to sweep, which would be millions of
 * calls; past this many each entry is called less, but never fewer times than this.
 */
export const MAX_GENERATED_CALLS = 20_000;
export const MIN_CALLS_PER_ENTRY = 3;

/** Enough calls to finish both sweeps and then some random ones, within the limit for all. */
function callsFor(sweep: Sweep, maxParams: number, entries: number, extra = 60): number {
  const wanted =
    Math.max(sweep.numbers.length, sweep.strings.length) + maxParams * STRAY_COUNT + extra;
  const share = Math.floor(MAX_GENERATED_CALLS / Math.max(entries, 1));
  return Math.max(MIN_CALLS_PER_ENTRY, Math.min(wanted, share));
}

function maxParams(entries: readonly { params: readonly Hint[] }[]): number {
  return entries.reduce((max, entry) => Math.max(max, entry.params.length), 0);
}

/** How to exercise surveyed code: its entries and literals, a seed and the fixed calls first. */
export function planFor(
  survey: Extract<Survey, { ok: true }>,
  fixed: readonly FixedCall[] = [],
  seed = VERIFY_SEED,
): Plan {
  const { ok: _, ...shape } = survey;
  return {
    ...shape,
    seed,
    callsPerEntry: callsFor(sweepOf(shape), maxParams(shape.entries), shape.entries.length),
    fixed: [...fixed],
  };
}
