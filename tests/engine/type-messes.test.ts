/**
 * The messes only TypeScript has: parameters typed `any`, type aliases that lie, and types
 * written the long way round. Each changes how types are spelled and nothing tsc sees
 * (typecheck.test.ts checks every example and fixture with each of them alone), and each stays
 * out of the places where tsc, or a decorator at run time, reads a type as it is written
 * (decorators.test.ts checks the decorated ones).
 */
import { generate } from '@babel/generator';
import * as t from '@babel/types';
import { expect, it } from 'vitest';
import { parseSnippet } from '../../src/engine/ast.ts';
import {
  LEVELS,
  pipelineFor,
  refuctor,
  refuctorProject,
  TRANSFORM_IDS,
  type TransformId,
  TYPESCRIPT_TRANSFORM_IDS,
} from '../../src/engine/index.ts';
import { LIE_NOUNS } from '../../src/engine/pools/words.ts';

const SEEDS = Array.from({ length: 16 }, (_, i) => i + 1);
const TYPESCRIPT_ONLY = new Set<string>(TYPESCRIPT_TRANSFORM_IDS);

interface Run {
  seed: number;
  code: string;
  changes: number;
}

/** One transform alone on a TypeScript snippet, as at summit, with every seed. */
function alone(only: TransformId, code: string): Run[] {
  const skip = TRANSFORM_IDS.filter((id) => id !== only);
  return SEEDS.map((seed) => {
    const result = refuctor(code, { level: 'summit', locale: 'en', seed, skip }, 'typescript');
    if (!result.ok) throw new Error(result.error.message);
    const changes = result.runs.find((run) => run.id === only)?.changes ?? 0;
    return { seed, code: result.code, changes };
  });
}

function parse(code: string): t.File {
  const parsed = parseSnippet(code, 'typescript');
  if (!parsed.ok) throw new Error(parsed.error.message);
  return parsed.file;
}

const print = (node: t.Node) => generate(node, { comments: false, compact: true }).code;

/** Every name the code spells. */
function namesIn(code: string): Set<string> {
  const names = new Set<string>();
  t.traverseFast(parse(code), (node) => {
    if (t.isIdentifier(node)) names.add(node.name);
  });
  return names;
}

/** The type aliases a run added, by the keyword type each stands for. */
function aliasesIn(code: string): Map<string, string> {
  const aliases = new Map<string, string>();
  for (const [, name, type] of code.matchAll(/^type (\w+) = (number|string|boolean);$/gm))
    aliases.set(name as string, type as string);
  return aliases;
}

/**
 * Each top-level function's signatures, overloads first, then its own, written as overloads are:
 * a parameter with a default as just its name and type.
 */
function signatures(code: string): Map<string, string[]> {
  const found = new Map<string, string[]>();
  for (const statement of parse(code).program.body) {
    const fn = t.isExportNamedDeclaration(statement) ? statement.declaration : statement;
    if (!(t.isFunctionDeclaration(fn) || t.isTSDeclareFunction(fn)) || !fn.id) continue;
    const params = fn.params.map((p) => (t.isAssignmentPattern(p) ? p.left : p));
    const signature = t.tsDeclareFunction(
      fn.id,
      fn.typeParameters as t.TSTypeParameterDeclaration | null | undefined,
      params as (t.Identifier | t.RestElement)[],
      fn.returnType as t.TSTypeAnnotation | null | undefined,
    );
    const list = found.get(fn.id.name) ?? [];
    list.push(print(signature));
    found.set(fn.id.name, list);
  }
  return found;
}

const someRun = (runs: readonly Run[], test: (code: string) => boolean) =>
  runs.some((run) => test(run.code));

function expectNoChanges(only: TransformId, cases: Record<string, string>): void {
  for (const [name, code] of Object.entries(cases))
    for (const run of alone(only, code))
      expect(run.changes, `${only}: ${name}, seed ${run.seed}\n${run.code}`).toBe(0);
}

