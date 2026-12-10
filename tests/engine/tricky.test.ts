import { expect, it } from 'vitest';
import { LEVELS, type Locale, refuctor } from '../../src/engine/index.ts';
import { expectSameBehaviour } from '../helpers/behaviour.ts';

/** Code that tempts a careless transform into changing behaviour. */
const TRICKY: Record<string, string> = {
  closureBeforeLet: `export function f(x) {
  const g = () => y;
  if (x) return 1;
  let y = x + 1;
  return g() + y;
}`,
  bigint: `export function big(a, b) {
  let s = 0n;
  s += BigInt(a ?? 0) * 2n;
  return String(s) + typeof b;
}
export function mix(a) {
  let t = 0;
  t += a * 2;
  return t;
}`,
  negativeZero: `export function neg(x) {
  let r = -0;
  r = r * x;
  return Object.is(r, -0) ? 'minus zero' : r;
}`,
  evalScope: `export function ev(a) {
  var b = a + 1;
  return eval('b');
}`,
  withScope: `function area(box) {
  var w = 0;
  with (box) {
    w = width * height;
  }
  return w;
}`,
  functionBody: `var rate = 3;
function scale(x) {
  return new Function('x', 'return x * rate')(x);
}`,
  scriptGlobals: `var counter = 0;
function inc(step) {
  counter += step === undefined ? 1 : step;
  return counter;
}
function reset() {
  counter = 0;
  return counter;
}
const twice = function (n) { return inc(n) + inc(n); };`,
  sloppyArguments: `function args(a, b) {
  a = 5;
  if (!b) return arguments[0];
  return arguments[0] + arguments.length;
}`,
  labels: `export function find(m, t) {
  let hits = 0;
  outer: for (const row of m ?? []) {
    for (const v of Array.isArray(row) ? row : []) {
      if (v === t) break outer;
      if (v < 0) continue outer;
      hits++;
    }
  }
  return hits;
}`,
  getters: `export function reads(o) {
  let count = 0;
  const probe = { get x() { count++; return o; } };
  if (probe.x && probe.x) count += 10;
  return count;
}`,
  blockFunction: `function outer(x) {
  if (x) {
    function inner() { return 1; }
    return inner();
  }
  return typeof inner;
}`,
  poolNames: `export function shadow(data, flag) {
  const tmp = data + 1;
  function inner() { return tmp + flag; }
  return inner() + typeof G;
}`,
  defaults: `export function d(a, b = a * 2) {
  return a + b;
}
export function ds({ x = 1, y } = {}, [z] = [3]) {
  return x + (y ?? 0) + z;
}`,
  classes: `export class Counter {
  constructor(n) { this.n = n; }
  inc() {
    if (this.n > 9) return this.n;
    this.n++;
    return this.n;
  }
}
export function useCounter(n) {
  const c = new Counter(n);
  c.inc();
  return [c.n, c instanceof Counter];
}`,
  asyncFn: `export async function wait(x) {
  if (!x) return 0;
  const v = await Promise.resolve(x);
  return v * 2;
}`,
  generators: `function* gen(n) {
  for (let i = 0; i < n && i < 50; i++) {
    if (i % 2) continue;
    yield i;
  }
}
export function collect(n) {
  return [...gen(n)];
}`,
  ternaryTargets: `export function tern(o, c) {
  const box = { x: 0 };
  box.x = c ? 1 : 2;
  let y;
  y = c ? 'a' : 'b';
  return [box.x, y, o];
}`,
  optional: `export function opt(o) {
  if (o?.a ?? o?.b) return o?.a?.length;
  return -1;
}`,
  closuresInLoops: `export function closures(n) {
  const fns = [];
  for (let i = 0; i < n; i++) {
    if (i > 5) break;
    fns.push(() => i);
  }
  return fns.map((f) => f());
}`,
  recursion: `export function fact(n) {
  if (!(n > 1)) return 1;
  if (n > 20) return Infinity;
  return n * fact(n - 1);
}`,
  identity: `export function same(a) {
  return helper === helper && [helper].includes(helper) ? helper(a) : null;
}
function helper(a) {
  const b = a;
  return b;
}`,
  thisBinding: `export function callWith(o) {
  function getX() { return this && this.x; }
  return getX.call(o);
}`,
  switches: `export function sw(x) {
  switch (x) {
    case 1: {
      if (x > 0) break;
      return 'never';
    }
    case 2:
      return 'two';
  }
  return 'other';
}`,
  varHoisting: `export function hoist(a) {
  if (a) return v;
  var v = 2;
  return v;
}`,
  mutation: `export function push(list, item) {
  if (!Array.isArray(list)) return 0;
  list.push(item);
  return list.length;
}`,
  randomAndTime: `export function roll(n) {
  const r = Math.random();
  if (n > 3) return Date.now();
  return Math.floor(r * 100) + n;
}`,
};

const LOCALES: Locale[] = ['zh', 'en'];
const SEEDS = [1, 2, 3, 4, 5];

for (const [name, code] of Object.entries(TRICKY)) {
  it(`keeps behaviour: ${name}`, () =>
    expectSameBehaviour(code, { levels: LEVELS, locales: LOCALES, seeds: SEEDS }));
}

it.each([
  ['evalScope', ["eval('b')", 'var b = ']],
  ['withScope', ['with (box)', 'var w = 0', 'return w;']],
  ['functionBody', ["'return x * rate'", 'var rate = 3', 'function scale(x)']],
])('leaves code that reads names at run time unrenamed: %s', (name, kept) => {
  for (const seed of SEEDS) {
    const result = refuctor(TRICKY[name] as string, { level: 'summit', seed, locale: 'zh' });
    if (!result.ok) throw new Error(result.error.message);
    for (const text of kept) expect(result.code).toContain(text);
  }
});

it('keeps JSX component names usable as tags', () => {
  const code = `export function App() { return <Button label="x" />; }
function Button(props) { return props.label; }`;
  for (const seed of SEEDS) {
    const result = refuctor(code, { level: 'summit', seed, locale: 'en' });
    if (!result.ok) throw new Error(result.error.message);
    expect(result.code).toContain('<Button');
    expect(result.code).toMatch(/function Button\(/);
  }
});

it('keeps renamed script functions reachable by their old names', () => {
  for (const seed of SEEDS) {
    const result = refuctor(TRICKY.scriptGlobals as string, {
      level: 'intern',
      seed,
      locale: 'zh',
    });
    if (!result.ok) throw new Error(result.error.message);
    expect(result.code).toMatch(/var counter = 0/);
  }
});

it('reports a syntax error with its position', () => {
  const result = refuctor('function (', { level: 'intern', seed: 1, locale: 'zh' });
  expect(result.ok).toBe(false);
  if (!result.ok) expect(result.error.line).toBe(1);
});

it('gives the same output for the same seed', () => {
  const code = TRICKY.recursion as string;
  const a = refuctor(code, { level: 'contractor', seed: 42, locale: 'zh' });
  const b = refuctor(code, { level: 'contractor', seed: 42, locale: 'zh' });
  expect(a).toEqual(b);
});
