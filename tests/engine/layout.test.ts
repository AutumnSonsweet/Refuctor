import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { runEntry } from '../../src/cli/entry-calls.ts';
import { parse } from '../../src/engine/ast.ts';
import {
  type FileResult,
  type ProjectFile,
  type ProjectOptions,
  refuctorProject,
} from '../../src/engine/index.ts';
import { EN } from '../../src/engine/pools/en.ts';
import { ZH } from '../../src/engine/pools/zh.ts';
import { cyclicFiles } from '../../src/engine/project/graph.ts';
import { stemOf } from '../../src/engine/project/layout.ts';
import { dirname as projectDir } from '../../src/engine/project/paths.ts';
import {
  isRelative,
  moduleRefs,
  resolveFrom,
  specifierFor,
} from '../../src/engine/project/specifiers.ts';
import { compareTraces } from '../../src/verify/compare.ts';
import { planFor } from '../../src/verify/inputs.ts';
import { survey } from '../../src/verify/survey.ts';
import { removeFolder } from '../helpers/temp.ts';

/**
 * A library that loads modules every way the layout rules know: static, namespace, side-effect
 * and dynamic imports, a re-export, and require() without extensions in a CommonJS package of
 * its own. Some files must stay put: the entry, tests, a file that reads its own location, one
 * whose name a string mentions, and package roots.
 */
const LIB: readonly ProjectFile[] = [
  {
    path: 'package.json',
    code: '{ "name": "lib", "type": "module", "main": "src/index.js" }\n',
  },
  {
    path: 'src/index.js',
    code: `import { createRequire } from 'node:module';
import { area, perimeter } from './shapes/square.js';
import { fmt } from './util/format.js';
import * as stats from './util/stats.js';
import { list } from './util/registry.js';
import './util/setup.js';
import { hello } from './plugins/greet.js';
import { table } from './data/loader.js';
export { clamp } from './util/clamp.js';

const require = createRequire(import.meta.url);
const { pad } = require('../cjs/lib/pad');
const PLUGIN = 'greet';

export function describe(side) {
  return fmt(\`area \${area(side)} perimeter \${perimeter(side)}\`);
}

export function summary(values) {
  return fmt(\`\${stats.mean(values)} \${stats.max(values)}\`);
}

export async function later(x) {
  const { twice } = await import('./util/twice.js');
  return twice(x);
}

export function legacy(n) {
  return pad(n);
}

export function registered() {
  return list().join(',');
}

export function plugin() {
  return \`\${PLUGIN}: \${hello()} \${table()}\`;
}
`,
  },
  {
    path: 'src/shapes/square.js',
    code: `import { round } from '../util/round.js';

export function area(side) {
  return round(side * side);
}

export function perimeter(side) {
  return round(4 * side);
}
`,
  },
  {
    path: 'src/util/round.js',
    code: 'export function round(n) {\n  return Math.round(n * 100) / 100;\n}\n',
  },
  {
    path: 'src/util/format.js',
    code: `export function fmt(text) {
  return \`[\${text}]\`;
}
`,
  },
  {
    path: 'src/util/format.test.js',
    code: `import { fmt } from './format.js';

export function check() {
  return fmt('a') === '[a]';
}
`,
  },
  {
    path: 'src/util/stats.js',
    code: `export function mean(values) {
  let sum = 0;
  for (const v of values) sum += v;
  return values.length ? sum / values.length : 0;
}

export function max(values) {
  let best = -Infinity;
  for (const v of values) if (v > best) best = v;
  return best;
}
`,
  },
  {
    path: 'src/util/registry.js',
    code: `const names = [];

export function register(name) {
  names.push(name);
}

export function list() {
  return [...names];
}
`,
  },
  {
    path: 'src/util/setup.js',
    code: "import { register } from './registry.js';\n\nregister('setup');\n",
  },
  {
    path: 'src/util/clamp.js',
    code: `export function clamp(n, lo, hi) {
  if (n < lo) return lo;
  if (n > hi) return hi;
  return n;
}
`,
  },
  {
    path: 'src/util/twice.js',
    code: 'export function twice(x) {\n  return x * 2;\n}\n',
  },
  {
    path: 'src/plugins/greet.js',
    code: "export function hello() {\n  return 'hello';\n}\n",
  },
  {
    path: 'src/data/loader.js',
    code: `import { readFileSync } from 'node:fs';

export function table() {
  return readFileSync(new URL('./table.txt', import.meta.url), 'utf8').trim();
}
`,
  },
  { path: 'src/data/table.txt', code: 'a,b,c\n' },
  { path: 'cjs/package.json', code: '{ "type": "commonjs" }\n' },
  {
    path: 'cjs/lib/pad.js',
    code: `const { repeat } = require('./repeat');

function pad(n) {
  return repeat('0', 3 - String(n).length) + n;
}

module.exports = { pad };
`,
  },
  {
    path: 'cjs/lib/repeat.js',
    code: 'exports.repeat = function (s, n) {\n  return s.repeat(Math.max(0, n));\n};\n',
  },
  {
    path: 'test/index.test.js',
    code: `import { describe } from '../src/index.js';

export function check() {
  return describe(2) === '[area 4 perimeter 8]';
}
`,
  },
];

