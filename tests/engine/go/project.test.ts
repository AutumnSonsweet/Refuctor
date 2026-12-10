import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { goEmbeds, isBuiltByGo } from '../../../src/engine/go/layout.ts';
import { backupText, GoPackages, refuctorGoProject } from '../../../src/engine/go/project.ts';
import { renameLying } from '../../../src/engine/go/transforms/renames.ts';
import { refuctorProject } from '../../../src/engine/index.ts';
import { isAvoided } from '../../../src/engine/places.ts';
import { refuctorPythonProject } from '../../../src/engine/python/project.ts';
import type {
  FileResult,
  Level,
  ProjectFile,
  ProjectOptions,
  ProjectResult,
  SharedPlaces,
} from '../../../src/engine/types.ts';
import { go, loadGoGrammar, runGo } from '../../helpers/go.ts';
import { GOSHOP } from '../../helpers/goshop.ts';
import { PYSHOP } from '../../helpers/pyshop.ts';
import { loadGrammar as loadPythonGrammar } from '../../helpers/python.ts';
import { SHOP } from '../../helpers/shop.ts';
import { removeFolder } from '../../helpers/temp.ts';
import { lines, SWEEP } from './mess.ts';

beforeAll(loadGoGrammar);
beforeAll(loadPythonGrammar);

const roots: string[] = [];
afterAll(() => {
  // A go command a timed-out test started may still hold the folder for a moment.
  for (const root of roots) removeFolder(root, 10);
});

const OPTIONS: ProjectOptions = { level: 'summit', seed: 1, locale: 'zh' };

const fileAt = (result: ProjectResult, path: string) =>
  result.files.find((f) => f.path === path) as Extract<FileResult, { code: string }>;
const added = (result: ProjectResult) =>
  result.files.filter((f): f is Extract<FileResult, { status: 'added' }> => f.status === 'added');
/** The Go files the shop builds on any system: all but the ones it never builds. */
const BUILT = new Set(
  GOSHOP.map((f) => f.path).filter((p) => isBuiltByGo(p) && p !== 'tools/gen.go'),
);

