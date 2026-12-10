/**
 * Where the command line finds tree-sitter and the grammars of the Python and Go engines: next
 * to the build, where `build:cli` copies them, or in node_modules when it runs from the source.
 */
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { EngineWasm } from '../snippets.ts';

export function engineWasm(file: EngineWasm): string {
  const copied = fileURLToPath(new URL(`../wasm/${file}`, import.meta.url));
  if (existsSync(copied)) return copied;
  const require = createRequire(import.meta.url);
  return file === 'tree-sitter.wasm'
    ? join(dirname(require.resolve('web-tree-sitter')), file)
    : join(dirname(require.resolve('tree-sitter-wasms/package.json')), 'out', file);
}
