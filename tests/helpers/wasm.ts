/** Where the wasm files the Python and Go engines load are, in node_modules. */
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import type { EngineWasm } from '../../src/snippets.ts';

const require = createRequire(import.meta.url);
const runtime = dirname(require.resolve('web-tree-sitter'));
const grammars = join(dirname(require.resolve('tree-sitter-wasms/package.json')), 'out');

export const engineWasmPath = (file: EngineWasm) =>
  join(file === 'tree-sitter.wasm' ? runtime : grammars, file);
