import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { MAX_GENERATED_CALLS, MIN_CALLS_PER_ENTRY, planFor } from '../../src/verify/inputs.ts';
import { runPlan } from '../../src/verify/run.ts';
import type { Entry, Hint, Plan } from '../../src/verify/types.ts';
import { planOf } from '../helpers/behaviour.ts';
import { nodeRealm } from '../helpers/realm.ts';

const ANY: Hint = { t: 'any' };

const ENTRIES: Entry[] = [
  {
    name: 'f',
    params: [{ t: 'number' }, { t: 'string' }, { t: 'boolean' }, { t: 'function' }, { t: 'sized' }],
  },
  {
    name: 'g',
    params: [
      { t: 'array', of: { t: 'number' } },
      {
        t: 'object',
        fields: { a: { t: 'number' }, b: { t: 'string' }, c: { t: 'array', of: ANY } },
      },
      ANY,
    ],
  },
  { name: 'h', params: [] },
];

const shape = { ok: true as const, mode: 'script' as const, entries: ENTRIES };

/**
 * Plans whose generated arguments must never change: the same seed has to mean the same calls
 * in every version, or a page and a command line of different versions would disagree.
 */
const PLANS: Record<string, Plan> = {
  'every kind of hint': planFor({ ...shape, strings: ['US', 'abc'], numbers: [3, 10, 2.5] }),
  'no literals, another seed': planFor({ ...shape, strings: [], numbers: [] }, [], 7),
  'fixed calls first': planFor({ ...shape, strings: ['x'], numbers: [1] }, [
    { call: 'f', args: [1, 'x', true, null, [1]] },
    { call: 'g', args: [[2], { a: 1 }, undefined] },
  ]),
  'a surveyed example': planOf(
    [
      'function total(items, rate) {',
      '  if (items.length > 3 && rate > 0.5) return items.map((i) => i.price * rate);',
      '  return items.filter(Boolean).length + (rate === "VIP" ? 10 : 0);',
      '}',
    ].join('\n'),
  ),
};

const NOOP_CODE = 'function f() {}\nfunction g() {}\nfunction h() {}\nfunction total() {}\n';

describe('the number of generated calls', () => {
  const many = (entries: number, literals: number) =>
    planFor({
      ...shape,
      entries: Array.from({ length: entries }, (_, i) => ({ name: `f${i}`, params: [ANY, ANY] })),
      strings: [],
      numbers: Array.from({ length: literals }, (_, i) => i * 10),
    });

  it('sweeps every literal of a long function', () => {
    const plan = many(1, 3000);
    expect(plan.callsPerEntry).toBeGreaterThan(9000);
    expect(plan.callsPerEntry).toBeLessThanOrEqual(MAX_GENERATED_CALLS);
  });

  it('stays within the limit for a file of thousands of functions, and calls each a few times', () => {
    for (const entries of [800, 4000, 26_000]) {
      const plan = many(entries, 4000);
      expect(plan.callsPerEntry).toBeGreaterThanOrEqual(MIN_CALLS_PER_ENTRY);
      const total = plan.callsPerEntry * entries;
      if (entries * MIN_CALLS_PER_ENTRY <= MAX_GENERATED_CALLS) {
        expect(total).toBeLessThanOrEqual(MAX_GENERATED_CALLS);
      } else {
        expect(plan.callsPerEntry).toBe(MIN_CALLS_PER_ENTRY);
      }
    }
  });
});

describe('generated inputs', () => {
  for (const [name, plan] of Object.entries(PLANS)) {
    it(`stay the same for ${name}`, async () => {
      const trace = await runPlan(NOOP_CODE, plan, nodeRealm('script'));
      const calls = trace.calls.map((call) => `${call.entry}${call.args}`);
      const digest = createHash('sha256').update(calls.join('\n')).digest('hex');
      expect({ count: calls.length, first: calls.slice(0, 8), digest }).toMatchSnapshot();
    });
  }
});
