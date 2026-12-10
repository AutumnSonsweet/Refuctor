import * as t from '@babel/types';
import { describe, expect, it } from 'vitest';
import { modeOf, parse, programPath } from '../../src/engine/ast.ts';
import { refuctorProject } from '../../src/engine/index.ts';
import { allBindings } from '../../src/engine/transforms/shared/bindings.ts';
import { namedFunctions } from '../../src/engine/transforms/shared/functions.ts';
import {
  capturesStack,
  readPage,
  rulesFor,
} from '../../src/engine/transforms/shared/scope-rules.ts';
import type { TransformContext } from '../../src/engine/transforms/types.ts';

function fileOf(code: string): t.File {
  const parsed = parse(code, 'js');
  if (!parsed.ok) throw new Error(parsed.error.message);
  return parsed.file;
}

/**
 * The rules for a JavaScript file, and ways to find what it declares by name. `others`: the
 * other files of the page, by path.
 */
function rulesOf(code: string, others: Record<string, string> = {}) {
  const file = fileOf(code);
  const scripts = Object.entries(others).filter(([path]) => !path.endsWith('.html'));
  const reach = readPage(
    new Set(),
    [file, ...scripts.map(([, other]) => fileOf(other))],
    new Map(Object.entries(others)),
  );
  const ctx = {
    file,
    program: programPath(file),
    mode: modeOf(file),
    typed: false,
    refused: new Set(),
    fixed: new WeakSet(),
    project: {
      globals: new Set(),
      reach,
      cyclic: new Set(),
      stackCaptured: [file, ...scripts.map(([, other]) => fileOf(other))].some((f) =>
        capturesStack(f.program),
      ),
    },
  } as unknown as TransformContext;
  const rules = rulesFor(ctx);
  const fn = (name: string): t.Function => {
    let found: t.Function | undefined;
    t.traverseFast(file, (node) => {
      if (t.isFunctionDeclaration(node) && node.id?.name === name) found = node;
      if (t.isObjectMethod(node) && t.isIdentifier(node.key, { name })) found = node;
      if (
        t.isVariableDeclarator(node) &&
        t.isIdentifier(node.id, { name }) &&
        t.isFunction(node.init)
      )
        found = node.init;
    });
    if (!found) throw new Error(`no function ${name}`);
    return found;
  };
  const renamable = (name: string) =>
    allBindings(ctx.program)
      .filter((b) => b.identifier.name === name)
      .map((b) => rules.mayRename(b));
  const target = (name: string) => {
    const found = namedFunctions(ctx.program).find((f) => f.binding.identifier.name === name);
    if (!found) throw new Error(`no named function ${name}`);
    return found;
  };
  return { rules, fn, renamable, target };
}

describe('recursion, as the rules see it', () => {
  it('goes through methods and callbacks, not only direct calls', () => {
    const { rules, fn } = rulesOf(`
const api = { visit(n) { return n <= 0 ? 0 : step(n) + 1; } };
function step(n) { return api.visit(n - 1); }
function walk(node, visit) { visit(node); }
function onNode(n) { if (n.kids) walk(n.kids, onNode); }
function format(x) { return '' + x; }
const money = { toString() { return format(this.n); } };
function plain(x) { return x + 1; }
export function main() { return plain(1) + step(2); }
`);
    expect(
      ['visit', 'step', 'walk', 'onNode', 'format'].map((n) => rules.mayRecurse(fn(n))),
    ).toEqual([true, true, true, true, true]);
    expect(['plain', 'main'].map((n) => rules.mayRecurse(fn(n)))).toEqual([false, false]);
  });
});

describe('redirecting calls', () => {
  it('leaves the top of a classic script alone where the page reaches it, not elsewhere', () => {
    const code = `function top(x) { return x; }
top(1);
(function () { function inner(x) { return top(x); } inner(2); })();
`;
    const alone = rulesOf(code);
    expect(alone.rules.redirect(alone.target('top'), 'layers')?.calls).toHaveLength(2);
    expect(alone.renamable('top')).toEqual([true]);
    const pages: Record<string, string>[] = [
      { 'other.js': 'top(3);' },
      { 'index.html': '<button onclick="top(4)">Go</button>' },
      { 'index.html': '<script>window[name]();</script>' },
    ];
    for (const others of pages) {
      const shown = rulesOf(code, others);
      expect(
        shown.rules.redirect(shown.target('top'), 'layers'),
        JSON.stringify(others),
      ).toBeUndefined();
      expect(shown.rules.redirect(shown.target('top'), 'copy')).toBeUndefined();
      expect(shown.renamable('top')).toEqual([false]);
      expect(shown.rules.redirect(shown.target('inner'), 'layers')?.calls).toHaveLength(1);
    }
  });

  it('renames nothing at the top of a classic script that changes later', () => {
    const { renamable } = rulesOf(`var count = 0;
const limit = 3;
function bump() { count += 1; return count < limit; }
bump();`);
    expect([renamable('count'), renamable('limit'), renamable('bump')]).toEqual([
      [false],
      [true],
      [true],
    ]);
  });

  it('sends no call of a const function to doAll, and says layers must be consts', () => {
    const { rules, target } = rulesOf(`
export function a() { return f(1); }
const f = (x) => x + 1;
`);
    expect(rules.redirect(target('f'), 'merge')).toMatchObject({ calls: [], hoisted: false });
    expect(rules.redirect(target('f'), 'layers')?.calls).toHaveLength(1);
  });

  it('marks a strict function in sloppy code', () => {
    const code = `function outer() {
  function check() { 'use strict'; return this; }
  return check();
}
outer();`;
    expect(rulesOf(code).rules.redirect(rulesOf(code).target('check'), 'layers')).toMatchObject({
      strictAlone: true,
    });
    const strict = rulesOf(`'use strict';\n${code}`);
    expect(strict.rules.redirect(strict.target('check'), 'layers')).toMatchObject({
      strictAlone: false,
    });
  });

  it('copies no tagged template', () => {
    const { rules, target } = rulesOf(`(function () {
  function tag(s) { return s; }
  function render() { return tag\`x\`; }
  render();
})();`);
    expect(rules.redirect(target('render'), 'copy')).toBeUndefined();
    expect(rules.redirect(target('tag'), 'copy')).toBeDefined();
  });
});

