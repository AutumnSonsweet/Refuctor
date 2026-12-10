import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { analyze } from '../../../src/engine/python/analysis.ts';
import { refuctorPython } from '../../../src/engine/python/index.ts';
import { listingOf } from '../../../src/engine/python/listing.ts';
import { parsePython } from '../../../src/engine/python/parse.ts';
import { refuctorPythonProject } from '../../../src/engine/python/project.ts';
import { buildScopes, nameOf } from '../../../src/engine/python/scopes.ts';
import type { ProjectFile } from '../../../src/engine/types.ts';
import { loadGrammar, python } from '../../helpers/python.ts';
import { removeFolder } from '../../helpers/temp.ts';

beforeAll(loadGrammar);

const roots: string[] = [];
afterAll(() => {
  for (const root of roots) removeFolder(root);
});

const lines = (...rows: string[]) => `${rows.join('\n')}\n`;

/**
 * What a module lists: `any`, `own`, the modules it hands on, as `m:` and the chain, for names
 * imported as `shop`, `s` or `handlers`, which stand for modules of a project here, and those it
 * reaches by name, as `n:` and the name.
 */
function listed(source: string): string[] {
  const parsed = parsePython(source);
  if (!parsed.ok) throw new Error(parsed.error.message);
  const built = buildScopes(parsed.source, parsed.root);
  if (!built.ok) throw new Error(built.error.message);
  const listing = listingOf(parsed.source, parsed.root, built.scopes, (binding, attributes) => {
    const name = nameOf(parsed.source, binding.node);
    return ['shop', 's', 'handlers'].includes(name)
      ? ['m', name, ...attributes].join(':')
      : undefined;
  });
  return [
    ...(listing.any ? ['any'] : []),
    ...(listing.own ? ['own'] : []),
    ...[...listing.modules].sort(),
    ...[...listing.named].sort().map((name) => `n:${name}`),
  ];
}

/** What a project's script prints under the local CPython. */
function printed(files: readonly ProjectFile[], script: string): string {
  const root = mkdtempSync(join(tmpdir(), 'refuctor-listing-'));
  roots.push(root);
  for (const { path, code } of files) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), code);
  }
  // Not isolated: the script's folder goes first on sys.path, as for `python main.py`.
  const run = spawnSync(python as string, ['-E', '-s', script], {
    cwd: root,
    encoding: 'utf8',
    env: { ...process.env, PYTHONDONTWRITEBYTECODE: '1' },
    timeout: 120_000,
  });
  return (run.stdout + run.stderr).replace(/\r\n/g, '\n');
}