/** Files that must keep their place at every seed, and why. */
const STAYING = [
  'package.json',
  'src/index.js', // the entry
  'src/util/format.test.js', // a test
  'test/index.test.js', // a test
  'src/data/loader.js', // reads its own location
  'src/data/table.txt', // not code
  'src/plugins/greet.js', // its name is in a string
  'cjs/package.json',
];

const SEEDS = [1, 2, 3, 4, 5, 6];
const LAYOUT_LEVELS = ['legacy', 'summit'] as const;

const byPath = (files: readonly FileResult[]) => new Map(files.map((f) => [f.path, f]));
const codeOf = (file: FileResult) => ('code' in file ? file.code : '');

/** The files a result's files import, resolved against the result's own paths. */
function importsIn(files: readonly FileResult[]): Set<string> {
  const paths = new Set(files.map((f) => f.path));
  const imported = new Set<string>();
  for (const file of files) {
    if (!/\.[cm]?js$/.test(file.path)) continue;
    const parsed = parse(codeOf(file), 'js');
    if (!parsed.ok) continue;
    for (const { literal } of moduleRefs(parsed.file).refs) {
      const target = resolveFrom(paths, file.path, literal.value);
      if (target) imported.add(target);
    }
  }
  return imported;
}

/** Relative imports in the files, added ones included, that load no file of the result. */
function danglingIn(files: readonly FileResult[]): string[] {
  const paths = new Set(files.map((f) => f.path));
  const out: string[] = [];
  for (const file of files) {
    if (!/\.[cm]?js$/.test(file.path) && file.status !== 'added') continue;
    const parsed = parse(codeOf(file), 'js');
    if (!parsed.ok) continue;
    for (const { literal } of moduleRefs(parsed.file).refs) {
      const specifier = literal.value;
      if (isRelative(specifier) && !resolveFrom(paths, file.path, specifier))
        out.push(`${file.path} -> ${specifier}`);
    }
  }
  return out;
}

const COPY_NOTES = [...ZH.files.copyNotes, ...EN.files.copyNotes];
/** Whether an added file is a forgotten copy, by the note on its first line. */
const copyOf = (file: FileResult) =>
  COPY_NOTES.some((note) => codeOf(file).startsWith(`// ${note}`));

/** Every combination the layout tests try, with its result. */
const RUNS = LAYOUT_LEVELS.flatMap((level) =>
  (['zh', 'en'] as const).flatMap((locale) =>
    SEEDS.map((seed) => {
      const options: ProjectOptions = { level, locale, seed };
      return { name: `${level} ${locale} ${seed}`, options, result: refuctorProject(LIB, options) };
    }),
  ),
);