describe('renaming', () => {
  it('keeps both sides of what Annex B ties together in sloppy code', () => {
    const sloppy = `(function () {
  function total() { { function helper() {} } return helper(); }
  function caught(n) { try { throw n; } catch (e) { var e = 1; } return e; }
  function free(x) { return x; }
  total(); caught(); free();
})();`;
    const { renamable } = rulesOf(sloppy);
    expect([...renamable('helper'), ...renamable('e')]).not.toContain(true);
    expect(renamable('free')).toEqual([true]);
    expect(rulesOf(`'use strict';\n${sloppy}`).renamable('helper')).toEqual([true]);
  });

  it('keeps the names of functions and classes where the code reads names', () => {
    const body = (read: string) => `(function () {
  function area(side) { const value = side * side; return value; }
  class Shape { describe() { return ${read}; } }
  area(1);
})();`;
    for (const read of ['area.name', 'this.constructor.name', 'String(area)', 'area + ""']) {
      const { renamable } = rulesOf(body(read));
      expect([renamable('area'), renamable('Shape')[0], renamable('value')], read).toEqual([
        [false],
        false,
        [true],
      ]);
    }
    const data = rulesOf(body('this.name + this.user.name'));
    expect(data.renamable('area')).toEqual([true]);
  });

  it('keeps the names of functions and classes where the code reads a stack trace', () => {
    const body = (read: string) => `(function () {
  const area = (side) => side * side;
  class Shape { describe(e) { return ${read}; } }
  area(1);
})();`;
    const traces = [
      'e.stack',
      'new Error("x").stack',
      "e['stack']",
      '(() => { const { stack } = e; return stack; })()',
      '(() => { const o = {}; Error.captureStackTrace(o); return o.stack; })()',
      'console.trace()',
    ];
    for (const read of traces) {
      const { renamable } = rulesOf(body(read));
      expect([renamable('area'), renamable('Shape').includes(true)], read).toEqual([
        [false],
        false,
      ]);
    }
    // A stack of its own is data.
    expect(rulesOf(body('this.stack.pop()')).renamable('area')).toEqual([true]);
  });

  it("reads the stack of an error class's own instance, and one inspect writes down", () => {
    const read = (member: string) => `(function () {
  const area = (side) => side * side;
  ${member}
  area(1);
})();`;
    const reads = [
      'class Trace extends Error { where() { return this.stack; } }',
      "const util = require('util'); function show(err) { return util.inspect(err); }",
      'function show(x) { try { x(); } catch (oops) { return inspect(oops); } }',
    ];
    for (const member of reads)
      expect(rulesOf(read(member)).renamable('area'), member).toEqual([false]);
    const data = [
      'class Pile { top() { return this.stack.at(-1); } }',
      'function show(user) { return inspect(user); }',
    ];
    for (const member of data)
      expect(rulesOf(read(member)).renamable('area'), member).toEqual([true]);
  });

  it('keeps the names of functions in every file when one captures the stack it runs on', () => {
    const app = [
      "import { caller } from './log.js';",
      'function loadUser(id) {',
      "  return caller() + ':' + id;",
      '}',
      'export function main(n) {',
      '  return loadUser(n);',
      '}',
      '',
    ].join('\n');
    const log = (stack: string) =>
      `export function caller(error) {\n  const line = ${stack}.split(String.fromCharCode(10))[3] ?? '';\n  return line.trim();\n}\n`;
    const names = (stack: string) =>
      [1, 2, 3, 4].map((seed) => {
        const result = refuctorProject(
          [
            { path: 'app.js', code: app },
            { path: 'log.js', code: log(stack) },
          ],
          { level: 'intern', seed, locale: 'en' },
        );
        const file = result.files.find((f) => f.path === 'app.js');
        return file && 'code' in file && file.code.includes('function loadUser(');
      });
    expect(names('new Error().stack')).toEqual([true, true, true, true]);
    // The stack of an error handed in is read in that file only.
    expect(names('(error ?? {}).stack')).toContain(false);
  });

  it('tells a capture of the stack where the code runs, which names functions of any file', () => {
    const captures = [
      'const line = new Error().stack;',
      'const e = new Error(); const lines = e.stack;',
      'const { stack } = new Error();',
      'const o = {}; Error.captureStackTrace(o); o.stack;',
      'Error.prepareStackTrace = (_, frames) => frames;',
      'console.trace();',
      "require('util').inspect(new Error('x'));",
    ];
    for (const code of captures) expect(capturesStack(fileOf(code).program), code).toBe(true);
    const reads = [
      'function log(err) { return err.stack; }',
      'class Oops extends Error { constructor(m) { super(m); Error.captureStackTrace(this, Oops); } }',
      'if (Error.captureStackTrace) Error.captureStackTrace(this);',
      'function oops(m) { const e = new TypeError(m); Error.captureStackTrace(e, oops); return e; }',
      'function wrap(e) { return new Error(e.message); }',
    ];
    for (const code of reads) expect(capturesStack(fileOf(code).program), code).toBe(false);
  });
});

