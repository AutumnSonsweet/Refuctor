import { expect } from 'vitest';
import { type Level, type Locale, type RefuctorOptions, refuctor } from '../../src/engine/index.ts';
import { toJavaScript } from '../../src/engine/strip.ts';
import type { ScriptLanguage } from '../../src/engine/types.ts';
import { compareTraces } from '../../src/verify/compare.ts';
import { planFor } from '../../src/verify/inputs.ts';
import { runPlan } from '../../src/verify/run.ts';
import { type SurveyOptions, survey } from '../../src/verify/survey.ts';
import type { FixedCall, Plan } from '../../src/verify/types.ts';
import { nodeRealm } from './realm.ts';

/** The plan the page would use for code the test knows can be surveyed. */
export function planOf(
  code: string,
  fixed: readonly FixedCall[] = [],
  options: SurveyOptions = {},
): Plan {
  const surveyed = survey(code, options);
  if (!surveyed.ok) throw new Error(`cannot survey: ${surveyed.reason}`);
  return planFor(surveyed, fixed);
}

/** The code as the sandbox gets it: TypeScript runs with its types stripped. */
export function runnable(code: string, language: ScriptLanguage = 'javascript'): string {
  if (language === 'javascript') return code;
  const stripped = toJavaScript(code);
  if (!stripped.ok) throw new Error(`cannot strip the types: ${stripped.problem}`);
  return stripped.code;
}

export interface Grid {
  levels: readonly Level[];
  locales: readonly Locale[];
  seeds: readonly number[];
}

/**
 * Refuctors the code at every level, locale and seed of the grid, and expects each version to
 * keep every transform and to behave exactly like the original.
 */
export async function expectSameBehaviour(
  code: string,
  { levels, locales, seeds }: Grid,
  fixed: readonly FixedCall[] = [],
  {
    skip,
    language = 'javascript',
  }: Pick<RefuctorOptions, 'skip'> & { language?: ScriptLanguage } = {},
): Promise<void> {
  const plan = planOf(code, fixed, { language });
  const original = await runPlan(runnable(code, language), plan, nodeRealm(plan.mode));
  expect(original.loadError).toBeUndefined();
  for (const level of levels) {
    for (const locale of locales) {
      for (const seed of seeds) {
        const options: RefuctorOptions = { level, seed, locale, ...(skip && { skip }) };
        const result = refuctor(code, options, language);
        if (!result.ok) throw new Error(result.error.message);
        const where = `${level} ${locale} seed ${seed}`;
        expect(
          result.runs.filter((run) => run.dropped && !skip?.includes(run.id)).map((run) => run.id),
          where,
        ).toEqual([]);
        const changed = await runPlan(runnable(result.code, language), plan, nodeRealm(plan.mode));
        expect(compareTraces(original, changed), `${where}\n${result.code}`).toBeUndefined();
      }
    }
  }
}