describe('layout transforms', () => {
  it('move files, add relays and add forgotten copies across the seeds', () => {
    const files = RUNS.flatMap((run) => run.result.files);
    expect(files.some((f) => f.status === 'moved')).toBe(true);
    const runs = RUNS.flatMap((run) => run.result.runs);
    for (const id of ['move-files', 'relay-files', 'dead-files']) {
      expect(
        runs.some((r) => r.id === id && r.changes > 0),
        id,
      ).toBe(true);
    }
    expect(RUNS.every((run) => run.result.droppedIn.length === 0)).toBe(true);
  });

  it('give a forgotten copy the blank lines of the file it copies', () => {
    const blanks = (code: string) => code.split(/\n\s*\n/).length - 1;
    const seen: string[] = [];
    for (const { name, result } of RUNS) {
      for (const copy of result.files) {
        if (copy.status !== 'added' || copy.by !== 'dead-files') continue;
        const source = LIB.find((f) => f.path === copy.from)?.code ?? '';
        if (blanks(source) < 2) continue;
        seen.push(`${name}: ${copy.path} ${blanks(copy.code)}/${blanks(source)}`);
        expect(blanks(copy.code), `${name}: ${copy.path}`).toBeGreaterThanOrEqual(2);
      }
    }
    expect(seen.length).toBeGreaterThan(0);
  });

  it('keep entries, tests, self-locating and mentioned files where they are', () => {
    for (const { name, result } of RUNS) {
      const files = byPath(result.files);
      for (const path of STAYING) {
        expect(files.get(path)?.status, `${name}: ${path}`).toMatch(/^(?:unchanged|modified)$/);
      }
    }
  });

  it('move only within a package, and never onto or into a path in use', () => {
    const packageOf = (path: string) => (path.startsWith('cjs/') ? 'cjs' : '');
    for (const { name, result } of RUNS) {
      const paths = result.files.map((f) => f.path);
      expect(new Set(paths.map((p) => p.toLowerCase())).size, name).toBe(paths.length);
      for (const path of paths) {
        expect(
          paths.some((other) => other.startsWith(`${path}/`)),
          `${name}: ${path}`,
        ).toBe(false);
      }
      for (const file of result.files) {
        if (file.status !== 'moved' && file.status !== 'added') continue;
        expect(
          LIB.some((f) => f.path === file.from),
          `${name}: ${file.path}`,
        ).toBe(true);
        expect(packageOf(file.path), `${name}: ${file.path}`).toBe(packageOf(file.from));
        if (file.status === 'added') expect(LIB.some((f) => f.path === file.path)).toBe(false);
      }
    }
  });

  it('leave the forgotten copies unimported, each with a note on top', () => {
    const notes = [...ZH.files.copyNotes, ...EN.files.copyNotes];
    for (const { name, result } of RUNS) {
      const imported = importsIn(result.files);
      const copies = result.files.filter(
        (f) => f.status === 'added' && notes.some((note) => codeOf(f).startsWith(`// ${note}`)),
      );
      for (const copy of copies)
        expect(imported.has(copy.path), `${name}: ${copy.path}`).toBe(false);
    }
  });

  it('leave no relative import pointing at nothing', () => {
    expect(danglingIn(LIB.map((f) => ({ status: 'unchanged' as const, ...f })))).toEqual([]);
    for (const { name, result } of RUNS) expect(danglingIn(result.files), name).toEqual([]);
  });

  it('give every copy a name of its own, wherever it goes', () => {
    const fileName = (path: string) => path.slice(path.lastIndexOf('/') + 1);
    for (const { name, result } of RUNS) {
      for (const file of result.files) {
        if (file.status !== 'added' || !copyOf(file)) continue;
        expect(fileName(file.path), `${name}: ${file.path}`).not.toBe(fileName(file.from));
      }
    }
  });

  it('never spell a folder two ways', () => {
    // Folders spelt the way a move or relay might spell them, but in another case.
    const others = ['src/Utils/logo.png', 'src/shapes/Utils/a.png', 'src/util/Helpers/b.png'];
    for (const seed of SEEDS) {
      const result = refuctorProject(LIB, { level: 'summit', locale: 'en', seed, others });
      const folders = new Map<string, string>();
      for (const path of [...result.files.map((f) => f.path), ...others]) {
        for (let dir = projectDir(path); dir !== ''; dir = projectDir(dir)) {
          const seen = folders.get(dir.toLowerCase()) ?? dir;
          expect(seen, `seed ${seed}`).toBe(dir);
          folders.set(dir.toLowerCase(), dir);
        }
      }
    }
  });

  it("leave other files' relays alone when one file goes without", () => {
    const relays = (files: readonly FileResult[]) => {
      const added = new Set(files.filter((f) => f.status === 'added').map((f) => f.path));
      const paths = new Set(files.map((f) => f.path));
      const count = new Map<string, number>();
      for (const file of files) {
        if (file.status === 'added' || !/\.[cm]?js$/.test(file.path)) continue;
        const parsed = parse(codeOf(file), 'js');
        if (!parsed.ok) continue;
        const through = moduleRefs(parsed.file).refs.filter((r) =>
          added.has(resolveFrom(paths, file.path, r.literal.value) ?? ''),
        );
        // By input path: a file may move.
        count.set('from' in file ? file.from : file.path, through.length);
      }
      return count;
    };
    for (const seed of SEEDS) {
      const options: ProjectOptions = { level: 'summit', locale: 'en', seed };
      const all = relays(refuctorProject(LIB, options).files);
      const skipIn = { 'src/shapes/square.js': ['relay-files' as const] };
      const fewer = relays(refuctorProject(LIB, { ...options, skipIn }).files);
      all.delete('src/shapes/square.js');
      fewer.delete('src/shapes/square.js');
      expect(fewer, `seed ${seed}`).toEqual(all);
    }
  });

  it('are deterministic', () => {
    const [first] = RUNS;
    if (!first) throw new Error('no runs');
    expect(refuctorProject(LIB, first.options)).toEqual(first.result);
  });

  describe('behaviour', () => {
    const roots: string[] = [];
    afterAll(() => {
      for (const root of roots) removeFolder(root);
    });

    function write(files: readonly (FileResult | ProjectFile)[]): string {
      const root = mkdtempSync(join(tmpdir(), 'refuctor-layout-'));
      roots.push(root);
      for (const file of files) {
        if ('status' in file && file.status === 'deleted') continue;
        mkdirSync(dirname(join(root, file.path)), { recursive: true });
        writeFileSync(join(root, file.path), codeOf(file as FileResult));
      }
      return root;
    }

    const surveyed = survey(LIB[1]?.code ?? '', { imports: 'allow' });
    if (!surveyed.ok) throw new Error(surveyed.reason);
    const plan = planFor(surveyed, [
      { call: 'describe', args: [3] },
      { call: 'summary', args: [[1, 2, 6]] },
      { call: 'clamp', args: [5, 0, 3] },
      { call: 'later', args: [21] },
      { call: 'legacy', args: [7] },
      { call: 'registered', args: [] },
      { call: 'plugin', args: [] },
    ]);

    /** Runs the entry in a fresh Node process, the way the command line checks a project. */
    async function trace(root: string) {
      const run = await runEntry(root, { path: 'src/index.js', plan });
      if (!run.ok) throw new Error(`stuck in ${root}`);
      return run.trace;
    }

    it('stays the same at both levels, in both locales', async () => {
      const original = await trace(write(LIB));
      expect(original.loadError).toBeUndefined();
      expect(original.calls.length).toBeGreaterThan(7);
      // Each run is a process of its own: half the seeds keep the time down.
      const runs = RUNS.filter((run) => run.options.seed <= 3);
      for (let i = 0; i < runs.length; i += 6) {
        const batch = runs.slice(i, i + 6);
        const traces = await Promise.all(batch.map((run) => trace(write(run.result.files))));
        batch.forEach(({ name }, j) => {
          expect(compareTraces(original, traces[j] as typeof original), name).toBeUndefined();
        });
      }
    }, 120_000);
  });

  it('change nothing in the layout when a file loads modules by computed paths', () => {
    const dynamic = [
      ...LIB,
      { path: 'src/dyn.js', code: "export const load = (n) => import('./util/' + n);\n" },
    ];
    for (const seed of SEEDS) {
      const result = refuctorProject(dynamic, { level: 'summit', locale: 'en', seed });
      expect(result.files.filter((f) => f.status === 'moved' || f.status === 'added')).toEqual([]);
    }
  });

  it('change nothing in the layout when a file that may load modules could not be read', () => {
    for (const seed of SEEDS) {
      const result = refuctorProject(LIB, {
        level: 'summit',
        locale: 'en',
        seed,
        others: ['src/gbk.js'],
      });
      expect(result.files.filter((f) => f.status === 'moved' || f.status === 'added')).toEqual([]);
    }
  });

  it('keep new files clear of paths it was only told about', () => {
    // Every name a forgotten copy of any file could get, in either language.
    const patterns = [...ZH.files.copies, ...EN.files.copies];
    const taken = LIB.flatMap(({ path }) =>
      patterns.map((pattern) => {
        const dir = projectDir(path);
        const file = path.slice(dir ? dir.length + 1 : 0);
        const name = pattern.includes('{file}')
          ? pattern.replace('{file}', file)
          : pattern.replace('{name}', stemOf(path)) + (path.match(/\.[^./]*$/)?.[0] ?? '');
        return dir ? `${dir}/${name}` : name;
      }),
    );
    for (const seed of SEEDS) {
      const result = refuctorProject(LIB, {
        level: 'contractor',
        locale: 'zh',
        seed,
        others: taken,
      });
      expect(result.files.filter((f) => f.status === 'added')).toEqual([]);
    }
  });

  it('keep new files off the paths to avoid, and still load every import', () => {
    const fresh = (files: readonly FileResult[]) =>
      files.flatMap((f) => (f.status === 'moved' || f.status === 'added' ? [f.path] : []));
    for (const seed of SEEDS) {
      const options = { level: 'summit', locale: 'en', seed } as const;
      const avoid = fresh(refuctorProject(LIB, options).files).filter((_, i) => i % 2 === 0);
      const result = refuctorProject(LIB, { ...options, avoid });
      expect(fresh(result.files).filter((path) => avoid.includes(path))).toEqual([]);
      expect(danglingIn(result.files)).toEqual([]);
    }
  });
});

