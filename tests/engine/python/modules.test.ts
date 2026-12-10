import { beforeAll, describe, expect, it } from 'vitest';
import { moduleGraph } from '../../../src/engine/python/modules.ts';
import { parsePython } from '../../../src/engine/python/parse.ts';
import { buildScopes, moduleLevelNames } from '../../../src/engine/python/scopes.ts';
import type { ProjectFile } from '../../../src/engine/types.ts';
import { loadGrammar } from '../../helpers/python.ts';

beforeAll(loadGrammar);

const lines = (...rows: string[]) => `${rows.join('\n')}\n`;
const files = (tree: Record<string, string>): ProjectFile[] =>
  Object.entries(tree).map(([path, code]) => ({ path, code }));

const SHOP = files({
  'pyproject.toml': '[tool.setuptools.packages.find]\nwhere = ["src"]\n',
  'src/shop/__init__.py': 'from .cart import total\nfrom . import money\n',
  'src/shop/cart.py': lines(
    'try:',
    '    from ._speedups import fast',
    'except ImportError:',
    '    fast = None',
    'from typing import TYPE_CHECKING',
    'if TYPE_CHECKING:',
    '    from .money import Money',
    'def total(xs):',
    '    import shop.codes',
    '    return sum(xs)',
  ),
  'src/shop/_speedups.py': 'def fast(): pass\n',
  'src/shop/money.py': 'from shop import cart\n',
  'src/shop/codes.py': 'CODES = {}\n',
  'src/shop/plugins/extra.py': 'from ..cart import total\n',
  'tests/test_cart.py': lines(
    'import json',
    'from shop.cart import total',
    'from helpers import make',
  ),
  'tests/helpers.py': 'def make(): pass\n',
  'scripts/run.py': 'from shop.plugins import extra\n',
});

describe('the modules of a Python project', () => {
  let graph: ReturnType<typeof moduleGraph>;
  beforeAll(() => {
    graph = moduleGraph(SHOP);
  });

  it('names each module from the deepest import root it is in', () => {
    expect(graph.roots).toEqual(['src']);
    expect(graph.files.get('src/shop/__init__.py')?.name).toBe('shop');
    expect(graph.files.get('src/shop/cart.py')?.name).toBe('shop.cart');
    expect(graph.files.get('src/shop/plugins/extra.py')?.name).toBe('shop.plugins.extra');
    expect(graph.files.get('tests/test_cart.py')?.name).toBe('tests.test_cart');
  });

  it('follows every import, in functions, under try and TYPE_CHECKING too', () => {
    expect([...graph.importsOf('src/shop/cart.py')].sort()).toEqual([
      'src/shop/__init__.py',
      'src/shop/_speedups.py',
      'src/shop/codes.py',
      'src/shop/money.py',
    ]);
    // Relative imports, from a namespace package too, and a test's helper next to it.
    expect([...graph.importsOf('src/shop/plugins/extra.py')]).toEqual(['src/shop/cart.py']);
    expect([...graph.importsOf('tests/test_cart.py')].sort()).toEqual([
      'src/shop/cart.py',
      'tests/helpers.py',
    ]);
    expect([...graph.importsOf('scripts/run.py')]).toEqual(['src/shop/plugins/extra.py']);
  });

  it('knows the modules on a cycle', () => {
    // shop imports cart, which imports shop (import shop.codes), and money, which imports shop.
    for (const path of ['src/shop/__init__.py', 'src/shop/cart.py', 'src/shop/money.py'])
      expect(graph.inCycle(path), path).toBe(true);
    for (const path of ['src/shop/codes.py', 'src/shop/_speedups.py', 'tests/test_cart.py'])
      expect(graph.inCycle(path), path).toBe(false);
  });

  it('says where each from-import leads, and which are right in the body', () => {
    const imports = graph.fromImports('src/shop/cart.py');
    expect(imports.map((i) => [i.target, i.names, i.top])).toEqual([
      ['src/shop/_speedups.py', ['fast'], false],
      [undefined, ['TYPE_CHECKING'], true],
      ['src/shop/money.py', ['Money'], false],
    ]);
  });

  it('knows the names a from-import binds to modules', () => {
    expect([...graph.boundModules('src/shop/__init__.py')]).toEqual(['money']);
    expect([...graph.boundModules('src/shop/money.py')]).toEqual(['cart']);
    // `from .cart import total` takes a function.
    expect([...graph.boundModules('src/shop/plugins/extra.py')]).toEqual([]);
  });

  it('reads the names a module binds at its top level', () => {
    const parsed = parsePython(
      lines(
        'import a.b, c as d',
        'from e import f as g, h',
        'if x:',
        '    i = 1',
        'else:',
        '    j, k = 2, 3',
        'try:',
        '    def l(): pass',
        'except E:',
        '    class M: pass',
        'for n in o:',
        '    pass',
        'with p as q:',
        '    r.s = 1',
        'def t():',
        '    u = 1',
        'def v():',
        '    global w',
        '    w = 1',
        'from . import y',
      ),
    );
    if (!parsed.ok) throw new Error('does not parse');
    const built = buildScopes(parsed.source, parsed.root);
    if (!built.ok) throw new Error('no scopes');
    // `w` is bound only if v runs; `y` is a module of the package, not one of its names.
    expect([...moduleLevelNames(parsed.source, built.scopes, false)].sort()).toEqual(
      ['M', 'a', 'd', 'g', 'h', 'i', 'j', 'k', 'l', 'n', 'q', 't', 'v'].sort(),
    );
    expect(moduleLevelNames(parsed.source, built.scopes).has('y')).toBe(true);
  });
});
