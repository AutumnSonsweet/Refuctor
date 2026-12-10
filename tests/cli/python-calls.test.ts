import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { entryCheck } from '../../src/cli/entry-calls.ts';
import {
  callablePythonEntries,
  MAX_PYTHON_ENTRIES,
  runPythonEntry,
} from '../../src/cli/python-calls.ts';
import type { ProjectFile } from '../../src/engine/types.ts';
import { PYSHOP } from '../helpers/pyshop.ts';
import { loadGrammar, python } from '../helpers/python.ts';
import { removeFolder } from '../helpers/temp.ts';

beforeAll(loadGrammar);

const roots: string[] = [];
afterAll(() => {
  // A Python that ran in the folder may take a moment to let go of it.
  for (const root of roots) removeFolder(root, 10);
});

const files = (tree: Record<string, string>): ProjectFile[] =>
  Object.entries(tree).map(([path, code]) => ({ path, code }));
const named = (entry: { plan: { entries: { name: string }[] } }) =>
  entry.plan.entries.map((e) => e.name);

function write(root: string, project: readonly ProjectFile[]) {
  for (const { path, code } of project) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), code);
  }
}

describe("a Python project's entries to call", () => {
  it('are its packages, with the functions they take from their modules', () => {
    const { callable, uncallable, left, roots } = callablePythonEntries(PYSHOP, [], [], false);
    expect(roots).toEqual(['src']);
    expect(callable.map((e) => [e.path, e.module, named(e)])).toEqual([
      ['src/pyshop/__init__.py', 'pyshop', ['receipt', 'count']],
    ]);
    expect([...uncallable]).toEqual([]);
    expect(left).toEqual([]);
    // One --entry gives comes first.
    const given = callablePythonEntries(PYSHOP, ['src/pyshop/money.py'], [], false).callable;
    expect(given.map((e) => [e.module, named(e)])).toEqual([
      ['pyshop.money', ['tax', 'with_tax', 'label']],
      ['pyshop', ['receipt', 'count']],
    ]);
    // One no import can name has nothing to be called by.
    const scripts = [...PYSHOP, { path: 'my-scripts/run.py', code: 'def go():\n    pass\n' }];
    const unnamed = callablePythonEntries(scripts, ['my-scripts/run.py'], [], false);
    expect([...unnamed.uncallable]).toEqual([['not-importable', ['my-scripts/run.py']]]);
    expect(unnamed.callable.map((e) => e.module)).toEqual(['pyshop']);
  });

  it('take public functions by the names they go by, and what a star takes', () => {
    const project = files({
      'pyproject.toml': '[project.scripts]\ntool = "app.cli:main"\n',
      'app/__init__.py': [
        'from .cart import total as sum_up, _rate',
        'from .tools import *',
        'def own(x):',
        '    return x',
        'def _hidden():',
        '    pass',
        '',
      ].join('\n'),
      'app/cart.py': 'def total(xs):\n    return sum(xs)\ndef _rate():\n    return 2\n',
      'app/tools.py': '__all__ = ["a"]\ndef a(x):\n    return x\ndef b(x):\n    return x\n',
      'app/cli.py': 'RATE = 2\n',
    });
    const { callable, uncallable } = callablePythonEntries(project, [], [], false);
    expect(callable.map((e) => [e.module, named(e)])).toEqual([['app', ['own', 'sum_up', 'a']]]);
    // A config names app.cli, which holds no function.
    expect([...uncallable]).toEqual([['no-functions', ['app/cli.py']]]);
  });

  it(`are ${MAX_PYTHON_ENTRIES} at most, and say which are left`, () => {
    const many: Record<string, string> = {};
    for (let i = 0; i < MAX_PYTHON_ENTRIES + 2; i++)
      many[`p${String(i).padStart(2, '0')}/__init__.py`] = 'def f(x):\n    return x\n';
    const { callable, left } = callablePythonEntries(files(many), [], [], false);
    expect(callable).toHaveLength(MAX_PYTHON_ENTRIES);
    expect(left).toEqual(['p20/__init__.py', 'p21/__init__.py']);
  });
});

describe.skipIf(!python)('calls to a Python entry', { timeout: 120_000 }, () => {
  it('import it by its name in a Python of their own, and tell a change that broke it', async () => {
    const root = mkdtempSync(join(tmpdir(), 'refuctor-pycalls-'));
    roots.push(root);
    write(root, PYSHOP);
    const { callable, roots: importRoots } = callablePythonEntries(
      PYSHOP,
      ['src/pyshop/report.py'],
      [],
      false,
    );
    const runs = entryCheck(callable, (entry) =>
      runPythonEntry(python as string, root, entry, importRoots),
    );
    expect(await runs.check()).toBeUndefined();
    expect(runs.report.unusable).toEqual([]);
    const [summary, pyshop] = runs.report.compared;
    // Its main block runs once more, as `python -m pyshop.report` would.
    expect(summary).toMatchObject({ path: 'src/pyshop/report.py', functions: 1 });
    expect(summary?.calls).toBeGreaterThan(1);
    expect(pyshop).toMatchObject({ path: 'src/pyshop/__init__.py', functions: 2 });
    expect(await runs.check()).toBeUndefined();
    // A module the package takes its functions from, broken.
    const cart = PYSHOP.find((f) => f.path === 'src/pyshop/cart.py')?.code ?? '';
    write(root, files({ 'src/pyshop/cart.py': cart.replace('n += item', 'n += item * 2') }));
    expect(await runs.check()).toMatchObject({ path: 'src/pyshop/__init__.py' });
  });
});
