/**
 * Score worker: scores code the way fuck-u-code does. Kept apart from the engine worker so its
 * wasm loads in parallel. Each grammar is fetched the first time code in its language is scored.
 */
import goWasm from 'tree-sitter-wasms/out/tree-sitter-go.wasm?url';
import javascriptWasm from 'tree-sitter-wasms/out/tree-sitter-javascript.wasm?url';
import pythonWasm from 'tree-sitter-wasms/out/tree-sitter-python.wasm?url';
import typescriptWasm from 'tree-sitter-wasms/out/tree-sitter-typescript.wasm?url';
import runtimeWasm from 'web-tree-sitter/tree-sitter.wasm?url';
import type { LanguageId } from '../languages.ts';
import { locateScorerWasm, scoreCode, type WasmFile } from '../score/index.ts';
import { serve } from './rpc.ts';

const WASM: Record<WasmFile, string> = {
  'tree-sitter.wasm': runtimeWasm,
  'tree-sitter-javascript.wasm': javascriptWasm,
  'tree-sitter-typescript.wasm': typescriptWasm,
  'tree-sitter-python.wasm': pythonWasm,
  'tree-sitter-go.wasm': goWasm,
};

locateScorerWasm((file) => WASM[file]);

const api = {
  score: (language: LanguageId, source: string) => scoreCode(language, source),
};

export type ScoreApi = typeof api;

serve(api);
