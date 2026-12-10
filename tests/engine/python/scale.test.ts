/** Big Python files: the engine's and the survey's time grows with the file, not its square. */
import { beforeAll, expect, it } from 'vitest';
import { refuctorPython } from '../../../src/engine/python/index.ts';
import type { Level } from '../../../src/engine/types.ts';
import { surveyPython } from '../../../src/verify/python/survey.ts';
import { loadGrammar } from '../../helpers/python.ts';

beforeAll(loadGrammar);

/** A module of many small functions of a few shapes, about 330 characters each. */
function bigModule(count: number): string {
  const parts: string[] = [];
  for (let i = 0; i < count; i++) {
    parts.push(`def step${i}(items, limit=None):
    total = 0
    cap = limit if isinstance(limit, int) else ${i % 7}
    seen = {}
    for item in items:
        if not isinstance(item, int):
            continue
        if item in seen:
            continue
        seen[item] = True
        total += item * ${(i % 5) + 1}
    label = "step${i}:" + str(total)
    return [total, label, total > cap]
`);
  }
  return parts.join('\n\n');
}

/**
 * Refuctors the code at the level and gives the processor time it took: the time this process
 * spent, which other test files running beside it do not stretch the way they stretch the time
 * on the clock.
 */
function timed(code: string, level: Level): number {
  const started = process.cpuUsage();
  const result = refuctorPython(code, { level, seed: 3, locale: 'zh' });
  const { user, system } = process.cpuUsage(started);
  const ms = (user + system) / 1000;
  const where = `${level}, ${code.length} characters`;
  if (!result.ok) throw new Error(result.error.message);
  expect(
    result.runs.filter((r) => r.dropped),
    where,
  ).toEqual([]);
  expect(ms, where).toBeLessThan(60_000);
  return ms;
}

it('handles big modules at every level in time that grows with the size', () => {
  // Paid for here, so the first file timed does not pay for the compiler warming up.
  timed(bigModule(40), 'summit');
  const files = [300, 600].map(bigModule);
  expect(files[0]?.length).toBeGreaterThan(90_000);
  const sums = [0, 0];
  for (const level of ['intern', 'contractor', 'legacy', 'summit'] as const)
    files.forEach((code, i) => {
      sums[i] = (sums[i] ?? 0) + timed(code, level);
    });
  // Work that grows with the file for every name or scope would take four times as long.
  const [small = 0, big = 0] = sums;
  expect(big / small).toBeLessThan(3);
}, 300_000);

it('surveys a module of thousands of functions in time that grows with the size', () => {
  const module = (count: number) =>
    Array.from({ length: count }, (_, i) => `def f${i}(x):\n    return len(x) + int(${i})\n`).join(
      '\n',
    );
  const time = (code: string) => {
    const started = process.cpuUsage();
    const survey = surveyPython(code);
    const { user, system } = process.cpuUsage(started);
    expect(survey.ok && survey.entries.length).toBeGreaterThan(0);
    return (user + system) / 1000;
  };
  time(module(200));
  const [small, big] = [3000, 6000].map((count) => time(module(count)));
  expect((big ?? 0) / (small ?? 1)).toBeLessThan(3);
}, 120_000);