it('types parameters any, every one of a function at once', () => {
  const code = `export function total(price: number, count: number, ...extras: number[]): number {
  return Math.round(price * count) + extras.length;
}

export function show(this: { name: string }, size: number): string {
  return this.name + String(size);
}
`;
  const runs = alone('any-types', code);
  expect(someRun(runs, (c) => c.includes('total(price: any, count: any, ...extras: any[])'))).toBe(
    true,
  );
  expect(someRun(runs, (c) => /show\(this: \{\s*name: string;\s*\}, size: any\)/.test(c))).toBe(
    true,
  );
  for (const run of runs)
    expect(run.code).toMatch(
      /total\((?:price: number, count: number, \.\.\.extras: number|price: any, count: any, \.\.\.extras: any)\[\]\): number/,
    );
});

it('types no parameter any where any would reach what refuses it', () => {
  expectNoChanges('any-types', {
    'a file that writes never': `export function half(price: number): number {
  return price / 2;
}

export function fail(reason: string): never {
  throw new Error(reason);
}`,
    'no return type': `export function half(price: number) {
  return price / 2;
}`,
    'a predicate or an assertion': `export function isPrice(value: number | string): value is number {
  return typeof value === 'number';
}

export function assertPrice(value: number | string): asserts value is number {
  if (typeof value !== 'number') throw new TypeError('price');
}`,
    'type parameters': `export function pick<T>(items: T[], index: number): T | undefined {
  return items.at(index);
}

export class Box<T> {
  put(item: T, count: number): number {
    return count;
  }
}`,
    'typeof reads it': `export function half(price: number): number {
  return price / 2;
}

export type Half = typeof half;`,
    'an indexed type reads it': `interface Store {
  save(price: number): number;
}

export const store: Store = {
  save(price: number): number {
    return price / 2;
  },
};

export type Save = Store['save'];`,
    overloads: `export function pad(value: string): string;
export function pad(value: number): string;
export function pad(value: string | number): string {
  return String(value);
}

export class Pad {
  put(value: string): string;
  put(value: number): string;
  put(value: string | number): string {
    return String(value);
  }
}`,
    'a callback that takes its types from the call': `export function sum(values: number[]): number {
  return values.reduce((sum, value) => sum + value, 0);
}`,
    'a key that is not a literal': `const RATES: Record<string, number> = { low: 1 };

export function rate(code: string): number {
  return RATES[code] ?? 0;
}`,
    'a tagged template': `export function label(count: number): string {
  return String.raw\`n\` + count;
}`,
  });
});

it('keeps the types of a function that hands its parameters to code of its own', () => {
  const runs = alone(
    'any-types',
    `function twice(value: number): number {
  return value * 2;
}

export function total(price: number): number {
  return twice(price) + 1;
}`,
  );
  expect(someRun(runs, (c) => c.includes('twice(value: any)'))).toBe(true);
  for (const run of runs) expect(run.code).toContain('total(price: number)');
});

it('names numbers, strings and booleans after what they are not, below the imports', () => {
  const code = `import { readFileSync } from 'node:fs';

export function line(count: number, name: string, paid: boolean): string {
  return name + count + String(paid) + readFileSync.name;
}
`;
  const lies: Record<string, RegExp> = {
    number: /(?:List|Map|Name|Text|Callback|Flags)$/,
    string: /(?:Count|Total|Amount|Flag|Index|Size)$/,
    boolean: /(?:Name|Text|Count|List|Id|Amount)$/,
  };
  const spelled = namesIn(code);
  const runs = alone('lying-types', code);
  expect(runs.filter((run) => run.changes > 0).length).toBeGreaterThan(0);
  for (const run of runs) {
    const aliases = aliasesIn(run.code);
    expect(aliases.size, run.code).toBeLessThanOrEqual(run.changes);
    for (const [name, type] of aliases) {
      expect(name, run.code).toMatch(lies[type] as RegExp);
      expect(
        LIE_NOUNS.find((noun) => name.startsWith(noun)),
        name,
      ).toBeDefined();
      expect(spelled.has(name), name).toBe(false);
      expect(run.code.indexOf(`type ${name}`)).toBeGreaterThan(run.code.indexOf('node:fs'));
      expect(run.code.split(name).length, run.code).toBeGreaterThan(2);
    }
  }
});

