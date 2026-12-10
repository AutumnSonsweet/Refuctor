/**
 * Calling the entries of a TypeScript project, as the command line checks one: the entry and the
 * TypeScript it imports run as the JavaScript the engine strips them to, from sidecars that take
 * no file's place and go once the run is over, or cut short, and every refuctored version answers
 * the calls as the original does.
 */
import { spawnSync } from 'node:child_process';
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';
import { callableEntries, runEntry } from '../../src/cli/entry-calls.ts';
import { removeSidecars, writeSidecars } from '../../src/cli/sidecars.ts';
import { refuctorProject } from '../../src/engine/index.ts';
import type { FileResult, ProjectFile } from '../../src/engine/types.ts';
import { compareTraces } from '../../src/verify/compare.ts';
import { LEDGER } from '../helpers/ledger.ts';
import { removeFolder } from '../helpers/temp.ts';

const REAL_PROCESSES = { timeout: 120_000 };
const roots: string[] = [];

afterAll(() => {
  for (const root of roots) removeFolder(root);
});

/** The files in a fresh folder, as the command line writes a version into its copy. */
function write(files: readonly (ProjectFile | FileResult)[]): string {
  const root = mkdtempSync(join(tmpdir(), 'refuctor-entries-'));
  roots.push(root);
  for (const file of files) {
    if (!('code' in file)) continue;
    mkdirSync(dirname(join(root, file.path)), { recursive: true });
    writeFileSync(join(root, file.path), file.code);
  }
  return root;
}

/** Every file under the folder, as project paths. */
function list(root: string, prefix = ''): string[] {
  return readdirSync(root, { withFileTypes: true }).flatMap((entry) =>
    entry.isDirectory()
      ? list(join(root, entry.name), `${prefix}${entry.name}/`)
      : [`${prefix}${entry.name}`],
  );
}

function entryOf(files: readonly ProjectFile[], path: string) {
  const { callable, uncallable } = callableEntries(files, [path]);
  const [entry] = callable;
  if (!entry) throw new Error(`${path} is not callable: ${[...uncallable.keys()].join()}`);
  return entry;
}

async function trace(root: string, path = 'src/index.ts', files = LEDGER) {
  const run = await runEntry(root, entryOf(files, path));
  if (!run.ok) throw new Error(`stuck in ${root}`);
  return run.trace;
}

