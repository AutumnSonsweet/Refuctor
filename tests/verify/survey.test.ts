import { describe, expect, it } from 'vitest';
import { merge, survey } from '../../src/verify/survey.ts';
import type { Hint } from '../../src/verify/types.ts';

const ANY: Hint = { t: 'any' };
const NUMBER: Hint = { t: 'number' };
const STRING: Hint = { t: 'string' };
const SIZED: Hint = { t: 'sized' };
const array = (of: Hint = ANY): Hint => ({ t: 'array', of });
const object = (fields: Record<string, Hint>): Hint => ({ t: 'object', fields });

/** The parameter hints of the one entry `f`. */
function paramsOf(code: string): Hint[] {
  const result = survey(code);
  if (!result.ok) throw new Error(result.reason);
  const entry = result.entries.find((e) => e.name === 'f');
  if (!entry) throw new Error('no entry f');
  return entry.params;
}

describe('guesses a parameter from how it is used', () => {
  const cases: [string, string, Hint[]][] = [
    ['.length', 'x.length', [SIZED]],
    ['an array method', 'x.map((i) => i * 2)', [array(NUMBER)]],
    ['a field of the array elements', 'x.filter((i) => i.done)', [array(object({ done: ANY }))]],
    ['a string method', 'x.trim()', [STRING]],
    ['a method of strings and arrays', 'x.slice(1)', [SIZED]],
    ['a numeric index', 'x[0]', [array()]],
    ['a computed index', 'x[x]', [array()]],
    ['a string key', 'x["key"]', [ANY]],
    ['a field', 'x.price * 2', [object({ price: NUMBER })]],
    ['a nested field', 'x.a.b.trim()', [object({ a: object({ b: STRING }) })]],
    ['arithmetic', 'x * 2', [NUMBER]],
    ['a comparison', 'x < 3', [NUMBER]],
    ['equality with a string', 'x === "CN"', [STRING]],
    ['equality with a number', 'x !== 3', [NUMBER]],
    ['equality with neither', 'x === y', [ANY]],
    ['adding a number', 'x + 1', [NUMBER]],
    ['adding a string', 'x + "s"', [ANY]],
    ['typeof', 'typeof x', [ANY]],
    ['a call', 'x(1)', [{ t: 'function' }]],
    ['Math', 'Math.max(x, 1)', [NUMBER]],
    ['Number', 'Number.isFinite(x)', [NUMBER]],
    ['Array.isArray', 'Array.isArray(x)', [array()]],
    ['a regex test', '/a/.test(x)', [STRING]],
    ['another method of a global', 'JSON.stringify(x)', [ANY]],
  ];
  for (const [name, use, expected] of cases) {
    it(name, () => {
      expect(paramsOf(`export function f(x, y) { return ${use}; }`).slice(0, 1)).toEqual(expected);
    });
  }

  it('for-of: an array of whatever the loop variable is', () => {
    expect(paramsOf('export function f(x) { for (const i of x) i.trim(); }')).toEqual([
      array(STRING),
    ]);
    expect(paramsOf('export function f(x) { let i; for (i of x) i * 2; }')).toEqual([
      array(NUMBER),
    ]);
  });

  it('updates and compound assignments are numeric, plain assignment says nothing', () => {
    expect(paramsOf('export function f(x, y, z) { x++; y += 2; z = 1; }')).toEqual([
      NUMBER,
      NUMBER,
      ANY,
    ]);
  });

  it('follows a value into a local function', () => {
    const code = `function g(n) { return n * 2; }
const h = (s) => s.trim();
export function f(x, y) { return [g(x), h(y)]; }`;
    expect(paramsOf(code)).toEqual([NUMBER, STRING]);
  });

  it('reads defaults, destructuring and rest parameters', () => {
    const code = `export function f(a = 1, b = 's', c = null, { p, 'q': [r] } = {}, [s, t], ...rest) {
  return [p.trim(), r * 2, s.length, t.length];
}`;
    expect(paramsOf(code)).toEqual([
      NUMBER,
      STRING,
      ANY,
      object({ p: STRING, q: array(NUMBER) }),
      array(SIZED),
      array(),
    ]);
  });

  it('a default does not win over how the parameter is used', () => {
    expect(paramsOf('export function f(a = 1) { return a.trim(); }')).toEqual([STRING]);
  });

  it('stops at recursion', () => {
    expect(paramsOf('export function f(x) { return x > 0 ? f(x - 1) : 0; }')).toEqual([NUMBER]);
  });
});

