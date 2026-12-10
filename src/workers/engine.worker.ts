/**
 * Engine worker: runs the engines off the main thread, the messing up and the reading of the
 * source the verifier needs. Project mode, with its zip and .gitignore code, loads the first time
 * the page opens a project; the Python and Go engines, with tree-sitter, the first time code may
 * be in their language.
 */

import goGrammar from 'tree-sitter-wasms/out/tree-sitter-go.wasm?url';
import pythonGrammar from 'tree-sitter-wasms/out/tree-sitter-python.wasm?url';
import runtimeWasm from 'web-tree-sitter/tree-sitter.wasm?url';
import { toJavaScript } from '../engine/strip.ts';
import type { FileResult, RefuctorOptions } from '../engine/types.ts';
import { type Entry, PAGE_LIMITS } from '../files/project.ts';
import { type LanguageId, languageOf } from '../languages.ts';
import {
  type EngineWasm,
  goProjectEngine,
  identifyCode,
  locateEngineWasm,
  pythonProjectEngine,
  SNIPPET_ENGINES,
} from '../snippets.ts';
import { moving, serve } from './rpc.ts';

// The same files the score worker fetches, so the browser downloads them once.
const WASM: Record<EngineWasm, string> = {
  'tree-sitter.wasm': runtimeWasm,
  'tree-sitter-python.wasm': pythonGrammar,
  'tree-sitter-go.wasm': goGrammar,
};
locateEngineWasm((file) => WASM[file]);

const api = {
  detect: identifyCode,
  refuctor: async (language: LanguageId, source: string, options: RefuctorOptions) =>
    (await SNIPPET_ENGINES[language]()).refuctor(source, options),
  survey: async (language: LanguageId, source: string) =>
    (await SNIPPET_ENGINES[language]()).survey(source),
  /** TypeScript with its types stripped, for the sandbox to run. */
  toJavaScript: async (source: string) => toJavaScript(source),
  /** A zip's files. The page hands over the file itself, so that only the worker reads its bytes. */
  unzip: async (file: Blob) => {
    const { unzip } = await import('../files/zip.ts');
    const unzipped = unzip(new Uint8Array(await file.arrayBuffer()), PAGE_LIMITS);
    return unzipped.ok
      ? moving(
          unzipped,
          unzipped.entries.map((e) => e.bytes.buffer),
        )
      : unzipped;
  },
  refuctorProject: async (entries: readonly Entry[], options: RefuctorOptions) => {
    const has = (language: LanguageId) => entries.some((e) => languageOf(e.path) === language);
    const [{ refuctorEntries }, python, go] = await Promise.all([
      import('../files/web-project.ts'),
      has('python') ? pythonProjectEngine() : undefined,
      has('go') ? goProjectEngine() : undefined,
    ]);
    return refuctorEntries(entries, options, {
      ...(python ? { python } : {}),
      ...(go ? { go } : {}),
    });
  },
  zipProject: async (folder: string, entries: readonly Entry[], files: readonly FileResult[]) => {
    const [{ zip }, { filesToZip }] = await Promise.all([
      import('../files/zip.ts'),
      import('../files/web-project.ts'),
    ]);
    const zipped = zip(folder, filesToZip(entries, files));
    return moving(zipped, [zipped.buffer]);
  },
};

export type EngineApi = typeof api;

serve(api);