it('gives a lying alias a name the file spells nowhere, as a value or as a type', () => {
  const pretences = ['List', 'Map', 'Name', 'Text', 'Callback', 'Flags'];
  const taken = LIE_NOUNS.flatMap((noun) => pretences.map((pretence) => noun + pretence));
  const declarations = taken.map((name, i) =>
    i % 2 ? `export const ${name} = ${i};` : `export interface ${name} {}`,
  );
  const code = `${declarations.join('\n')}

export function half(price: number): number {
  return price / 2;
}
`;
  const runs = alone('lying-types', code);
  expect(runs.filter((run) => run.changes > 0).length).toBeGreaterThan(0);
  for (const run of runs)
    for (const name of aliasesIn(run.code).keys()) expect(taken, name).not.toContain(name);
});

it('leaves alone, with each of the three, every type tsc reads as it is written', () => {
  const code = `type Id = \`id-\${number}\`;
type Inner<T> = T extends Array<infer U extends string> ? U : T;
interface Table {
  [row: number]: Date;
}
type Keys = { [K in string]: Date };
declare function measure(size: number): string;
declare const config: { size: number };

namespace Units {
  export type Millimetres = number;
}
declare namespace Legacy {
  function toMm(cm: number): number;
}

export function isCount(value: unknown): value is number {
  return typeof value === 'number';
}

export function assertText(value: unknown): asserts value is string {
  if (typeof value !== 'string') throw new TypeError('text');
}

export type { Id, Inner, Keys, Table };
export type Length = Units.Millimetres;
export const made: Date = new Date(config.size + measure.length + Legacy.toMm.length);
`;
  for (const only of TYPESCRIPT_TRANSFORM_IDS) expectNoChanges(only, { fenced: code });
});

it('writes types the long way round, each the very type it was', () => {
  const code = `export function label(count: number, names: string[], flags: readonly boolean[]): string {
  return names.join(',') + count + flags.length;
}

export function greet(name: string, mark: string = '!'): string {
  return name + mark;
}
`;
  const runs = alone('type-dolls', code);
  const keyword = '(number|string|boolean)';
  const dolls = [
    new RegExp(`NonNullable<${keyword}>`),
    new RegExp(`Exclude<${keyword} \\| undefined, undefined>`),
    new RegExp(`Extract<${keyword} \\| (number|string), \\1>`),
    /names: Array<string>/,
    /flags: ReadonlyArray<boolean>/,
    /names!\.join/,
    /flags!\.length/,
  ];
  for (const doll of dolls)
    expect(
      someRun(runs, (c) => doll.test(c)),
      `${doll}`,
    ).toBe(true);
  for (const run of runs)
    for (const [, kept, other, taken] of run.code.matchAll(/Extract<(\w+) \| (\w+), (\w+)>/g)) {
      expect(taken, run.code).toBe(kept);
      expect(other, run.code).not.toBe(kept);
    }

  const overloaded = runs.filter((run) =>
    [...signatures(run.code).values()].some((list) => list.length > 1),
  );
  expect(overloaded.length).toBeGreaterThan(0);
  for (const run of overloaded)
    for (const [name, [overload, own, ...rest]] of signatures(run.code)) {
      expect(rest, name).toEqual([]);
      if (own === undefined) continue;
      // The overload writes `mark?: string` where the function writes `mark: string = '!'`.
      expect((overload as string).replace('?', ''), run.code).toBe(own);
    }
  const greets = overloaded.flatMap((run) => signatures(run.code).get('greet') ?? []);
  expect(greets.some((signature) => signature.includes('mark?:'))).toBe(true);
});

