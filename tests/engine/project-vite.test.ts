/**
 * A Vite app as its template lays it out: a tsconfig.json that only points at the configs for
 * src/ and for vite.config.ts, each refusing names nobody reads. Files move within what each config
 * finds, every transform runs, and the output type-checks under either config as well as the
 * input, every name read.
 */
import { describe, expect, it } from 'vitest';
import {
  type FileResult,
  LEVELS,
  type ProjectFile,
  refuctorProject,
} from '../../src/engine/index.ts';
import { unusedChecks } from '../../src/engine/project/unused-checks.ts';
import { kept, typeErrors } from '../helpers/tsc.ts';
import { VITE } from '../helpers/vite.ts';

const SEEDS = [1, 2, 3];
const LOCALES = ['zh', 'en'] as const;
const CONFIGS = ['tsconfig.app.json', 'tsconfig.node.json'];

const outputs = (files: readonly ProjectFile[]) =>
  LEVELS.flatMap((level) =>
    LOCALES.flatMap((locale) =>
      SEEDS.map((seed) => ({
        name: `${level} ${locale} ${seed}`,
        result: refuctorProject(files, { level, locale, seed }),
      })),
    ),
  );
type Outputs = ReturnType<typeof outputs>;

/** The same app with the two options left out. */
const LOOSE = VITE.map((file) => ({
  ...file,
  code: file.code.replace(/\n\s*"noUnused(?:Locals|Parameters)": true,/g, ''),
}));
const checked = outputs(VITE);
const loose = outputs(LOOSE);

/** The transforms that changed anything in any of the outputs. */
const fired = (list: Outputs) =>
  new Set(list.flatMap(({ result }) => result.runs.filter((r) => r.changes > 0).map((r) => r.id)));

/** What became of the input's src/banner.ts, wherever it went, in each output. */
const banners = (list: Outputs) =>
  list.map(
    ({ result }) =>
      kept(result.files).find((f) =>
        f.status === 'moved' ? f.from === 'src/banner.ts' : f.path === 'src/banner.ts',
      )?.code,
  );

const moves = (list: Outputs) =>
  list.flatMap(({ result }) =>
    result.files.filter((f): f is Extract<FileResult, { status: 'moved' }> => f.status === 'moved'),
  );

describe('a Vite app', () => {
  it('reads the options the template sets', () => {
    const configs = VITE.filter((f) => f.path.endsWith('.json')).map((f) => [f.path, f.code]);
    const { typescript, javascript } = unusedChecks(new Map(configs as [string, string][]));
    expect([...typescript].sort()).toEqual(['noUnusedLocals', 'noUnusedParameters']);
    expect([...javascript]).toEqual([]);
    expect(LOOSE.some((file) => file.code.includes('noUnused'))).toBe(false);
  });

  it('moves files within src, and leaves the configs and vite.config.ts in place', () => {
    const moved = moves(checked);
    expect(moved.length).toBeGreaterThan(0);
    for (const { from, path } of moved) {
      expect(from, path).toMatch(/^src\//);
      expect(path, from).toMatch(/^src\//);
    }
    for (const { name, result } of checked)
      for (const path of ['tsconfig.json', ...CONFIGS, 'vite.config.ts', 'index.html'])
        expect(result.files.find((f) => f.path === path)?.status, `${name}: ${path}`).toMatch(
          /^(?:unchanged|modified)$/,
        );
    for (const { name, result } of checked) expect(result.droppedIn, name).toEqual([]);
  });

  it('runs every transform', () => {
    for (const id of fired(loose)) expect(fired(checked), id).toContain(id);
    // Renames run, but leave alone the top level of banner.ts, a script: a renamed function there
    // keeps an alias under its old name for other scripts, which nothing in the app reads.
    expect(fired(checked).has('rename-lying')).toBe(true);
    for (const code of banners(checked)) expect(code).toMatch(/function stamp\(/);
    expect(
      banners(loose).some((code) => code !== undefined && !code.includes('function stamp(')),
    ).toBe(true);
  });

  it('type-checks src under its config as well as the input, every name read', () => {
    expect(typeErrors(VITE, checked, 'tsconfig.app.json')).toBe('');
  }, 120_000);

  it('type-checks vite.config.ts under its own config as well as the input', () => {
    // That config has no DOM types, which src needs.
    const outside = <T extends { path: string }>(files: readonly T[]) =>
      files.filter((f) => !f.path.startsWith('src/'));
    const configs = checked.map(({ name, result }) => ({
      name,
      result: { files: outside(result.files) },
    }));
    expect(typeErrors(outside(VITE), configs, 'tsconfig.node.json')).toBe('');
  }, 120_000);
});
