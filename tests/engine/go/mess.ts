/** Running the Go engine in tests: the whole of a level, or one transform alone. */
import { expect } from 'vitest';
import { refuctorGoFile } from '../../../src/engine/go/index.ts';
import { GO_PIPELINE } from '../../../src/engine/go/transforms/index.ts';
import type { Level, Locale, RefuctorOptions, TransformId } from '../../../src/engine/types.ts';
import { go, gofmt } from '../../helpers/go.ts';

export const lines = (...rows: string[]) => `${rows.join('\n')}\n`;

/** Every seed of a sweep, in both locales. */
export const SWEEP = Array.from({ length: 30 }, (_, i) => ({
  seed: i + 1,
  locale: (i % 2 ? 'en' : 'zh') as Locale,
}));

/**
 * Options that run one transform of a level and skip the rest. Each transform draws from a random
 * stream of its own, so alone it writes the same at every level that has it.
 */
export const alone = (id: TransformId, level: Level = 'contractor'): Partial<RefuctorOptions> => ({
  level,
  skip: GO_PIPELINE[level].map((transform) => transform.id).filter((other) => other !== id),
});

/** The Go version the files of the tests are built with, unless a test says otherwise. */
export const GO_VERSION = '1.22';

/**
 * The mess of a file, by default the intern's with seed 1 in Chinese, in a package whose other
 * files declare `packageNames` and spell nothing else, built with Go 1.22. No transform may fail.
 */
export function mess(
  source: string,
  options: Partial<RefuctorOptions> = {},
  packageNames?: ReadonlySet<string>,
): string {
  const names = packageNames ?? new Set<string>();
  const result = refuctorGoFile(
    source,
    { level: 'intern', seed: 1, locale: 'zh', ...options },
    'main.go',
    { names, readsLines: false, words: names, version: GO_VERSION },
  );
  if (!result.ok) throw new Error(result.error.message);
  expect(result.failed).toEqual([]);
  return result.code;
}

/** The messes of the whole sweep, each once. */
export function messes(
  source: string,
  options: Partial<RefuctorOptions> = {},
  packageNames?: ReadonlySet<string>,
): Set<string> {
  return new Set(SWEEP.map((sweep) => mess(source, { ...options, ...sweep }, packageNames)));
}

/** Where Go runs, that every mess is as gofmt formats it. */
export function expectFormatted(codes: Iterable<string>): void {
  if (!go) return;
  for (const code of codes) expect(gofmt(code)).toBe(code);
}
