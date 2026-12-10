/**
 * TypeScript projects whose tsc refuses names nobody reads, as Vite's templates have it: every
 * transform that might leave such a name runs all the same, and leaves none. Each example and
 * fixture goes in as a one-file project whose tsconfig.json sets noUnusedLocals and
 * noUnusedParameters, through every level and through each of those transforms alone, and tsc
 * finds no more errors in any output than in its input, with both options on. JavaScript that tsc
 * checks as well gets no name nobody reads either.
 */
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterAll, beforeAll, expect, it } from 'vitest';
import {
  LEVELS,
  type RefuctorOptions,
  refuctorProject,
  TRANSFORM_IDS,
  type TransformId,
} from '../../src/engine/index.ts';
import { JAVASCRIPT_EXAMPLES } from '../../src/examples/javascript.ts';
import { TYPESCRIPT_EXAMPLES } from '../../src/examples/typescript.ts';
import { removeFolder } from '../helpers/temp.ts';
import { typeErrors } from '../helpers/tsc.ts';
import { DECORATED, TSX, TYPED } from './typed-fixtures.ts';

const SEEDS = [1, 2, 3];
const TSC = join(
  dirname(createRequire(import.meta.url).resolve('typescript/package.json')),
  'bin',
  'tsc',
);
/** What tsc checks every version with, as typecheck.test.ts does, and the two options. */
const OPTIONS = {
  strict: true,
  noUnusedLocals: true,
  noUnusedParameters: true,
  noEmit: true,
  target: 'esnext',
  lib: ['esnext', 'dom'],
  moduleDetection: 'force',
  jsx: 'preserve',
  experimentalDecorators: true,
  emitDecoratorMetadata: true,
  types: [],
};
const JSX_TYPES = `declare namespace JSX {
  interface Element {}
  interface IntrinsicElements { [name: string]: Record<string, unknown> }
}
`;
const CONFIG = {
  path: 'tsconfig.json',
  code: JSON.stringify({ compilerOptions: { noUnusedLocals: true, noUnusedParameters: true } }),
};
/** Transforms that move files would take the one file out of the way of the check. */
const PROJECT: TransformId[] = ['move-files', 'relay-files', 'dead-files'];
/** The transforms that might leave a name nobody reads, each of which runs alone as well. */
const LEAVING: TransformId[] = [
  'god-function',
  'clone-functions',
  'write-only',
  'any-types',
  'rename-lying',
  'rename-style',
];

/** Parameters nobody reads, named so tsc lets them be, past where any other function reads. */
const UNREAD = `export function scale(value: number, _unit: string): number {
  return value * 2;
}

export function shift(value: number, _by?: number): number {
  return value + 1;
}

export function twice(value: number): number {
  return value + value;
}
`;

/** Functions called twice: one only ever called, one exported, one read elsewhere as well. */
const CALLED_TWICE = `function area(w: number, h: number): number {
  const size = w * h;
  return size;
}

export function perimeter(w: number, h: number): number {
  const half = w + h;
  return 2 * half;
}

function side(w: number, h: number): number {
  const longer = Math.max(w, h);
  return longer;
}

export const MEASURES = [side];

export function report(w: number, h: number): number {
  return area(w, h) + area(h, w) + perimeter(w, h) + perimeter(h, w) + side(w, h) + side(h, w);
}
`;

/**
 * Types only parameters that may take `any` read: Price and Label once, Size twice, and Shelf,
 * whose parameter must keep it, so the other must keep Slot: handed `any`, pick returns a number.
 * Unit is read as a value as well, so its parameter may take `any`.
 */
const TYPES_FOR_ANY = `interface Shelf {
  pick(at: number): number;
  pick(at: string): string;
}
type Slot = string;
export const FIRST: Slot = 'a';

export function choose(shelf: Shelf, slot: Slot): string {
  return shelf.pick(slot);
}

interface Price {
  amount: number;
}
type Label = string;
interface Size {
  w: number;
  h: number;
}

export function total(price: Price, count: number): number {
  return price.amount * count;
}

export function tag(label: Label): string {
  return label.trim();
}

export function area(size: Size): number {
  return size.w * size.h;
}

export function grow(size: Size, by: number): number {
  return size.w + by;
}

enum Unit {
  Cm,
  In,
}

export function inCm(unit: Unit, length: number): number {
  return unit === Unit.In ? length * 2.54 : length;
}
`;

/**
 * A script, whose top-level functions other scripts may call: a rename there keeps an alias under
 * the old name, which nothing reads where every file is a module, as tsc has it here.
 */