describe('code that lists the names of a module', () => {
  it('is found handing a module on, or reading its __dict__', () => {
    expect(listed(lines('from shop import handlers', 'print(vars(handlers))'))).toEqual([
      'm:handlers',
    ]);
    expect(listed(lines('import shop.handlers', 'x = dir(shop.handlers)'))).toEqual([
      'm:shop:handlers',
    ]);
    expect(listed(lines('import shop as s', 'n = len(s.__dict__)'))).toEqual(['m:s']);
    expect(listed(lines('import inspect, shop', 'inspect.getmembers(shop)'))).toEqual(['m:shop']);
    // Reading its attributes lists nothing; whatever names an attribute chain leads to is told
    // apart by the caller, which knows its modules.
    expect(listed(lines('import shop', 'shop.add(1)', 'shop.cart.total()'))).toEqual([
      'm:shop:add',
      'm:shop:cart:total',
    ]);
    expect(listed(lines('import shop', 'shop = 1', 'print(shop)'))).toEqual(['m:shop']);
  });

  it('is found listing its own names, or reaching modules by name', () => {
    expect(listed('print(sorted(globals()))\n')).toEqual(['own']);
    expect(listed('names = dir()\n')).toEqual(['own']);
    expect(listed('def f():\n    return vars()\n')).toEqual([]);
    expect(listed('import doctest\n')).toEqual(['own']);
    expect(listed('import pydoc\n')).toEqual(['own']);
    expect(listed('import sys\nm = sys.modules[__name__]\n')).toEqual(['any']);
    expect(listed('from sys import modules\n')).toEqual(['any']);
    expect(listed('import importlib\nm = importlib.import_module(name)\n')).toEqual(['any']);
    expect(listed('m = __import__("x" + suffix)\n')).toEqual(['any']);
    expect(listed('from importlib import import_module as load\n')).toEqual(['any']);
    expect(listed('import importlib\nload = importlib.import_module\n')).toEqual(['any']);
    expect(listed('print(__import__("sys").modules)\n')).toEqual(['any']);
    expect(listed('import importlib\nm = importlib.import_module(".x", "shop")\n')).toEqual([
      'any',
    ]);
    expect(listed('import sys\nprint(sys.argv, vars(object()), dir(1))\n')).toEqual([]);
  });

  it('is found reaching a module by __main__, the globals of a function or sys by another name', () => {
    expect(listed('import __main__\nprint(vars(__main__))\n')).toEqual(['any']);
    expect(listed('import __main__ as script\nrun = script.alpha\n')).toEqual(['any']);
    expect(listed('from __main__ import alpha\n')).toEqual(['any']);
    expect(listed('def f():\n    return sorted(f.__globals__)\n')).toEqual(['any']);
    expect(listed('import sys\nnames = sys._getframe(1).f_globals\n')).toEqual(['any']);
    expect(listed('import inspect\nnames = inspect.currentframe().f_locals\n')).toEqual(['any']);
    expect(listed('names = getattr(f, "__globals__")\n')).toEqual(['any']);
    // Reading one name written out lists nothing; any other read may list them all.
    const frame = (read: string) => listed(`import sys\nf = sys._getframe(1)\nx = ${read}\n`);
    for (const read of [
      'f.f_globals["__name__"]',
      'f.f_globals.get("__name__")',
      'f.f_locals.get("__file__", None)',
      '"x" in f.f_globals',
      '"sys" not in g.__globals__',
    ])
      expect(frame(read), read).toEqual([]);
    // But for a name that may hold a module: what an import binds here, any but a special name
    // in another module, and the builtins, whose __import__ imports any.
    for (const read of [
      'f.__globals__["sys"].modules',
      'f.f_locals.get("x", None)',
      'f.f_globals["__builtins__"]',
      'f.f_globals[name]',
      'f.f_globals.get(name)',
      'f.f_globals.keys()',
      'len(f.f_locals)',
      'list(f.f_globals.items())',
      'name in f.f_globals',
      '[k for k in f.f_globals]',
      'look(f.f_globals)',
    ])
      expect(frame(read), read).toEqual(['any']);
    expect(listed('import os as __os__\nx = f.__globals__["__os__"]\n')).toEqual(['any']);
    expect(listed('import sys as system\nme = system.modules[__name__]\n')).toEqual(['any']);
    expect(listed('from sys import modules as loaded\n')).toEqual(['any']);
    const local = lines(
      'def f():',
      '    import sys as here',
      '    return getattr(here, "modules")',
    );
    expect(listed(local)).toEqual(['any']);
    expect(listed('import sys\nlook(sys)\n')).toEqual(['any']);
    expect(listed('import sys\nname = getattr(sys, stream)\n')).toEqual(['any']);
    // What reads any attribute by its name reaches modules too.
    for (const read of [
      'sys.__dict__["modules"]',
      'getattr(sys, "__dict__")["modules"]',
      'sys.__getattribute__("modules")',
    ])
      expect(listed(`import sys\nm = ${read}\n`), read).toEqual(['any']);
    expect(listed('import sys as _sys\nhere = _sys\nm = here.modules\n')).toEqual(['any']);
    expect(
      listed('import sys as system\nprint(system.argv, getattr(system, "ps1", ">"))\n'),
    ).toEqual([]);
    // Testing it, comparing it, or another name for it read no more than it does.
    const tested = lines(
      'import sys as _sys',
      'if hasattr(_sys, "_git") and _sys is not None:',
      '    setattr(_sys, "flag", 1)',
      'here = _sys',
      'if here:',
      '    print(here.stderr)',
    );
    expect(listed(tested)).toEqual([]);
  });

  it('is found reaching a module by its name written out, as an import would', () => {
    expect(listed('import importlib\nm = importlib.import_module("shop.cart")\n')).toEqual([
      'n:shop.cart',
    ]);
    expect(listed('from importlib import import_module\nimport_module("x")\n')).toEqual(['n:x']);
    expect(listed('def page(text):\n    __import__("pydoc").pager(text)\n')).toEqual([
      'own',
      'n:pydoc',
    ]);
    const listedAlone = (source: string) => {
      const parsed = parsePython(source);
      if (!parsed.ok) throw new Error(parsed.error.message);
      const analyzed = analyze(parsed.source, parsed.root);
      if (!analyzed.ok) throw new Error(analyzed.error.message);
      return analyzed.analysis.listed;
    };
    // The standard library's module is not the code's own; any other may be, `__main__` too.
    expect(listedAlone('def f(s):\n    return __import__("textwrap").dedent(s)\n')).toBe(false);
    expect(listedAlone('print(vars(__import__("__main__")))\n')).toBe(true);
    expect(listedAlone('import importlib\nimportlib.import_module("plugins")\n')).toBe(true);
  });

  it('keeps a module listed as it is: no name changes and none is added', () => {
    const source = lines(
      'import doctest',
      '',
      'def add_item(cart, item):',
      '    cart.append(item)',
      '    return len(cart)',
      '',
      'def total_price(cart):',
      '    total = 0',
      '    for item in cart:',
      '        total += item',
      '    return total',
    );
    const parsed = parsePython(source);
    if (!parsed.ok) throw new Error(parsed.error.message);
    const analyzed = analyze(parsed.source, parsed.root);
    if (!analyzed.ok) throw new Error(analyzed.error.message);
    expect(analyzed.analysis.listed).toBe(true);
    const names = new Set(['doctest', 'add_item', 'total_price']);
    for (const seed of [1, 2, 3]) {
      const result = refuctorPython(source, { level: 'summit', seed, locale: 'en' });
      if (!result.ok) throw new Error(result.error.message);
      const module = parsePython(result.code);
      if (!module.ok) throw new Error(module.error.message);
      const after = analyze(module.source, module.root);
      if (!after.ok) throw new Error(after.error.message);
      expect(new Set(after.analysis.module.variables.keys())).toEqual(names);
    }
  });
});

