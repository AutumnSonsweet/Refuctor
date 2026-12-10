import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { refuctorProject } from '../../../src/engine/index.ts';
import { Places } from '../../../src/engine/places.ts';
import { POOLS } from '../../../src/engine/pools/index.ts';
import type { Pools } from '../../../src/engine/pools/types.ts';
import { pythonLayout } from '../../../src/engine/python/entries.ts';
import { moduleGraph } from '../../../src/engine/python/modules.ts';
import {
  backupOf,
  type NewFileContext,
  numberedStems,
  relayImports,
} from '../../../src/engine/python/new-files.ts';
import { refuctorPythonProject } from '../../../src/engine/python/project.ts';
import { PY_TUNING } from '../../../src/engine/python/tuning.ts';
import { Rng } from '../../../src/engine/random.ts';
import type { FileResult, Level, ProjectOptions } from '../../../src/engine/types.ts';
import { PYSHOP } from '../../helpers/pyshop.ts';
import { loadGrammar, python } from '../../helpers/python.ts';
import { SHOP } from '../../helpers/shop.ts';
import { removeFolder } from '../../helpers/temp.ts';

beforeAll(loadGrammar);

const roots: string[] = [];
afterAll(() => {
  for (const root of roots) removeFolder(root);
});

const lines = (...rows: string[]) => `${rows.join('\n')}\n`;
type Added = Extract<FileResult, { status: 'added' }>;
const addedIn = (files: readonly FileResult[]) =>
  files.filter((f): f is Added => f.status === 'added');

/** Draws that always come out first: every chance taken, the first of every list. */
class First extends Rng {
  override next(): number {
    return 0;
  }
}

function contextOf(
  tree: Record<string, string>,
  level: Level = 'legacy',
  pools: Pools = POOLS.zh,
): NewFileContext {
  const files = Object.entries(tree).map(([path, code]) => ({ path, code }));
  const graph = moduleGraph(files);
  return {
    graph,
    layout: pythonLayout(files, graph),
    places: new Places(Object.keys(tree), new Set()),
    words: new Set(files.flatMap((f) => f.code.match(/\w+/g) ?? [])),
    generated: new Set(),
    tuning: PY_TUNING[level],
    pools,
  };
}

const APP = {
  'app/__init__.py': '',
  'app/cart.py': lines(
    'def total(xs):',
    '    return sum(xs)',
    '',
    'def _rate():',
    '    return 2',
    '',
    'class Cart:',
    '    pass',
  ),
  'app/report.py': lines(
    'from .cart import total, Cart',
    'from app.cart import _rate',
    '',
    'def show(xs):',
    '    return total(xs) * _rate()',
  ),
};

describe('relays', () => {
  it('take the names an import took, by name unless a star takes just as much', () => {
    const relayed = relayImports('app/report.py', contextOf(APP), new First(1));
    expect(relayed?.relays).toEqual([
      { path: 'app/zhongzhuan.py', from: 'app/report.py', code: 'from .cart import *\n' },
      { path: 'app/zhongzhuan2.py', from: 'app/report.py', code: 'from .cart import _rate\n' },
    ]);
    expect(relayed?.code).toBe(
      APP['app/report.py']
        .replace('from .cart', 'from .zhongzhuan')
        .replace('from app.cart', 'from app.zhongzhuan2'),
    );
    expect(relayed?.changes).toBe(2);
  });

  it("go through a package's own relay when the import was from the package", () => {
    const tree = { ...APP, 'main.py': 'from app import cart\nprint(cart.total([1]))\n' };
    const relayed = relayImports('main.py', contextOf(tree), new First(1));
    expect(relayed?.relays).toEqual([
      { path: 'app/zhongzhuan.py', from: 'main.py', code: 'from . import cart\n' },
    ]);
    expect(relayed?.code).toMatch(/^from app\.zhongzhuan import cart$/m);
  });

  it('pass on what an __all__ lists, and only by name what it leaves out', () => {
    const tree = { ...APP, 'app/cart.py': `__all__ = ["total"]\n${APP['app/cart.py']}` };
    const relayed = relayImports('app/report.py', contextOf(tree), new First(1));
    expect(relayed?.relays.map((r) => r.code)).toEqual([
      'from .cart import total, Cart\n',
      'from .cart import _rate\n',
    ]);
  });

  it('have names no file of the project says', () => {
    const tree = { ...APP, 'README.md': 'zhongzhuan zhongzhuan2 daochu\n' };
    const relayed = relayImports('app/report.py', contextOf(tree), new First(1));
    expect(relayed?.relays.map((r) => r.path)).toEqual([
      'app/zhongzhuan3.py',
      'app/zhongzhuan4.py',
    ]);
  });

  it('take words after a name that ends in a digit, which another digit would make a version', () => {
    expect(numberedStems('zhongzhuan')).toEqual([
      'zhongzhuan',
      'zhongzhuan2',
      'zhongzhuan3',
      'zhongzhuan4',
      'zhongzhuan5',
    ]);
    expect(numberedStems('v2')).toEqual(['v2', 'v2_new', 'v2_bak', 'v2_old', 'v2_copy']);
  });

  it('leave imports alone where a relay could change what they get', () => {
    const none = (tree: Record<string, string>, path = 'app/report.py') =>
      relayImports(path, contextOf(tree), new First(1));
    expect(none(APP)).toBeDefined();
    // On a cycle of imports: half run, cart could hand out other names.
    expect(none({ ...APP, 'app/cart.py': `from .report import show\n${APP['app/cart.py']}` })).toBe(
      undefined,
    );
    // A package whose attributes __getattr__ or __dir__ makes up.
    expect(none({ ...APP, 'app/__init__.py': 'def __getattr__(name):\n    return 1\n' })).toBe(
      undefined,
    );
    // `from app import *` would take the relay, unless __all__ says what it takes.
    const star = { ...APP, 'main.py': 'from app import *\n' };
    expect(none(star)).toBeUndefined();
    expect(none({ ...star, 'app/__init__.py': '__all__ = []\n' })).toBeDefined();
    // A module right in an import root has no package to keep a relay in.
    expect(none({ 'a.py': 'def f(): pass\n', 'b.py': 'from a import f\n' }, 'b.py')).toBe(
      undefined,
    );
    // Imports in a function, and star imports, stay as they are.
    expect(
      none({ ...APP, 'app/report.py': 'def show():\n    from .cart import total\n' }),
    ).toBeUndefined();
    expect(none({ ...APP, 'app/report.py': 'from .cart import *\n' })).toBeUndefined();
    // A project that changes where imports look.
    expect(none({ ...APP, 'boot.py': 'import sys\nsys.path.append("lib")\n' })).toBeUndefined();
    // No relays below legacy.
    expect(relayImports('app/report.py', contextOf(APP, 'contractor'), new First(1))).toBe(
      undefined,
    );
  });
});

