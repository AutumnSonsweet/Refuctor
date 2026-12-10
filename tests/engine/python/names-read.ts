import { expect } from 'vitest';
import { analyze } from '../../../src/engine/python/analysis.ts';
import { parsePython } from '../../../src/engine/python/parse.ts';
import { nameOf } from '../../../src/engine/python/scopes.ts';
import type { RefuctorOptions } from '../../../src/engine/types.ts';

/** Names read but bound nowhere in the file: builtins, and any a rename lost. */
function unboundNames(source: string): string[] {
  const parsed = parsePython(source);
  if (!parsed.ok) throw new Error(parsed.error.message);
  const analyzed = analyze(parsed.source, parsed.root);
  if (!analyzed.ok) throw new Error(analyzed.error.message);
  return [...new Set(analyzed.analysis.unbound.map((n) => nameOf(parsed.source, n)))].sort();
}

/** Every name some scope of the file binds. */
function boundNames(source: string): Set<string> {
  const parsed = parsePython(source);
  if (!parsed.ok) throw new Error(parsed.error.message);
  const analyzed = analyze(parsed.source, parsed.root);
  if (!analyzed.ok) throw new Error(analyzed.error.message);
  return new Set(analyzed.analysis.all.flatMap((scope) => [...scope.variables.keys()]));
}

/**
 * Whether the options run dead-code, whose copies may read what their original found around it,
 * a local of the function it was in, which is no longer around.
 */
export const copies = (options: Partial<RefuctorOptions>) =>
  options.level === 'summit' && !options.skip?.includes('dead-code');

/**
 * Builtins a transform may start to use, having checked that nothing in the file binds them: the
 * detours' and idioms' helpers, what a hand-stepped loop calls and catches, and the types a lying
 * hint names.
 */
const ADDED_BUILTINS = new Set([
  ...['bool', 'len', 'object', 'range', 'type', 'Exception'],
  ...['iter', 'next', 'StopIteration'],
  ...['int', 'str', 'float', 'list', 'dict', 'tuple', 'set', 'bytes'],
]);

/**
 * Expects the mess to read every name the original read, and nothing new but those builtins, or,
 * with dead code that never runs, names something in the mess binds.
 */
export function expectSameNames(source: string, code: string, label: string, dead = false): void {
  const before = unboundNames(source);
  const bound = dead ? boundNames(code) : new Set<string>();
  const after = unboundNames(code).filter(
    (name) => before.includes(name) || !(ADDED_BUILTINS.has(name) || bound.has(name)),
  );
  expect(after, label).toEqual(before);
}