describe('the Go files of a project', () => {
  it('are the .go files of folders the go command builds, under names it builds', () => {
    expect(isBuiltByGo('main.go')).toBe(true);
    expect(isBuiltByGo('cart/cart_test.go')).toBe(true);
    expect(isBuiltByGo('cart/Cart.GO')).toBe(false);
    expect(isBuiltByGo('testdata/a.go')).toBe(false);
    expect(isBuiltByGo('cart/testdata/a.go')).toBe(false);
    expect(isBuiltByGo('vendor/example.com/x/x.go')).toBe(false);
    expect(isBuiltByGo('_attic/old.go')).toBe(false);
    expect(isBuiltByGo('.github/x.go')).toBe(false);
    expect(isBuiltByGo('cart/_scratch.go')).toBe(false);
    // A file may be named testdata.go or vendor.go.
    expect(isBuiltByGo('cart/vendor.go')).toBe(true);
  });

  it('leave every other file as it came, and change only those built here when told', () => {
    const result = refuctorGoProject(GOSHOP, OPTIONS);
    for (const path of ['go.mod', 'README.md', 'web/static/index.html', '_attic/old.go'])
      expect(fileAt(result, path)).toMatchObject({ status: 'unchanged' });
    // What it does not read is no file the go command builds either.
    expect(fileAt(result, 'testdata/broken.go')).toMatchObject({ status: 'unchanged' });
    expect(result.skipped).toEqual([]);
    expect(fileAt(result, 'cart/cart.go').status).toBe('modified');
    expect(fileAt(result, 'tools/gen.go').status).toBe('modified');

    const compiled = new Set(['main.go', 'cart/cart.go', 'cart/money.go']);
    const here = refuctorGoProject(GOSHOP, { ...OPTIONS, languages: { go: { compiled } } });
    for (const file of here.files.filter((f) => f.status !== 'added'))
      expect(file.status, file.path).toBe(compiled.has(file.path) ? 'modified' : 'unchanged');
    expect(added(here).every((copy) => compiled.has(copy.from))).toBe(true);
  });

  it('see what the other files of their package declare', () => {
    // Twelve uses of any, of which old-idioms writes some as interface{} where it is Go's.
    const uses = Array.from(
      { length: 12 },
      (_, i) => `func f${i}(x any) any {\n\treturn x\n}\n`,
    ).join('\n');
    const project = (folder: string): ProjectFile[] => [
      { path: 'p/uses.go', code: `package p\n\n${uses}` },
      { path: `${folder}/any.go`, code: `package p\n\ntype any = int\n` },
    ];
    const options: ProjectOptions = { ...OPTIONS, level: 'contractor' };
    const elsewhere = refuctorGoProject(project('q'), options);
    expect(fileAt(elsewhere, 'p/uses.go').code).toContain('interface{}');
    const same = refuctorGoProject(project('p'), options);
    expect(fileAt(same, 'p/uses.go').code).not.toContain('interface{}');
  });

  it('move no line while any Go file of the project may read line numbers', () => {
    const work = GOSHOP.find((f) => f.path === 'cart/cart.go') as ProjectFile;
    const logs = (path: string, pkg: string): ProjectFile => ({
      path,
      code: `package ${pkg}\n\nimport "log"\n\nfunc init() {\n\t// It prints where each line was logged from.\n\tlog.SetFlags(log.Lshortfile)\n}\n`,
    });
    const lint = { path: 'tools/lint/go.mod', code: 'module example.com/lint\n\ngo 1.22\n' };
    // A package that logs the file and line it was called from, whoever imports it.
    const zap: ProjectFile = {
      path: 'tools/report/report.go',
      code: 'package report\n\nimport "go.uber.org/zap"\n\n// Logger logs where it was called from.\nvar Logger = zap.Must(zap.NewDevelopment())\n',
    };
    const lines = (code: string) => code.split('\n').length;
    for (const seed of [1, 2, 3]) {
      const options = { ...OPTIONS, level: 'legacy', seed } as const;
      const linesOf = (extra: ProjectFile[]) =>
        lines(fileAt(refuctorGoProject([...GOSHOP, ...extra], options), 'cart/cart.go').code);
      expect(linesOf([])).toBeGreaterThan(lines(work.code));
      // In its package, in another package of its module, in another module (which may replace
      // one this module needs): no line of it moves.
      expect(linesOf([logs('cart/log_test.go', 'cart_test')])).toBe(lines(work.code));
      expect(linesOf([logs('web/log_test.go', 'web_test')])).toBe(lines(work.code));
      expect(linesOf([lint, logs('tools/lint/log.go', 'lint')])).toBe(lines(work.code));
      expect(linesOf([zap])).toBe(lines(work.code));
    }
  });

  it('move lines past names that only look like what reads line numbers', () => {
    const work = GOSHOP.find((f) => f.path === 'cart/cart.go') as ProjectFile;
    const test = (...rows: string[]): ProjectFile => ({
      path: 'web/where_test.go',
      code: lines('package web_test', '', ...rows),
    });
    // A stack and a caller of its own, the garbage collector tuned, a line comment set in.
    const lookalike = test(
      'import "runtime/debug"',
      '',
      'type frames struct{ Stack []string }',
      '',
      'func (f frames) Caller() string { return f.Stack[0] }',
      '',
      'func init() {',
      '\tdebug.SetGCPercent(50)',
      '\t//line elsewhere.go:1',
      '\t_ = frames{Stack: []string{"main"}}.Caller()',
      '}',
    );
    const aliased = test('import rt "runtime"', '', 'func init() { _, _, _, _ = rt.Caller(0) }');
    const flags = test(
      'import "log"',
      '',
      'func init() {',
      '\tflags := log.Flags()',
      '\tlog.SetFlags(flags)',
      '}',
    );
    const count = (code: string) => code.split('\n').length;
    for (const seed of [1, 2, 3]) {
      const options = { ...OPTIONS, level: 'legacy', seed } as const;
      const linesOf = (extra: ProjectFile) =>
        count(fileAt(refuctorGoProject([...GOSHOP, extra], options), 'cart/cart.go').code);
      expect(linesOf(lookalike)).toBeGreaterThan(count(work.code));
      expect(linesOf(aliased)).toBe(count(work.code));
      expect(linesOf(flags)).toBe(count(work.code));
    }
  });

  it('move no line of a package that logs, where the main package says to log where from', () => {
    const flags: ProjectFile = {
      path: 'flags.go',
      code: 'package main\n\nimport "log"\n\nfunc init() {\n\tlog.SetFlags(log.LstdFlags | log.Llongfile)\n}\n',
    };
    const audit: ProjectFile = {
      path: 'cart/audit.go',
      code: 'package cart\n\nimport "log"\n\n// Audit logs what was added.\nfunc Audit(name string, count int) {\n\tif count > 1 {\n\t\tlog.Printf("added %d of %s", count, name)\n\t} else {\n\t\tlog.Printf("added %s", name)\n\t}\n}\n',
    };
    const lines = (code: string) => code.split('\n').length;
    for (const seed of [1, 2, 3, 4]) {
      const options = { ...OPTIONS, level: 'legacy', seed } as const;
      const result = refuctorGoProject([...GOSHOP, flags, audit], options);
      for (const file of [audit, GOSHOP.find((f) => f.path === 'cart/cart.go') as ProjectFile])
        expect(lines(fileAt(result, file.path).code), file.path).toBe(lines(file.code));
    }
  });

  it('report a file that does not read, and leave it as it came', () => {
    const broken: ProjectFile = { path: 'cart/broken.go', code: 'package cart\n\nfunc (\n' };
    const result = refuctorGoProject([...GOSHOP, broken], OPTIONS);
    expect(result.skipped).toMatchObject([{ path: 'cart/broken.go' }]);
    expect(fileAt(result, 'cart/broken.go')).toEqual({ status: 'unchanged', ...broken });
    // Not when the go command does not build it here.
    const compiled = new Set(BUILT);
    const options = { ...OPTIONS, languages: { go: { compiled } } };
    expect(refuctorGoProject([...GOSHOP, broken], options).skipped).toEqual([]);
  });

  it('come out the same for the same seed', () => {
    expect(refuctorGoProject(GOSHOP, OPTIONS)).toEqual(refuctorGoProject(GOSHOP, OPTIONS));
  });

  it('may embed files and whole folders, which their paths alone tell', () => {
    const embeds = (path: string, patterns: string): ProjectFile => ({
      path,
      code: `package web\n\nimport "embed"\n\n//go:embed ${patterns}\nvar files embed.FS\n`,
    });
    const file = (path: string): ProjectFile => ({ path, code: '' });
    // A folder, and all below it; a file, which is all it embeds.
    expect(
      goEmbeds([
        embeds('web/web.go', 'static version.txt'),
        file('web/static/a.html'),
        file('web/version.txt'),
      ]),
    ).toEqual(['web/static/', 'web/version.txt']);
    // A glob: all of the folder before it.
    expect(goEmbeds([embeds('web/web.go', 'templates/*.html')])).toEqual(['web/templates/']);
    expect(goEmbeds([embeds('web/web.go', '*.txt')])).toEqual(['web/']);
    expect(goEmbeds([embeds('main.go', '*')])).toEqual(['/']);
    // Quoted, all: and not there yet: a folder for all it says.
    expect(goEmbeds([embeds('main.go', '"all:my assets" `docs`')])).toEqual([
      'docs/',
      'my assets/',
    ]);
    // In a var block, one directive a line.
    const block = [
      'package main',
      'import "embed"',
      'var (',
      '\t//go:embed static',
      '\tstatic embed.FS',
      '\t//go:embed pages/*.html',
      '\tpages embed.FS',
      ')',
    ];
    expect(goEmbeds([{ path: 'main.go', code: `${block.join('\n')}\n` }])).toEqual([
      'pages/',
      'static/',
    ]);
    // Not in a file the go command builds.
    expect(goEmbeds([embeds('testdata/web.go', 'static')])).toEqual([]);

    const avoid = new Set(['web/static/', 'notes.md']);
    expect(isAvoided(avoid, 'web/static/a.js')).toBe(true);
    expect(isAvoided(avoid, 'web/static/new/a.js')).toBe(true);
    expect(isAvoided(avoid, 'web/a.js')).toBe(false);
    expect(isAvoided(avoid, 'notes.md')).toBe(true);
    expect(isAvoided(new Set(['/']), 'a.js')).toBe(true);
  });
});