describe('backups', () => {
  const backup = (tree: Record<string, string>, path: string, pools?: Pools) =>
    backupOf(path, tree[path] as string, contextOf(tree, 'legacy', pools), new First(1));
  const withCopies = (copies: string[]): Pools => ({
    ...POOLS.zh,
    files: { ...POOLS.zh.files, copies },
  });

  it('copy a module under a name copies end up with, a note on top', () => {
    expect(backup(APP, 'app/cart.py')).toEqual({
      path: 'app/cart.old.py',
      from: 'app/cart.py',
      code: `# ${POOLS.zh.files.copyNotes[0]}\n${APP['app/cart.py']}`,
    });
    // Under the encoding declaration, which only counts on the first two lines.
    const head = '# -*- coding: latin-1 -*-\n# vim: set fileencoding=latin-1 :\n';
    const tree = { ...APP, 'app/cart.py': `${head}X = 1\n` };
    expect(backup(tree, 'app/cart.py')?.code).toBe(
      `${head}# ${POOLS.zh.files.copyNotes[0]}\nX = 1\n`,
    );
  });

  it('have names no test runner collects and no file of the project says', () => {
    const pools = withCopies(['test_{name}', '{name}_test', '{name}_bak', '{name}_v2']);
    expect(backup(APP, 'app/cart.py', pools)?.path).toBe('app/cart_bak.py');
    const said = { ...APP, 'README.md': 'cart_bak\n' };
    expect(backup(said, 'app/cart.py', pools)?.path).toBe('app/cart_v2.py');
    // A folder an import of the same name would find, as a namespace package.
    const folders = withCopies(['beifen/{name}_bak', '{name}_v2']);
    expect(backup(APP, 'app/cart.py', folders)?.path).toBe('app/beifen/cart_bak.py');
    expect(backup({ ...said, 'README.md': 'beifen\n' }, 'app/cart.py', folders)?.path).toBe(
      'app/cart_v2.py',
    );
    // A copy in another folder would break relative imports, if anything ran it.
    expect(backup(APP, 'app/report.py', folders)?.path).toBe('app/report_v2.py');
  });

  it('are not made of entries, tests, packages or __main__', () => {
    const tree = {
      ...APP,
      'app/__main__.py': 'print(1)\n',
      'tool.py': 'if __name__ == "__main__":\n    print(1)\n',
      'tests/test_cart.py': 'def test_total(): pass\n',
      'tests/helpers.py': 'def make(): pass\n',
    };
    for (const path of ['app/__init__.py', 'app/__main__.py', 'tool.py', 'tests/test_cart.py'])
      expect(backup(tree, path), path).toBeUndefined();
    expect(backup(tree, 'tests/helpers.py')?.path).toBe('tests/helpers.old.py');
  });
});

