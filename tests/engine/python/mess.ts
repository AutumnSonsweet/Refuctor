/** Running the Python engine in tests: the whole of a level, or one transform alone. */
import { refuctorPython } from '../../../src/engine/python/index.ts';
import { PY_PIPELINE } from '../../../src/engine/python/transforms/index.ts';
import type { Level, RefuctorOptions, TransformId } from '../../../src/engine/types.ts';

export const lines = (...rows: string[]) => `${rows.join('\n')}\n`;

export const INTERN: TransformId[] = [
  'rename-lying',
  'rename-meaningless',
  'rename-style',
  'comments',
];
export const CONTRACTOR = PY_PIPELINE.contractor.map((transform) => transform.id);
export const LEGACY = PY_PIPELINE.legacy.map((transform) => transform.id);
/** The transforms only the two levels above the contractor's run. */
export const ABOVE_CONTRACTOR = PY_PIPELINE.summit
  .map((transform) => transform.id)
  .filter((id) => !CONTRACTOR.includes(id));

/**
 * Options that run one transform of a level and skip the rest. Each transform draws from a random
 * stream of its own, so alone it writes the same at every level that has it, unless it does more
 * at the higher levels.
 */
export const alone = (id: TransformId, level: Level = 'contractor'): Partial<RefuctorOptions> => ({
  level,
  skip: PY_PIPELINE[level].map((transform) => transform.id).filter((other) => other !== id),
});

/** The mess, by default the intern's with seed 1 in Chinese. */
export function mess(source: string, options: Partial<RefuctorOptions> = {}): string {
  const result = refuctorPython(source, { level: 'intern', seed: 1, locale: 'zh', ...options });
  if (!result.ok) throw new Error(result.error.message);
  return result.code;
}