const SCRIPT = `function isReady(count: number): boolean {
  const enabled = count > 0;
  return enabled;
}

function showCount(count: number): void {
  console.info(isReady(count) ? 'ready' : 'waiting');
}

showCount(3);
`;

const INPUTS = [
  { name: 'unread parameters', code: UNREAD, ext: '.ts' },
  { name: 'script', code: SCRIPT, ext: '.ts' },
  { name: 'called twice', code: CALLED_TWICE, ext: '.ts' },
  { name: 'types for any', code: TYPES_FOR_ANY, ext: '.ts' },
  ...TYPESCRIPT_EXAMPLES.map((e) => ({ name: `example ${e.id}`, code: e.code, ext: '.ts' })),
  ...Object.entries({ ...TYPED, ...DECORATED }).map(([name, code]) => ({ name, code, ext: '.ts' })),
  { name: 'tsx', code: TSX, ext: '.tsx' },
];

interface Version {
  name: string;
  file: string;
  code: string;
  /** The input's file, for an output. */
  input?: string;
  /** The transforms that changed something in it, for an output. */
  fired?: TransformId[];
}

const versions: Version[] = [];
INPUTS.forEach(({ name, code, ext }, i) => {
  const input = `in${i}${ext}`;
  const path = `src/main${ext}`;
  versions.push({ name, file: input, code });
  const add = (options: RefuctorOptions, label: string, file: string) => {
    const result = refuctorProject([CONFIG, { path, code }], options);
    const out = result.files.find((f) => f.path === path);
    if (!out || out.status === 'deleted') throw new Error(`${name}: no ${path} ${label}`);
    const fired = result.runs.filter((r) => r.changes > 0).map((r) => r.id);
    versions.push({ name: `${name} ${label}`, file: file + ext, code: out.code, input, fired });
  };
  for (const seed of SEEDS) {
    const locale = seed % 2 ? 'en' : 'zh';
    for (const level of LEVELS)
      add(
        { level, locale, seed, skip: PROJECT },
        `at ${level} seed ${seed}`,
        `out${i}-${level}-${seed}`,
      );
    for (const only of LEAVING) {
      const skip = TRANSFORM_IDS.filter((id) => id !== only);
      add(
        { level: 'summit', locale, seed, skip },
        `with ${only} alone seed ${seed}`,
        `alone${i}-${only}-${seed}`,
      );
    }
  }
});

let dir = '';
/** Error lines from tsc, by file. */
const errors = new Map<string, string[]>();

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'refuctor-unused-'));
  writeFileSync(join(dir, 'jsx.d.ts'), JSX_TYPES);
  for (const { file, code } of versions) writeFileSync(join(dir, file), code);
  // The files go in a config: the command line would be too long for them all.
  const files = [...versions.map((v) => v.file), 'jsx.d.ts'];
  writeFileSync(join(dir, 'tsconfig.json'), JSON.stringify({ compilerOptions: OPTIONS, files }));
  let out: string;
  try {
    out = execFileSync(process.execPath, [TSC, '-p', dir, '--pretty', 'false'], {
      cwd: dir,
      encoding: 'utf8',
      maxBuffer: 1 << 26,
    });
  } catch (error) {
    out = String((error as { stdout?: string }).stdout ?? '');
  }
  for (const line of out.split('\n')) {
    const file = line.match(/^([^(]+)\(\d+,\d+\): error /)?.[1];
    if (file) errors.set(file, [...(errors.get(file) ?? []), line]);
  }
}, 180_000);

afterAll(() => {
  if (dir) removeFolder(dir);
});

it('runs every transform that might leave a name nobody reads', () => {
  const fired = new Set(versions.flatMap((v) => v.fired ?? []));
  for (const id of LEAVING) expect(fired.has(id), id).toBe(true);
});

it('leaves no name nobody reads, nor any other error the input does not have', () => {
  const worse = versions.flatMap((v) => {
    if (!v.input) return [];
    const found = errors.get(v.file) ?? [];
    if (found.length <= (errors.get(v.input) ?? []).length) return [];
    return [`${v.name}:\n${found.join('\n')}\n\n${v.code}`];
  });
  expect(worse.slice(0, 3).join('\n\n----\n\n'), `${worse.length} worse`).toBe('');
});

/** A config that refuses nothing. */
const LOOSE = { path: 'tsconfig.json', code: '{ "compilerOptions": {} }' };

