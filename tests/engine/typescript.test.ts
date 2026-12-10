import { expect, it } from 'vitest';
import { parseSnippet, programPath } from '../../src/engine/ast.ts';
import { LEVELS, type Locale, refuctor } from '../../src/engine/index.ts';
import { expectSameBehaviour } from '../helpers/behaviour.ts';
import { TSX, TYPED } from './typed-fixtures.ts';

const SEEDS = [1, 2, 3];
const LOCALES: Locale[] = ['zh', 'en'];

for (const [name, code] of Object.entries(TYPED)) {
  it(`keeps behaviour: ${name}`, () =>
    expectSameBehaviour(code, { levels: LEVELS, locales: LOCALES, seeds: SEEDS }, [], {
      language: 'typescript',
    }));
}

it('reads TSX when it is not plain TypeScript', () => {
  const result = refuctor(TSX, { level: 'summit', locale: 'en', seed: 1 }, 'typescript');
  expect(result.ok && result.code).toContain('<span title=');
});

it('messes up a file with a declared class as much as any other', () => {
  const result = refuctor(
    TYPED.declaredClass as string,
    { level: 'summit', locale: 'en', seed: 1 },
    'typescript',
  );
  if (!result.ok) throw new Error(result.error.message);
  expect(result.runs.filter((run) => run.dropped)).toEqual([]);
});

it('keeps TypeScript as TypeScript', () => {
  const result = refuctor(
    TYPED.generics as string,
    { level: 'summit', locale: 'en', seed: 1 },
    'typescript',
  );
  if (!result.ok) throw new Error(result.error.message);
  expect(result.code).toContain('class Stack<T>');
  expect(result.code).toMatch(/: readonly T\[\]/);
});

it('runs every mess of a single file on TypeScript', () => {
  const ids = new Set<string>();
  for (const code of Object.values(TYPED))
    for (const seed of SEEDS) {
      const result = refuctor(code, { level: 'summit', locale: 'en', seed }, 'typescript');
      if (!result.ok) throw new Error(result.error.message);
      for (const run of result.runs) if (run.changes > 0) ids.add(run.id);
    }
  expect([...ids].sort()).toEqual(
    [
      'any-types',
      'arrow-code',
      'boolean-detour',
      'clone-functions',
      'comments',
      'dead-code',
      'discarded-calls',
      'global-bag',
      'god-function',
      'lasagna',
      'lying-types',
      'rename-lying',
      'rename-meaningless',
      'rename-style',
      'reuse-variables',
      'type-dolls',
      'useless-ops',
      'write-only',
    ].sort(),
  );
});

it.each([
  ['TSX', 'const a = <b>c</b>;\nconst d: number = ;'],
  ['TypeScript', 'const id = <T>(x: T) => x;\nconst d: number = ;'],
])('reports the syntax error of the reading that got further, here %s', (_, code) => {
  const parsed = parseSnippet(code, 'typescript');
  expect(parsed.ok || parsed.error.line).toBe(2);
});

it('reads a file whose only exports are inside a namespace as a script', () => {
  const code =
    'namespace Units {\n  export type Name = string;\n}\nfunction f(unit: Units.Name) {\n  return unit;\n}';
  const result = refuctor(code, { level: 'intern', locale: 'en', seed: 1 }, 'typescript');
  expect(result.ok && result.mode).toBe('script');
});

it('counts no name in a signature, index signature, tuple label or import type as a use', () => {
  const parsed = parseSnippet(
    `interface S { d(d: string): this; new (d: number): S; (d: boolean): void; [d: string]: unknown }
type F = (d: string) => void;
type T = [d: number];
type Q = import('./x').d.e;
declare function g(d: string): void;
abstract class K { abstract d(d: string): void; m(d: string): void; m(d: unknown) {} }
type Size = typeof d.toFixed;
const d = 1;`,
    'typescript',
  );
  if (!parsed.ok) throw new Error(parsed.error.message);
  const binding = programPath(parsed.file).scope.getBinding('d');
  expect(binding?.referencePaths.map((ref) => ref.parent.type)).toEqual(['TSQualifiedName']);
  expect(binding?.references).toBe(1);
});

it("leaves a signature's typeof of its own parameter be when a function of that name is renamed", () => {
  const code = `export interface Pair {
  same(value: string, other: typeof value): boolean;
  back(value: string): typeof value;
}
export type Check = (value: string, o: { g(size: typeof value.length): void }) => void;
export declare function h(value: string, size: typeof value.length): void;
function value(n: number): number {
  return n * 2;
}
export type Outer = typeof value;
export function run(n: number): string {
  return String(value(n));
}
`;
  const typeofs = (text: string) => text.match(/typeof \w+/g) ?? [];
  for (const seed of [1, 2, 3, 4]) {
    const result = refuctor(code, { level: 'intern', locale: 'en', seed }, 'typescript');
    if (!result.ok) throw new Error(result.error.message);
    const renamed = /return String\((\w+)\(/.exec(result.code)?.[1];
    expect(typeofs(result.code), String(seed)).toEqual([
      'typeof value',
      'typeof value',
      'typeof value',
      'typeof value',
      `typeof ${renamed}`,
    ]);
  }
});

it('counts no ambient function signature as an overload of a function of that name', () => {
  const parsed = parseSnippet(
    `declare namespace Ext { function scale(x: number): number; namespace Deep { function scale(): void; } }
declare module 'm' { function scale(x: number): number; }
declare global { function scale(x: string): string; }
namespace Own { function scale(a: string): void; function scale(a: unknown) { return a; } }
function scale(n: number): number;
function scale(n: number): number { return n * 3; }
export const r = scale;`,
    'typescript',
  );
  if (!parsed.ok) throw new Error(parsed.error.message);
  const binding = programPath(parsed.file).scope.getBinding('scale');
  expect(binding?.referencePaths.map((ref) => ref.parent.type)).toEqual([
    'TSDeclareFunction',
    'VariableDeclarator',
  ]);
  const code = `declare namespace Ext {
  function scale(x: number): number;
}
function scale(n: number): number {
  return n * 3;
}
export function run(n: number): number {
  const ext: typeof Ext.scale = scale;
  return ext(n);
}
`;
  for (const seed of [1, 2, 3]) {
    const result = refuctor(code, { level: 'intern', locale: 'en', seed }, 'typescript');
    if (!result.ok) throw new Error(result.error.message);
    expect(result.code, String(seed)).toContain('  function scale(x: number): number;');
  }
});