describe('a project in several languages', () => {
  const MIXED = [
    ...SHOP,
    ...PYSHOP.map((f) => ({ ...f, path: `py/${f.path}` })),
    ...GOSHOP.map((f) => ({ ...f, path: `go/${f.path}` })),
  ];

  it('has its Go messed up by the Go engine, after the others, clear of where they put files', () => {
    let seen: readonly string[] = [];
    const engines = {
      python: refuctorPythonProject,
      go: (files: readonly ProjectFile[], options: ProjectOptions, shared: SharedPlaces) => {
        seen = shared.others;
        return refuctorGoProject(files, options, shared);
      },
    };
    const all = refuctorProject(MIXED, OPTIONS, engines);
    const before = refuctorProject(MIXED, OPTIONS, { python: refuctorPythonProject });
    const taken = before.files.filter((f) => f.status === 'added' || f.status === 'moved');
    expect(seen).toEqual(taken.map((f) => f.path));
    // Everything but the Go files is what the other engines made of it.
    for (const file of before.files)
      if (!file.path.endsWith('.go')) expect(all.files).toContainEqual(file);
    const alone = refuctorGoProject(MIXED, { ...OPTIONS, others: seen });
    for (const file of alone.files)
      if (file.path.endsWith('.go')) expect(all.files).toContainEqual(file);
    expect(added(all).filter((f) => f.by === 'dead-files' && f.from.endsWith('.go'))).toEqual(
      added(alone),
    );
    const paths = all.files.map((f) => f.path);
    expect(new Set(paths).size).toBe(paths.length);
    expect(paths).toEqual([...paths].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)));
    const runs = (result: ProjectResult) =>
      Object.fromEntries(result.runs.map((run) => [run.id, run.changes]));
    const sum = runs(all);
    for (const [id, changes] of Object.entries(runs(alone)))
      expect(sum[id]).toBe((runs(before)[id] ?? 0) + changes);
  });

  /** A Go package that embeds files with this directive, beside these files. */
  const embedding = (directive: string, files: readonly ProjectFile[]): ProjectFile[] => [
    { path: 'go.mod', code: 'module example.com/site\n\ngo 1.22\n' },
    {
      path: 'web/web.go',
      code: `package web\n\nimport "embed"\n\n// Static is the site.\n${directive}var Static embed.FS\n`,
    },
    ...files,
  ];
  const ENGINES = { python: refuctorPythonProject, go: refuctorGoProject };
  const SEEDS = [1, 2, 3, 4];
  /** The files each seed adds or moves to, but the Go engine's backups. */
  const laidOut = (files: readonly ProjectFile[]) =>
    SEEDS.flatMap((seed) =>
      refuctorProject(files, { ...OPTIONS, seed }, ENGINES).files.filter(
        (f) => (f.status === 'added' || f.status === 'moved') && !f.path.endsWith('.go'),
      ),
    );

  it('puts no new file in a folder Go embeds where no code is yet', () => {
    const shop = SHOP.map((f) => ({ ...f, path: `web/site/${f.path}` }));
    // Folders the JavaScript engine moves files into or adds them to, at these seeds.
    const folders = ['tongyong', 'gonggong', 'xin', 'new'].map((name) => `site/src/${name}`);
    const into = (path: string) => folders.some((folder) => path.startsWith(`web/${folder}/`));
    expect(laidOut(embedding('', shop)).some((f) => into(f.path))).toBe(true);
    const kept = laidOut(embedding(`//go:embed ${folders.join(' ')}\n`, shop));
    expect(kept.filter((f) => into(f.path))).toEqual([]);
    // The rest of the project may still change its layout.
    expect(kept.length).toBeGreaterThan(0);
  });

  /** The project files a file imports, as it spells them. */
  const imports = (path: string, code: string) =>
    path.endsWith('.py')
      ? [...code.matchAll(/^\s*(?:from|import)\s+([.\w]+)/gm)]
          .map(([, name]) => name as string)
          .filter((name) => name.startsWith('.') || name.startsWith('pyshop'))
      : [...code.matchAll(/from\s+'(\.[^']*)'/g)].map(([, specifier]) => specifier as string);

  /**
   * That no seed moves, copies or adds code, or has a file import another from a new place, and
   * that the files the program embeds (`embedded`) stay exactly as they are.
   */
  const keepsLayout = (
    files: readonly ProjectFile[],
    language: '.js' | '.py',
    embedded: (path: string) => boolean,
  ) => {
    let kept = 0;
    for (const seed of SEEDS) {
      const result = refuctorProject(files, { ...OPTIONS, seed }, ENGINES);
      const code = result.files.filter((f) => f.path.endsWith(language));
      expect(code.filter((f) => f.status === 'added' || f.status === 'moved')).toEqual([]);
      for (const file of code) {
        const original = files.find((f) => f.path === file.path) as ProjectFile;
        if ('code' in file)
          expect(imports(file.path, file.code)).toEqual(imports(original.path, original.code));
        if (!embedded(file.path)) continue;
        expect(file, file.path).toEqual({ status: 'unchanged', ...original });
        kept++;
      }
    }
    expect(kept).toBeGreaterThan(0);
  };

  it('moves, copies and changes no JavaScript a Go program embeds, nor the imports of any', () => {
    const shop = SHOP.map((f) => ({ ...f, path: `web/site/${f.path}` }));
    // Without the directive, files move and get copies, and the imports follow.
    const free = laidOut(embedding('', shop));
    expect(free.some((f) => f.status === 'moved' && f.path.endsWith('.js'))).toBe(true);
    expect(free.some((f) => f.status === 'added' && f.path.endsWith('.js'))).toBe(true);
    // Embedded with the folder, or one file at a time.
    keepsLayout(embedding('//go:embed site\n', shop), '.js', (path) =>
      path.startsWith('web/site/'),
    );
    const two = new Set(['web/site/src/index.js', 'web/site/src/math.js']);
    keepsLayout(embedding('//go:embed site/src/index.js site/src/math.js\n', shop), '.js', (path) =>
      two.has(path),
    );
  });

  it('keeps clear of the names a classic script a Go program embeds uses on its page', () => {
    const page = (...scripts: string[]): ProjectFile => ({
      path: 'web/site/index.html',
      code: scripts.map((script) => `<script src="${script}"></script>\n`).join(''),
    });
    const sum: ProjectFile = {
      path: 'web/site/sum.js',
      code: 'function addUp(prices) {\n  let total = 0;\n  for (const price of prices) total += price;\n  return total;\n}\n',
    };
    const show: ProjectFile = { path: 'web/site/show.js', code: 'console.log(addUp([1, 2]));\n' };
    const declared = (files: ProjectFile[]) =>
      SEEDS.map((seed) => {
        const result = refuctorProject(files, { ...OPTIONS, seed }, ENGINES);
        return /^function (\w+)\(/m.exec(fileAt(result, sum.path).code)?.[1];
      });
    // Alone on its page, the function may get another name.
    expect(declared(embedding('', [page('sum.js'), sum])).some((name) => name !== 'addUp')).toBe(
      true,
    );
    // The script the program serves as it is calls it by its name.
    const embedded = embedding('//go:embed site/show.js\n', [page('sum.js', 'show.js'), sum, show]);
    expect(declared(embedded)).toEqual(SEEDS.map(() => 'addUp'));
  });

  it('moves, copies and changes no Python a Go program embeds, nor the imports of any', () => {
    const shop = PYSHOP.map((f) => ({ ...f, path: `web/py/${f.path}` }));
    const free = laidOut(embedding('', shop));
    expect(free.some((f) => f.status === 'added' && f.path.endsWith('.py'))).toBe(true);
    keepsLayout(embedding('//go:embed py\n', shop), '.py', (path) => path.startsWith('web/py/'));
    const money = 'web/py/src/pyshop/money.py';
    keepsLayout(
      embedding(`//go:embed ${money.slice('web/'.length)}\n`, shop),
      '.py',
      (path) => path === money,
    );
  });

  it('is left alone where it is Go, without the Go engine', () => {
    const result = refuctorProject(MIXED, OPTIONS, { python: refuctorPythonProject });
    for (const file of result.files)
      if (file.path.endsWith('.go')) expect(file.status, file.path).toBe('unchanged');
  });
});

