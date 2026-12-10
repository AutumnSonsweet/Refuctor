import { expect, it } from 'vitest';
import {
  LEVELS as ALL_LEVELS,
  type Level,
  type Locale,
  pipelineFor,
  refuctor,
  SCRIPT_TRANSFORM_IDS,
  type ScriptLanguage,
  type TransformId,
} from '../../src/engine/index.ts';
import { JAVASCRIPT_EXAMPLES } from '../../src/examples/javascript.ts';
import { expectSameBehaviour } from '../helpers/behaviour.ts';

/** Code that tempts the legacy and summit transforms into changing behaviour. */
const TRICKY: Record<string, string> = {
  deepMutualRecursion: `function isEven(n) {
  if (n === 0) return true;
  return isOdd(n - 1);
}
function isOdd(n) {
  if (n === 0) return false;
  return isEven(n - 1);
}
export function parity(n) {
  const k = typeof n === 'number' && n >= 0 && n < 4000 ? Math.floor(n) : 3999;
  return isEven(k);
}`,
  hoistedClash: `var total = 5;
function double(x) {
  var total = x * 2;
  return total;
}
function addTotal(y) {
  return total + y;
}
export function run(v) {
  return [double(v), addTotal(v)];
}`,
  temporalDeadZone: `const log = [];
try {
  log.push(square(2));
} catch (e) {
  log.push(e.name);
}
const square = (x) => x * x;
const cube = (x) => x * x * x;
export function both(n) {
  return [square(n), cube(n), log.join()];
}`,
  argumentsAndThis: `function sum() {
  let s = 0;
  for (let i = 0; i < arguments.length; i++) s += arguments[i];
  return s;
}
function count(a, b) {
  return arguments.length;
}
function whoAmI() {
  return this === undefined ? 'nobody' : typeof this;
}
export function useArgs(a, b) {
  return [sum(a, b, 3), count(a), count(a, b, 1), whoAmI(), whoAmI.call({})];
}`,
  constructors: `function Point(x) {
  this.x = x;
}
function label(p) {
  return 'P' + p.x;
}
function shout(s) {
  return String(s).toUpperCase();
}
export function pt(x) {
  return shout(label(new Point(x)));
}`,
  recursionAndThrow: `function walk(node, depth) {
  let count = 1;
  const kids = Array.isArray(node) ? node : [];
  for (const k of kids) count += walk(k, depth + 1);
  return count + depth * 0;
}
export function size(tree) {
  return walk(tree, 0);
}
function risky(n) {
  let acc = n;
  if (n > 2) throw new Error('big');
  return acc * 2;
}
export function guarded(n) {
  let total = 0;
  try {
    total = risky(n);
  } catch (e) {
    total = -1;
  }
  return total + n;
}`,
  closures: `export function counters(n) {
  const fns = [];
  for (let i = 0; i < 3; i++) {
    let v = i * n;
    fns.push(() => v);
  }
  let later = n;
  const read = () => later;
  later = later + 1;
  return [fns.map((f) => f()), read()];
}`,
  reentryThroughGetter: `export function reenter(n) {
  let before = typeof n === 'number' && n < 6 ? n : 0;
  const obj = { get v() { return before > 0 ? reenter(before - 1) : 0; } };
  const mid = obj.v;
  let after = before * 10;
  return [before, mid, after];
}`,
  destructuring: `export function shapes(a, b) {
  let x = a;
  let y = b;
  [x, y] = [y, x];
  ({ x, y } = { x: x, y: y });
  const point = { x, y };
  let z;
  return [point, z, x === point.x];
}`,
  reuse: `export function steps(a) {
  const price = Number(a) * 3;
  console.log('price', price);
  const label = 'p' + a;
  console.log(label);
  let index = label.length;
  const out = index + 1;
  return out;
}`,
  varsBeforeDeclaration: `export function hoisted(flag) {
  const seen = typeof later;
  if (flag) {
    var later = 1;
  }
  for (var i = 0; i < 2; i++) {
    var last = i;
  }
  return [seen, later, i, last];
}`,
  generatorsAndAsync: `function* count(n) {
  let i = 0;
  while (i < 3 && i < n) yield i++;
}
export function listed(n) {
  return [...count(n)];
}
export async function later(x) {
  let y = await Promise.resolve(x);
  return y === undefined ? 'none' : y;
}`,
  labels: `export function find(grid, target) {
  let hits = 0;
  outer: for (const row of Array.isArray(grid) ? grid : []) {
    for (const cell of Array.isArray(row) ? row : []) {
      if (cell === target) break outer;
      hits++;
    }
  }
  return hits;
}
function helper(v) {
  label: {
    if (v) break label;
    return 'no';
  }
  return 'yes';
}
export function useHelper(v) {
  return helper(v);
}`,
  scriptGlobals: `var hits = 0;
function bump(n) {
  hits += typeof n === 'number' ? n : 1;
  return hits;
}
function twice(n) {
  return bump(n) + bump(n);
}
function reset() {
  hits = 0;
  return hits;
}`,
  methods: `class Cart {
  constructor() {
    this.items = [];
  }
  add(price) {
    let p = Number(price) || 0;
    this.items.push(p);
    return this.items.length;
  }
  total() {
    let sum = 0;
    for (const p of this.items) sum += p;
    return sum;
  }
}
export function shop(a, b) {
  const cart = new Cart();
  cart.add(a);
  cart.add(b);
  return cart.total();
}`,
  prototypeWords: `const isWord = /^w+$/,
  tag = 'x',
  check = function (constructor) {
    let toString = String(constructor);
    const valueOf = toString.length;
    return isWord.test(toString) ? tag + valueOf : tag;
  };
export function words(hasOwnProperty) {
  const __proto__ = { a: 1 };
  return [check(hasOwnProperty), Object.keys({ __proto__ }), __proto__.a];
}`,
  nestedGroups: `function outer(x) {
  function a(p) { return p + 1; }
  function b(p) { return p * 2; }
  console.log(a(x) + b(x));
}
function other(y) { return y - 1; }
function third(y) { return y * 3; }`,
  shadowedInBlock: `export function f(x) {
  let b = 1;
  x += b;
  {
    let a = 2, b = 3;
    x += a + b;
  }
  return x;
}`,
  protoShorthand: `export function words(x) {
  const __proto__ = { a: 1 };
  const k = Object.keys({ __proto__ });
  return [k.length, __proto__.a, x];
}`,
  strictScript: `'use strict';
function area(w, h) {
  let a = w * h;
  return a;
}
function perimeter(w, h) {
  let p = 2 * (w + h);
  return p;
}`,
};