describe('a TypeScript entry', REAL_PROCESSES, () => {
  it('runs stripped, with the TypeScript it imports, and leaves no sidecar behind', async () => {
    const root = write(LEDGER);
    const before = list(root).sort();
    const original = await trace(root);
    expect(original.loadError).toBeUndefined();
    expect(original.calls.length).toBeGreaterThan(10);
    expect(list(root).sort()).toEqual(before);
  });

  it('tells apart an import that does something else', async () => {
    const original = await trace(write(LEDGER));
    const changed = LEDGER.map((f) =>
      f.path === 'src/math/stats.ts'
        ? { ...f, code: f.code.replace('sum += value', 'sum += value + 1') }
        : f,
    );
    expect(compareTraces(original, await trace(write(changed)))).toBeDefined();
  });

  it('answers every call the same in each refuctored version', async () => {
    const original = await trace(write(LEDGER));
    const versions = (['legacy', 'summit'] as const).flatMap((level) =>
      [1, 2].map((seed) => ({
        name: `${level} ${seed}`,
        result: refuctorProject(LEDGER, { level, locale: 'en', seed }),
      })),
    );
    expect(versions.some(({ result }) => result.files.some((f) => f.status === 'moved'))).toBe(
      true,
    );
    const traces = await Promise.all(versions.map(({ result }) => trace(write(result.files))));
    versions.forEach(({ name }, i) => {
      expect(compareTraces(original, traces[i] as typeof original), name).toBeUndefined();
    });
  });

  it('calls what an entry only forwards, and tells it apart in each version', async () => {
    const barrel = 'src/barrel.ts';
    const files: ProjectFile[] = [
      ...LEDGER,
      {
        path: barrel,
        code: "export * from './math/stats.js';\nexport { formatMoney as money } from './format.js';\n",
      },
    ];
    const original = await trace(write(files), barrel, files);
    expect(original.loadError).toBeUndefined();
    expect(new Set(original.calls.map((c) => c.entry))).toEqual(
      new Set(['money', 'total', 'average']),
    );
    const changed = files.map((f) =>
      f.path === 'src/math/stats.ts'
        ? { ...f, code: f.code.replace('sum += value', 'sum += value + 1') }
        : f,
    );
    expect(compareTraces(original, await trace(write(changed), barrel, files))).toBeDefined();
    for (const level of ['legacy', 'summit'] as const) {
      const result = refuctorProject(files, { level, locale: 'en', seed: 1, entries: [barrel] });
      const after = await trace(write(result.files), barrel, files);
      expect(compareTraces(original, after), level).toBeUndefined();
    }
  });

  it('fails to load when TypeScript it imports cannot be stripped', async () => {
    const files: ProjectFile[] = [
      {
        path: 'src/index.ts',
        code: "import { N } from './space.js';\nexport const twice = (n: number) => n * N.k;\n",
      },
      { path: 'src/space.ts', code: 'export namespace N {\n  export const k = 2;\n}\n' },
    ];
    const run = await trace(write(files), 'src/index.ts', files);
    expect(run.loadError).toBe('namespace');
  });

  it('writes no sidecar through a link that leads out of the copy', async () => {
    const outside = write([{ path: 'shared/two.ts', code: 'export const two: number = 2;\n' }]);
    const files: ProjectFile[] = [
      {
        path: 'src/index.ts',
        code: "import { two } from './shared/two.js';\nexport const double = (n: number): number => n * two;\n",
      },
    ];
    const root = write(files);
    symlinkSync(join(outside, 'shared'), join(root, 'src', 'shared'), 'junction');
    const sidecars = await writeSidecars(root, 'src/index.ts');
    expect(list(outside)).toEqual(['shared/two.ts']);
    expect(sidecars).toEqual({
      entry: 'src/index.ts.refuctor.mjs',
      written: ['src/index.ts.refuctor.mjs'],
    });
    if ('written' in sidecars) await removeSidecars(root, sidecars.written);
    // An entry in such a folder runs nowhere.
    expect(await writeSidecars(root, 'src/shared/two.ts')).toEqual({ problem: 'outside-copy' });
    expect(list(outside)).toEqual(['shared/two.ts']);
  });

  it('never writes over a file that has the name of a sidecar', async () => {
    const files: ProjectFile[] = [
      ...LEDGER,
      { path: 'src/index.ts.refuctor.mjs', code: 'export const mine = 1;\n' },
      { path: 'src/format.ts.refuctor.mjs', code: 'export const mine = 2;\n' },
      { path: 'src/format.ts.refuctor2.mjs', code: 'export const mine = 3;\n' },
    ];
    const root = write(files);
    const sidecars = await writeSidecars(root, 'src/index.ts');
    if (!('written' in sidecars)) throw new Error(sidecars.problem);
    expect(sidecars.entry).toBe('src/index.ts.refuctor2.mjs');
    expect(sidecars.written).toContain('src/format.ts.refuctor3.mjs');
    await removeSidecars(root, sidecars.written);
    for (const file of files.slice(LEDGER.length))
      expect(readFileSync(join(root, file.path), 'utf8')).toBe(file.code);
    const original = await trace(write(LEDGER));
    expect(compareTraces(original, await trace(root, 'src/index.ts', files))).toBeUndefined();
  });

  it('takes its sidecars away when the run is cut short', () => {
    const root = write(LEDGER);
    const before = list(root).sort();
    const sidecars = pathToFileURL(join(import.meta.dirname, '../../src/cli/sidecars.ts')).href;
    // What Ctrl+C does, without a console to press it in.
    const script = [
      `const { writeSidecars } = await import(${JSON.stringify(sidecars)});`,
      `const sidecars = await writeSidecars(${JSON.stringify(root)}, 'src/index.ts');`,
      'console.log(JSON.stringify(sidecars));',
      "process.emit('SIGINT', 'SIGINT');",
    ].join('\n');
    const run = spawnSync(process.execPath, ['--input-type=module', '-e', script], {
      encoding: 'utf8',
    });
    expect(run.status, run.stderr).toBe(130);
    expect(JSON.parse(run.stdout).written.length).toBeGreaterThan(1);
    expect(list(root).sort()).toEqual(before);
  });
});

