import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import * as t from '@babel/types';
import { afterAll, describe, expect, it, vi } from 'vitest';
import {
  type EngineStep,
  type FileResult,
  LEVELS,
  type ProjectFile,
  pipelineFor,
  refuctor,
  refuctorProject,
} from '../../src/engine/index.ts';
import { findEntries, roleOf } from '../../src/engine/project/entries.ts';
import { candidates, join as joinPath, resolveIn } from '../../src/engine/project/paths.ts';
import { TRANSFORMS } from '../../src/engine/transforms/index.ts';
import { relayFiles } from '../../src/engine/transforms/relay-files.ts';
import { compareTraces } from '../../src/verify/compare.ts';
import { planFor } from '../../src/verify/inputs.ts';
import { type Realm, runPlan } from '../../src/verify/run.ts';
import { survey } from '../../src/verify/survey.ts';
import { SHOP } from '../helpers/shop.ts';
import { removeFolder } from '../helpers/temp.ts';

const OPTIONS = { level: 'contractor', seed: 7, locale: 'en' } as const;

function byPath(files: readonly FileResult[]): Map<string, FileResult> {
  return new Map(files.map((f) => [f.path, f]));
}

/** A package of `count` modules that index.js imports, which the project transforms work on. */
function modules(count: number) {
  const files = [{ path: 'package.json', code: '{"name":"x","type":"module","main":"index.js"}' }];
  const lines: string[] = [];
  for (let i = 0; i < count; i++) {
    const code = `export function add${i}(a, b) {\n  const sum = a + b;\n  return sum;\n}\n`;
    files.push({ path: `lib/m${i}.js`, code });
    lines.push(`import { add${i} } from './lib/m${i}.js';`, `export const r${i} = add${i}(1, 2);`);
  }
  files.push({ path: 'index.js', code: `${lines.join('\n')}\n` });
  const options = { level: 'summit', seed: 1, locale: 'en', entries: ['index.js'] } as const;
  return { files, options };
}

function codeOf(file: FileResult | undefined): string {
  if (!file || file.status === 'deleted') throw new Error('expected a file with code');
  return file.code;
}

describe('project paths', () => {
  it('joins and refuses to leave the project', () => {
    expect(joinPath('src/a', '../b/./c.js')).toBe('src/b/c.js');
    expect(joinPath('src', '../../x.js')).toBeUndefined();
    expect(joinPath('', './x.js')).toBe('x.js');
  });

  it('tries files, extensions and index files in order, TypeScript after JavaScript', () => {
    const extensions = ['.js', '.mjs', '.cjs', '.jsx', '.ts', '.tsx', '.mts', '.cts'];
    expect(candidates('src', './util')).toEqual([
      'src/util',
      ...extensions.map((ext) => `src/util${ext}`),
      ...extensions.map((ext) => `src/util/index${ext}`),
    ]);
    expect(candidates('src', '..')).toEqual(extensions.map((ext) => `index${ext}`));
    const files = new Set(['src/util/index.js', 'src/util.mjs']);
    expect(resolveIn(files, 'src', './util?raw')).toBe('src/util.mjs');
  });
});

describe('entries', () => {
  it('reads package.json fields at any depth and HTML scripts', () => {
    const files = new Map([
      [
        'package.json',
        JSON.stringify({
          main: './lib/main',
          bin: { shop: 'bin/cli.js' },
          exports: { '.': { import: './lib/main.js' }, './features/*': './lib/features/*.js' },
        }),
      ],
      ['lib/main.js', ''],
      ['bin/cli.js', ''],
      ['lib/features/a.js', ''],
      ['lib/features/b.js', ''],
      ['lib/helper.js', ''],
      ['packages/ui/package.json', '{ "module": "src/ui.mjs" }'],
      ['packages/ui/src/ui.mjs', ''],
      ['broken/package.json', '{ not json'],
      [
        'site/index.html',
        '<script src="https://cdn.example/x.js"></script><script type="module" src="/web/app.js"></script>',
      ],
      ['web/app.js', ''],
    ]);
    expect(findEntries(files)).toEqual([
      'bin/cli.js',
      'lib/features/a.js',
      'lib/features/b.js',
      'lib/main.js',
      'packages/ui/src/ui.mjs',
      'web/app.js',
    ]);
  });

  it('tells entries, tests and the rest apart', () => {
    const entries = new Set(['src/index.js']);
    expect(roleOf('src/index.js', entries)).toBe('entry');
    expect(roleOf('test/math.js', entries)).toBe('test');
    expect(roleOf('src/__tests__/a.js', entries)).toBe('test');
    expect(roleOf('src/a.spec.mjs', entries)).toBe('test');
    expect(roleOf('src/latest.js', entries)).toBe('internal');
  });
});