describe.skipIf(!python)('a project with a module some other module lists', () => {
  const handlers = lines(
    'def add_item(cart, item):',
    '    cart.append(item)',
    '    return len(cart)',
    '',
    '',
    'def remove_item(cart, item):',
    '    if item in cart:',
    '        cart.remove(item)',
    '    return len(cart)',
    '',
    '',
    'def total_price(cart):',
    '    total = 0',
    '    for item in cart:',
    '        total += item',
    '    return total',
  );
  const check = (files: ProjectFile[], expected: string) => {
    expect(printed(files, 'main.py')).toBe(expected);
    for (const level of ['legacy', 'summit'] as const)
      for (const seed of [1, 2, 3]) {
        const result = refuctorPythonProject(files, { level, seed, locale: 'en', entries: [] });
        const out = result.files.flatMap((f) => (f.status === 'deleted' ? [] : [f]));
        expect(printed(out, 'main.py'), `${level} ${seed}`).toBe(expected);
      }
  };

  it('prints the names vars() lists as it did', () => {
    const registry = lines(
      'import types',
      '',
      'from shop import handlers',
      '',
      'COMMANDS = sorted(',
      '    name for name, value in vars(handlers).items() if isinstance(value, types.FunctionType)',
      ')',
    );
    const main = lines(
      'from shop.registry import COMMANDS',
      'from shop.handlers import add_item, total_price',
      '',
      'cart = []',
      'add_item(cart, 3)',
      'add_item(cart, 4)',
      'print(COMMANDS)',
      'print(total_price(cart))',
    );
    const files = [
      { path: 'main.py', code: main },
      { path: 'shop/__init__.py', code: '' },
      { path: 'shop/handlers.py', code: handlers },
      { path: 'shop/registry.py', code: registry },
    ];
    check(files, "['add_item', 'remove_item', 'total_price']\n7\n");
  });

  it('prints what vars() lists of a module imported by its name as it did', () => {
    const main = lines(
      'import importlib',
      '',
      'handlers = importlib.import_module("shop.handlers")',
      'print(sorted(name for name in vars(handlers) if not name.startswith("__")))',
      'print(handlers.total_price([3, 4]))',
    );
    const files = [
      { path: 'main.py', code: main },
      { path: 'shop/__init__.py', code: '' },
      { path: 'shop/handlers.py', code: handlers },
    ];
    check(files, "['add_item', 'remove_item', 'total_price']\n7\n");
  });

  it('prints what another module lists of __main__ as it did', () => {
    const report = lines(
      'import __main__',
      '',
      '',
      'def names():',
      '    return sorted(name for name in vars(__main__) if not name.startswith("__"))',
    );
    const main = lines(
      'from shop import report',
      'from shop.handlers import add_item, total_price',
      '',
      '',
      'def checkout(cart):',
      '    add_item(cart, 3)',
      '    return total_price(cart)',
      '',
      '',
      'print(checkout([4]))',
      'print(report.names())',
    );
    const files = [
      { path: 'main.py', code: main },
      { path: 'shop/__init__.py', code: '' },
      { path: 'shop/handlers.py', code: handlers },
      { path: 'shop/report.py', code: report },
    ];
    check(files, "7\n['add_item', 'checkout', 'report', 'total_price']\n");
  });

  it('calls what inspect.getmembers finds as it did', () => {
    const greetings = lines(
      'def greet(name):',
      '    message = "hello " + name',
      '    return message',
      '',
      '',
      'def shout(name):',
      '    loud = name.upper()',
      '    return loud + "!"',
    );
    const main = lines(
      'import inspect',
      '',
      'from shop import handlers',
      '',
      'for name, command in inspect.getmembers(handlers, inspect.isfunction):',
      '    print(name, command("bob"))',
    );
    const files = [
      { path: 'main.py', code: main },
      { path: 'shop/__init__.py', code: '' },
      { path: 'shop/handlers.py', code: greetings },
    ];
    check(files, 'greet hello bob\nshout BOB!\n');
  });
});
