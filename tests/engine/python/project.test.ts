import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { refuctorProject } from '../../../src/engine/index.ts';
import { refuctorPython } from '../../../src/engine/python/index.ts';
import { refuctorPythonProject } from '../../../src/engine/python/project.ts';
import { PY_PIPELINE } from '../../../src/engine/python/transforms/index.ts';
import { renameLying } from '../../../src/engine/python/transforms/renames.ts';
import type {
  FileResult,
  Level,
  ProjectFile,
  ProjectOptions,
  ProjectResult,
} from '../../../src/engine/types.ts';
import { PYSHOP } from '../../helpers/pyshop.ts';
import { loadGrammar, python } from '../../helpers/python.ts';
import { SHOP } from '../../helpers/shop.ts';
import { removeFolder } from '../../helpers/temp.ts';

beforeAll(loadGrammar);

const roots: string[] = [];
afterAll(() => {
  for (const root of roots) removeFolder(root);
});

const OPTIONS: ProjectOptions = { level: 'summit', seed: 1, locale: 'zh' };

/** The file a run made of an input file, wherever it moved it. */
const fileOf = (result: ProjectResult, path: string) =>
  result.files.find((f) => (f.status === 'moved' ? f.from : f.path) === path);
const codeOf = (result: ProjectResult, path: string) =>
  (fileOf(result, path) as Extract<FileResult, { code: string }>).code;
const statusOf = (result: ProjectResult, path: string) => fileOf(result, path)?.status;
const lines = (...rows: string[]) => `${rows.join('\n')}\n`;

/** The project's own tests, run on the files under the local CPython: whether they pass. */
function testsPass(files: readonly { path: string; code: string }[]): { ok: boolean; out: string } {
  const root = mkdtempSync(join(tmpdir(), 'refuctor-pyproject-'));
  roots.push(root);
  for (const { path, code } of files) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), code);
  }
  const run = spawnSync(python as string, ['-m', 'unittest', 'discover', '-q'], {
    cwd: root,
    encoding: 'utf8',
    env: { ...process.env, PYTHONPATH: join(root, 'src'), PYTHONDONTWRITEBYTECODE: '1' },
    timeout: 120_000,
  });
  return { ok: run.status === 0, out: run.stderr };
}

