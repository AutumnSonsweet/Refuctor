/**
 * What the page needs to put a score into words: fuck-u-code's level names, metric names,
 * comments and size limit. Kept apart from index.ts so the page does not bundle the parser.
 */
export {
  LEVEL_NAMES,
  METRIC_NAMES,
  qualityLevel,
  scoreComment,
} from './vendor/fuck-u-code/report/levels.ts';

/** Files above this size are skipped by fuck-u-code instead of scored. */
export const MAX_SCORED_KB = 500;
