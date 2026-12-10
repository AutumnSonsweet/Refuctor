import { beforeAll, describe, expect, it } from 'vitest';
import { refuctorPython } from '../../../src/engine/python/index.ts';
import { compileWithPython, loadGrammar, python, stdlibSources } from '../../helpers/python.ts';
import { expectSameNames } from './names-read.ts';

beforeAll(loadGrammar);

/** How many pieces the standard library is checked in, each one file in so many. */
const PIECES = 8;
const CASES = (['contractor', 'summit'] as const).flatMap((level) =>
  Array.from({ length: PIECES }, (_, piece) => [level, piece] as const),
);

describe.skipIf(!python)('Python messes of the whole standard library', () => {
  let files: ReturnType<typeof stdlibSources> = [];
  beforeAll(() => {
    files = stdlibSources();
  });

  // The summit runs every transform the legacy level does, and dead code after them.
  it.each(CASES)(
    'still compile and read the same names, at the %s level, piece %i',
    (level, piece) => {
      const outputs = files
        .filter((_, i) => i % PIECES === piece)
        .map(({ file, source }) => {
          const result = refuctorPython(source, { level, seed: 3, locale: 'zh' });
          if (!result.ok) return { file, source, code: source, dropped: [] };
          const dropped = result.runs.filter((run) => run.dropped).map((run) => run.id);
          return { file, source, code: result.code, dropped };
        });
      expect(outputs.length).toBeGreaterThan(0);
      expect(outputs.filter((o) => o.dropped.length)).toEqual([]);
      compileWithPython(outputs.map((o) => o.code)).forEach((verdict, i) => {
        expect(verdict, outputs[i]?.file).toBeUndefined();
      });
      for (const { file, source, code } of outputs) {
        expectSameNames(source, code, file, level === 'summit');
      }
    },
    // A summit piece takes 7-18 seconds alone, and a few times that on a machine running more.
    120_000,
  );
});
