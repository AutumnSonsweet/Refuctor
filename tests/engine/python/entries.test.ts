import { beforeAll, describe, expect, it } from 'vitest';
import { pythonLayout } from '../../../src/engine/python/entries.ts';
import { moduleGraph } from '../../../src/engine/python/modules.ts';
import type { ProjectFile } from '../../../src/engine/types.ts';
import { loadGrammar } from '../../helpers/python.ts';

beforeAll(loadGrammar);

const files = (tree: Record<string, string>): ProjectFile[] =>
  Object.entries(tree).map(([path, code]) => ({ path, code }));
const layoutOf = (tree: Record<string, string>, given: string[] = [], others: string[] = []) => {
  const project = files(tree);
  return pythonLayout(project, moduleGraph(project), given, others);
};

const SHOP = {
  'pyproject.toml': lines(
    '[project.scripts]',
    'shop = "shop.cli:main"',
    '[tool.setuptools.packages.find]',
    'where = ["src"]',
  ),
  Procfile: 'worker: python -m shop.worker\n',
  'src/shop/__init__.py': 'from .cart import total\n',
  'src/shop/__main__.py': 'from .cli import main\nmain()\n',
  'src/shop/cli.py': 'def main(): pass\n',
  'src/shop/worker.py': 'def run(): pass\n',
  'src/shop/cart.py': 'def total(xs): return sum(xs)\n',
  'src/shop/report.py': 'def show(): pass\n\nif __name__ == "__main__":\n    show()\n',
  'src/shop/codes.py': '# see shop/money.py\nCODES = {}\n',
  'src/shop/money.py': 'RATE = 1\n',
  'src/shop/tools.py': 'X = 1\n',
  'scripts/sync.py': '#!/usr/bin/env python\nprint(1)\n',
  'tests/test_cart.py': 'from unittest import mock\nmock.patch("shop.tools.X")\n',
};

function lines(...rows: string[]) {
  return `${rows.join('\n')}\n`;
}

