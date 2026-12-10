import { describe, expect, it } from 'vitest';
import { importRoots, testFramework, topLevelModules } from '../../../src/engine/python/layout.ts';
import { PYSHOP } from '../../helpers/pyshop.ts';

const files = (tree: Record<string, string>) =>
  Object.entries(tree).map(([path, code]) => ({ path, code }));

describe('where a project imports its packages from', () => {
  it('is the project folder for a flat project, and the one its config names', () => {
    expect(importRoots(files({ 'shop/__init__.py': '', 'tests/test_a.py': '' }))).toEqual(['']);
    expect(importRoots(PYSHOP)).toEqual(['src']);
    const said = (config: string, text: string) =>
      importRoots(files({ [config]: text, 'lib/shop/__init__.py': '' }));
    expect(said('pyproject.toml', '[tool.setuptools.package-dir]\n"" = "lib"\n')).toEqual(['lib']);
    expect(said('pyproject.toml', '[tool.setuptools]\npackage-dir = {"" = "lib"}\n')).toEqual([
      'lib',
    ]);
    expect(said('pyproject.toml', '[tool.setuptools.packages.find]\nwhere = ["lib"]\n')).toEqual([
      'lib',
    ]);
    expect(
      said('pyproject.toml', '[tool.poetry]\npackages = [{ include = "shop", from = "lib" }]\n'),
    ).toEqual(['lib']);
    expect(said('pyproject.toml', '[tool.pdm.build]\npackage-dir = "lib"\n')).toEqual(['lib']);
    expect(
      said('pyproject.toml', '[tool.hatch.build.targets.wheel]\npackages = ["lib/shop"]\n'),
    ).toEqual(['lib']);
    expect(said('setup.cfg', '[options]\npackage_dir =\n    =lib\n')).toEqual(['lib']);
    expect(said('setup.py', 'setup(package_dir={"": "lib"})\n')).toEqual(['lib']);
  });

  it('is src when that holds a package and is none, and each config folder has its own', () => {
    expect(importRoots(files({ 'src/shop/__init__.py': '', 'setup.py': 'setup()' }))).toEqual([
      'src',
    ]);
    expect(importRoots(files({ 'src/__init__.py': '', 'src/shop/__init__.py': '' }))).toEqual(['']);
    expect(
      importRoots(
        files({
          'api/pyproject.toml': '[project]\nname = "api"\n',
          'api/src/api/__init__.py': '',
          'tools/setup.py': 'setup()',
          'tools/tool.py': '',
        }),
      ),
    ).toEqual(['api/src', 'tools']);
  });

  it('holds the modules and regular packages an install of the project would bring', () => {
    expect(topLevelModules(PYSHOP, ['src'])).toEqual(['pyshop']);
    const flat = files({
      'shop/__init__.py': '',
      'shop/cart.py': '',
      'tool.py': '',
      'my-script.py': '',
      'docs/conf.py': '',
      'README.md': '',
    });
    expect(topLevelModules(flat, [''])).toEqual(['shop', 'tool']);
  });
});

describe('how a project runs its Python tests', () => {
  it('is pytest by its config, a conftest.py, or tests that import it or nothing', () => {
    expect(testFramework(PYSHOP)).toBe('pytest');
    expect(testFramework(files({ 'a.py': '', 'pytest.ini': '[pytest]\n' }))).toBe('pytest');
    expect(
      testFramework(files({ 'pyproject.toml': '[tool.pytest.ini_options]\naddopts = "-q"\n' })),
    ).toBe('pytest');
    expect(testFramework(files({ 'setup.cfg': '[tool:pytest]\n' }))).toBe('pytest');
    expect(testFramework(files({ 'tests/test_a.py': 'def test_a():\n    assert 1\n' }))).toBe(
      'pytest',
    );
    expect(testFramework(files({ 'a_test.py': 'import pytest\n' }))).toBe('pytest');
  });

  it('is unittest when every test file imports it, and nothing without tests', () => {
    const unittest = 'import unittest\n\nclass T(unittest.TestCase):\n    pass\n';
    expect(testFramework(files({ 'tests/test_a.py': unittest, 'tests/test_b.py': unittest }))).toBe(
      'unittest',
    );
    expect(
      testFramework(files({ 'tests/test_a.py': unittest, 'tests/test_b.py': 'def test_b(): 0' })),
    ).toBe('pytest');
    expect(testFramework(files({ 'shop.py': '', 'test.js': '', 'README.md': 'pytest' }))).toBe(
      undefined,
    );
  });
});
