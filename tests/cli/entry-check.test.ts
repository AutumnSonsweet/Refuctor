import { expect, it } from 'vitest';
import { type CallableEntry, entryCheck } from '../../src/cli/entry-calls.ts';
import type { Plan, RunResult } from '../../src/verify/types.ts';

const plan = { entries: [{ name: 'f', params: [] }] } as unknown as Plan;

/**
 * An entry whose runs, counted from 1, give the calls `results` says, refused something where a
 * result starts with `!`, or load as `loads` says.
 */
function scripted(results: (run: number) => string[], loads: (run: number) => string = () => '') {
  let runs = 0;
  return () => {
    const n = ++runs;
    const calls = results(n).map((result) => ({
      entry: 'f',
      args: '[]',
      result: result.replace(/^!/, ''),
      logs: [],
      after: '[]',
      ...(result.startsWith('!') ? { refused: true as const } : {}),
    }));
    const loadLogs = loads(n) ? [loads(n)] : [];
    return { ok: true, trace: { loadLogs, calls }, ms: 10 } satisfies RunResult;
  };
}

function checkOf(scripts: Record<string, () => RunResult>) {
  const entries: CallableEntry[] = Object.keys(scripts).map((path) => ({ path, plan }));
  return entryCheck(entries, async (entry) => (scripts[entry.path] as () => RunResult)());
}

it('leaves out the calls an original entry makes differently in two runs', async () => {
  const runs = checkOf({
    'a.js': scripted(() => ['1', '2', '3']),
    // Its second call gives the run's number: a clock, say.
    'b.js': scripted((n) => ['1', String(n), '3']),
  });
  expect(await runs.check()).toBeUndefined();
  expect(await runs.check()).toBeUndefined();
  expect(runs.report.compared).toEqual([
    { path: 'a.js', functions: 1, calls: 3, masked: 0, refused: 0 },
    { path: 'b.js', functions: 1, calls: 2, masked: 1, refused: 0 },
  ]);
});

it('leaves out the calls a run refused something, and calls no entry refused most', async () => {
  const runs = checkOf({
    // Its first call would write a file, differently in each run, and is refused that.
    'a.js': scripted((n) => [`!${n}`, '2', '3']),
    'b.js': scripted(() => ['!1', '!2', '3']),
  });
  expect(await runs.check()).toBeUndefined();
  expect(await runs.check()).toBeUndefined();
  expect(runs.report.compared).toEqual([
    { path: 'a.js', functions: 1, calls: 2, masked: 0, refused: 1 },
  ]);
  expect(runs.report.unusable).toEqual([{ path: 'b.js', reason: 'refused' }]);
});

it('learns from the original run once more what agreed with itself twice by chance', async () => {
  // The second call is the same in the first three runs, then differs: the new version's run is
  // the third, the original's once more the fourth.
  const runs = checkOf({ 'b.js': scripted((n) => ['1', n < 3 ? 'x' : String(n), '3']) });
  expect(await runs.check()).toBeUndefined();
  expect(await runs.check()).toMatchObject({ path: 'b.js', mismatch: { where: 'result' } });
  expect(await runs.check(true)).toBeUndefined();
  expect(await runs.check()).toBeUndefined();
  expect(runs.report.compared).toEqual([
    { path: 'b.js', functions: 1, calls: 2, masked: 1, refused: 0 },
  ]);
});

it('calls no entry whose original loads differently or makes most calls differently each run', async () => {
  const runs = checkOf({
    'load.js': scripted(
      () => ['1'],
      (n) => `loaded ${n}`,
    ),
    'most.js': scripted((n) => [String(n), String(n), '3']),
  });
  expect(await runs.check()).toBeUndefined();
  expect(runs.report.unusable).toEqual([
    { path: 'load.js', reason: 'unstable' },
    { path: 'most.js', reason: 'unstable' },
  ]);
});