describe("a Python project's layout", () => {
  it('finds its entries, and why each is one', () => {
    const layout = layoutOf(SHOP, ['src/shop/cart.py']);
    expect(Object.fromEntries([...layout.entries].sort())).toEqual({
      'scripts/sync.py': 'script',
      'src/shop/__init__.py': 'package',
      'src/shop/__main__.py': 'main',
      'src/shop/cart.py': 'given',
      'src/shop/cli.py': 'config',
      'src/shop/money.py': 'named',
      'src/shop/report.py': 'script',
      'src/shop/tools.py': 'named',
      'src/shop/worker.py': 'named',
    });
    expect([...layout.tests]).toEqual(['tests/test_cart.py']);
    expect(layout.frozen).toBeUndefined();
  });

  it('keeps every file where it is when modules load some way it cannot follow', () => {
    const frozen = (extra: Record<string, string>, others: string[] = []) =>
      layoutOf({ ...SHOP, ...extra }, [], others).frozen;
    expect(frozen({})).toBeUndefined();
    // A literal name is an import like any other; a computed one is not.
    expect(
      frozen({ 'src/shop/load.py': 'import importlib\nimportlib.import_module("json")\n' }),
    ).toBeUndefined();
    expect(
      frozen({
        'src/shop/load.py': 'import importlib\ndef f(n):\n    return importlib.import_module(n)\n',
      }),
    ).toMatch(/computed/);
    expect(frozen({ 'src/shop/load.py': 'def f(n):\n    return __import__(n)\n' })).toMatch(
      /computed/,
    );
    expect(
      frozen({ 'src/shop/load.py': 'import pkgutil\nlist(pkgutil.iter_modules())\n' }),
    ).toMatch(/iter_modules/);
    expect(
      frozen({
        'src/shop/load.py': 'from importlib.metadata import entry_points\nentry_points()\n',
      }),
    ).toMatch(/entry_points/);
    expect(frozen({ 'tests/conftest.py': 'import sys\nsys.path.insert(0, "lib")\n' })).toMatch(
      /where imports look/,
    );
    expect(frozen({ 'tests/conftest.py': 'import sys\nprint(sys.path[0])\n' })).toBeUndefined();
    expect(frozen({ 'src/shop/models.py': 'from django.db import models\n' })).toMatch(/django/);
    expect(frozen({ 'docs/conf.py': 'extensions = ["sphinx.ext.autodoc"]\n' })).toMatch(/autodoc/);
    expect(frozen({}, ['src/shop/_speedups.cpython-313-x86_64-linux-gnu.so'])).toMatch(/extension/);
    expect(frozen({ 'src/shop/broken.py': 'def f(:\n' })).toMatch(/cannot read/);
  });

  it('follows a sys.path change it can read to a folder imports look in already', () => {
    const frozen = (code: string, path = 'tests/conftest.py') =>
      layoutOf({ ...SHOP, [path]: code }).frozen;
    const kept = [
      'import sys\nsys.path.insert(0, "src")\n',
      'import sys\nsys.path.insert(0, "./src/")\n',
      'import sys\nsys.path.append("")\n',
      'import sys\nfrom pathlib import Path\nsys.path.insert(0, str(Path(__file__).parent.parent / "src"))\n',
      'import sys, os\nsys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "src"))\n',
      'import sys, os\nsys.path.insert(0, os.path.abspath(os.path.join(os.path.dirname(__file__), "..")))\n',
      'import sys\nimport os.path as osp\nsys.path.insert(0, osp.dirname(osp.dirname(osp.realpath(__file__))))\n',
      'import sys\nimport pathlib\nsys.path.insert(0, str(pathlib.Path(__file__).resolve().parents[1]))\n',
      'import sys\nfrom pathlib import Path\nROOT = Path(__file__).parent.parent\nsys.path.insert(0, str(ROOT.joinpath("src")))\n',
      'import sys\nfrom os.path import dirname\nsys.path.append(dirname(__file__) + "/../src")\n',
      'import sys\nfrom os import getcwd\nsys.path.extend([getcwd(), "src"])\n',
      'import sys as system\nsystem.path.insert(0, "src")\n',
    ];
    for (const code of kept) expect(frozen(code), code).toBeUndefined();
    const changed = [
      // A folder imports look in nowhere else, one outside the project, one worked out some other way.
      'import sys\nsys.path.insert(0, "scripts")\n',
      'import sys, os\nsys.path.insert(0, os.path.dirname(__file__))\n',
      'import sys\nsys.path.insert(0, "/opt/shop/src")\n',
      'import sys\nsys.path.insert(0, "../src")\n',
      'import sys, os\nsys.path.insert(0, os.environ["SHOP_HOME"])\n',
      'import sys\ndef add(p):\n    sys.path.insert(0, p)\n',
      // A name bound twice has no one value.
      'import sys\nROOT = "src"\nROOT = "lib"\nsys.path.insert(0, ROOT)\n',
      'import sys\nfor ROOT in ["src", "lib"]:\n    sys.path.insert(0, ROOT)\n',
      // Taken from, replaced, or another list that finds modules.
      'import sys\nsys.path.remove("src")\n',
      'import sys\nsys.path.pop(0)\n',
      'import sys\nsys.path = ["src"]\n',
      'import sys\nsys.path[0] = "src"\n',
      'import sys\nsys.path += ["src"]\n',
      'import sys\ndel sys.path[0]\n',
      'import sys\nsys.meta_path.append(object())\n',
      'from sys import path\npath.insert(0, "lib")\n',
      'import site\nsite.addsitedir("src")\n',
    ];
    for (const code of changed) expect(frozen(code), code).toMatch(/where imports look/);
    // A script in the project's own folder that puts that folder first.
    const script = 'import sys, os\nsys.path.insert(0, os.path.dirname(__file__))\n';
    expect(frozen(script, 'run.py')).toBeUndefined();
    // Words in comments and strings change nothing.
    expect(frozen('# sys.path.insert(0, "lib")\nNOTE = "sys.path = []"\n')).toBeUndefined();
  });
});