/** What one transform alone makes of src/main.ts under a config, at summit, for 20 seeds. */
function alone(only: TransformId, config: typeof CONFIG, code: string): string[] {
  const skip = TRANSFORM_IDS.filter((id) => id !== only);
  return Array.from({ length: 20 }, (_, i) => {
    const project = [config, { path: 'src/main.ts', code }];
    const out = refuctorProject(project, { level: 'summit', locale: 'en', seed: i + 1, skip });
    const file = out.files.find((f) => f.path === 'src/main.ts');
    if (!file || file.status === 'deleted') throw new Error(`seed ${i + 1}: no src/main.ts`);
    return file.code;
  });
}

it('leaves a function only ever called one call of its own, and others none if it happens', () => {
  /** The fewest calls each function keeps in any output, a copy's calls not counted. */
  const fewest = (config: typeof CONFIG) => {
    const left = { area: Infinity, perimeter: Infinity, side: Infinity };
    for (const code of alone('clone-functions', config, CALLED_TWICE)) {
      for (const name of Object.keys(left) as (keyof typeof left)[]) {
        // One of them is the declaration.
        const calls = (code.match(new RegExp(`\\b${name}\\(`, 'g'))?.length ?? 0) - 1;
        left[name] = Math.min(left[name], calls);
      }
    }
    return left;
  };
  expect(fewest(CONFIG)).toEqual({ area: 1, perimeter: 0, side: 0 });
  expect(fewest(LOOSE)).toEqual({ area: 0, perimeter: 0, side: 0 });
});

it('widens a parameter whose type stays read, as a value of an enum counts', () => {
  const outputs = alone('any-types', CONFIG, TYPES_FOR_ANY);
  for (const param of ['unit', 'size']) {
    expect(
      outputs.some((code) => code.includes(`${param}: any`)),
      param,
    ).toBe(true);
  }
  // Price is read by its parameter alone, and Shelf by one whose function may not change.
  for (const param of ['price', 'shelf', 'slot']) {
    expect(
      outputs.some((code) => code.includes(`${param}: any`)),
      param,
    ).toBe(false);
  }
});

it('renames in a script, but not its top level, where tsc refuses locals nobody reads', () => {
  const top = (code: string) =>
    code.includes('function isReady(') && code.includes('function showCount(');
  for (const id of ['rename-lying', 'rename-style'] as const) {
    const outputs = alone(id, CONFIG, SCRIPT);
    expect(outputs.every(top), id).toBe(true);
    expect(
      outputs.some((code) => code !== SCRIPT),
      id,
    ).toBe(true);
    expect(
      alone(id, LOOSE, SCRIPT).some((code) => !top(code)),
      id,
    ).toBe(true);
  }
});

/** The codes of tsc's errors for names nobody reads. */
const UNUSED = /^TS61(?:33|38|92|96|98|99)$|^TS6205$/;

/**
 * Functions only ever called, which a do-everything function might leave uncalled, and a
 * parameter nobody reads past where any other function reads one.
 */
const ONLY_CALLED = `function area(w, h, _unit) {
  return w * h;
}

function perimeter(w, h) {
  return 2 * (w + h);
}

function label(name) {
  return name.toUpperCase();
}

export function report(name, w, h) {
  return label(name) + ': ' + area(w, h, 'cm') + ' / ' + perimeter(w, h);
}
`;

it('leaves no name nobody reads in JavaScript tsc checks', () => {
  // Checked loosely, as JavaScript seldom is strictly: what counts is names nobody reads.
  const options = {
    allowJs: true,
    checkJs: true,
    strict: false,
    noUnusedLocals: true,
    noUnusedParameters: true,
    target: 'ES2022',
    module: 'ESNext',
  };
  const project = [
    { path: 'jsconfig.json', code: JSON.stringify({ compilerOptions: options }) },
    { path: 'src/report.js', code: ONLY_CALLED },
    ...JAVASCRIPT_EXAMPLES.map((e) => ({ path: `src/${e.id}.js`, code: e.code })),
  ];
  const outputs = SEEDS.flatMap((seed) => {
    const locale = seed % 2 ? 'en' : 'zh';
    return [
      ...LEVELS.map((level) => ({ level, skip: PROJECT })),
      ...LEAVING.map((only) => ({
        level: 'summit' as const,
        skip: TRANSFORM_IDS.filter((id) => id !== only),
      })),
    ].map((options) => ({
      name: `${options.level} seed ${seed} without ${options.skip.length}`,
      result: refuctorProject(project, { ...options, locale, seed }),
    }));
  });
  expect(typeErrors(project, outputs, 'jsconfig.json', UNUSED)).toBe('');
}, 120_000);