describe('forgotten backups of Go files', () => {
  /** Backups over a few seeds, at a level. */
  const backups = (level: Level, options: Partial<ProjectOptions> = {}) =>
    [1, 2, 3, 4, 5, 6].flatMap((seed) =>
      added(refuctorGoProject(GOSHOP, { ...OPTIONS, level, seed, ...options })),
    );

  it('sit beside the files they copy, which the go command leaves out', () => {
    const copies = backups('summit');
    expect(copies.length).toBeGreaterThan(3);
    for (const copy of copies) {
      expect(copy.by).toBe('dead-files');
      expect(copy.code.startsWith('//go:build ignore\n\n// ')).toBe(true);
      expect(GOSHOP.some((f) => f.path === copy.path)).toBe(false);
      // Not in the folder the web package embeds.
      expect(copy.path.startsWith('web/static/')).toBe(false);
    }
    expect(backups('intern')).toEqual([]);
    expect(backups('summit', { skip: ['dead-files'] })).toEqual([]);
    expect(
      backups('summit', { skipIn: { 'cart/cart.go': ['dead-files'] } }).map((c) => c.from),
    ).not.toContain('cart/cart.go');
  });

  it('copy no Go file the program embeds, which stays exactly as it is', () => {
    const result = refuctorGoProject(GOSHOP, OPTIONS);
    const [copy] = added(result);
    if (!copy) throw new Error('no backup at seed 1');
    const cut = copy.from.lastIndexOf('/');
    const name = copy.from.slice(cut + 1);
    const pkg = /^package (\w+)/m.exec(fileAt(result, copy.from).code)?.[1];
    const source: ProjectFile = {
      path: `${copy.from.slice(0, cut + 1)}source.go`,
      code: `package ${pkg}\n\nimport _ "embed"\n\n//go:embed ${name}\nvar source string\n`,
    };
    const embedded = refuctorGoProject([...GOSHOP, source], OPTIONS);
    expect(added(embedded).map((f) => f.from)).not.toContain(copy.from);
    expect(fileAt(result, copy.from).status).toBe('modified');
    const original = GOSHOP.find((f) => f.path === copy.from) as ProjectFile;
    expect(fileAt(embedded, copy.from)).toEqual({ status: 'unchanged', ...original });
  });

  it('change nothing in a Go file that embeds itself', () => {
    const self = (directive: string): ProjectFile => ({
      path: 'tally/tally.go',
      code: `package tally\n\nimport _ "embed"\n\n${directive}var source string\n\n// Count counts the numbers above zero.\nfunc Count(xs []int) int {\n\ttotal := 0\n\tfor i := range xs {\n\t\tif xs[i] > 0 {\n\t\t\ttotal++\n\t\t}\n\t}\n\treturn total\n}\n`,
    });
    const messed = (file: ProjectFile) =>
      [1, 2, 3, 4].map((seed) =>
        fileAt(refuctorGoProject([...GOSHOP, file], { ...OPTIONS, seed }), file.path),
      );
    expect(messed(self('')).some((f) => f.status === 'modified')).toBe(true);
    const itself = self('//go:embed tally.go\n');
    for (const file of messed(itself)) expect(file).toEqual({ status: 'unchanged', ...itself });
  });

  it('copy the file as it ends up, with no build constraint of its own', () => {
    for (const seed of [1, 2, 3, 4, 5, 6, 7, 8]) {
      const result = refuctorGoProject(GOSHOP, { ...OPTIONS, seed });
      for (const copy of added(result)) {
        const original = fileAt(result, copy.from).code;
        const body = original.slice(original.indexOf('package '));
        expect(copy.code.endsWith(body)).toBe(true);
        expect(copy.code.match(/^\/\/(?:go:build|\s*\+build).*/gm)).toEqual(['//go:build ignore']);
      }
    }
  });

  it('keep what came before the package clause but the constraints, blank lines as gofmt has them', () => {
    expect(backupText('package a\n', '备份')).toBe('//go:build ignore\n\n// 备份\n\npackage a\n');
    const windows = GOSHOP.find((f) => f.path === 'cart/platform_windows.go')?.code as string;
    expect(backupText(windows, 'old')).toBe(
      '//go:build ignore\n\n// old\n\n// Copyright the goshop authors.\n\npackage cart\n' +
        windows.slice(windows.indexOf('\n// Platform')),
    );
    const other = GOSHOP.find((f) => f.path === 'cart/platform_other.go')?.code as string;
    expect(backupText(other, 'old')).toBe(
      `//go:build ignore\n\n// old\n\n${other.slice(other.indexOf('package'))}`,
    );
    const doc = '// Package a does it.\n//\n//go:build linux\npackage a\n';
    expect(backupText(doc, 'old')).toBe(
      '//go:build ignore\n\n// old\n\n// Package a does it.\n//\npackage a\n',
    );
  });
});