const LEVELS: Level[] = ['legacy', 'summit'];
const LOCALES: Locale[] = ['zh', 'en'];
const SEEDS = [1, 2, 3, 4, 5, 6];

for (const [name, code] of Object.entries(TRICKY)) {
  it(`keeps behaviour: ${name}`, () =>
    expectSameBehaviour(code, { levels: LEVELS, locales: LOCALES, seeds: SEEDS }));
}

// The whole pipeline can hide a transform's bug: an earlier one renames or rewrites the code it
// trips on. Each transform alone gets every tricky case and every example.
for (const id of pipelineFor('summit')) {
  it(`keeps behaviour with ${id} alone`, async () => {
    const only = { skip: pipelineFor('summit').filter((other) => other !== id) };
    for (const code of [...Object.values(TRICKY), ...JAVASCRIPT_EXAMPLES.map((e) => e.code)]) {
      await expectSameBehaviour(
        code,
        { levels: ['summit'], locales: ['en'], seeds: [1, 2, 3] },
        [],
        only,
      );
    }
  });
}

it('runs every JavaScript transform at summit, and each level includes the one before', () => {
  expect([...pipelineFor('summit')].sort()).toEqual([...SCRIPT_TRANSFORM_IDS].sort());
  for (let i = 1; i < ALL_LEVELS.length; i++) {
    const before = pipelineFor(ALL_LEVELS[i - 1] as Level);
    const level = pipelineFor(ALL_LEVELS[i] as Level);
    expect(
      before.filter((id) => !level.includes(id)),
      ALL_LEVELS[i],
    ).toEqual([]);
  }
});

it('fires every legacy and summit transform somewhere in the examples', () => {
  const fired = new Set<TransformId>();
  for (const example of JAVASCRIPT_EXAMPLES) {
    for (const seed of [1, 2, 3]) {
      const result = refuctor(example.code, { level: 'summit', seed, locale: 'en' });
      if (!result.ok) throw new Error(result.error.message);
      for (const run of result.runs) if (run.changes > 0) fired.add(run.id);
    }
  }
  // The examples have no variables that could share a slot; the tricky cases cover that one.
  const expected: TransformId[] = [
    'god-function',
    'lasagna',
    'global-bag',
    'write-only',
    'discarded-calls',
    'dead-code',
    'clone-functions',
  ];
  expect(expected.filter((id) => !fired.has(id))).toEqual([]);
});

it('grows summit output to about twenty times, under the size cap', () => {
  for (const example of JAVASCRIPT_EXAMPLES) {
    const result = refuctor(example.code, { level: 'summit', seed: 4, locale: 'zh' });
    if (!result.ok) throw new Error(result.error.message);
    const growth = result.code.length / example.code.length;
    expect(growth, example.id).toBeGreaterThan(8);
    expect(growth, example.id).toBeLessThan(40);
  }
});

function firesSomewhere(code: string, id: TransformId, level: Level = 'legacy'): boolean {
  return [1, 2, 3, 4, 5, 6, 7, 8].some((seed) => {
    const result = refuctor(code, { level, seed, locale: 'en' });
    return result.ok && result.runs.some((run) => run.id === id && run.changes > 0);
  });
}

