// Copies what the command line needs besides its compiled code into dist-cli: the Python runner,
// which local.ts finds next to itself, and the wasm files the Python and Go engines load, which
// engine-wasm.ts finds in dist-cli/wasm. Run after `tsc -p tsconfig.cli.json`.
import { copyFileSync, mkdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';

const require = createRequire(import.meta.url);
const root = join(import.meta.dirname, '..');
const out = join(root, 'dist-cli');

const grammars = join(dirname(require.resolve('tree-sitter-wasms/package.json')), 'out');
const copies = [
  [join(root, 'src/verify/python/runner.py'), join(out, 'verify/python/runner.py')],
  [
    join(dirname(require.resolve('web-tree-sitter')), 'tree-sitter.wasm'),
    join(out, 'wasm/tree-sitter.wasm'),
  ],
  ...['tree-sitter-python.wasm', 'tree-sitter-go.wasm'].map((file) => [
    join(grammars, file),
    join(out, 'wasm', file),
  ]),
];
for (const [from, to] of copies) {
  mkdirSync(dirname(to), { recursive: true });
  copyFileSync(from, to);
}