it('calls no TypeScript that stripping cannot run, nor TSX', () => {
  const files: ProjectFile[] = [
    {
      path: 'src/decorated.ts',
      code: 'declare function sealed(c: Function): void;\n@sealed\nexport class A {}\nexport const f = () => 1;\n',
    },
    { path: 'src/view.tsx', code: 'export const View = () => <b>hi</b>;\n' },
    { path: 'src/types.d.ts', code: 'export declare function f(): number;\n' },
  ];
  const { callable, uncallable } = callableEntries(
    files,
    files.map((f) => f.path),
  );
  expect(callable).toEqual([]);
  expect(Object.fromEntries(uncallable)).toEqual({
    'not-strippable': ['src/decorated.ts'],
    'not-module': ['src/view.tsx', 'src/types.d.ts'],
  });
});

/** A CommonJS package: no `"type": "module"`, require and module.exports. */
const TALLY: ProjectFile[] = [
  { path: 'package.json', code: '{ "name": "tally", "main": "index.js" }\n' },
  {
    path: 'index.js',
    code: `const { mean } = require('./lib/stats');

function total(prices, rate) {
  let sum = 0;
  for (const price of prices) sum += price * rate;
  return sum;
}

function label(name, prices) {
  return 'Average for ' + name + ': ' + mean(prices);
}

module.exports = { total, label, half: (x) => x / 2 };
module.exports.round = (x) => Math.round(x * 100) / 100;
`,
  },
  {
    path: 'lib/stats.js',
    code: `function mean(values) {
  if (values.length === 0) return 0;
  let sum = 0;
  for (const value of values) sum += value;
  return sum / values.length;
}

module.exports = { mean };
`,
  },
];

describe('a CommonJS entry', REAL_PROCESSES, () => {
  it('is called through what it exports', () => {
    const entry = entryOf(TALLY, 'index.js');
    expect(entry.commonjs).toBe(true);
    expect(entry.plan.entries.map((e) => e.name)).toEqual(['total', 'label', 'half', 'round']);
  });

  it('answers every call the same in each refuctored version, and tells a change apart', async () => {
    const original = await trace(write(TALLY), 'index.js', TALLY);
    expect(original.loadError).toBeUndefined();
    expect(new Set(original.calls.map((c) => c.entry))).toEqual(
      new Set(['total', 'label', 'half', 'round']),
    );
    // Found on what require gives, which an import's guess at the names would miss.
    expect(original.calls.filter((c) => c.result.includes('missing'))).toEqual([]);
    for (const level of ['legacy', 'summit'] as const)
      for (const seed of [1, 2]) {
        const result = refuctorProject(TALLY, { level, locale: 'en', seed });
        const after = await trace(write(result.files), 'index.js', TALLY);
        expect(compareTraces(original, after), `${level} ${seed}`).toBeUndefined();
      }
    const changed = TALLY.map((f) =>
      f.path === 'lib/stats.js'
        ? { ...f, code: f.code.replace('sum / values', '(sum + 1) / values') }
        : f,
    );
    expect(compareTraces(original, await trace(write(changed), 'index.js', TALLY))).toBeDefined();
  });
});

it('calls CommonJS where Node loads it so, and no plain script', () => {
  const files: ProjectFile[] = [
    { path: 'a.cjs', code: 'exports.f = (x) => x + 1;\n' },
    { path: 'b.js', code: 'exports.f = (x) => x + 1;\n' },
    { path: 'script.js', code: 'function f(x) { return x + 1; }\n' },
    { path: 'values.js', code: 'module.exports = { size: 3 };\n' },
    { path: 'esm.cjs', code: 'export const f = (x) => x + 1;\n' },
    { path: 'web/package.json', code: '{ "type": "module" }\n' },
    { path: 'web/c.js', code: 'exports.f = (x) => x + 1;\n' },
  ];
  const { callable, uncallable } = callableEntries(
    files,
    files.map((f) => f.path),
  );
  expect(callable.map((e) => [e.path, e.commonjs])).toEqual([
    ['a.cjs', true],
    ['b.js', true],
  ]);
  expect(Object.fromEntries(uncallable)).toEqual({
    'not-module': ['script.js', 'values.js', 'esm.cjs', 'web/c.js'],
  });
});

it('takes an entry written in JSX for one Node cannot load', () => {
  const files: ProjectFile[] = [
    { path: 'view.js', code: 'export const View = (props) => <div>{props.name}</div>;\n' },
    { path: 'util.js', code: 'export const twice = (x) => x * 2;\n' },
  ];
  const { callable, uncallable } = callableEntries(
    files,
    files.map((f) => f.path),
  );
  expect(callable.map((e) => e.path)).toEqual(['util.js']);
  expect(Object.fromEntries(uncallable)).toEqual({ 'not-module': ['view.js'] });
});
