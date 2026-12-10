import { expect, describe as group, it } from 'vitest';
import { toJavaScript } from '../../src/engine/strip.ts';

/** The JavaScript for TypeScript that must translate. */
function js(source: string): string {
  const result = toJavaScript(source);
  if (!result.ok) throw new Error(result.problem);
  return result.code;
}

/** Runs a translated script and gives back what its last line names. */
function run(source: string, result: string): unknown {
  return new Function(`${js(source)}\nreturn ${result};`)();
}

group('types', () => {
  it('drops annotations, declarations of types and the wrappers of expressions', () => {
    expect(
      js(`interface Shape { size: number }
type Size = number;
declare const DEBUG: boolean;
function pad(value: string): string;
function pad(value: unknown): string {
  return String(value);
}
function first<T>(this: Window, items: T[], fallback?: T): T | undefined {
  return (items[0] as T) ?? fallback!;
}
const n = <number>(1 satisfies number);
const make = first<number>;`),
    ).toBe(`function pad(value) {
  return String(value);
}
function first(items, fallback) {
  return items[0] ?? fallback;
}
const n = 1;
const make = first;`);
  });

  it('keeps classes, minus what only the type checker reads', () => {
    expect(
      js(`abstract class Base<T> implements Iterable<T> {
  declare tag: string;
  abstract size(): number;
  private readonly items: T[] = [];
  count!: number;
  [key: string]: unknown;
  protected get first(): T | undefined {
    return this.items[0];
  }
  *[Symbol.iterator](): Iterator<T> {
    yield* this.items;
  }
}`),
    ).toBe(`class Base {
  items = [];
  count;
  get first() {
    return this.items[0];
  }
  *[Symbol.iterator]() {
    yield* this.items;
  }
}`);
  });

  it('turns accessor fields into a private field with a getter and a setter, as tsc does', () => {
    const source = `class Counter {
  accessor count: number = 1;
  static accessor made = 0;
  accessor #step = 2;
  #step_accessor_storage = 'taken';
  bump(): number {
    this.count += this.#step;
    Counter.made++;
    return this.count;
  }
}
class Sub extends Counter {}`;
    expect(js(source)).toContain('#step_accessor_storage_2 = 2;');
    expect(run(source, '[new Counter().bump(), new Sub().bump(), Counter.made, Sub.made]')).toEqual(
      [3, 3, 2, 2],
    );
  });

  it('sets parameter properties first thing in the constructor, after super', () => {
    expect(
      run(
        `class Base {
  constructor(public kind: string) {}
}
class Account extends Base {
  log: string[] = [];
  constructor(private balance: number, readonly owner = 'nobody') {
    super('account');
    this.log.push(owner + ':' + this.balance);
  }
}
const a = new Account(5);`,
        '[a.kind, a.owner, a.log[0], Object.keys(a).join()]',
      ),
    ).toEqual(['account', 'nobody', 'nobody:5', 'kind,balance,owner,log']);
  });
});

group('enums', () => {
  it('numbers members on from the last value, and maps numbers back to names', () => {
    expect(
      run(
        `enum Level { Low = 1, Mid, High = Mid * 2, Top }
const Mid = 'outer';`,
        '[Level.Low, Level.Mid, Level.High, Level.Top, Level[4], Level[5], Mid]',
      ),
    ).toEqual([1, 2, 4, 5, 'High', 'Top', 'outer']);
  });

  it('gives string members no reverse mapping, and leaves the next one undefined', () => {
    expect(
      run(
        `enum Unit { Metre = 'm', Mile = 'mi', Both = Metre + Mile }
enum Mixed { A = Unit.Mile, B = 3, C }`,
        "[Unit.Both, Unit['m'], Object.keys(Unit).length, Mixed.A, Mixed.C, Mixed[4]]",
      ),
    ).toEqual(['mmi', undefined, 3, 'mi', 4, 'C']);
  });

  it('merges a second enum of the same name into the first', () => {
    expect(
      run(
        `enum Color { Red }
enum Color { Green = 5 }
function inner() {
  enum Local { One = 1 }
  return Local.One;
}`,
        '[Color.Red, Color.Green, Color[5], inner()]',
      ),
    ).toEqual([0, 5, 'Green', 1]);
  });

  it('keeps an exported enum exported, and builds a declared const enum', () => {
    const code = js(`export enum Status { Open }
declare const enum Flag { On = 1 }
declare enum Elsewhere { A }
export const on = Flag.On;`);
    expect(code).toContain('export var Status;');
    expect(code).toContain('var Flag;');
    expect(code).not.toContain('Elsewhere');
  });
});

group('modules', () => {
  it('drops imports and exports that only types use', () => {
    expect(
      js(`import type { A } from './a';
import { B, type C, D, E } from './b';
import F from './f';
import './side-effect';
export type { A };
export interface Shape {}
export { D };
export type { X } from './x';
export * as types from './t';
const e: E = B;
const f: F = D as F;`),
    ).toBe(`import { B, D } from './b';
import './side-effect';
export { D };
export * as types from './t';
const e = B;
const f = D;`);
  });

  it('keeps a module whose every import was a type a module', () => {
    expect(js(`import type { A } from './a';\nconst a: A = 1;`)).toBe('const a = 1;\nexport {};');
  });
});

group('what has no JavaScript form', () => {
  it.each([
    ['namespace', 'namespace Units { export const cm = 1; }'],
    ['export =', 'const x = 1;\nexport = x;'],
    ['import =', "import fs = require('fs');"],
    ['decorator', 'declare function sealed(c: object): void;\n@sealed class A {}'],
  ])('refuses %s', (construct, source) => {
    expect(toJavaScript(source)).toEqual({ ok: false, problem: construct });
  });

  it('lets namespaces of types and declared ones through', () => {
    expect(
      js(`namespace Units { export type Name = 'cm'; }
declare namespace Lib { const version: string; }
const unit: Units.Name = 'cm';`),
    ).toBe(`const unit = 'cm';`);
  });

  it('says a syntax error is one', () => {
    expect(toJavaScript('const a: = 1;')).toEqual({ ok: false, problem: 'SyntaxError' });
  });
});
