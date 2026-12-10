/**
 * TypeScript that comes out of the engine must type-check as well as what went in: tsc --strict
 * finds no more errors in the output than in the input, at every level, for every TypeScript
 * example and fixture. One tsc run checks every version at once, with decorators read as
 * Angular and NestJS have tsc read them.
 */
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterAll, beforeAll, expect, it } from 'vitest';
import {
  LEVELS,
  type Locale,
  type RefuctorOptions,
  refuctor,
  TRANSFORM_IDS,
  type TransformId,
  TYPESCRIPT_TRANSFORM_IDS,
} from '../../src/engine/index.ts';
import { TYPESCRIPT_EXAMPLES } from '../../src/examples/typescript.ts';
import { removeFolder } from '../helpers/temp.ts';
import { DECORATED, TSX, TYPED } from './typed-fixtures.ts';

const SEEDS = [1, 2, 3];
const LOCALES: Locale[] = ['zh', 'en'];
const TSC = join(
  dirname(createRequire(import.meta.url).resolve('typescript/package.json')),
  'bin',
  'tsc',
);
const FLAGS = [
  '--strict',
  '--noEmit',
  '--pretty',
  'false',
  '--ignoreConfig',
  '--target',
  'esnext',
  '--lib',
  'esnext,dom',
  '--moduleDetection',
  'force',
  '--jsx',
  'preserve',
  '--experimentalDecorators',
  '--emitDecoratorMetadata',
];
/** Enough of JSX's types for elements to check without React's. */
const JSX_TYPES = `declare namespace JSX {
  interface Element {}
  interface IntrinsicElements { [name: string]: Record<string, unknown> }
}
`;

interface Version {
  name: string;
  file: string;
  code: string;
  /** The input's file, for an output. */
  input?: string;
}

const INPUTS = [
  ...TYPESCRIPT_EXAMPLES.map((e) => ({ name: `example ${e.id}`, code: e.code, ext: '.ts' })),
  ...Object.entries({ ...TYPED, ...DECORATED }).map(([name, code]) => ({ name, code, ext: '.ts' })),
  { name: 'tsx', code: TSX, ext: '.tsx' },
];

/**
 * Fixtures that also go through one transform alone, as at summit, where the others would hide
 * a slip: renames keep apart names that dead code's copies of copies must not bring together.
 * Every input goes through each transform only TypeScript has alone, on types as written.
 */
const ALONE: readonly { name: string; only: TransformId }[] = [
  { name: 'shadowedNames', only: 'dead-code' },
  ...INPUTS.flatMap(({ name }) => TYPESCRIPT_TRANSFORM_IDS.map((only) => ({ name, only }))),
];

const versions: Version[] = [];
INPUTS.forEach(({ name, code, ext }, i) => {
  const input = `in${i}${ext}`;
  versions.push({ name, file: input, code });
  const add = (options: RefuctorOptions, label: string, file: string) => {
    const result = refuctor(code, options, 'typescript');
    if (!result.ok) throw new Error(`${name} does not parse: ${result.error.message}`);
    versions.push({ name: `${name} ${label}`, file: file + ext, code: result.code, input });
  };
  const alone = ALONE.filter((a) => a.name === name);
  for (const locale of LOCALES)
    for (const seed of SEEDS) {
      for (const level of LEVELS)
        add(
          { level, locale, seed },
          `at ${level} (${locale}) seed ${seed}`,
          `out${i}-${level}-${locale}-${seed}`,
        );
      for (const { only } of alone) {
        const skip = TRANSFORM_IDS.filter((id) => id !== only);
        add(
          { level: 'summit', locale, seed, skip },
          `with ${only} alone (${locale}) seed ${seed}`,
          `alone${i}-${only}-${locale}-${seed}`,
        );
      }
    }
});

let dir = '';
/** Error lines from tsc, by file. */
const errors = new Map<string, string[]>();

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'refuctor-tsc-'));
  writeFileSync(join(dir, 'jsx.d.ts'), JSX_TYPES);
  for (const { file, code } of versions) writeFileSync(join(dir, file), code);
  let out: string;
  try {
    out = execFileSync(
      process.execPath,
      [TSC, ...FLAGS, ...versions.map((v) => v.file), 'jsx.d.ts'],
      {
        cwd: dir,
        encoding: 'utf8',
      },
    );
  } catch (error) {
    out = String((error as { stdout?: string }).stdout ?? '');
  }
  for (const line of out.split('\n')) {
    const file = line.match(/^([^(]+)\(\d+,\d+\): error /)?.[1];
    if (file) errors.set(file, [...(errors.get(file) ?? []), line]);
  }
}, 120_000);

afterAll(() => {
  if (dir) removeFolder(dir);
});

it('every example and fixture type-checks as it is', () => {
  const inputs = versions.filter((v) => !v.input);
  expect(inputs.flatMap((v) => errors.get(v.file) ?? [])).toEqual([]);
});

it('no output has more type errors than its input', () => {
  const worse = versions.flatMap((v) => {
    if (!v.input) return [];
    const found = errors.get(v.file) ?? [];
    if (found.length <= (errors.get(v.input) ?? []).length) return [];
    return [`${v.name}:\n${found.join('\n')}\n\n${v.code}`];
  });
  expect(worse.slice(0, 3).join('\n\n----\n\n'), `${worse.length} worse`).toBe('');
});
