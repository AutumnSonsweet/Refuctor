import { readdirSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import { languageOf } from '../../src/languages.ts';
import { locateScorerWasm, scoreCode } from '../../src/score/index.ts';
import fixtures from './fixtures.json' with { type: 'json' };

const require = createRequire(import.meta.url);
const runtime = dirname(require.resolve('web-tree-sitter'));
const grammars = join(dirname(require.resolve('tree-sitter-wasms/package.json')), 'out');
const samples = join(import.meta.dirname, 'samples');

beforeAll(() => {
  locateScorerWasm((file) => join(file === 'tree-sitter.wasm' ? runtime : grammars, file));
});

describe('scorer matches the fuck-u-code CLI', () => {
  const files = readdirSync(samples).filter((f) => languageOf(f));

  it('has a fixture for every sample', () => {
    expect(Object.keys(fixtures.files).sort()).toEqual(files.sort());
  });

  for (const file of files) {
    it(file, async () => {
      const language = languageOf(file);
      if (!language) throw new Error(`no language for ${file}`);
      const report = await scoreCode(language, readFileSync(join(samples, file), 'utf8'));
      const expected = fixtures.files[file as keyof typeof fixtures.files];
      if (report.kind !== 'scored') throw new Error(`not scored: ${report.kind}`);
      expect(report.score).toBeCloseTo(expected.score, 6);
      expect(Object.fromEntries(report.metrics.map((m) => [m.name, m.score]))).toEqual(
        expected.metrics,
      );
    });
  }
});
