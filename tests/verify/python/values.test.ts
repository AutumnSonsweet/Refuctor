import { describe, expect, it } from 'vitest';
import { callsOf, planFor } from '../../../src/verify/inputs.ts';
import { PY_VALUES } from '../../../src/verify/python/values.ts';
import type { Hint } from '../../../src/verify/types.ts';

const shape = { ok: true as const, mode: 'module' as const, strings: ['US'], numbers: [3] };

describe('Python arguments', () => {
  it('come from the same draws as JavaScript ones, so plans count the same calls', () => {
    const plan = planFor({ ...shape, entries: [{ name: 'f', params: [{ t: 'any' }] }] });
    const calls = [...callsOf(plan, PY_VALUES)];
    expect(calls.length).toBe(plan.callsPerEntry);
    expect(calls.map((call) => call.args[0])).toContainEqual({ $: 'nan' });
  });

  it('build objects with attributes or dicts, as the code reads their fields', () => {
    const fields: Record<string, Hint> = { price: { t: 'number' } };
    const entries = [
      { name: 'byKey', params: [{ t: 'object', fields } satisfies Hint] },
      { name: 'byAttribute', params: [{ t: 'object', fields, attributes: true } satisfies Hint] },
    ];
    const plan = planFor({ ...shape, entries });
    /** The tags of the arguments that hold a price, by entry. */
    const tags = new Map<string, Set<string>>();
    for (const { entry, args } of callsOf(plan, PY_VALUES)) {
      const arg = args[0] as { $?: string; items?: [string, unknown][] } | null;
      if (!arg?.items?.some(([key]) => key === 'price')) continue;
      tags.set(entry, (tags.get(entry) ?? new Set()).add(arg.$ ?? ''));
    }
    expect(tags).toEqual(
      new Map([
        ['byKey', new Set(['dict'])],
        ['byAttribute', new Set(['ns'])],
      ]),
    );
  });

  it('take fixed calls as plain data, with undefined as None', () => {
    expect(PY_VALUES.fixed([1, 'a', undefined, Number.NaN, [true], { k: null }])).toEqual([
      1,
      'a',
      null,
      { $: 'nan' },
      [true],
      { $: 'dict', items: [['k', null]] },
    ]);
  });

  it('stay the same for a plan, so every version meets the same calls', () => {
    const hints: Hint[] = [
      { t: 'number' },
      { t: 'string' },
      { t: 'array', of: { t: 'object', fields: { a: { t: 'number' } }, attributes: true } },
      { t: 'function' },
      { t: 'any' },
    ];
    const plan = planFor({ ...shape, entries: [{ name: 'f', params: hints }] });
    const calls = [...callsOf(plan, PY_VALUES)].map((call) => JSON.stringify(call.args));
    expect({ count: calls.length, first: calls.slice(0, 6) }).toMatchSnapshot();
  });
});