describe.runIf(go)('a Go project messed up', () => {
  /** Writes the files into a folder of their own. */
  const write = (files: readonly { path: string; code: string }[]) => {
    const root = mkdtempSync(join(tmpdir(), 'refuctor-goproject-'));
    roots.push(root);
    for (const { path, code } of files) {
      mkdirSync(dirname(join(root, path)), { recursive: true });
      writeFileSync(join(root, path), code);
    }
    return root;
  };

  /**
   * The Go files the go command builds in the module, and those it leaves out: those of `./...`,
   * and of the folders of `files`, named too, as `./...` passes over a folder whose every Go file
   * the go command leaves out.
   */
  const listed = (root: string, files: readonly { path: string }[] = []) => {
    const format =
      '{{.Dir}}|{{join .GoFiles ","}},{{join .TestGoFiles ","}},{{join .XTestGoFiles ","}}|{{join .IgnoredGoFiles ","}}';
    const folders = files.map(({ path }) => `./${path.slice(0, path.lastIndexOf('/') + 1)}`);
    const run = runGo(['list', '-e', '-f', format, './...', ...new Set(folders)], { cwd: root });
    expect(run.status, run.stderr).toBe(0);
    const compiled = new Set<string>();
    const ignored = new Set<string>();
    for (const line of run.stdout.split('\n').filter(Boolean)) {
      const [dir = '', built = '', left = ''] = line.trim().split('|');
      const folder = relative(root, dir).replaceAll('\\', '/');
      const at = (name: string) => (folder ? `${folder}/${name}` : name);
      for (const name of built.split(',').filter(Boolean)) compiled.add(at(name));
      for (const name of left.split(',').filter(Boolean)) ignored.add(at(name));
    }
    return { compiled, ignored };
  };

  let compiled: ReadonlySet<string>;
  let printed: ReturnType<typeof runGo>;
  // go list and go run build the module, which takes a busy machine longer than a hook's 10 s.
  beforeAll(() => {
    const original = write(GOSHOP);
    compiled = listed(original).compiled;
    printed = runGo(['run', '.'], { cwd: original });
  }, 120_000);

  // The levels with the fewest backups and the most, and every transform between them.
  it.each(['contractor', 'summit'] as const)(
    '%s: vets, passes its tests and prints the same, formatted as gofmt has it',
    (level) => {
      expect(printed.status).toBe(0);
      const languages = { go: { compiled } };
      const result = refuctorGoProject(GOSHOP, { ...OPTIONS, level, seed: 3, languages });
      const root = write(result.files.filter((f) => f.status !== 'deleted') as ProjectFile[]);
      for (const args of [
        ['vet', './...'],
        ['test', './...'],
      ]) {
        const run = runGo(args, { cwd: root });
        expect(run.status, `go ${args[0]}: ${run.stdout}${run.stderr}`).toBe(0);
      }
      expect(runGo(['run', '.'], { cwd: root }).stdout).toBe(printed.stdout);
      const changed = result.files.flatMap((f) =>
        f.status === 'modified' || f.status === 'added' ? [join(root, f.path)] : [],
      );
      expect(changed.length).toBeGreaterThan(3);
      const gofmt = join(
        dirname(go as string),
        `gofmt${process.platform === 'win32' ? '.exe' : ''}`,
      );
      expect(runGo(['-l', ...changed], { command: gofmt }).stdout).toBe('');
      const { ignored } = listed(root, added(result));
      for (const copy of added(result)) expect(ignored.has(copy.path), copy.path).toBe(true);
    },
    120_000,
  );

  it('leaves out a backup in a folder of its own, of a file built on another system', () => {
    // The files Linux builds, on any system: platform_other.go, not platform_windows.go.
    const linux = new Set([...compiled].filter((path) => !path.endsWith('_windows.go')));
    linux.add('cart/platform_other.go');
    const languages = { go: { compiled: linux } };
    const result = refuctorGoProject(GOSHOP, { ...OPTIONS, seed: 3, languages });
    const copy = added(result).find((f) => f.from === 'cart/platform_other.go');
    // Its folder holds no other Go file.
    expect(copy?.path).toBe('cart/beifen/platform_other_bak.go');
    const backup = copy as NonNullable<typeof copy>;
    expect(backup.code.match(/^\/\/(?:go:build|\s*\+build).*/gm)).toEqual(['//go:build ignore']);
    const root = write(result.files.filter((f) => f.status !== 'deleted') as ProjectFile[]);
    expect(listed(root, [backup]).ignored).toContain(backup.path);
  });
});

