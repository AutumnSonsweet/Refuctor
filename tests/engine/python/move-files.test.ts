import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { refuctorProject } from '../../../src/engine/index.ts';
import { Places } from '../../../src/engine/places.ts';
import { POOLS } from '../../../src/engine/pools/index.ts';
import { pythonLayout } from '../../../src/engine/python/entries.ts';
import { moduleGraph } from '../../../src/engine/python/modules.ts';
import { deepened, edited, planMoves } from '../../../src/engine/python/move-files.ts';
import type { NewFileContext } from '../../../src/engine/python/new-files.ts';
import { refuctorPythonProject } from '../../../src/engine/python/project.ts';
import { PY_TUNING } from '../../../src/engine/python/tuning.ts';
import { Rng } from '../../../src/engine/random.ts';
import type { FileResult, Level } from '../../../src/engine/types.ts';
import { PYSHOP, PYSHOP_APP } from '../../helpers/pyshop.ts';
import { loadGrammar, python } from '../../helpers/python.ts';
import { SHOP } from '../../helpers/shop.ts';
import { removeFolder } from '../../helpers/temp.ts';

beforeAll(loadGrammar);

const roots: string[] = [];
afterAll(() => {
  for (const root of roots) removeFolder(root);
});

const lines = (...rows: string[]) => `${rows.join('\n')}\n`;

/** Draws given in order, then zeros: zero takes every chance and the first of every list. */
class Draws extends Rng {
  private readonly values: number[];
  constructor(values: number[] = []) {
    super(1);
    this.values = [...values];
  }
  override next(): number {
    return this.values.shift() ?? 0;
  }
}
/** A move one folder down, to the pool's first folder, under the module's own name. */
const ONE_DOWN = [0, 0.9, 0, 0.9, 0];
/** Two folders down, the second the pool's fourth, under the first of the pool's names. */
const TWO_DOWN_RENAMED = [0, 0, 0, 0.3, 0, 0];

interface Planned {
  moved: Record<string, string>;
  /** The project after the moves and the edits that follow them, by path. */
  tree: Record<string, string>;
}

function plan(
  tree: Record<string, string>,
  draws: (path: string) => number[] = () => ONE_DOWN,
  { level = 'legacy' as Level, others = [] as string[], skip = (_: string): boolean => false } = {},
): Planned {
  const files = Object.entries(tree).map(([path, code]) => ({ path, code }));
  const graph = moduleGraph(files);
  const ctx: NewFileContext = {
    graph,
    layout: pythonLayout(files, graph, [], others),
    places: new Places([...Object.keys(tree), ...others], new Set()),
    words: new Set(files.flatMap((f) => f.code.match(/[\p{ID_Start}_][\p{ID_Continue}]*/gu) ?? [])),
    generated: new Set(),
    tuning: PY_TUNING[level],
    pools: POOLS.zh,
  };
  const moves = planMoves(
    { files, unreadable: [], others },
    ctx,
    (path) => new Draws(draws(path)),
    skip,
  );
  const out: Record<string, string> = {};
  for (const { path, code } of files) {
    const move = moves.moves.get(path);
    const source = graph.files.get(path)?.parsed?.source ?? code;
    const followed = edited(source, moves.edits.get(path) ?? []);
    out[move?.to ?? path] = move ? deepened(followed, move.levels) : followed;
    for (const init of move?.inits ?? []) out[init] = '';
  }
  const moved = Object.fromEntries([...moves.moves].map(([from, { to }]) => [from, to]));
  return { moved, tree: out };
}

const BASE = {
  'app/__init__.py': 'from .cart import total\n',
  'app/money.py': lines('RATE = 2', '', '', 'def tax(x):', '    return x * RATE'),
  'app/cart.py': lines(
    'from .money import tax',
    '',
    '',
    'def total(xs):',
    '    return tax(sum(xs))',
  ),
};
const movedOf = (tree: Record<string, string>, options?: Parameters<typeof plan>[2]) =>
  Object.keys(plan(tree, undefined, options).moved);

