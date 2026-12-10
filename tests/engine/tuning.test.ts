import { describe, expect, it } from 'vitest';
import { GO_TUNING } from '../../src/engine/go/tuning.ts';
import { PY_TUNING } from '../../src/engine/python/tuning.ts';
import { TUNING } from '../../src/engine/tuning.ts';
import { LEVELS, type Level } from '../../src/engine/types.ts';

/** Every knob of a level's tuning, by its path in the table. */
function knobs(tuning: object): Map<string, number> {
  const out = new Map<string, number>();
  for (const [name, value] of Object.entries(tuning)) {
    if (typeof value === 'number') out.set(name, value);
    else
      for (const [key, inner] of Object.entries(value as Record<string, number>))
        out.set(`${name}.${key}`, inner);
  }
  return out;
}

/** Knobs that are counts rather than odds. */
const COUNTS = new Set([
  'cloneFunctions.most',
  'godFunction.most',
  'godFunction.flags',
  'lasagna.fewest',
  'relayFiles.depth',
  'uselessOps.most',
]);

/** Each engine's table, by the code it is for. */
const TABLES: [string, Readonly<Record<Level, object>>][] = [
  ['JavaScript and TypeScript', TUNING],
  ['Python', PY_TUNING],
  ['Go', GO_TUNING],
];

describe.each(TABLES)('the tuning of %s', (_, table) => {
  it('gives odds between 0 and 1, and counts of at least 1', () => {
    for (const level of LEVELS)
      for (const [knob, value] of knobs(table[level])) {
        if (COUNTS.has(knob)) expect(value, `${level} ${knob}`).toBeGreaterThanOrEqual(1);
        else expect(value >= 0 && value <= 1, `${level} ${knob}`).toBe(true);
      }
  });

  it('never goes softer at a level than at the one below it', () => {
    for (let i = 1; i < LEVELS.length; i++) {
      const below = knobs(table[LEVELS[i - 1] as Level]);
      const level = LEVELS[i] as Level;
      for (const [knob, value] of knobs(table[level]))
        expect(value, `${level} ${knob}`).toBeGreaterThanOrEqual(below.get(knob) as number);
    }
  });
});