it('spells no global type the file has a type of its own for', () => {
  const code = `import type { Array, Exclude, Extract, NonNullable, ReadonlyArray } from './own.ts';

export function label(count: number, names: string[], flags: readonly boolean[]): string {
  return names.join(',') + count + flags.length;
}

export type Own = [Array, Exclude, Extract, NonNullable, ReadonlyArray];
`;
  const runs = alone('type-dolls', code);
  expect(runs.filter((run) => run.changes > 0).length).toBeGreaterThan(0);
  for (const run of runs)
    expect(run.code, run.code).not.toMatch(/(?:Array|Exclude|Extract|NonNullable)</);
});

it('asserts nothing non-null in generic code or on what is declared elsewhere', () => {
  const code = `declare const config: { size: number };

export function head<T>(items: T[]): number {
  return items.length + config.size;
}

export class Stack<T> {
  items: T[] = [];
  size(extra: number[]): number {
    return this.items.length + extra.length;
  }
}

export function count(names: string[]): number {
  return names.length;
}
`;
  const runs = alone('type-dolls', code);
  expect(someRun(runs, (c) => c.includes('names!.length'))).toBe(true);
  for (const run of runs) expect(run.code, run.code).not.toMatch(/(?:items|extra|config)!\./);
});

it('writes no overload where it could not say what the function says', () => {
  const code = `export function scale(factor: number, base = 2): number {
  return factor * base;
}

export function shift(offset: number = 1, by: number): number {
  return offset + by;
}

// @ts-ignore: kept on purpose
export function loose(value: number): number {
  return value;
}

export function fail(reason: string): never {
  throw new Error(reason);
}

export function isText(value: unknown): value is string {
  return typeof value === 'string';
}

export function untold(value: number) {
  return value;
}

export function pad(value: number): string;
export function pad(value: number): string {
  return String(value);
}

export const arrow = (value: number): number => value;
`;
  const before = signatures(code);
  for (const run of alone('type-dolls', code)) {
    const after = signatures(run.code);
    for (const [name, list] of before)
      expect(after.get(name)?.length, `${name}, seed ${run.seed}`).toBe(list.length);
  }
});

it('runs only on TypeScript, never on the JavaScript beside it', () => {
  for (const level of LEVELS) {
    const plain = pipelineFor(level);
    expect(plain.filter((id) => TYPESCRIPT_ONLY.has(id))).toEqual([]);
    expect(pipelineFor(level, true).filter((id) => !TYPESCRIPT_ONLY.has(id))).toEqual(plain);
  }
  const js = `export function count(names) {
  return names.length;
}
`;
  const ts = `export function count(names: string[]): number {
  return names.length;
}
`;
  const result = refuctor(js, { level: 'summit', locale: 'en', seed: 1 }, 'javascript');
  if (!result.ok) throw new Error(result.error.message);
  expect(result.runs.filter((run) => TYPESCRIPT_ONLY.has(run.id))).toEqual([]);

  const skip = TRANSFORM_IDS.filter((id) => id !== 'type-dolls');
  for (const seed of SEEDS) {
    const project = [
      { path: 'src/index.ts', code: ts },
      { path: 'src/plain.js', code: js },
    ];
    const { files, droppedIn } = refuctorProject(project, {
      level: 'legacy',
      locale: 'en',
      seed,
      skip,
      entries: ['src/index.ts', 'src/plain.js'],
    });
    const plainOut = files.find((file) => file.path === 'src/plain.js');
    expect(plainOut && 'code' in plainOut && plainOut.code).not.toContain('!');
    // A slip would break the JavaScript, and the run would leave the transform out of it.
    expect(droppedIn.filter((drop) => drop.reason !== 'asked')).toEqual([]);
  }
});