describe('moving a Python module', () => {
  it('takes it down into new packages, and every import of it follows', () => {
    const tree = {
      ...BASE,
      'app/__init__.py': lines('from .cart import total', 'from . import money'),
      'app/util.py': lines('def twice(x):', '    return 2 * x'),
      'app/money.py': lines(
        'from .util import twice',
        '',
        '',
        'def tax(x):',
        '    return twice(x)',
      ),
      'tests/test_money.py': lines(
        'import app.money',
        'import app.money as am',
        'from app import util, money as m, cart',
        'from app.money import tax',
        '',
        '',
        'def test_tax():',
        '    assert app.money.tax(1) == am.tax(1) == m.tax(1) == tax(1) == util.twice(1)',
      ),
    };
    const draws = (path: string) =>
      path === 'app/util.py' ? TWO_DOWN_RENAMED : path === 'app/cart.py' ? [0.9] : ONE_DOWN;
    const { moved, tree: after } = plan(tree, draws);
    expect(moved).toEqual({
      'app/money.py': 'app/gongju/money.py',
      'app/util.py': 'app/gongju/common/gongju.py',
    });
    expect(after['app/gongju/__init__.py']).toBe('');
    expect(after['app/gongju/common/__init__.py']).toBe('');
    expect(after['app/__init__.py']).toBe(
      lines('from .cart import total', 'from .gongju import money'),
    );
    // Its own relative imports start further up.
    expect(after['app/gongju/money.py']).toMatch(/^from \.\.gongju\.common\.gongju import twice$/m);
    expect(after['app/cart.py']).toMatch(/^from \.gongju\.money import tax$/m);
    expect(after['tests/test_money.py']).toBe(
      lines(
        'import app.gongju.money',
        'import app.gongju.money as am',
        'from app.gongju.common import gongju as util; from app.gongju import money as m; from app import cart',
        'from app.gongju.money import tax',
        '',
        '',
        'def test_tax():',
        '    assert app.gongju.money.tax(1) == am.tax(1) == m.tax(1) == tax(1) == util.twice(1)',
      ),
    );
  });

  it('moves only a module nothing could tell the place of by its own code', () => {
    expect(movedOf(BASE)).toEqual(['app/cart.py', 'app/money.py']);
    const own = (...code: string[]) => movedOf({ ...BASE, 'app/money.py': lines(...code) });
    const tells = [
      ['LOG = __name__', 'def tax(x):', '    return x'],
      ['HERE = __file__', 'def tax(x):', '    return x'],
      ['def tax(x):', '    return x', '', 'NAME = __spec__.name'],
      ['def tax(x):', '    return getattr(tax, "__name__")'],
      ['class Rate:', '    pass', '', 'def tax(x):', '    return x'],
      ['def tax(x):', '    class Inner:', '        pass', '    return x'],
      [
        'from collections import namedtuple',
        'P = namedtuple("P", "x")',
        'def tax(x):',
        '    return x',
      ],
      ['import enum', 'Color = enum.Enum("Color", "RED")', 'def tax(x):', '    return x'],
      ['Thing = type("Thing", (), {})', 'def tax(x):', '    return x'],
      ['import warnings', 'def tax(x):', '    warnings.warn("old")', '    return x'],
      ['from importlib import resources', 'def tax(x):', '    return x'],
      ['import pkgutil', 'def tax(x):', '    return pkgutil.get_data("app", "x")'],
      ['import traceback', 'def tax(x):', '    return x'],
      ['from loguru import logger', 'def tax(x):', '    logger.info("tax")', '    return x'],
      ['def tax(x):', '    return eval("x")'],
      ['def tax(x):', '    return globals()["RATE"]'],
      ['def tax(x):', '    return vars()'],
    ];
    for (const code of tells) expect(own(...code), code.join('\n')).toEqual(['app/cart.py']);
    // A function's own name is no module's.
    expect(own('def tax(x):', '    return tax.__name__')).toContain('app/money.py');
    // Logging tells where a record came from only to a format that prints it.
    const logs = ['import logging', 'def tax(x):', '    logging.info("tax")', '    return x'];
    expect(own(...logs)).toContain('app/money.py');
    const placed = {
      ...BASE,
      'app/money.py': lines(...logs),
      'logging.ini': '[formatter_plain]\nformat = %(module)s: %(message)s\n',
    };
    expect(movedOf(placed)).toEqual(['app/cart.py']);
  });

  it('moves nothing in a project that could tell where any module is', () => {
    const project = (path: string, code: string) => movedOf({ ...BASE, [path]: code });
    const frozen: [string, string][] = [
      ['app/store.py', 'import pickle\n'],
      ['app/store.py', 'from copyreg import pickle\n'],
      ['app/names.py', 'def name(f):\n    return f.__module__\n'],
      ['app/names.py', 'def name(f):\n    return getattr(f, "__module__")\n'],
      ['app/names.py', 'import inspect\ndef where(f):\n    return inspect.getmodule(f)\n'],
      ['app/names.py', 'import sys\ndef caller():\n    return sys._getframe(1).f_globals\n'],
      ['setup.py', 'from setuptools import setup\nsetup(packages=["app"])\n'],
      [
        'setup.py',
        'from setuptools import setup, find_packages\nsetup(packages=find_packages(include=["app"]))\n',
      ],
      ['setup.cfg', '[options]\npackages = app\n'],
      ['pyproject.toml', '[tool.setuptools]\npackages = ["app"]\n'],
      ['pyproject.toml', '[tool.setuptools.packages.find]\ninclude = ["app"]\n'],
      ['pytest.ini', '[pytest]\naddopts = --doctest-modules\n'],
      ['tests/conftest.py', 'import sys\nsys.path.insert(0, "lib")\n'],
    ];
    for (const [path, code] of frozen) expect(project(path, code), `${path}\n${code}`).toEqual([]);
    // A class's module is no module's that moves: none of those defines one.
    expect(project('app/names.py', 'def name(x):\n    return type(x).__module__\n')).toEqual([
      'app/cart.py',
      'app/money.py',
    ]);
    // Found rather than listed, the packages may take more: here every module is private.
    const found = {
      'app/__init__.py': 'from ._cart import total\n',
      'app/_money.py': BASE['app/money.py'],
      'app/_cart.py': BASE['app/cart.py'].replace('.money', '._money'),
      'setup.py': 'from setuptools import setup, find_packages\nsetup(packages=find_packages())\n',
    };
    expect(movedOf(found)).toEqual(['app/_cart.py', 'app/_money.py']);
  });

  it('keeps the public modules of a project packaged for others to install', () => {
    const moved = (extra: Record<string, string>) => movedOf({ ...BASE, ...extra });
    expect(moved({})).toEqual(['app/cart.py', 'app/money.py']);
    const packaging: [string, string][] = [
      ['pyproject.toml', '[project]\nname = "app"\n'],
      ['pyproject.toml', '[tool.poetry]\nname = "app"\n'],
      ['pyproject.toml', '[tool.setuptools.packages.find]\nwhere = ["."]\n'],
      ['pyproject.toml', '[tool.hatch.build.targets.wheel]\npackages = ["app"]\n'],
      ['setup.cfg', '[metadata]\nname = app\n'],
      ['setup.py', 'from setuptools import setup\nsetup()\n'],
    ];
    for (const [path, code] of packaging)
      expect(moved({ [path]: code }), `${path}\n${code}`).toEqual([]);
    // Configs of tools alone package nothing.
    expect(moved({ 'pyproject.toml': '[tool.ruff]\nline-length = 100\n' })).toHaveLength(2);
    expect(moved({ 'setup.cfg': '[flake8]\nmax-line-length = 100\n' })).toHaveLength(2);
    // A module some part of whose name is private outside its package may still move.
    const config = { 'pyproject.toml': '[project]\nname = "app"\n' };
    const underscored = {
      ...config,
      'app/__init__.py': BASE['app/__init__.py'],
      'app/_money.py': BASE['app/money.py'],
      'app/cart.py': BASE['app/cart.py'].replace('.money', '._money'),
    };
    expect(movedOf(underscored)).toEqual(['app/_money.py']);
    const inner = {
      ...config,
      'app/__init__.py': 'from ._impl.cart import total\n',
      'app/_impl/__init__.py': '',
      'app/_impl/money.py': BASE['app/money.py'],
      'app/_impl/cart.py': BASE['app/cart.py'],
    };
    expect(movedOf(inner)).toEqual(['app/_impl/cart.py', 'app/_impl/money.py']);
    // Only below the import root its config gives.
    const elsewhere = { ...BASE, 'lib/pyproject.toml': '[project]\nname = "lib"\n' };
    expect(movedOf(elsewhere)).toEqual(['app/cart.py', 'app/money.py']);
  });

  it('keeps a module where something else names it, or reads its place', () => {
    const money = (extra: Record<string, string>) =>
      movedOf({ ...BASE, ...extra }).includes('app/money.py');
    expect(money({})).toBe(true);
    // Its name in a string, in a file that could load it, or in its dotted name or path anywhere.
    expect(money({ 'app/load.py': 'WHAT = "money"\n' })).toBe(false);
    expect(money({ 'tox.ini': '[tox]\nenvlist = money\n' })).toBe(false);
    expect(
      money({ 'tests/test_cart.py': 'from unittest import mock\nmock.patch("app.money.tax")\n' }),
    ).toBe(false);
    expect(money({ 'docs/notes.md': 'See app/money.py.\n' })).toBe(false);
    // Prose and docstrings cannot load it.
    expect(money({ 'README.md': 'Counts money.\n' })).toBe(true);
    expect(money({ 'app/load.py': '"""Where the money goes."""\n' })).toBe(true);
    // A stub or data beside it.
    expect(money({ 'app/money.pyi': 'def tax(x: int) -> int: ...\n' })).toBe(false);
    expect(money({ 'app/money.json': '{}' })).toBe(false);
    // Another module reads its name or place.
    expect(money({ 'app/where.py': 'from . import money\nNAME = money.__name__\n' })).toBe(false);
    expect(money({ 'app/where.py': 'import app.money\nHERE = app.money.__file__\n' })).toBe(false);
    expect(money({ 'app/where.py': 'from . import money\nNAME = money.tax.__name__\n' })).toBe(
      true,
    );
    // An entry, a test, a script: something reaches it from outside.
    expect(
      money({
        'app/money.py': `${BASE['app/money.py']}\nif __name__ == "__main__":\n    print(tax(1))\n`,
      }),
    ).toBe(false);
    expect(movedOf(BASE, undefined).length).toBe(2);
    expect(Object.keys(plan(BASE, undefined, { skip: (p) => p === 'app/money.py' }).moved)).toEqual(
      ['app/cart.py'],
    );
  });

  it('keeps a module where an import of it could not follow', () => {
    const money = (extra: Record<string, string>) =>
      movedOf({ ...BASE, ...extra }).includes('app/money.py');
    // A file tools run by name stays as it is.
    expect(money({ 'tests/conftest.py': 'from app.money import tax\n' })).toBe(false);
    // `pkg` bound otherwise too, so `pkg.money` could be something else.
    expect(money({ 'app/use.py': 'import app.money\napp = None\n' })).toBe(false);
    expect(money({ 'app/use.py': 'import app.money\ndef f(app):\n    return app.money\n' })).toBe(
      false,
    );
    // Its package's attribute, which only stays if the package binds it by its name.
    expect(money({ 'app/use.py': 'import app\nTAX = app.money.tax\n' })).toBe(false);
    const bound = { 'app/__init__.py': 'from .cart import total\nfrom . import money\n' };
    expect(money({ ...bound, 'app/use.py': 'import app\nTAX = app.money.tax\n' })).toBe(true);
    // A package that binds the name to something else hands that out instead.
    expect(
      money({ 'app/__init__.py': 'money = 1\n', 'app/use.py': 'from app import money\n' }),
    ).toBe(false);
    // Nothing imports it: something else may run it.
    expect(money({ 'app/cart.py': 'def total(xs):\n    return sum(xs)\n' })).toBe(false);
    // On a cycle of imports.
    expect(money({ 'app/money.py': 'from .cart import total\ndef tax(x):\n    return x\n' })).toBe(
      false,
    );
    // In a package that hides its attributes, or gives them all to `import *` without __all__.
    expect(
      money({ 'app/__init__.py': 'def __getattr__(name):\n    raise AttributeError(name)\n' }),
    ).toBe(false);
    expect(money({ 'main.py': 'from app import *\n' })).toBe(false);
    // Right in an import root, where a new folder would be a new top-level package.
    expect(
      movedOf({ 'money.py': 'def tax(x):\n    return x\n', 'cart.py': 'from money import tax\n' }),
    ).toEqual([]);
  });

  it('takes folders no file holds and names the project does not use', () => {
    // The pool's first folder is a word of the project, so its next variant.
    const words = { ...BASE, 'app/cart.py': `${BASE['app/cart.py']}gongju = 1\n` };
    expect(plan(words).moved['app/money.py']).toBe('app/gongju2/money.py');
    // A folder some other file is in, or a module beside it by that name.
    const held = plan(BASE, undefined, { others: ['app/gongju/logo.png'] });
    expect(held.moved['app/money.py']).toBe('app/gongju2/money.py');
    const beside = plan({ ...BASE, 'app/gongju.txt': 'notes' });
    expect(beside.moved['app/money.py']).toBe('app/gongju2/money.py');
    // Two modules share the folder made for the first, which gets one __init__.py.
    const shared = plan(BASE);
    expect(shared.moved).toEqual({
      'app/cart.py': 'app/gongju/cart.py',
      'app/money.py': 'app/gongju/money.py',
    });
    expect(Object.keys(shared.tree).filter((p) => p.endsWith('__init__.py'))).toEqual([
      'app/__init__.py',
      'app/gongju/__init__.py',
    ]);
  });
});