describe("a Go package's top level", () => {
  /** A file of package `p` whose top level declares the given lines. */
  const file = (path: string, ...declarations: string[]): ProjectFile => ({
    path,
    code: `package p\n\n${declarations.join('\n\n')}\n`,
  });
  const MOD = { path: 'go.mod', code: 'module example.com/p\n\ngo 1.21.3\n' };

  it("is seen by each file as the names the package's other files spell, and its Go version", () => {
    const packages = new GoPackages([
      MOD,
      file('a.go', 'var total = 1', 'func add() { total++ }'),
      file('b.go', 'func show() int { return total }'),
      file('b_test.go', 'func helper() int { return sum }'),
      { path: 'b_ext_test.go', code: 'package p_test\n\nvar outside = 1\n' },
    ]);
    const a = packages.contextOf('a.go');
    expect(a?.version).toBe('1.21');
    // The other files' names: their own declarations, and what they refer to.
    for (const name of ['show', 'total', 'helper', 'sum', 'int'])
      expect(a?.words?.has(name)).toBe(true);
    // Its own, and those of another package in the folder.
    for (const name of ['add', 'outside']) expect(a?.words?.has(name)).toBe(false);
    expect(packages.contextOf('b.go')?.words?.has('add')).toBe(true);
    expect(packages.contextOf('b.go')?.words?.has('show')).toBe(false);
    // What a file spells once it has changed.
    packages.changed('a.go', 'package p\n\nvar bag struct{ total int }\n');
    expect(packages.contextOf('b.go')?.words?.has('bag')).toBe(true);
    expect(packages.contextOf('b.go')?.words?.has('add')).toBe(false);
    expect([...(packages.contextOf('b.go')?.names ?? [])]).toContain('bag');
  });

  it('stays as it is where code the go command does not check may reach it by its names', () => {
    const fixed = (files: ProjectFile[], others: string[] = []) =>
      new GoPackages([MOD, file('a.go', 'var total = 1'), ...files], others).contextOf('a.go')
        ?.words;
    expect(fixed([file('b.go', 'var count = 2')])).toBeDefined();
    // Assembly, a //go:linkname directive, a function with its body elsewhere, a file that does
    // not read, whose package is not known.
    expect(fixed([], ['sum_amd64.s'])).toBeUndefined();
    expect(
      fixed([file('b.go', 'import _ "unsafe"', '//go:linkname now time.now')]),
    ).toBeUndefined();
    expect(fixed([file('b.go', 'func now() int64')])).toBeUndefined();
    expect(fixed([{ path: 'b.go', code: 'package p\n\nfunc (\n' }])).toBeUndefined();
    // All of that in another folder, or another package of the folder, changes nothing here.
    expect(fixed([file('q/b.go', 'func now() int64')], ['q/sum_amd64.s'])).toBeDefined();
    const external = { path: 'a_test.go', code: 'package p_test\n\nfunc now() int64\n' };
    expect(fixed([external])).toBeDefined();
  });

  it('stays as it is in a package of the project that a directive of another links a name of', () => {
    /** A project whose main package pulls a variable of the package in `folder`. */
    const linking = (target: string, folder = 'a'): ProjectFile[] => [
      { path: 'go.mod', code: 'module example.com/m\n\ngo 1.22\n' },
      {
        path: `${folder}/a.go`,
        code: lines(
          'package a',
          '',
          'var limit = 10',
          '',
          'var scale = 2',
          '',
          'var label = "x"',
          '',
          'func Size() int {',
          '\treturn limit * scale',
          '}',
          '',
          'func Label() string {',
          '\treturn label',
          '}',
        ),
      },
      {
        path: 'main.go',
        code: lines(
          'package main',
          '',
          'import (',
          '\t"fmt"',
          '\t_ "unsafe"',
          '',
          `\t"example.com/m/${folder}"`,
          ')',
          '',
          `//go:linkname aLimit ${target}`,
          'var aLimit int',
          '',
          'func main() {',
          '\tfmt.Println(a.Size(), a.Label(), aLimit)',
          '}',
        ),
      },
    ];
    const words = (files: ProjectFile[], folder = 'a') =>
      new GoPackages(files).contextOf(`${folder}/a.go`)?.words;
    expect(words(linking('example.com/m/a.limit'))).toBeUndefined();
    // A path whose last element has a dot, as written and as the linker spells it.
    expect(words(linking('example.com/m/a.v2.limit', 'a.v2'), 'a.v2')).toBeUndefined();
    expect(words(linking('example.com/m/a%2ev2.limit', 'a.v2'), 'a.v2')).toBeUndefined();
    // A name of another package.
    expect(words(linking('example.com/m/b.limit'))).toBeDefined();
    expect(words(linking('example.com/m.limit'))).toBeDefined();
    // Whatever the level, none of the variables the directive may pull goes anywhere.
    const files = linking('example.com/m/a.limit');
    for (const { seed, locale } of SWEEP.slice(0, 8)) {
      const result = refuctorGoProject(files, { level: 'legacy', seed, locale });
      const code = fileAt(result, 'a/a.go').code;
      expect(code).toContain('\nvar limit = 10\n\nvar scale = 2\n\nvar label = "x"\n');
      expect(code).toContain('\treturn limit * scale\n');
    }
  });

  it("stays as it is in Go's own packages that others reach into by //go:linkname", () => {
    const std = { path: 'src/go.mod', code: 'module std\n\ngo 1.27\n' };
    const cmd = { path: 'src/cmd/go.mod', code: 'module cmd\n\ngo 1.27\n' };
    const paths = [
      'src/runtime/a.go',
      'src/syscall/a.go',
      'src/internal/abi/a.go',
      'src/crypto/internal/fips/a.go',
      'src/cmd/internal/obj/a.go',
      'src/strings/a.go',
      'src/runtime/pprof/a.go',
      'src/cmd/go/a.go',
    ];
    const packages = new GoPackages([
      std,
      cmd,
      ...paths.map((path) => file(path, 'var total = 1')),
    ]);
    const words = paths.map((path) => packages.contextOf(path)?.words !== undefined);
    expect(words).toEqual([false, false, false, false, false, true, true, true]);
  });
});