describe('a Python project with new files', () => {
  const OPTIONS: ProjectOptions = { level: 'summit', seed: 3, locale: 'zh' };

  it('gets relays and backups, which the files that are there do not clash with', () => {
    const result = refuctorPythonProject(PYSHOP, OPTIONS);
    const added = addedIn(result.files);
    expect(added.map((f) => [f.by, f.path, f.from])).toEqual([
      ['relay-files', 'src/pyshop/tongyong_daochu.py', 'tests/test_cart.py'],
      ['relay-files', 'src/pyshop/zhongzhuan.py', 'tests/test_cart.py'],
      ['dead-files', 'src/pyshop/新建文件夹/money - 副本.py', 'src/pyshop/money.py'],
    ]);
    const sum = (id: string) => result.runs.find((run) => run.id === id)?.changes;
    expect(sum('relay-files')).toBe(1);
    expect(sum('dead-files')).toBe(1);
    // A path another file holds, in any case, is no place for one.
    const others = ['src/pyshop/ZhongZhuan.py', 'src/pyshop/新建文件夹/Money - 副本.py'];
    const around = addedIn(refuctorPythonProject(PYSHOP, { ...OPTIONS, others }).files);
    expect(around.map((f) => f.path)).not.toContain('src/pyshop/zhongzhuan.py');
    expect(around.map((f) => f.path)).not.toContain('src/pyshop/新建文件夹/money - 副本.py');
    expect(around.filter((f) => f.by === 'dead-files')).toHaveLength(1);
  });

  it('gets none where it cannot see every import, or its tests collect any file', () => {
    // Its conftest.py puts a folder on sys.path that imports look in nowhere else.
    const elsewhere = PYSHOP.map((f) =>
      f.path === 'tests/conftest.py' ? { ...f, code: f.code.replace('"src"', '"lib"') } : f,
    );
    expect(addedIn(refuctorPythonProject(elsewhere, OPTIONS).files)).toEqual([]);
    const collects = PYSHOP.map((f) =>
      f.path === 'pyproject.toml'
        ? { ...f, code: `${f.code}\n[tool.pytest.ini_options]\npython_files = ["*.py"]\n` }
        : f,
    );
    for (const seed of [1, 2, 3, 4]) {
      const added = addedIn(refuctorPythonProject(collects, { ...OPTIONS, seed }).files);
      expect(added.filter((f) => f.by === 'dead-files')).toEqual([]);
    }
  });

  it('leaves out the relays of an importer and the backup of a module, when asked', () => {
    const skipIn = {
      'tests/test_cart.py': ['relay-files' as const],
      'src/pyshop/money.py': ['dead-files' as const],
    };
    const result = refuctorPythonProject(PYSHOP, { ...OPTIONS, skipIn });
    expect(addedIn(result.files)).toEqual([]);
  });

  it('makes no backup of a module given as an entry', () => {
    const entries = ['src/pyshop/money.py'];
    const result = refuctorPythonProject(PYSHOP, { ...OPTIONS, entries });
    expect(addedIn(result.files).filter((f) => f.by === 'dead-files')).toEqual([]);
  });

  // Four runs of the local Python, each starting afresh.
  it.skipIf(!python)('still passes its own tests', { timeout: 120_000 }, () => {
    const runs: [Level, number][] = [
      ['legacy', 2],
      ['legacy', 3],
      ['summit', 3],
      ['summit', 4],
    ];
    for (const [level, seed] of runs) {
      const result = refuctorPythonProject(PYSHOP, { ...OPTIONS, level, seed });
      const made = result.files.filter((f) => f.status === 'added' || f.status === 'moved');
      expect(made.length, `${level} ${seed}`).toBeGreaterThan(1);
      const root = mkdtempSync(join(tmpdir(), 'refuctor-pynew-'));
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
  });

  it("joins the JavaScript's, and keeps clear of where they went", () => {
    const MIXED = [...SHOP, ...PYSHOP.map((f) => ({ ...f, path: `py/${f.path}` }))];
    const alone = refuctorProject(MIXED, OPTIONS);
    let seen: readonly string[] = [];
    const both = refuctorProject(MIXED, OPTIONS, {
      python: (files, options, shared) => {
        seen = shared.others;
        return refuctorPythonProject(files, options, shared);
      },
    });
    const ofJs = alone.files.filter((f) => f.status === 'added' || f.status === 'moved');
    expect(ofJs.length).toBeGreaterThan(0);
    expect(seen).toEqual(ofJs.map((f) => f.path));
    for (const file of alone.files)
      if (!file.path.endsWith('.py')) expect(both.files).toContainEqual(file);
    const python = addedIn(both.files).filter((f) => f.path.startsWith('py/'));
    expect(python.length).toBeGreaterThan(0);
    const paths = both.files.map((f) => f.path);
    expect(paths).toEqual([...paths].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)));
    expect(new Set(paths).size).toBe(paths.length);
  });
});