it('merges functions into one switch', () => {
  const code = `function add(a, b) {
  return a + b;
}
function mul(a, b) {
  return a * b;
}
export function calc(x) {
  return [add(x, 1), mul(x, 2)];
}`;
  expect(firesSomewhere(code, 'god-function')).toBe(true);
  const result = refuctor(code, { level: 'legacy', seed: 1, locale: 'en' });
  expect(result.ok && /switch \(/.test(result.code)).toBe(true);
});

it('reuses a variable once the previous one is done', () => {
  expect(firesSomewhere(TRICKY.reuse as string, 'reuse-variables')).toBe(true);
});

it('keeps recursion out of the merged function', () => {
  const result = refuctor(TRICKY.deepMutualRecursion as string, {
    level: 'summit',
    seed: 1,
    locale: 'en',
  });
  if (!result.ok) throw new Error(result.error.message);
  // isEven and isOdd call each other directly, never through a layer or doAll.
  expect(result.runs.find((run) => run.id === 'god-function')?.changes).toBe(0);
});

it('copies an anonymous default export as dead code like any other function', () => {
  const code = `export default function () {
  let a = 1;
  return a + 2;
}
export function g(x) {
  if (x > 1) { return x * 2; }
  return x;
}
`;
  let copies = 0;
  for (const seed of [1, 2, 3]) {
    const result = refuctor(code, { level: 'summit', seed, locale: 'en' });
    if (!result.ok) throw new Error(result.error.message);
    expect(result.runs.filter((run) => run.dropped)).toEqual([]);
    copies += result.runs.find((run) => run.id === 'dead-code')?.changes ?? 0;
  }
  expect(copies).toBeGreaterThan(0);
});

/**
 * A file of many small exported functions of different shapes, about 230 characters each.
 * Typed, it is TypeScript, and a type names every function.
 */
function bigFile(count: number, typed = false): string {
  const T = (type: string) => (typed ? type : '');
  const parts: string[] = [];
  for (let i = 0; i < count; i++) {
    parts.push(`export function step${i}(items${T(': unknown')}, limit${T('?: number')}) {
  let total${T(': number')} = 0;
  const cap = typeof limit === 'number' ? limit : ${i % 7};
  for (const item of Array.isArray(items) ? items : []) {
    if (typeof item !== 'number') continue;
    if (total > cap * 100) break;
    total += item * ${(i % 5) + 1};
  }
  const label = 'step${i}:' + total;
  return { total, label, even: total % 2 === 0 };
}
const keep${i}${T(`: typeof step${i}`)} = step${i};`);
  }
  parts.push(`export function runAll(items${T(': unknown')}) {
  return [${Array.from({ length: count }, (_, i) => `keep${i}(items, ${i % 4})`).join(', ')}].length;
}`);
  return parts.join('\n');
}

/**
 * Refuctors the code at the level, checks the result, and gives the processor time it took: the
 * time this process spent, which other test files running beside it do not stretch the way they
 * stretch the time on the clock.
 */
function timed(code: string, level: Level, language: ScriptLanguage): number {
  const started = process.cpuUsage();
  const result = refuctor(code, { level, seed: 3, locale: 'zh' }, language);
  const { user, system } = process.cpuUsage(started);
  const ms = (user + system) / 1000;
  if (!result.ok) throw new Error(result.error.message);
  const where = `${language} ${level}, ${code.length} characters`;
  expect(
    result.runs.filter((r) => r.dropped),
    where,
  ).toEqual([]);
  expect(result.code.length, where).toBeLessThan(500_000);
  expect(ms, where).toBeLessThan(15_000);
  return ms;
}

it('handles big files at every level in time that grows with the size, TypeScript as well', () => {
  // Paid for here, so the first file timed does not pay for the compiler warming up.
  for (const language of ['javascript', 'typescript'] as const)
    timed(bigFile(20, language === 'typescript'), 'summit', language);
  // Below summit, which grows every file to the same cap, by language: each level's time for
  // the file and for one twice as big, measured in turns.
  const times = { javascript: [0, 0], typescript: [0, 0] };
  for (const [language, sums] of Object.entries(times) as [ScriptLanguage, number[]][]) {
    const files = [260, 520].map((count) => bigFile(count, language === 'typescript'));
    expect(files[0]?.length).toBeGreaterThan(50_000);
    for (const level of ALL_LEVELS)
      files.forEach((code, i) => {
        const ms = timed(code, level, language);
        if (level !== 'summit') sums[i] = (sums[i] ?? 0) + ms;
      });
  }
  // Work that grows with the file for every name or call would take four times as long.
  for (const [language, [small = 0, big = 0]] of Object.entries(times))
    expect(big / small, language).toBeLessThan(3);
  // Types cost a little more to keep right, not a multiple: a rename that missed its index of
  // type uses would walk the whole file, every time.
  expect(times.typescript[1]).toBeLessThan((times.javascript[1] ?? 0) * 1.5 + 1000);
}, 240_000);
