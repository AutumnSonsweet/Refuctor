import { expect, it } from 'vitest';
import { JAVASCRIPT_EXAMPLES } from '../../src/examples/javascript.ts';
import { compareTraces } from '../../src/verify/compare.ts';
import { runPlan } from '../../src/verify/run.ts';
import { planOf } from '../helpers/behaviour.ts';
import { nodeRealm } from '../helpers/realm.ts';

/** Small behaviour changes a buggy transform could make. Each must be caught by generated inputs alone. */
const BREAKAGES: { example: string; from: string; to: string }[] = [
  { example: 'cart', from: 'return 25;', to: 'return 26;' },
  { example: 'cart', from: "country === 'CN'", to: "country == 'CN '" },
  { example: 'cart', from: 'Math.min(coupon.value, total)', to: 'Math.max(coupon.value, total)' },
  { example: 'cart', from: 'total >= 99', to: 'total > 99' },
  { example: 'fizzbuzz', from: 'i % 15 === 0', to: 'i % 15 === 1' },
  { example: 'password', from: 'score <= 4', to: 'score < 4' },
  { example: 'paginate', from: 'current > 1', to: 'current >= 1' },
  { example: 'duration', from: "padStart(2, '0')", to: "padStart(3, '0')" },
  // Only an input of an hour or more tells these apart.
  { example: 'duration', from: 'if (h > 0)', to: 'if (h > 1)' },
  { example: 'orders', from: "status === 'pending'", to: "status !== 'paid'" },
  { example: 'temperature', from: 'celsius < 25', to: 'celsius <= 25' },
  { example: 'binary-search', from: 'return -1;', to: 'return lo;' },
  { example: 'hello', from: "'Hello, '", to: "'Hello '" },
];

for (const { example: id, from, to } of BREAKAGES) {
  it(`notices ${id}: ${from} -> ${to}`, async () => {
    const example = JAVASCRIPT_EXAMPLES.find((e) => e.id === id);
    if (!example) throw new Error(`no example ${id}`);
    expect(example.code).toContain(from);
    // The page's own plan: generated inputs alone, from the seed the page uses.
    const plan = planOf(example.code);
    const original = await runPlan(example.code, plan, nodeRealm(plan.mode));
    const broken = await runPlan(example.code.replace(from, to), plan, nodeRealm(plan.mode));
    expect(compareTraces(original, broken)).toBeDefined();
  });
}

// A factory's closure is written down like any function, so the checker calls it to see what it
// does: here a layer in front of a strict function hands it the global object for `this`.
const FACTORY = `function label(prefix, n) {
  'use strict';
  const owner = this === undefined ? 'free' : 'bound';
  return owner + ':' + prefix + n;
}
function makeLabeller(prefix) {
  const p = String(prefix);
  return function (n) {
    return label(p, n);
  };
}
`;

it('notices a change in what a returned function does', async () => {
  const plan = planOf(FACTORY);
  const original = await runPlan(FACTORY, plan, nodeRealm(plan.mode));
  const layered = FACTORY.replace('return label(p, n)', 'return _label(p, n)').concat(
    'function _label() {\n  return label.apply(this, arguments);\n}\n',
  );
  const broken = await runPlan(layered, plan, nodeRealm(plan.mode));
  expect(compareTraces(original, broken)).toBeDefined();
  const same = await runPlan(FACTORY, plan, nodeRealm(plan.mode));
  expect(compareTraces(original, same)).toBeUndefined();
});