describe('how the page reaches the top of its classic scripts', () => {
  const reachOf = (code: string) => readPage(new Set(), [fileOf(code)], new Map());

  it('takes a name read off the global object as one the page uses, and nothing more', () => {
    const reach = reachOf(`window.greet = function () {};
globalThis['shout']();
window.addEventListener('load', () => {});
if (typeof window !== 'undefined' && self === window && 'boot' in this) this.init();
setTimeout(start, 10);
function local() { const self = this; return self[key]; }`);
    expect(reach.dynamic).toBe(false);
    expect(['greet', 'shout', 'init'].every((n) => reach.spelled.has(n))).toBe(true);
  });

  it.each([
    ['a computed property', 'window[key]();'],
    ['the global object handed on', 'register(globalThis);'],
    ['this at the top, handed on', 'register(this);'],
    ['eval', "eval('go()');"],
    ['indirect eval', "(0, eval)('go()');"],
    ['Function', "Function('go()')();"],
    ['new Function', "new Function('go()')();"],
    ['a timer given text', "setTimeout('go()', 10);"],
    ['with', 'with (config) { go(); }'],
  ])('takes %s as reaching every global', (_, code) => {
    expect(reachOf(code).dynamic).toBe(true);
  });

  it('reads the code of HTML pages too, not their templates', () => {
    const reach = (html: string) =>
      readPage(new Set(), [fileOf('function go() {}')], new Map([['index.html', html]]));
    expect(reach('<script>window[name]();</script>').dynamic).toBe(true);
    expect(reach('<a onclick="window[this.dataset.go]()">Go</a>').dynamic).toBe(true);
    // Handlers are read as the browser reads them, entities and all.
    expect(reach('<a onclick="say(&quot;hi&quot;) &amp;&amp; window[k]()">Go</a>').dynamic).toBe(
      true,
    );
    const template = '<script type="text/template"><li id="{{ id }}">{{ name }}</li></script>';
    expect(reach(template).dynamic).toBe(false);
    expect(reach('<button onclick="go(this)">Go</button>').dynamic).toBe(false);
    expect(reach('<button onclick="go(this)">Go</button>').spelled.has('go')).toBe(true);
  });
});

describe('the names of the page', () => {
  it('come from its HTML too: inline scripts and handlers', () => {
    const names = new Set<string>();
    readPage(
      names,
      [],
      new Map([
        ['index.html', '<script>function boot() {}</script><button onclick="go()">Go</button>'],
        ['notes.txt', 'other'],
      ]),
    );
    expect([...names].filter((n) => ['boot', 'go', 'other'].includes(n)).sort()).toEqual([
      'boot',
      'go',
    ]);
  });

  it('keep the global bag of a classic script off a name an inline script uses', () => {
    const lib = `function total(items) {
  let sum = 0;
  for (const item of items) sum += item.price;
  return sum;
}
function label(items) {
  const count = items.length;
  return count + ' items';
}
`;
    const page = '<script src="lib.js"></script><script>var G = { ready: true };</script>';
    const bags = new Set<string>();
    for (let seed = 1; seed <= 8; seed++) {
      const result = refuctorProject(
        [
          { path: 'index.html', code: page },
          { path: 'lib.js', code: lib },
        ],
        { level: 'summit', seed, locale: 'en' },
      );
      const file = result.files.find((f) => f.path === 'lib.js');
      const code = file && 'code' in file ? file.code : '';
      for (const [, bag] of code.matchAll(/^var (\S+) = \1 \|\| \{\};$/gm)) bags.add(bag as string);
    }
    expect(bags.size).toBeGreaterThan(0);
    expect(bags.has('G')).toBe(false);
  });
});