describe('merge', () => {
  it('keeps the more specific guess', () => {
    expect(merge(ANY, NUMBER)).toEqual(NUMBER);
    expect(merge(SIZED, STRING)).toEqual(STRING);
    expect(merge(array(), SIZED)).toEqual(array());
    expect(merge(array(), object({ a: ANY }))).toEqual(array());
    expect(merge(NUMBER, STRING)).toEqual(ANY);
  });

  it('combines fields and elements', () => {
    expect(merge(object({ a: NUMBER }), object({ a: ANY, b: STRING }))).toEqual(
      object({ a: NUMBER, b: STRING }),
    );
    expect(merge(array(ANY), array(NUMBER))).toEqual(array(NUMBER));
  });
});

describe('entries', () => {
  const names = (code: string) => {
    const result = survey(code);
    return result.ok ? result.entries.map((e) => e.name) : result.reason;
  };

  it('a script: every top-level function, declared or assigned', () => {
    const code = `function a(x) { return x; }
var b = function (y) { return y; };
const c = (z) => z, d = 5;
if (true) { function e() {} }`;
    expect(names(code)).toEqual(['a', 'b', 'c']);
  });

  it('a module: exported functions, under their export names', () => {
    const code = `function a(x) { return x; }
const notExported = () => 1;
export const b = (y) => y;
export { a as renamed, a };
export default function main(q) { return q; }`;
    expect(names(code)).toEqual(['b', 'renamed', 'a', 'default']);
  });

  it('a module: values are not entries', () => {
    expect(names('export const x = 1;\nexport default class {}')).toEqual([]);
    expect(names('export default 5;')).toEqual([]);
  });

  it('a module: a default export of a function is one however the module writes it', () => {
    expect(names('export default function (a) { return a; }')).toEqual(['default']);
    expect(names('export default (a) => a;')).toEqual(['default']);
    expect(names('export default async function* (a) { yield a; }')).toEqual(['default']);
    const named = 'function f(a) { return a; }\nexport const g = (b) => b;\nexport default f;';
    expect(names(named)).toEqual(['g', 'default']);
    expect(names('const f = (a) => a;\nexport default (f);')).toEqual(['default']);
  });

  it('JSX, which has to be compiled first, is not run', () => {
    expect(names('export function f(a) { return <b>{a}</b>; }')).toBe('jsx');
    expect(names('function f() { return <></>; }')).toBe('jsx');
  });

  it('collects the literals the code mentions', () => {
    const result = survey(
      `export function f(x) { return { key: x === 'CN' ? 3600 : 2e9, long: '${'x'.repeat(41)}' }; }`,
    );
    expect(result.ok && result.strings).toEqual(['CN']);
    expect(result.ok && result.numbers).toEqual([3600]);
  });

  it("tells imports of Node's own modules from the rest, and lets the command line have them", () => {
    const builtin = (name: string) => ['fs', 'node:fs', 'node:path'].includes(name);
    const node = "import { join } from 'node:path';\nexport function f(a) { return join(a); }";
    const bare = "import fs from 'fs';\nexport function f(a) { return fs.existsSync(a); }";
    const local = "import fs from 'node:fs';\nimport x from './x.js';\nexport const f = (a) => a;";
    expect(names(node)).toBe('node-builtins');
    expect(names(bare)).toBe('imports');
    expect(names(local)).toBe('imports');
    const cli = (code: string) => {
      const result = survey(code, { builtin });
      return result.ok ? result.entries.map((e) => e.name) : result.reason;
    };
    expect(cli(node)).toEqual(['f']);
    expect(cli(bare)).toEqual(['f']);
    expect(cli(local)).toBe('imports');
  });

  it('counts a module import() loads as it runs as one it imports, a name worked out too', () => {
    const loads = (specifier: string) =>
      `export async function f(a) {\n  const m = await import(${specifier});\n  return m.x + a;\n}\n`;
    const remote = loads("'https://example.com/m.js'");
    const bare = loads('`lodash`');
    const workedOut = loads("'./m' + a + '.js'");
    const local = loads("'./m.js'");
    const node = loads("'node:path'");
    for (const code of [remote, bare, workedOut, local]) expect(names(code)).toBe('imports');
    expect(names(node)).toBe('node-builtins');
    const builtin = (name: string) => name === 'node:path';
    const cli = (code: string) => {
      const result = survey(code, { builtin });
      return result.ok ? result.entries.map((e) => e.name) : result.reason;
    };
    expect(cli(node)).toEqual(['f']);
    for (const code of [remote, bare, workedOut, local]) expect(cli(code)).toBe('imports');
    const allowed = survey(remote, { imports: 'allow' });
    expect(allowed.ok && allowed.entries.map((e) => e.name)).toEqual(['f']);
  });

  it('refuses imports, unless the caller allows them', () => {
    const imports = "import x from 'y';\nexport function f(a) { return a + x; }";
    const reExport = "export * from './z';\nexport function f(a) { return a; }";
    expect(names(imports)).toBe('imports');
    expect(names(reExport)).toBe('imports');
    const allowed = survey(imports, { imports: 'allow' });
    expect(allowed.ok && allowed.entries.map((e) => e.name)).toEqual(['f']);
  });

  it('knows a script from a module', () => {
    const script = survey('function f(a) { return a; }');
    const module = survey('export function f(a) { return a; }');
    expect(script.ok && script.mode).toBe('script');
    expect(module.ok && module.mode).toBe('module');
  });

  describe('CommonJS, when the caller says so', () => {
    const exported = (code: string) => {
      const result = survey(code, { commonjs: true });
      return result.ok ? result.entries.map((e) => e.name) : result.reason;
    };

    it('what the file puts on module.exports or exports, not its other functions', () => {
      const code = `function add(a, b) { return a + b; }
function hidden() {}
const twice = (x) => x * 2;
module.exports = { add, twice, half: (x) => x / 2, third(x) { return x / 3; }, get size() { return 1; }, max: 9 };
module.exports.square = function (x) { return x * x; };
module.exports['cube'] = (x) => x ** 3;`;
      expect(exported(code)).toEqual(['add', 'twice', 'half', 'third', 'square', 'cube']);
      // A snippet that uses module.exports is taken for CommonJS without being told.
      expect(names(code)).toEqual(['add', 'twice', 'half', 'third', 'square', 'cube']);
      expect(survey(code)).toMatchObject({ ok: true, mode: 'commonjs' });
    });

    it('a function as the whole of module.exports is its default', () => {
      const code =
        'module.exports = function total(xs) { return xs.length; };\nmodule.exports.zero = () => 0;';
      expect(exported(code)).toEqual(['default', 'zero']);
    });

    it('the last assignment wins, and exports goes nowhere once module.exports is replaced', () => {
      const code = `exports.a = (x) => x;
exports.b = (x) => x;
exports.b = 5;
module.exports = { c: (x) => x };
exports.d = (x) => x;
module.exports.e = (x) => x;`;
      expect(exported(code)).toEqual(['c', 'e']);
    });

    it('guesses parameters as it does for any function', () => {
      const result = survey('exports.f = (xs) => xs.map((x) => x + 1);', { commonjs: true });
      expect(result.ok && result.entries).toEqual([
        { name: 'f', params: [{ t: 'array', of: NUMBER }] },
      ]);
    });

    it('a module stays a module', () => {
      expect(exported('export function f(a) { return a; }\nexports.g = () => 1;')).toEqual(['f']);
    });
  });

  describe('CommonJS, when the code is written for it', () => {
    const builtin = (name: string) => name === 'path' || name === 'node:path';
    const surveyed = (code: string, options = {}) => {
      const result = survey(code, options);
      return result.ok ? [result.mode, result.entries.map((e) => e.name)] : result.reason;
    };

    it('runs as CommonJS, through its top-level functions when it exports none', () => {
      const code =
        'function f(a) { return a; }\nif (typeof module === "object") module.exports = f;';
      expect(surveyed(code)).toEqual(['commonjs', ['f']]);
      expect(surveyed('function f(a) { return a; }')).toEqual(['script', ['f']]);
    });

    it('requires nothing on the page, and only what Node has built in on the command line', () => {
      const path = "const { join } = require('path');\nexports.f = (a) => join(a, 'x');";
      const local = "const x = require('./x');\nexports.f = (a) => x(a);";
      const workedOut = "const x = require('./' + 'x');\nexports.f = (a) => x(a);";
      expect(surveyed(path)).toBe('require');
      expect(surveyed(path, { builtin })).toEqual(['commonjs', ['f']]);
      expect(surveyed(local, { builtin })).toBe('require');
      expect(surveyed(workedOut, { builtin })).toBe('require');
      // A require of its own is no CommonJS require.
      const own = 'function require(n) { return n; }\nexports.f = (a) => require(a);';
      expect(surveyed(own)).toEqual(['commonjs', ['f']]);
    });

    it('takes no require the code goes on without for one it needs', () => {
      const tried = [
        'var crypto;',
        "try { crypto = require('crypto'); } catch (e) {}",
        'function f(a) { return [a, typeof crypto]; }',
        "if (typeof module === 'object' && module.exports) module.exports = f;",
      ].join('\n');
      expect(surveyed(tried)).toEqual(['commonjs', ['f']]);
      const checked =
        "var dep = typeof require === 'function' ? require('dep') : null;\nexports.f = (a) => a;";
      expect(surveyed(checked)).toEqual(['commonjs', ['f']]);
      // A function declared in the try block may be called anywhere.
      const later = "try { var load = () => require('dep'); } catch (e) {}\nexports.f = load;";
      expect(surveyed(later)).toBe('require');
    });
  });
});