describe('a Python project with moved modules', () => {
  type Moved = Extract<FileResult, { status: 'moved' }>;
  const movedIn = (files: readonly FileResult[]) =>
    files.filter((f): f is Moved => f.status === 'moved');

  it('reports each move and the packages made for it, from the module that moved', () => {
    const result = refuctorPythonProject(PYSHOP_APP, { level: 'legacy', seed: 4, locale: 'zh' });
    expect(movedIn(result.files).map((f) => [f.from, f.path])).toEqual([
      ['src/pyshop/money.py', 'src/pyshop/utils/utils_new.py'],
    ]);
    const made = result.files.filter((f) => f.status === 'added' && f.by === 'move-files');
    expect(made).toEqual([
      {
        status: 'added',
        path: 'src/pyshop/utils/__init__.py',
        from: 'src/pyshop/money.py',
        by: 'move-files',
        code: '',
      },
    ]);
    expect(result.runs.find((run) => run.id === 'move-files')?.changes).toBe(1);
    expect(result.runs[0]?.id).toBe('move-files');
    const test = result.files.find((f) => f.path === 'tests/test_cart.py');
    expect(test && 'code' in test ? test.code : '').toContain(
      'from pyshop import cart; from pyshop.utils import utils_new as money; from pyshop import receipt',
    );
    // Left out when asked, with what follows it.
    const kept = refuctorPythonProject(PYSHOP_APP, {
      level: 'legacy',
      seed: 4,
      locale: 'zh',
      skipIn: { 'src/pyshop/money.py': ['move-files'] },
    });
    expect(movedIn(kept.files)).toEqual([]);
    expect(kept.files.filter((f) => f.status === 'added' && f.by === 'move-files')).toEqual([]);
    // Not below legacy, and not where a config packages the shop for others to install.
    for (const level of ['intern', 'contractor'] as const)
      expect(
        movedIn(refuctorPythonProject(PYSHOP_APP, { level, seed: 4, locale: 'zh' }).files),
      ).toEqual([]);
    expect(
      movedIn(refuctorPythonProject(PYSHOP, { level: 'legacy', seed: 4, locale: 'zh' }).files),
    ).toEqual([]);
  });

  it('joins the JavaScript, the moved Python in place of where it was', () => {
    // A tool's config says where the application's own folder is, as packaging would.
    const ruff = { path: 'pyproject.toml', code: '[tool.ruff]\nline-length = 100\n' };
    const app = [...PYSHOP_APP, ruff];
    const MIXED = [...SHOP, ...app.map((f) => ({ ...f, path: `py/${f.path}` }))];
    let moves = 0;
    for (const seed of [1, 2, 3, 4, 5, 6]) {
      const both = refuctorProject(
        MIXED,
        { level: 'summit', seed, locale: 'zh' },
        { python: refuctorPythonProject },
      );
      const moved = movedIn(both.files).filter((f) => f.from.endsWith('.py'));
      moves += moved.length;
      const paths = both.files.map((f) => f.path);
      expect(new Set(paths).size).toBe(paths.length);
      for (const { from } of moved) expect(paths).not.toContain(from);
    }
    expect(moves).toBeGreaterThan(0);
  });

  // Twelve runs of the local Python, each starting afresh.
  it.skipIf(!python)('still passes its own tests', { timeout: 180_000 }, () => {
    let moves = 0;
    for (const level of ['legacy', 'summit'] as const)
      for (const seed of [1, 2, 3, 4, 5, 6]) {
        const result = refuctorPythonProject(PYSHOP_APP, { level, seed, locale: 'en' });
        moves += movedIn(result.files).length;
        const root = mkdtempSync(join(tmpdir(), 'refuctor-pymove-'));
        roots.push(root);
        for (const file of result.files) {
          if (file.status === 'deleted') continue;
          mkdirSync(dirname(join(root, file.path)), { recursive: true });
          writeFileSync(join(root, file.path), file.code);
        }
        const run = spawnSync(python as string, ['-m', 'unittest', 'discover', '-q'], {
          cwd: root,
          encoding: 'utf8',
          env: { ...process.env, PYTHONPATH: join(root, 'src'), PYTHONDONTWRITEBYTECODE: '1' },
          timeout: 120_000,
        });
        expect(run.status, `${level} ${seed}\n${run.stderr}`).toBe(0);
      }
    expect(moves).toBeGreaterThan(3);
  });
});