/** A small project whose one movable file is `src/util/mover.js`, holding `body`. */
function withMover(body: string, extra: readonly ProjectFile[] = []): ProjectFile[] {
  return [
    { path: 'package.json', code: '{ "name": "m", "type": "module", "main": "src/index.js" }\n' },
    {
      path: 'src/index.js',
      code: "import { run } from './util/mover.js';\n\nexport function go(x) {\n  return run(x);\n}\n",
    },
    { path: 'src/util/mover.js', code: body },
    ...extra,
  ];
}

/** Whether the file at `path` moves at any of the first 12 seeds of summit. */
function everMoves(
  files: readonly ProjectFile[],
  path: string,
  options: Partial<ProjectOptions> = {},
) {
  return Array.from({ length: 12 }, (_, i) => i + 1).some((seed) =>
    refuctorProject(files, { level: 'summit', locale: 'en', seed, ...options }).files.some(
      (f) => f.status === 'moved' && f.from === path,
    ),
  );
}

describe('layout rules', () => {
  const plain = 'export function run(x) {\n  return x + 1;\n}\n';

  it('move a plain internal file at some seed', () => {
    expect(everMoves(withMover(plain), 'src/util/mover.js')).toBe(true);
  });

  it.each([
    ['import.meta.url', 'export const where = import.meta.url;\n'],
    ['import.meta handed on whole', 'const meta = import.meta;\nexport const where = meta;\n'],
    [
      'import.meta taken apart',
      'const { dirname } = import.meta;\nexport const where = dirname;\n',
    ],
    ['module.filename', 'export const where = module.filename;\n'],
    ['module handed on', 'export const where = String(module);\n'],
    ['require.main', 'export const main = require.main;\n'],
    ['__dirname', 'export const where = __dirname;\n'],
  ])('keep a file that reads its own place through %s', (_, code) => {
    expect(everMoves(withMover(plain + code), 'src/util/mover.js')).toBe(false);
  });

  it('keep a file whose path a comment holds, as a JSDoc type does', () => {
    const typed = withMover(plain, [
      {
        path: 'src/types.js',
        code: "/** @typedef {import('./util/mover.js').Run} Run */\nexport const none = 0;\n",
      },
    ]);
    expect(everMoves(typed, 'src/util/mover.js')).toBe(false);
  });

  it('change nothing in a project of a framework that loads whole folders', () => {
    const nuxt = withMover(plain).map((f) =>
      f.path === 'package.json'
        ? { ...f, code: '{ "name": "m", "type": "module", "devDependencies": { "nuxt": "^3" } }\n' }
        : f,
    );
    for (const seed of SEEDS) {
      const result = refuctorProject(nuxt, { level: 'summit', locale: 'zh', seed });
      expect(result.files.filter((f) => f.status === 'moved' || f.status === 'added')).toEqual([]);
    }
  });

  it("follow require('..') and require('.') when a folder's index moves", () => {
    const files: ProjectFile[] = [
      { path: 'package.json', code: '{ "name": "c", "main": "src/main.js" }\n' },
      { path: 'src/main.js', code: "const lib = require('./lib');\nexports.go = lib.go;\n" },
      { path: 'src/lib/index.js', code: 'exports.go = function (x) {\n  return x * 2;\n};\n' },
      { path: 'src/lib/use.js', code: "const lib = require('.');\nexports.twice = lib.go;\n" },
      { path: 'src/lib/deep/up.js', code: "const lib = require('..');\nexports.again = lib.go;\n" },
    ];
    for (const seed of SEEDS) {
      const result = refuctorProject(files, { level: 'summit', locale: 'en', seed });
      expect(danglingIn(result.files), `seed ${seed}`).toEqual([]);
    }
  });

  it('keep a file something loads with a query, which hands over its source or address', () => {
    const asset = {
      path: 'src/asset.js',
      code: "import url from './util/mover.js?url';\nexport const where = url;\n",
    };
    expect(everMoves(withMover(plain, [asset]), 'src/util/mover.js')).toBe(false);
  });

  it('never relay an import with a query', () => {
    const files: ProjectFile[] = [
      { path: 'package.json', code: '{ "name": "q", "type": "module", "main": "src/index.js" }\n' },
      {
        path: 'src/index.js',
        code: "import shader from './gl/shader.js?raw';\n\nexport function source() {\n  return shader;\n}\n",
      },
      { path: 'src/gl/shader.js', code: 'export default 1;\n' },
    ];
    for (const seed of SEEDS) {
      const result = refuctorProject(files, { level: 'summit', locale: 'en', seed });
      const parsed = parse(codeOf(byPath(result.files).get('src/index.js') as FileResult), 'js');
      if (!parsed.ok) throw new Error(parsed.error.message);
      const [ref] = moduleRefs(parsed.file).refs;
      // Neither relayed nor moved.
      expect(ref?.literal.value, `seed ${seed}`).toBe('./gl/shader.js?raw');
    }
  });
});

