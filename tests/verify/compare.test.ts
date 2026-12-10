import { expect, it } from 'vitest';
import { unstableCalls } from '../../src/verify/compare.ts';
import type { CallTrace, RunResult } from '../../src/verify/types.ts';

const call = (result: string): CallTrace => ({
  entry: 'f',
  args: '[]',
  result,
  logs: [],
  after: '[]',
});

// Each run takes half the budget: one stopped for time is slow, not stuck.
function finished(results: readonly string[], cut = false) {
  const trace = { loadLogs: [], calls: results.map(call), ...(cut ? { cut: true as const } : {}) };
  return { ok: true as const, trace, ms: 500 } satisfies RunResult;
}

it('leaves out the calls a run of the original stopped for time never got to', () => {
  const first = finished(['a', 'b', 'c', 'd']);
  expect(unstableCalls(first, finished(['a', 'x'], true), 1000)).toEqual(new Set([1, 2, 3]));
  expect(unstableCalls(first, finished(['a', 'b', 'c', 'e']), 1000)).toEqual(new Set([3]));
});