describe('a Python project', () => {
  it('messes up every module, and leaves what tools run by name and other files alone', () => {
    const result = refuctorPythonProject(PYSHOP, OPTIONS);
    for (const path of [
      'src/pyshop/cart.py',
      'src/pyshop/money.py',
      'src/pyshop/codes.py',
      'tests/test_cart.py',
    ])
      expect(['modified', 'moved'], path).toContain(statusOf(result, path));
    for (const path of ['setup.py', 'tests/conftest.py', 'README.md', 'pyproject.toml'])
      expect(statusOf(result, path), path).toBe('unchanged');
    const kept = result.files.filter((f) => f.status !== 'added');
    const sources = kept.map((f) => (f.status === 'moved' ? f.from : f.path)).sort();
    expect(sources).toEqual(PYSHOP.map((f) => f.path).sort());
    expect(result.runs.map((run) => run.id)).toContain('dead-code');
    expect(result.skipped).toEqual([]);
  });

  // Twelve runs of the local Python, each starting afresh.
  it.skipIf(!python)(
    'still passes its own tests at every level and with other seeds',
    { timeout: 180_000 },
    () => {
      for (const level of ['intern', 'contractor', 'legacy', 'summit'] as Level[]) {
        for (const seed of [1, 2, 3]) {
          const result = refuctorPythonProject(PYSHOP, { ...OPTIONS, level, seed });
          const files = result.files.filter((f) => f.status !== 'deleted');
          const run = testsPass(files as { path: string; code: string }[]);
          expect(run.ok, `${level} ${seed}\n${run.out}`).toBe(true);
        }
      }
    },
  );

  it('keeps the names other files reach by a string or replace on the module', () => {
    for (const seed of [1, 2, 3, 4, 5, 6]) {
      const result = refuctorPythonProject(PYSHOP, { ...OPTIONS, seed });
      const money = codeOf(result, 'src/pyshop/money.py');
      const cart = codeOf(result, 'src/pyshop/cart.py');
      // The test replaces money.tax, so with_tax has to keep calling it by that name.
      expect(money).toMatch(/^def tax\(/m);
      // Nor may it call a copy or a layer instead; dead code may define a copy it never calls.
      expect(money).not.toMatch(/(?<!def )\btax(?:_\w+|\w*(?:Copy|Old|New|V2))\(/);
      // mock.patch("pyshop.cart.total") swaps the function receipt calls.
      expect(cart).toMatch(/^def total\(/m);
    }
  });

  it('freezes what other files name, but not when nothing else names it', () => {
    const module = lines(
      'def helper(x):',
      '    return x + 1',
      '',
      'def run(xs):',
      '    return [helper(x) for x in xs]',
    );
    // Whether helper keeps its name, is renamed, or is renamed and gets its name put back.
    const outcome = (others: ProjectFile[]) => {
      const renamed = Array.from({ length: 8 }, (_, seed) =>
        codeOf(
          refuctorPythonProject([{ path: 'app/tools.py', code: module }, ...others], {
            ...OPTIONS,
            level: 'contractor',
            seed,
          }),
          'app/tools.py',
        ),
      ).filter((code) => !/^def helper\(/m.test(code));
      if (renamed.length === 0) return 'kept';
      return renamed.every((code) => /: "helper"\}\)$/m.test(code)) ? 'put back' : 'renamed';
    };
    expect(outcome([])).toBe('renamed');
    expect(
      outcome([{ path: 'app/main.py', code: 'from app import tools\ntools.helper = abs\n' }]),
    ).toBe('kept');
    expect(outcome([{ path: 'conf/logging.ini', code: 'handler = app.tools.helper\n' }])).toBe(
      'kept',
    );
    // Another module reading the names of functions may read this one's, which gets it back.
    expect(outcome([{ path: 'app/names.py', code: 'def name(f):\n    return f.__name__\n' }])).toBe(
      'put back',
    );
    // Reading the names of classes reads no function's.
    expect(
      outcome([
        {
          path: 'app/names.py',
          code: 'def name(x):\n    return type(x).__name__ + x.__class__.__qualname__\n',
        },
      ]),
    ).toBe('renamed');
    // Nor do the names of modules: one imported, or one of the project a from-import takes.
    const names = (code: string): ProjectFile => ({ path: 'app/names.py', code });
    const reads = 'import json\nfrom app import tools\nprint(json.__name__, tools.__name__)\n';
    expect(outcome([names(reads)])).toBe('renamed');
    // Unless the package has something by that name, which the from-import takes first.
    const init = { path: 'app/__init__.py', code: 'def tools():\n    pass\n' };
    expect(outcome([names(reads), init])).toBe('put back');
    // A module setting its own attributes changes nothing elsewhere.
    expect(
      outcome([
        { path: 'app/main.py', code: 'class A:\n    def f(self):\n        self.helper = 1\n' },
      ]),
    ).toBe('renamed');
    // Names are not put back where an audit hook would see it done.
    const hook = { path: 'app/audit.py', code: 'import sys\nsys.addaudithook(print)\n' };
    expect(outcome([names('def name(f):\n    return f.__name__\n'), hook])).toBe('kept');
  });

  it('adds no docstring, or no signature hint, anywhere once some module could read them', () => {
    const module = lines(
      'def scale(values, factor=2):',
      '    total = 0',
      '    for value in values:',
      '        total += value * factor',
      '    return total',
      '',
      'def label(name):',
      '    text = name.strip()',
      '    return text',
    );
    const outputs = (others: ProjectFile[]) =>
      Array.from({ length: 8 }, (_, seed) =>
        codeOf(
          refuctorPythonProject([{ path: 'app/tools.py', code: module }, ...others], {
            ...OPTIONS,
            level: 'contractor',
            seed,
          }),
          'app/tools.py',
        ),
      );
    // Whether no output got a docstring, and whether none got a hinted signature.
    const seen = (others: ProjectFile[]) => {
      const out = outputs(others);
      return {
        docs: !out.some((code) => code.includes('"""')),
        hints: !out.some((code) => /^def \w+\([^)]*:|\) ->/m.test(code)),
      };
    };
    expect(seen([])).toEqual({ docs: false, hints: false });
    const readers: [string, boolean, boolean][] = [
      ['import click\n', true, true],
      ['from fastapi import FastAPI\n', true, true],
      ['import pydoc\n', true, true],
      ['import doctest\n', true, false],
      ['import unittest\n', true, false],
      ['def doc(f):\n    return f.__doc__\n', true, false],
      ['import inspect\n\ndef params(f):\n    return inspect.signature(f)\n', false, true],
      ['from dataclasses import dataclass\n', false, true],
      ['print(1 +)\n', true, true],
      // A library may read whatever any module hands it, the functions of the others too.
      ['import requests\n', true, true],
      ['from . import tools\nimport app.tools, json\n', false, false],
    ];
    for (const [code, docs, hints] of readers)
      expect(seen([{ path: 'app/cli.py', code }]), code).toEqual({ docs, hints });
    // An argparse help text and a variable named signature read nothing.
    const argparse =
      'import argparse\np = argparse.ArgumentParser()\np.add_argument("-x", help="x")\n';
    const other = { path: 'app/cli.py', code: `${argparse}signature = 1\n` };
    expect(seen([other])).toEqual({ docs: false, hints: false });
  });

  it('imports no standard module the project has a module of its own named like', () => {
    const code = lines(
      'def loads(text):',
      '    count = 0',
      '    count += len(text)',
      '    return count',
      '',
      'def dumps(value):',
      '    return str(value)',
    );
    const imports = /^import (?:json|copy)\b/m;
    const seeds = Array.from({ length: 8 }, (_, seed) => seed);
    // As a file of its own it may import both, to call them for nothing, and threading for a bag.
    const alone = seeds.flatMap((seed) => {
      const result = refuctorPython(code, { ...OPTIONS, seed });
      return result.ok ? [result.code] : [];
    });
    expect(alone.some((output) => imports.test(output))).toBe(true);
    expect(alone.some((output) => output.includes('import threading as _threading'))).toBe(true);
    // Inside the package json, `import json` would find the package itself.
    const files = [
      { path: 'json/__init__.py', code },
      { path: 'tools/copy.py', code: 'x = 1\n' },
      { path: 'tools/threading.py', code: 'x = 1\n' },
    ];
    for (const seed of seeds) {
      const result = refuctorPythonProject(files, { ...OPTIONS, seed });
      expect(codeOf(result, 'json/__init__.py')).not.toMatch(imports);
      expect(codeOf(result, 'json/__init__.py')).not.toContain('threading');
    }
    // Modules inside a package are no match for the standard library's, unless a script there
    // puts the package's folder on sys.path, or the project changes sys.path itself.
    const outputs = (extra: Record<string, string>) =>
      seeds.map((seed) => {
        const project = Object.entries({
          'app/__init__.py': '',
          'app/json.py': 'x = 1\n',
          'app/threading.py': 'x = 1\n',
          'app/work.py': code,
          ...extra,
        }).map(([path, text]) => ({ path, code: text }));
        return codeOf(refuctorPythonProject(project, { ...OPTIONS, seed }), 'app/work.py');
      });
    const inPackage = outputs({});
    expect(inPackage.some((output) => imports.test(output))).toBe(true);
    expect(inPackage.some((output) => output.includes('import threading as _threading'))).toBe(
      true,
    );
    const scripts: Record<string, string>[] = [
      { 'app/run.py': 'if __name__ == "__main__":\n    print(1)\n' },
      { 'boot.py': 'import sys\nsys.path.insert(0, "app")\n' },
    ];
    for (const extra of scripts)
      for (const output of outputs(extra)) {
        expect(output).not.toMatch(/^import json\b/m);
        expect(output).not.toContain('threading');
      }
  });

  it('imports nothing a file beside a file alone stands in for, or for what the import loads', () => {
    const code = lines(
      'def loads(text):',
      '    count = 0',
      '    count += len(text)',
      '    return count',
      '',
      'def dumps(value):',
      '    return str(value)',
    );
    const imported = (siblings?: string[]) => {
      const outputs = Array.from({ length: 8 }, (_, seed) => {
        const languages = siblings && { python: { siblings } };
        const result = refuctorPython(code, { ...OPTIONS, seed, ...(languages && { languages }) });
        return result.ok ? result.code : '';
      });
      return ['json', 'copy', 'threading'].filter((module) =>
        outputs.some((output) => new RegExp(`^import ${module}\\b`, 'm').test(output)),
      );
    };
    expect(imported()).toEqual(['json', 'copy', 'threading']);
    expect(imported(['work.py', 'json.py', 'notes.txt'])).toEqual(['copy', 'threading']);
    // The file itself, as `import json` in json.py run as a script finds json.py.
    expect(imported(['json.py'])).toEqual(['copy', 'threading']);
    // `import json` loads enum, `import copy` weakref and `import threading` warnings.
    expect(imported(['enum.py'])).toEqual(['copy', 'threading']);
    expect(imported(['weakref'])).toEqual(['json', 'threading']);
    expect(imported(['warnings.cpython-313-darwin.so'])).toEqual(['json', 'copy']);
  });

  it('gives each module random streams of its own, by its path', () => {
    const code = codeOf(refuctorPythonProject(PYSHOP, OPTIONS), 'src/pyshop/money.py');
    const moved = PYSHOP.map((f) =>
      f.path === 'src/pyshop/money.py' ? { ...f, path: 'src/pyshop/money2.py' } : f,
    );
    expect(codeOf(refuctorPythonProject(moved, OPTIONS), 'src/pyshop/money2.py')).not.toBe(code);
    expect(codeOf(refuctorPythonProject(PYSHOP, OPTIONS), 'src/pyshop/money.py')).toBe(code);
  });

  it('leaves out what it is asked to in a file, and says so', () => {
    const skipIn = { 'src/pyshop/money.py': ['dead-code' as const] };
    const result = refuctorPythonProject(PYSHOP, { ...OPTIONS, skipIn });
    expect(result.droppedIn).toContainEqual({
      path: 'src/pyshop/money.py',
      id: 'dead-code',
      reason: 'asked',
    });
    expect(codeOf(result, 'src/pyshop/money.py')).not.toMatch(/^\s+if [A-Z_0-9]+:$/m);
  });

  it('copies a module it cannot read, and freezes every word in it', () => {
    const files = [
      { path: 'a.py', code: 'def helper(x):\n    return x\n\ndef run():\n    return helper(1)\n' },
      { path: 'b.py', code: 'from a import helper\nprint(f"{helper(1)=}" if True else)\n' },
    ];
    for (const seed of [1, 2, 3, 4]) {
      const result = refuctorPythonProject(files, { ...OPTIONS, level: 'contractor', seed });
      expect(result.skipped.map((s) => s.path)).toEqual(['b.py']);
      expect(statusOf(result, 'b.py')).toBe('unchanged');
      expect(codeOf(result, 'a.py')).toMatch(/^def helper\(/m);
    }
  });

  it('keeps a file nothing changed as it came, Windows line endings and all', () => {
    const files = [{ path: 'a.py', code: 'x = 1\r\n' }];
    const skip = PY_PIPELINE.intern.map((transform) => transform.id);
    const result = refuctorPythonProject(files, { ...OPTIONS, level: 'intern', skip });
    expect(result.files).toEqual([{ status: 'unchanged', path: 'a.py', code: 'x = 1\r\n' }]);
  });
});

describe('a project of JavaScript and Python', () => {
  const MIXED = [...SHOP, ...PYSHOP.map((f) => ({ ...f, path: `py/${f.path}` }))];

  it('messes up each language with its own engine, and the JavaScript as it would alone', () => {
    const alone = refuctorProject(MIXED, OPTIONS);
    const both = refuctorProject(MIXED, OPTIONS, { python: refuctorPythonProject });
    for (const file of alone.files) {
      if (file.path.endsWith('.py')) {
        expect(file.status).toBe('unchanged');
        continue;
      }
      expect(both.files).toContainEqual(file);
    }
    expect(statusOf(both, 'py/src/pyshop/cart.py')).toBe('modified');
    // Each language's runs are summed by transform.
    const sum = (result: ProjectResult, id: string) =>
      result.runs.find((run) => run.id === id)?.changes ?? 0;
    const python = refuctorPythonProject(MIXED, OPTIONS);
    expect(sum(both, 'rename-lying')).toBe(
      sum(alone, 'rename-lying') + sum(python, 'rename-lying'),
    );
    expect(both.runs.map((run) => run.id)).toContain('just-in-case');
  });

  it('runs only the Python engine on a project of Python alone', () => {
    const result = refuctorProject(PYSHOP, OPTIONS, { python: refuctorPythonProject });
    expect(result).toEqual(refuctorPythonProject(PYSHOP, OPTIONS));
  });

  it('leaves Python as it came when no Python engine is given', () => {
    const result = refuctorProject(PYSHOP, OPTIONS);
    expect(result.files.every((f) => f.status === 'unchanged')).toBe(true);
  });
});

describe('a Python transform that throws', () => {
  it('is left out of each module it threw in, with what it threw', () => {
    const spy = vi.spyOn(renameLying, 'run').mockImplementation(() => {
      throw new Error('a bug in a transform');
    });
    try {
      const result = refuctorPythonProject(PYSHOP, OPTIONS);
      expect(result.droppedIn.length).toBeGreaterThan(0);
      for (const dropped of result.droppedIn) {
        expect(dropped).toMatchObject({ id: 'rename-lying', reason: 'threw' });
        expect(dropped.detail?.split('\n')[0]).toBe('Error: a bug in a transform');
      }
    } finally {
      spy.mockRestore();
    }
  });
});
