/**
 * THIRD_PARTY_NOTICES.md names every project whose code or files the page and the command line
 * carry, and goes out with both.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it } from 'vitest';

const notices = readFileSync('THIRD_PARTY_NOTICES.md', 'utf8');
const pkg = JSON.parse(readFileSync('package.json', 'utf8')) as {
  dependencies: Record<string, string>;
  files: string[];
};

/** A package's own runtime dependencies, as its package.json lists them. */
function dependenciesOf(name: string): string[] {
  const file = join('node_modules', name, 'package.json');
  const own = JSON.parse(readFileSync(file, 'utf8')) as { dependencies?: Record<string, string> };
  return Object.keys(own.dependencies ?? {});
}

it('names every package the page and the command line run, and what those run in turn', () => {
  const seen = new Set<string>();
  const next = Object.keys(pkg.dependencies);
  while (next.length) {
    const name = next.pop() as string;
    // Type declarations, which no build carries.
    if (seen.has(name) || name.startsWith('@types/')) continue;
    seen.add(name);
    next.push(...dependenciesOf(name));
  }
  const missing = [...seen].filter((name) => !notices.includes(`\`${name}\``));
  expect(missing).toEqual([]);
});

it('names every grammar and wasm file the page and the command line load', () => {
  const sources = [
    // The vendored scorer names the grammars of every language it scores; the page loads two.
    ...readdirSync('src', { recursive: true, encoding: 'utf8' })
      .filter((file) => file.endsWith('.ts') && !/vendor/.test(file))
      .map((file) => join('src', file)),
    'scripts/cli-assets.mjs',
  ];
  const wasm = new Set(
    sources.flatMap((file) =>
      [...readFileSync(file, 'utf8').matchAll(/tree-sitter(?:-\w+)?\.wasm/g)].map((m) => m[0]),
    ),
  );
  expect(wasm.size).toBeGreaterThan(3);
  expect([...wasm].filter((file) => !notices.includes(`\`${file}\``))).toEqual([]);
  // Pyodide's files and the Python inside them.
  expect(notices).toContain('## Pyodide');
  expect(notices).toContain('PYTHON SOFTWARE FOUNDATION LICENSE VERSION 2');
});

it('goes out with the command line', () => {
  expect(pkg.files).toContain('THIRD_PARTY_NOTICES.md');
});