describe('module references', () => {
  const refsOf = (code: string) => {
    const parsed = parse(code, 'js');
    if (!parsed.ok) throw new Error(parsed.error.message);
    const { refs, computed } = moduleRefs(parsed.file);
    return { refs: refs.map((r) => `${r.kind} ${r.literal.value}`), computed };
  };

  it('finds every literal that loads a module, and what kind of load it is', () => {
    expect(
      refsOf(`import a from './a.js';
export { b } from './b.js';
export * from './c.js';
const d = require('./d');
const e = await import('./e.js');
const f = require.resolve('./f.js');
const g = import.meta.resolve('./g.js');
`),
    ).toEqual({
      refs: [
        'static ./a.js',
        'static ./b.js',
        'static ./c.js',
        'call ./d',
        'call ./e.js',
        'resolve ./f.js',
        'resolve ./g.js',
      ],
      computed: false,
    });
  });

  it.each([
    'const m = await import(name);',
    "const m = require('./' + name);",
    "const all = import.meta.glob('./*.js');",
    "const ctx = require.context('./parts', true);",
  ])('knows %s loads files it cannot name', (code) => {
    expect(refsOf(code).computed).toBe(true);
  });

  it('writes a new specifier in the style of the old one', () => {
    expect(specifierFor('src', 'src/util/a.js', './a.js')).toBe('./util/a.js');
    expect(specifierFor('src', 'src/util/a.js', './a')).toBe('./util/a');
    expect(specifierFor('src/deep', 'src/a.js', './old.js')).toBe('../a.js');
    expect(specifierFor('src/deep', 'src/a.js', '/src/old.js')).toBe('/src/a.js');
    expect(specifierFor('', 'lib/a.js', './old.js?raw')).toBe('./lib/a.js?raw');
    expect(specifierFor('a/b', 'c/d.mjs', '../../x.mjs')).toBe('../../c/d.mjs');
  });

  it('finds the files in import cycles, and those whose loads cannot all be followed', () => {
    const refs = (files: Record<string, string>) =>
      new Map(
        Object.entries(files).map(([path, code]) => {
          const parsed = parse(code, 'js');
          if (!parsed.ok) throw new Error(path);
          return [path, moduleRefs(parsed.file)];
        }),
      );
    const cycle = {
      'a.js': "import './b.js';",
      'b.js': "import './a.js';",
      'c.js': "import './a.js';",
      'd.js': 'import(name);',
      'e.js': "import './gone.js'; import 'pkg';",
    };
    const paths = new Set(Object.keys(cycle));
    expect([...cyclicFiles(refs(cycle), paths)].sort()).toEqual(['a.js', 'b.js', 'd.js', 'e.js']);
  });
});
