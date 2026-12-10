import { expect, describe as group, it } from 'vitest';
import { LEVELS, type Locale, refuctor } from '../src/engine/index.ts';
import type { ScriptLanguage } from '../src/engine/types.ts';
import { EXAMPLES } from '../src/examples/index.ts';
import { PAGE_EXAMPLES } from '../src/examples/page.ts';
import { LANGUAGE_IDS } from '../src/languages.ts';
import { canonical } from '../src/verify/canonical.ts';
import { runPlan } from '../src/verify/run.ts';
import { expectSameBehaviour, planOf, runnable } from './helpers/behaviour.ts';
import { nodeRealm } from './helpers/realm.ts';

const SEEDS = [1, 2, 3];
const LOCALES: Locale[] = ['zh', 'en'];
/** The languages the engine messes up, and so whose examples it must keep working. */
const ENGINE_LANGUAGES: ScriptLanguage[] = ['javascript', 'typescript'];
const ENGINE_EXAMPLES = ENGINE_LANGUAGES.flatMap((language) =>
  EXAMPLES[language].map((example) => ({ language, example })),
);

for (const { language, example } of ENGINE_EXAMPLES) {
  group(`${language}/${example.id}`, () => {
    const fixed = example.cases.map(({ call, args }) => ({ call, args }));
    const plan = planOf(example.code, fixed, { language });

    it('passes its own test cases', async () => {
      const trace = await runPlan(runnable(example.code, language), plan, nodeRealm(plan.mode));
      expect(trace.loadError).toBeUndefined();
      expect(trace.loadLogs).toEqual(
        (example.logs ?? []).map((line) => `log:${canonical([line])}`),
      );
      example.cases.forEach((testCase, i) => {
        const expected =
          'returns' in testCase.expect
            ? canonical({ ok: testCase.expect.returns })
            : canonical({ threw: testCase.expect.throws });
        expect(trace.calls[i]?.result, `case ${i}: ${testCase.call}`).toBe(expected);
      });
    });

    for (const level of LEVELS) {
      for (const locale of LOCALES) {
        it(`behaves the same at ${level} (${locale})`, () =>
          expectSameBehaviour(
            example.code,
            { levels: [level], locales: [locale], seeds: SEEDS },
            fixed,
            { language },
          ));
      }
    }
  });
}

it('never comments out an exact copy of the line below', () => {
  for (const { language, example } of ENGINE_EXAMPLES) {
    for (const seed of [1, 2, 3, 4, 5, 6, 7, 8]) {
      const result = refuctor(example.code, { level: 'intern', seed, locale: 'en' }, language);
      if (!result.ok) throw new Error(result.error.message);
      const lines = result.code.split('\n').map((line) => line.trim());
      lines.forEach((line, i) => {
        const next = lines[i + 1];
        if (line.startsWith('// ') && next)
          expect(line.slice(3), `${example.id} seed ${seed}`).not.toBe(next);
      });
    }
  }
});

it('gives every language examples, each with an id of its own in that language', () => {
  for (const language of LANGUAGE_IDS) {
    const ids = EXAMPLES[language].map((e) => e.id);
    expect(ids.length, language).toBeGreaterThan(0);
    expect(new Set(ids).size, language).toBe(ids.length);
  }
});

it('gives no two examples the same title, as the closed menu shows only the title', () => {
  for (const locale of ['zh', 'en'] as const) {
    const titles = LANGUAGE_IDS.flatMap((language) =>
      EXAMPLES[language].map((e) => e.title[locale]),
    );
    expect(new Set(titles).size, locale).toBe(titles.length);
  }
});

group('the page', () => {
  it('lists the examples it opens, in the order of EXAMPLES', async () => {
    for (const language of LANGUAGE_IDS) {
      const set = PAGE_EXAMPLES[language];
      const all = typeof set.examples === 'function' ? await set.examples() : set.examples;
      expect(all, language).toEqual(EXAMPLES[language]);
      const titles = all.map(({ id, title }) => ({ id, title }));
      expect(
        set.menu.map(({ id, title }) => ({ id, title })),
        language,
      ).toEqual(titles);
    }
  });
});