describe('TypeScript', () => {
  const typed = (code: string) => survey(code, { language: 'typescript' });
  const params = (code: string) => {
    const result = typed(code);
    if (!result.ok) throw new Error(result.reason);
    return result.entries.find((e) => e.name === 'f')?.params;
  };

  it('reads what the annotations say', () => {
    const code = `interface Item { price: number; label?: string }
interface Named extends Item { name: string }
type Mode = 'fast' | 'slow';
export function f(a: number, b: readonly string[], c: Item, d: Named, e: Mode, g?: number | null, h: Array<boolean> = []) {}`;
    expect(params(code)).toEqual([
      NUMBER,
      array(STRING),
      object({ price: NUMBER, label: STRING }),
      object({ name: STRING, price: NUMBER, label: STRING }),
      STRING,
      NUMBER,
      array({ t: 'boolean' }),
    ]);
  });

  it('adds what the code does to what the annotation leaves open', () => {
    expect(
      params('export function f(x: unknown, y: any) { return (x as string).trim() + y.length; }'),
    ).toEqual([STRING, SIZED]);
  });

  it('passes over `this: T`, which takes no argument', () => {
    expect(params('export function f(this: Window, x: number) { return x; }')).toEqual([NUMBER]);
  });

  it('does not count imports that only types use', () => {
    const result = typed(`import type { A } from './a';
import { B } from './b';
export function f(x: A, y: B) { return x; }`);
    expect(result.ok).toBe(true);
    expect(typed("import { B } from './b';\nexport const f = () => B;")).toMatchObject({
      reason: 'imports',
    });
  });

  it('cannot run what has no JavaScript form', () => {
    expect(typed('namespace N { export const a = 1; }\nexport function f() {}')).toEqual({
      ok: false,
      reason: 'untranslatable',
      construct: 'namespace',
    });
    const decorated = `declare function Injectable(): ClassDecorator;
@Injectable()
export class Store {}
export function f() {}`;
    expect(typed(decorated)).toMatchObject({ reason: 'untranslatable', construct: 'decorator' });
  });

  it('reads a file with exports in namespaces only as a script', () => {
    const result = typed(
      'namespace N { export type A = number; }\nfunction f(x: N.A) { return x; }',
    );
    expect(result.ok && result.mode).toBe('script');
    expect(result.ok && result.entries.map((e) => e.name)).toEqual(['f']);
  });
});