describe.runIf(go)("a Go package's top level messed up", () => {
  it('gets a bag in each file, under names that do not clash, and builds and prints the same', () => {
    const files: ProjectFile[] = [
      { path: 'go.mod', code: 'module example.com/bags\n\ngo 1.22\n' },
      {
        path: 'main.go',
        code: lines(
          'package main',
          '',
          'import "fmt"',
          '',
          'var greeting = "hello"',
          '',
          'var times = 2',
          '',
          'func main() {',
          '\tfor range times {',
          '\t\tfmt.Println(greeting, shout(greeting), counted())',
          '\t}',
          '}',
        ),
      },
      {
        path: 'shout.go',
        code: lines(
          'package main',
          '',
          'import "strings"',
          '',
          'var suffix = "!"',
          '',
          'var calls int',
          '',
          'func shout(s string) string {',
          '\tcalls++',
          '\treturn strings.ToUpper(s) + suffix',
          '}',
          '',
          'func counted() int {',
          '\treturn calls',
          '}',
        ),
      },
    ];
    const root = mkdtempSync(join(tmpdir(), 'refuctor-gobags-'));
    roots.push(root);
    const write = (to: string, written: readonly ProjectFile[]) => {
      for (const { path, code } of written) {
        mkdirSync(dirname(join(root, to, path)), { recursive: true });
        writeFileSync(join(root, to, path), code);
      }
    };
    write('original', files);
    const printed = runGo(['run', '.'], { cwd: join(root, 'original') });
    expect(printed.status, printed.stderr).toBe(0);
    let bagged = 0;
    for (const { seed, locale } of SWEEP.slice(0, 6)) {
      const options: ProjectOptions = { level: 'legacy', seed, locale, skip: ['dead-files'] };
      const result = refuctorGoProject(files, options);
      const codes = ['main.go', 'shout.go'].map((path) => fileAt(result, path).code);
      const bags = codes.flatMap((code) => [...code.matchAll(/^var (\w+) (= )?struct \{$/gm)]);
      if (bags.length === 2) bagged++;
      expect(new Set(bags.map(([, name]) => name)).size).toBe(bags.length);
      write(`${seed}`, result.files.filter((f) => f.status !== 'deleted') as ProjectFile[]);
      for (const args of [
        ['vet', '.'],
        ['run', '.'],
      ]) {
        const run = runGo(args, { cwd: join(root, `${seed}`) });
        expect(run.status, `go ${args[0]}: ${run.stderr}\n${codes.join('\n')}`).toBe(0);
        if (args[0] === 'run') expect(run.stdout).toBe(printed.stdout);
      }
    }
    expect(bagged).toBeGreaterThan(0);
  }, 240_000);
});

describe('a Go transform that throws', () => {
  it('is left out of each file it threw in, with what it threw', () => {
    const spy = vi.spyOn(renameLying, 'run').mockImplementation(() => {
      throw new Error('a bug in a transform');
    });
    try {
      const result = refuctorGoProject(GOSHOP, OPTIONS);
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