describe('refuctorProject', () => {
  const result = refuctorProject(SHOP, OPTIONS);
  const files = byPath(result.files);

  it('hands back every file, sorted, with non-code files untouched', () => {
    expect(result.files.map((f) => f.path)).toEqual(SHOP.map((f) => f.path).sort());
    for (const path of ['package.json', 'README.md', 'src/style.css', 'src/data.json']) {
      expect(files.get(path)).toEqual({
        status: 'unchanged',
        ...SHOP.find((f) => f.path === path),
      });
    }
  });

  it('skips a file it cannot parse and leaves it as it was', () => {
    expect(result.skipped.map((s) => s.path)).toEqual(['src/broken.js']);
    expect(files.get('src/broken.js')).toEqual({
      status: 'unchanged',
      path: 'src/broken.js',
      code: 'const = 1;\n',
    });
  });

  it('changes the code files', () => {
    for (const path of ['src/index.js', 'src/math.js', 'src/text.js', 'test/math.test.js']) {
      expect(files.get(path)?.status, path).toBe('modified');
    }
    expect(result.droppedIn).toEqual([]);
    expect(result.runs.filter((r) => r.dropped)).toEqual([]);
  });

  it('is deterministic, and a new file leaves the others alone', () => {
    expect(refuctorProject(SHOP, OPTIONS)).toEqual(result);
    const grown = refuctorProject(
      [...SHOP, { path: 'src/extra.js', code: 'export function extra(a) {\n  return a + 1;\n}\n' }],
      OPTIONS,
    );
    const after = byPath(grown.files);
    for (const file of result.files) expect(after.get(file.path), file.path).toEqual(file);
  });

  it('leaves out what skipIn names for that file only', () => {
    const skipped = refuctorProject(SHOP, {
      ...OPTIONS,
      skipIn: { 'src/math.js': pipelineFor(OPTIONS.level) },
    });
    const after = byPath(skipped.files);
    expect(after.get('src/math.js')).toEqual({
      status: 'unchanged',
      ...SHOP.find((f) => f.path === 'src/math.js'),
    });
    expect(after.get('src/text.js')).toEqual(files.get('src/text.js'));
  });

  it('drops a transform that throws from that file only, and says why', () => {
    const comments = TRANSFORMS.comments;
    const run = comments.run.bind(comments);
    const spy = vi.spyOn(comments, 'run').mockImplementation((ctx) => {
      if (ctx.path === 'src/math.js') throw new Error('a bug in a transform');
      return run(ctx);
    });
    try {
      const out = refuctorProject(SHOP, OPTIONS);
      expect(out.droppedIn).toEqual([
        { path: 'src/math.js', id: 'comments', reason: 'threw', detail: expect.any(String) },
      ]);
      expect(out.droppedIn[0]?.detail?.split('\n')[0]).toBe('Error: a bug in a transform');
      expect(byPath(out.files).get('src/text.js')).toEqual(files.get('src/text.js'));
    } finally {
      spy.mockRestore();
    }
  });

  it('drops a transform from every file it throws in after one more run', () => {
    const comments = TRANSFORMS.comments;
    const run = comments.run.bind(comments);
    let calls = 0;
    const spy = vi.spyOn(comments, 'run').mockImplementation((ctx) => {
      calls++;
      if (ctx.path !== 'src/index.js') throw new Error('a bug in a transform');
      return run(ctx);
    });
    const steps: EngineStep[] = [];
    try {
      const out = refuctorProject(SHOP, { ...OPTIONS, progress: (step) => steps.push(step) });
      const threw = ['src/math.js', 'src/text.js', 'test/math.test.js'].map((path) => ({
        path,
        id: 'comments',
        reason: 'threw',
      }));
      expect(out.droppedIn).toEqual(threw.map((d) => ({ ...d, detail: expect.any(String) })));
      expect(steps).toEqual([{ kind: 'again', left: threw.map(({ id, path }) => ({ id, path })) }]);
      expect(calls).toBe(5);
    } finally {
      spy.mockRestore();
    }
  });

  it('drops a project transform whose plan throws from every file, and nothing else', () => {
    const spy = vi.spyOn(relayFiles, 'plan').mockImplementation(() => {
      throw new Error('a bug in a plan');
    });
    const steps: EngineStep[] = [];
    try {
      const out = refuctorProject(SHOP, {
        ...OPTIONS,
        level: 'legacy',
        progress: (step) => steps.push(step),
      });
      expect(steps).toEqual([{ kind: 'left-out', id: 'relay-files' }]);
      expect(out.droppedIn).toEqual([]);
      expect(out.runs.filter((run) => run.dropped).map((run) => run.id)).toEqual(['relay-files']);
      expect(out.runs.find((run) => run.id === 'comments')?.changes).toBeGreaterThan(0);
    } finally {
      spy.mockRestore();
    }
  });

  it("finds every anchor a project transform's apply throws at in one run", () => {
    const { files: many, options } = modules(12);
    const plan = relayFiles.plan.bind(relayFiles);
    const spy = vi.spyOn(relayFiles, 'plan').mockImplementation((ctx) => {
      const planned = plan(ctx);
      return {
        anchors: planned.anchors,
        apply: (anchor, rng) => {
          if (anchor.startsWith('lib/m') && Number(anchor.slice(5, -3)) % 2 === 0)
            throw new Error('a bug in an apply');
          return planned.apply(anchor, rng);
        },
      };
    });
    const steps: EngineStep[] = [];
    try {
      const out = refuctorProject(many, { ...options, progress: (step) => steps.push(step) });
      expect(spy).toHaveBeenCalled();
      expect(steps.length).toBeLessThanOrEqual(2);
      expect(out.droppedIn.filter((d) => d.id === 'relay-files').length).toBeGreaterThan(1);
      expect(out.files.some((f) => f.status !== 'unchanged')).toBe(true);
    } finally {
      spy.mockRestore();
    }
  });

  it('leaves out project transforms that throw run after run, and keeps the rest', () => {
    const { files: many, options } = modules(4);
    // An anchor of its own each run, as a plan that sees the files differently each time might.
    let plans = 0;
    const spy = vi.spyOn(relayFiles, 'plan').mockImplementation(() => ({
      anchors: [`lib/m${plans++ % 4}.js`, `nowhere-${plans}.js`],
      apply: () => {
        throw new Error('a bug in an apply');
      },
    }));
    const steps: EngineStep[] = [];
    try {
      const out = refuctorProject(many, { ...options, progress: (step) => steps.push(step) });
      expect(out.runs.filter((run) => run.dropped).map((run) => run.id)).toEqual(['relay-files']);
      expect(out.runs.find((run) => run.id === 'comments')?.changes).toBeGreaterThan(0);
      expect(out.files.some((f) => f.status === 'modified')).toBe(true);
      expect(steps.at(-1)).toEqual({ kind: 'left-out', id: 'relay-files' });
    } finally {
      spy.mockRestore();
    }
  });

  it('drops transforms that break several files after one replay', () => {
    const comments = TRANSFORMS.comments;
    const run = comments.run.bind(comments);
    const spy = vi.spyOn(comments, 'run').mockImplementation((ctx) => {
      const changes = run(ctx);
      if (ctx.path === 'src/index.js') return changes;
      t.traverseFast(ctx.file.program, (node) => {
        if (t.isIdentifier(node)) node.name = 'not a name';
      });
      return changes + 1;
    });
    const steps: EngineStep[] = [];
    try {
      const out = refuctorProject(SHOP, { ...OPTIONS, progress: (step) => steps.push(step) });
      expect(out.droppedIn.map((d) => [d.path, d.id, d.reason])).toEqual([
        ['src/math.js', 'comments', 'syntax'],
        ['src/text.js', 'comments', 'syntax'],
        ['test/math.test.js', 'comments', 'syntax'],
      ]);
      expect(steps).toHaveLength(1);
    } finally {
      spy.mockRestore();
    }
  });

  it('drops a transform that breaks the syntax of a file', () => {
    const comments = TRANSFORMS.comments;
    const run = comments.run.bind(comments);
    const spy = vi.spyOn(comments, 'run').mockImplementation((ctx) => {
      const changes = run(ctx);
      if (ctx.path !== 'src/math.js') return changes;
      t.traverseFast(ctx.file.program, (node) => {
        if (t.isIdentifier(node)) node.name = 'not a name';
      });
      return changes + 1;
    });
    try {
      const out = refuctorProject(SHOP, OPTIONS);
      expect(out.droppedIn).toEqual([{ path: 'src/math.js', id: 'comments', reason: 'syntax' }]);
      const math = codeOf(byPath(out.files).get('src/math.js'));
      expect(math).not.toContain('not a name');
    } finally {
      spy.mockRestore();
    }
  });

  it('lists what skipIn left out as asked for', () => {
    const out = refuctorProject(SHOP, { ...OPTIONS, skipIn: { 'src/math.js': ['comments'] } });
    expect(out.droppedIn).toEqual([{ path: 'src/math.js', id: 'comments', reason: 'asked' }]);
  });

  it('gives a snippet the same result as a one-file project', () => {
    const code = codeOf(files.get('src/math.js'));
    const alone = refuctorProject([{ path: 'input.js', code: SHOP[5]?.code as string }], {
      ...OPTIONS,
      entries: ['input.js'],
    });
    const snippet = refuctor(SHOP[5]?.code as string, OPTIONS);
    if (!snippet.ok) throw new Error(snippet.error.message);
    expect(snippet.code).toBe(codeOf(alone.files[0]));
    expect(code).not.toBe(SHOP[5]?.code);
  });
});

