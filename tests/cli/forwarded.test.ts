/**
 * The functions an entry forwards from other modules of the project, as ES modules resolve the
 * names: what the command line calls through an entry that only forwards, as Kysely's index.ts.
 */
import { describe, expect, it } from 'vitest';
import { callableEntries } from '../../src/cli/entry-calls.ts';
import { Forwards } from '../../src/cli/forwarded.ts';
import type { ProjectFile } from '../../src/engine/types.ts';

/** Files by path. */
const project = (files: Record<string, string>): ProjectFile[] =>
  Object.entries(files).map(([path, code]) => ({ path, code }));

/** What an entry forwards, as `name <- path#name`. */
function forwarded(files: Record<string, string>, entry = 'src/index.js'): string[] {
  return new Forwards(project(files))
    .forwarded(entry)
    .map(({ name, origin }) => `${name} <- ${origin.path}#${origin.name}`);
}

describe('names an entry forwards', () => {
  it('follows export *, named forwards and exports of imports, through every module', () => {
    expect(
      forwarded({
        'src/index.js': [
          "export * from './a.js';",
          "export { g as h, default as d } from './b.js';",
          "import { k } from './c.js';",
          'export { k };',
          'export function own() {}',
        ].join('\n'),
        'src/a.js': "export function f() {}\nexport * from './deep/e.js';",
        'src/deep/e.js': 'export const e = () => 1;\nexport default function x() {}',
        'src/b.js': 'export function g() {}\nexport default function main() {}',
        'src/c.js': 'export function k() {}',
      }),
    ).toEqual([
      'h <- src/b.js#g',
      'd <- src/b.js#default',
      'k <- src/c.js#k',
      'f <- src/a.js#f',
      'e <- src/deep/e.js#e',
    ]);
  });

  it('lets an own export win over a forward, and a named forward over export *', () => {
    expect(
      forwarded({
        'src/index.js':
          "export * from './a.js';\nexport { f as g } from './b.js';\nexport function f() {}",
        'src/a.js': 'export function f() {}\nexport function g() {}',
        'src/b.js': 'export function f() {}',
      }),
    ).toEqual(['g <- src/b.js#f']);
  });

  it('leaves out a name two export * give for different bindings, but not for one', () => {
    expect(
      forwarded({
        'src/index.js': "export * from './a.js';\nexport * from './b.js';",
        'src/a.js': "export function clash() {}\nexport * from './shared.js';",
        'src/b.js': "export function clash() {}\nexport * from './shared.js';",
        'src/shared.js': 'export function both() {}',
      }),
    ).toEqual(['both <- src/shared.js#both']);
    // Left out where two meet, it stays out, though another module gives it too.
    expect(
      forwarded({
        'src/index.js': "export * from './mid.js';\nexport * from './c.js';",
        'src/mid.js': "export * from './a.js';\nexport * from './b.js';",
        'src/a.js': 'export function clash() {}',
        'src/b.js': 'export function clash() {}',
        'src/c.js': 'export function clash() {}\nexport function fine() {}',
      }),
    ).toEqual(['fine <- src/c.js#fine']);
  });

  it('takes two names of one binding for one export', () => {
    expect(
      forwarded({
        'src/index.js': "export * from './a.js';\nexport * from './b.js';",
        'src/a.js': "export { both } from './shared.js';",
        'src/b.js': "export { alias as both } from './shared.js';",
        'src/shared.js': 'function both() {}\nexport { both, both as alias };',
      }),
    ).toEqual(['both <- src/shared.js#both']);
  });

  it('passes no default on through export *', () => {
    const files = {
      'src/index.js': "export * from './a.js';\nexport { default as d } from './b.js';",
      'src/a.js': 'export default function a() {}\nexport function f() {}',
      'src/b.js': "export * from './a.js';",
    };
    expect(forwarded(files)).toEqual(['f <- src/a.js#f']);
    expect(new Forwards(project(files)).names('src/index.js')).toEqual(['d', 'f']);
  });

  it('stops where a cycle comes round', () => {
    expect(
      forwarded({
        'src/index.js': "export * from './a.js';",
        'src/a.js': "export * from './b.js';\nexport { y } from './b.js';\nexport function a() {}",
        'src/b.js':
          "export * from './a.js';\nexport * from './index.js';\nexport { y } from './a.js';\nexport function b() {}",
      }),
    ).toEqual(['a <- src/a.js#a', 'b <- src/b.js#b']);
  });

  it('follows no package, file outside the project, namespace or type', () => {
    expect(
      forwarded(
        {
          'src/index.ts': [
            "export * from 'lodash-es';",
            "export { x } from '../outside.js';",
            "export * as ns from './a.js';",
            // Functions all, but exported for their types only.
            "export type { t } from './a.js';",
            "export type * from './types.js';",
            "import type { u } from './a.js';",
            "import { type w } from './a.js';",
            'export { u, w };',
            "export { type v, f } from './a.js';",
          ].join('\n'),
          'src/a.ts': ['f', 't', 'u', 'v', 'w'].map((n) => `export function ${n}() {}`).join('\n'),
          'src/types.ts': 'export function hidden() {}',
        },
        'src/index.ts',
      ),
    ).toEqual(['f <- src/a.ts#f']);
  });

  it('resolves `./a.js` to a.ts in TypeScript, as tsc does', () => {
    expect(
      forwarded(
        { 'src/index.ts': "export * from './a.js';", 'src/a.ts': 'export function f() {}' },
        'src/index.ts',
      ),
    ).toEqual(['f <- src/a.ts#f']);
  });
});

describe('an entry that only forwards', () => {
  it("is called through, with what its functions' modules guess of their parameters", () => {
    const files = project({
      'src/index.ts': "export * from './money.js';\nexport { mean as average } from './stats.js';",
      'src/money.ts':
        "export function cents(amount: number): string {\n  return (amount / 100).toFixed(2) + ' EUR';\n}\nexport const RATE = 7;",
      'src/stats.ts':
        'export function mean(values: number[]): number {\n  return values.reduce((a, b) => a + b, 0) / values.length;\n}',
      'lib/index.js': "export * from './a.js';",
      'lib/a.js': 'export function twice(n) {\n  return n * 2;\n}',
    });
    const { callable, uncallable } = callableEntries(files, ['src/index.ts', 'lib/index.js']);
    expect(uncallable.size).toBe(0);
    const [ts, js] = callable;
    expect(ts?.plan.entries).toEqual([
      // Guessed from the JavaScript it runs as, as for any entry the command line calls.
      { name: 'average', params: [{ t: 'array', of: { t: 'any' } }] },
      { name: 'cents', params: [{ t: 'number' }] },
    ]);
    expect(ts?.plan.strings).toContain(' EUR');
    expect(js?.plan.entries.map((e) => e.name)).toEqual(['twice']);
  });

  it('is still not called when nothing it forwards is a function', () => {
    const files = project({
      'src/index.js': "export * from './a.js';\nexport * from 'lodash-es';",
      'src/a.js': 'export const RATE = 7;',
    });
    expect(Object.fromEntries(callableEntries(files, ['src/index.js']).uncallable)).toEqual({
      'no-functions': ['src/index.js'],
    });
  });
});
