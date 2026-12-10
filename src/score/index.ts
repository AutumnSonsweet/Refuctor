/**
 * Scores one file the way fuck-u-code 2.2.2 does, using its vendored metrics. Runs in a browser
 * worker or in Node; the host says where the wasm files live.
 */

import { type LanguageId, snippetPath } from '../languages.ts';
import { MAX_SCORED_KB } from './labels.ts';
import type { RuntimeConfig } from './vendor/fuck-u-code/config/schema.ts';
import { createMetrics } from './vendor/fuck-u-code/metrics/index.ts';
import type { MetricCategory } from './vendor/fuck-u-code/metrics/types.ts';
import {
  getLanguageConfig,
  setWasmLocator,
  TreeSitterParser,
} from './vendor/fuck-u-code/parser/tree-sitter-parser.ts';
import type { Language } from './vendor/fuck-u-code/parser/types.ts';
import { calculateScore } from './vendor/fuck-u-code/scoring/index.ts';

/** The default weights fuck-u-code ships with. */
const CONFIG: RuntimeConfig = {
  metrics: {
    weights: {
      complexity: 0.32,
      duplication: 0.2,
      size: 0.18,
      structure: 0.12,
      error: 0.08,
      documentation: 0.05,
      naming: 0.05,
    },
  },
};

interface MetricScore {
  name: string;
  category: MetricCategory;
  /** 0 to 100, higher is better. */
  score: number;
}

export type ScoreReport =
  | {
      kind: 'scored';
      /** 0 to 100, higher is better, as fuck-u-code reports it. */
      score: number;
      metrics: MetricScore[];
      codeLines: number;
      commentLines: number;
      functions: number;
    }
  | { kind: 'too-large'; kilobytes: number };

/** fuck-u-code's name for each language, which picks the grammar and the rules it scores by. */
const SCORED_AS: Record<LanguageId, Language> = {
  javascript: 'javascript',
  // TSX too: fuck-u-code reads every TypeScript file with the TypeScript grammar.
  typescript: 'typescript',
  python: 'python',
  go: 'go',
};

/** The tree-sitter runtime, and the grammar of each language in SCORED_AS. */
export type WasmFile =
  | 'tree-sitter.wasm'
  | 'tree-sitter-javascript.wasm'
  | 'tree-sitter-typescript.wasm'
  | 'tree-sitter-python.wasm'
  | 'tree-sitter-go.wasm';

let located = false;
const parsers = new Map<LanguageId, Promise<TreeSitterParser>>();

/** A language's parser, initialised once even when several scores are asked for at the same time. */
function parserFor(language: LanguageId): Promise<TreeSitterParser> {
  let ready = parsers.get(language);
  if (!ready) {
    ready = (async () => {
      const config = getLanguageConfig(SCORED_AS[language]);
      if (!config) throw new Error(`fuck-u-code has no grammar config for ${language}`);
      const parser = new TreeSitterParser(SCORED_AS[language], config);
      await parser.initialize();
      return parser;
    })();
    // A failed download should not stick: the next call tries again.
    ready.catch(() => parsers.delete(language));
    parsers.set(language, ready);
  }
  return ready;
}

/** Tells the parser where to fetch its wasm files. Call once before scoring. */
export function locateScorerWasm(locate: (file: WasmFile) => string): void {
  setWasmLocator((file) => locate(file as WasmFile));
  located = true;
}

/** Kilobytes the way fuck-u-code rounds them: UTF-8 bytes / 1024, rounded. */
function sizeInKb(source: string): number {
  return Math.round(new TextEncoder().encode(source).length / 1024);
}

export async function scoreCode(language: LanguageId, source: string): Promise<ScoreReport> {
  if (!located) throw new Error('locateScorerWasm() has not been called');
  const kilobytes = sizeInKb(source);
  if (kilobytes > MAX_SCORED_KB) return { kind: 'too-large', kilobytes };

  const parseResult = await (await parserFor(language)).parse(snippetPath(language), source);
  parseResult.content = source;
  const results = createMetrics(CONFIG, SCORED_AS[language]).map((metric) =>
    metric.calculate(parseResult),
  );
  return {
    kind: 'scored',
    score: calculateScore(results, CONFIG),
    metrics: results.map((r) => ({ name: r.name, category: r.category, score: r.normalizedScore })),
    codeLines: parseResult.codeLines,
    commentLines: parseResult.commentLines,
    functions: parseResult.functions.length,
  };
}
