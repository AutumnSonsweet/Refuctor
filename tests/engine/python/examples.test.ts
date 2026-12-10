/**
 * The page's Python examples: their test cases hold under CPython, and every level keeps what
 * they do, as the page's verification checks it.
 */
import { spawnSync } from 'node:child_process';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { LEVELS, type Locale } from '../../../src/engine/index.ts';
import { refuctorPython } from '../../../src/engine/python/index.ts';
import { PYTHON_EXAMPLES } from '../../../src/examples/python.ts';
import { compareRuns } from '../../../src/verify/compare.ts';
import { planFor } from '../../../src/verify/inputs.ts';
import { localPython } from '../../../src/verify/python/local.ts';
import { surveyPython } from '../../../src/verify/python/survey.ts';
import { loadGrammar, python } from '../../helpers/python.ts';

const SEEDS = [1, 2, 3];
const LOCALES: Locale[] = ['zh', 'en'];

/** Calls each case in a fresh module of its example; the cases whose outcome differs. */
const CASES = `
import json, sys
wrong = []
for example in json.load(sys.stdin):
    module = {'__name__': 'example'}
    exec(compile(example['code'], 'example.py', 'exec'), module)
    for case in example['cases']:
        try:
            got = {'returns': module[case['call']](*case['args'])}
        except Exception as error:
            got = {'throws': type(error).__name__}
        if got != case['expect']:
            wrong.append([example['id'], case['call'], repr(got)])
print(json.dumps(wrong))
`;

describe.skipIf(!python)('the Python examples', () => {
  const host = localPython(python as string);
  beforeAll(loadGrammar);
  afterAll(() => host.close());

  it('pass their own test cases', () => {
    const run = spawnSync(python as string, ['-X', 'utf8', '-c', CASES], {
      input: JSON.stringify(PYTHON_EXAMPLES),
      encoding: 'utf8',
      timeout: 60_000,
    });
    expect(run.stderr).toBe('');
    expect(JSON.parse(run.stdout)).toEqual([]);
  });

  for (const example of PYTHON_EXAMPLES) {
    it(`${example.id} behaves the same at every level`, async () => {
      const survey = surveyPython(example.code);
      if (!survey.ok) throw new Error(survey.reason);
      const plan = planFor(
        survey,
        example.cases.map(({ call, args }) => ({ call, args })),
      );
      const original = await host.run(example.code, plan);
      if (!original.ok) throw new Error('the original never loaded');
      for (const level of LEVELS) {
        for (const locale of LOCALES) {
          for (const seed of SEEDS) {
            const result = refuctorPython(example.code, { level, seed, locale });
            if (!result.ok) throw new Error(result.error.message);
            expect(result.runs.filter((run) => run.dropped).map((run) => run.id)).toEqual([]);
            const changed = await host.run(result.code, plan);
            expect(compareRuns(original, changed, 10_000), `${level} ${locale} ${seed}`).toBe(
              undefined,
            );
          }
        }
      }
    }, 120_000);
  }
});