describe('cross-file behaviour', () => {
  const roots: string[] = [];
  afterAll(() => {
    for (const root of roots) removeFolder(root);
  });

  /** Writes the project to a fresh folder, so Node loads every module anew. */
  function writeProject(files: readonly FileResult[] | readonly ProjectFile[]): string {
    const root = mkdtempSync(join(tmpdir(), 'refuctor-'));
    roots.push(root);
    for (const file of files) {
      if ('status' in file && file.status === 'deleted') continue;
      const target = join(root, file.path);
      mkdirSync(dirname(target), { recursive: true });
      writeFileSync(target, (file as { code: string }).code);
    }
    return root;
  }

  function folderRealm(root: string, entry: string): Realm {
    return {
      global: globalThis,
      load: async () =>
        (await import(/* @vite-ignore */ pathToFileURL(join(root, entry)).href)) as Record<
          string,
          unknown
        >,
    };
  }

  const entry = 'src/index.js';
  const surveyed = survey(SHOP.find((f) => f.path === entry)?.code as string, { imports: 'allow' });

  it('surveys an entry that imports its siblings', () => {
    expect(surveyed.ok && surveyed.entries.map((e) => e.name)).toEqual(['receipt', 'count']);
    expect(survey(SHOP.find((f) => f.path === entry)?.code as string)).toEqual({
      ok: false,
      reason: 'imports',
    });
  });

  // Twenty-four runs, a process each: half a minute on a busy machine, more on a full one.
  it('keeps the entry behaving the same at every level', async () => {
    if (!surveyed.ok) throw new Error(surveyed.reason);
    const plan = planFor(surveyed, [
      { call: 'receipt', args: [[4, 8, 'x'], 'TEN'] },
      { call: 'receipt', args: [[3, 3], 'HALF'] },
    ]);
    const original = await runPlan('', plan, folderRealm(writeProject(SHOP), entry));
    expect(original.loadError).toBeUndefined();
    for (const level of LEVELS) {
      for (const locale of ['zh', 'en'] as const) {
        for (const seed of [1, 2, 3]) {
          const result = refuctorProject(SHOP, { level, locale, seed });
          expect(result.droppedIn, `${level} ${locale} ${seed}`).toEqual([]);
          const changed = await runPlan('', plan, folderRealm(writeProject(result.files), entry));
          expect(compareTraces(original, changed), `${level} ${locale} ${seed}`).toBeUndefined();
        }
      }
    }
  }, 120_000);
});
