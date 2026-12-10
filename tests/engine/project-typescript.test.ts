/**
 * TypeScript projects: imports resolve the way tsc resolves them, types stay types through moves
 * and relays, declaration files stay as they are, and new paths keep to where tsc's config finds
 * files. The output type-checks as well as the input.
 */
import * as t from '@babel/types';
import { describe, expect, it } from 'vitest';
import { parse } from '../../src/engine/ast.ts';
import { LEVELS, type ProjectFile, refuctorProject } from '../../src/engine/index.ts';
import { findEntries } from '../../src/engine/project/entries.ts';
import { candidates, isDeclarationFile, syntaxOf } from '../../src/engine/project/paths.ts';
import { moduleRefs, resolveFrom, specifierFor } from '../../src/engine/project/specifiers.ts';
import { configReach, readJsonc } from '../../src/engine/project/tsconfig.ts';
import { LEDGER } from '../helpers/ledger.ts';
import { kept, typeErrors } from '../helpers/tsc.ts';

const SEEDS = [1, 2, 3];
const LOCALES = ['zh', 'en'] as const;

/** The project's files with one changed, added or removed. */
function edited(files: readonly ProjectFile[], changes: Record<string, string | undefined>) {
  const out = files.filter((f) => !(f.path in changes)).map((f) => ({ ...f }));
  for (const [path, code] of Object.entries(changes))
    if (code !== undefined) out.push({ path, code });
  return out;
}

/** Type-only imports and exports, by name, in a file: `import type`, `{ type A }`, `export type`. */
function typeOnly(code: string, path: string): string[] {
  const syntax = syntaxOf(path);
  const parsed = syntax && parse(code, syntax);
  if (!parsed?.ok) return [];
  const names: string[] = [];
  for (const node of parsed.file.program.body) {
    if (t.isImportDeclaration(node))
      for (const s of node.specifiers)
        if (node.importKind === 'type' || (t.isImportSpecifier(s) && s.importKind === 'type'))
          names.push(`import ${s.local.name}`);
    if (t.isExportNamedDeclaration(node))
      for (const s of node.specifiers)
        if (node.exportKind === 'type' || (t.isExportSpecifier(s) && s.exportKind === 'type'))
          names.push(`export ${t.isIdentifier(s.exported) ? s.exported.name : s.exported.value}`);
  }
  return names.sort();
}

describe('module resolution as tsc does it', () => {
  it('reads ./a.js as a.ts, and tries TypeScript first when the extension is left out', () => {
    expect(candidates('src', './util.js', true)).toEqual([
      'src/util.ts',
      'src/util.tsx',
      'src/util.d.ts',
      'src/util.js',
    ]);
    expect(candidates('src', './util.mjs', true)).toEqual([
      'src/util.mts',
      'src/util.d.mts',
      'src/util.mjs',
    ]);
    expect(candidates('src', './util.cts', true)).toEqual(['src/util.cts']);
    expect(candidates('src', './util', true)).toEqual([
      'src/util.ts',
      'src/util.tsx',
      'src/util.d.ts',
      'src/util.js',
      'src/util.jsx',
      'src/util',
      'src/util/index.ts',
      'src/util/index.tsx',
      'src/util/index.d.ts',
      'src/util/index.js',
      'src/util/index.jsx',
    ]);
  });

  it('resolves by the language of the file that imports', () => {
    const paths = new Set(['src/a.ts', 'src/a.js', 'src/b.ts', 'src/types.d.ts']);
    expect(resolveFrom(paths, 'src/main.ts', './a.js')).toBe('src/a.ts');
    expect(resolveFrom(paths, 'src/main.js', './a.js')).toBe('src/a.js');
    // A bundler finds TypeScript for JavaScript that leaves the extension out.
    expect(resolveFrom(paths, 'src/main.js', './b')).toBe('src/b.ts');
    expect(resolveFrom(paths, 'src/main.ts', './types')).toBe('src/types.d.ts');
  });

  it('writes the extension the old specifier wrote, which may not be the target’s', () => {
    expect(specifierFor('src', 'src/lib/a.ts', './a.js')).toBe('./lib/a.js');
    expect(specifierFor('src', 'src/lib/a.mts', './a.mjs')).toBe('./lib/a.mjs');
    expect(specifierFor('src', 'src/lib/a.ts', './a')).toBe('./lib/a');
    expect(specifierFor('src', 'src/lib/a.ts', './a.ts')).toBe('./lib/a.ts');
    expect(specifierFor('src/x', 'src/types.d.ts', '../types')).toBe('../types');
    expect(specifierFor('src/x', 'src/types.d.ts', '../types.js')).toBe('../types.js');
  });

  it('sees the modules TypeScript names in types, require imports and augmentations', () => {
    const parsed = parse(
      `type T = import('./a').A;
import b = require('./b');
declare module './c' { interface C { added: true } }
declare module 'express' {}
export const x: T | typeof b = 1;`,
      'ts',
    );
    if (!parsed.ok) throw new Error(parsed.error.message);
    expect(moduleRefs(parsed.file).refs.map((r) => r.literal.value)).toEqual([
      './a',
      './b',
      './c',
      'express',
    ]);
  });
});

describe('entries of a TypeScript package', () => {
  const files = (manifest: object, extra: Record<string, string> = {}) =>
    new Map(
      Object.entries({
        'package.json': JSON.stringify(manifest),
        'src/index.ts': '',
        'src/cli.ts': '',
        'src/features/a.ts': '',
        'src/features/b.ts': '',
        ...extra,
      }),
    );

  it('finds the sources of the build output a package.json names', () => {
    expect(
      findEntries(files({ main: './dist/index.js', bin: { ledger: 'dist/esm/cli.mjs' } })),
    ).toEqual(['src/cli.ts', 'src/index.ts']);
    expect(
      findEntries(
        files({ main: './dist/index.js', types: 'dist/types/index.d.ts', bin: 'lib/cli.js' }),
      ),
    ).toEqual(['src/cli.ts', 'src/index.ts']);
    expect(findEntries(files({ exports: { './features/*': './dist/features/*.js' } }))).toEqual([
      'src/features/a.ts',
      'src/features/b.ts',
    ]);
  });

  it('takes code a declaration file describes for an entry, and never the declaration file', () => {
    const described = { 'lib/legacy.js': '', 'lib/legacy.d.ts': '', 'src/features/b.d.ts': '' };
    expect(findEntries(files({}, described))).toEqual(['lib/legacy.js', 'src/features/b.ts']);
    expect(findEntries(files({ types: './index.d.ts' }, { 'index.d.ts': '' }))).toEqual([]);
  });
});

describe('what tsc reads of the layout by name', () => {
  it('reads configs with comments and trailing commas', () => {
    expect(
      readJsonc('{\n  // a comment\n  "a": "//not a comment", /* b */\n  "c": [1, 2,],\n}'),
    ).toEqual({
      a: '//not a comment',
      c: [1, 2],
    });
    expect(readJsonc('{ "a": ')).toBeUndefined();
  });

  it('keeps every file in place for paths, baseUrl, rootDirs, references', () => {
    const frozen = (config: object | string, path = 'tsconfig.json') =>
      configReach(new Map([[path, typeof config === 'string' ? config : JSON.stringify(config)]]))
        .frozen;
    expect(frozen({ compilerOptions: { strict: true, outDir: 'dist' } })).toBe(false);
    expect(frozen({ include: ['src'], exclude: ['src/legacy'] })).toBe(false);
    expect(frozen({ compilerOptions: { paths: { '@/*': ['src/*'] } } })).toBe(true);
    expect(frozen({ compilerOptions: { baseUrl: '.' } })).toBe(true);
    expect(frozen({ compilerOptions: { rootDirs: ['src', 'generated'] } })).toBe(true);
    expect(frozen({ references: [{ path: './packages/core' }] })).toBe(true);
    expect(frozen({ files: ['src/index.ts'] })).toBe(false);
    expect(frozen({ include: ['/home/me/src'] })).toBe(true);
    expect(frozen('{ not json')).toBe(true);
    expect(frozen('{ not json', 'tsconfig-base.json')).toBe(true);
    expect(frozen('{ not json', 'node_modules/a/tsconfig.json')).toBe(false);
  });

  it('leaves the layout to the configs a config that only points at them points at', () => {
    const reach = (configs: Record<string, object | undefined>) =>
      configReach(
        new Map(
          Object.entries(configs).flatMap(([path, config]) =>
            config ? [[path, JSON.stringify(config)] as const] : [],
          ),
        ),
      );
    // As Vite's templates lay a project out, with a folder's tsconfig.json pointed at as well.
    const shell = { files: [], references: [{ path: './tsconfig.app.json' }, { path: './tools' }] };
    const layout = {
      'tsconfig.json': shell,
      'tsconfig.app.json': { include: ['src'] },
      'tools/tsconfig.json': { include: ['*.ts'] },
    };
    expect(reach(layout).frozen).toBe(false);
    expect(reach(layout).same('src/old/a.ts', 'src/a.ts')).toBe(true);
    expect(reach(layout).same('a.ts', 'src/a.ts')).toBe(false);
    expect(reach(layout).same('tools/old/a.ts', 'tools/a.ts')).toBe(false);
    // Angular's root config sets options as well, which the configs it points at extend.
    const angular = { ...shell, compilerOptions: { strict: true, outDir: 'dist/out-tsc' } };
    expect(reach({ ...layout, 'tsconfig.json': angular }).frozen).toBe(false);
    expect(reach({ ...layout, 'tsconfig.json': angular }).rootless).toBe(true);
    const mapped = { ...shell, compilerOptions: { paths: { '@/*': ['src/*'] } } };
    expect(reach({ ...layout, 'tsconfig.json': mapped }).frozen).toBe(true);
    // A config it points at is not there, or outside the project.
    expect(reach({ ...layout, 'tools/tsconfig.json': undefined }).frozen).toBe(true);
    const outside = { files: [], references: [{ path: '../shared' }] };
    expect(reach({ 'tsconfig.json': outside }).frozen).toBe(true);
    // It finds files of its own.
    const finding = { ...shell, include: ['scripts'] };
    expect(reach({ ...layout, 'tsconfig.json': finding }).frozen).toBe(true);
    expect(reach({ ...layout, 'tsconfig.json': { ...shell, files: undefined } }).frozen).toBe(true);
    // A config it points at points at others in turn, or another config points at it.
    const deeper = { include: ['src'], references: [{ path: './tools' }] };
    expect(reach({ ...layout, 'tsconfig.app.json': deeper }).frozen).toBe(true);
    const above = { files: [], references: [{ path: './tsconfig.json' }] };
    expect(reach({ ...layout, 'tsconfig.root.json': above }).frozen).toBe(true);
  });

  it('finds a new path through the same include patterns as the file it comes from', () => {
    const same = (config: object, path: string, near: string, at = 'tsconfig.json') =>
      configReach(new Map([[at, JSON.stringify(config)]])).same(path, near);
    // Everything in the config's folder, but what it builds into.
    const plain = { compilerOptions: { outDir: 'lib' } };
    expect(same(plain, 'a/b/c.ts', 'c.ts')).toBe(true);
    expect(same(plain, 'lib/c.ts', 'c.ts')).toBe(false);
    expect(same(plain, 'node_modules/c.ts', 'c.ts')).toBe(false);
    // A folder named in include finds what is in it, at any depth.
    expect(same({ include: ['src'] }, 'src/old/a.ts', 'src/a.ts')).toBe(true);
    expect(same({ include: ['src'] }, 'a.ts', 'src/a.ts')).toBe(false);
    expect(same({ include: ['src'] }, 'scripts/old/a.ts', 'scripts/a.ts')).toBe(true);
    // Each file keeps to the folder it is included from.
    const two = { include: ['src', 'src/gen/**/*.ts'] };
    expect(same(two, 'src/gen/a.ts', 'src/a.ts')).toBe(false);
    expect(same(two, 'src/gen/old/a.ts', 'src/gen/a.ts')).toBe(true);
    expect(same({ include: ['src/*.ts'] }, 'src/old/a.ts', 'src/a.ts')).toBe(false);
    expect(same({ include: ['src/**/*.ts'] }, 'src/old/a.ts', 'src/a.ts')).toBe(true);
    // Nothing goes where exclude leaves it out, however deep.
    const excluding = { include: ['src'], exclude: ['src/**/old', '**/*.spec.ts'] };
    expect(same(excluding, 'src/old/a.ts', 'src/a.ts')).toBe(false);
    expect(same(excluding, 'src/x/old/y/a.ts', 'src/a.ts')).toBe(false);
    expect(same(excluding, 'src/older/a.ts', 'src/a.ts')).toBe(true);
    expect(same(excluding, 'src/a_old.spec.ts', 'src/a.ts')).toBe(false);
    // Patterns are relative to the config, and wildcards skip hidden names.
    expect(same({ include: ['src'] }, 'web/src/x/a.ts', 'web/src/a.ts', 'web/tsconfig.json')).toBe(
      true,
    );
    expect(same({ include: ['src'] }, 'web/a.ts', 'web/src/a.ts', 'web/tsconfig.json')).toBe(false);
    expect(same({ include: ['src/*'] }, 'src/.a.ts', 'src/a.ts')).toBe(false);
  });

  it('moves and adds files only where include and exclude find them as before', () => {
    const config = {
      compilerOptions: { strict: true, outDir: 'dist' },
      include: ['src', 'src/utils', 'src/common'],
      exclude: ['src/**/old', 'src/**/legacy', 'src/**/jiu'],
    };
    const project = edited(LEDGER, { 'tsconfig.json': JSON.stringify(config) });
    const zone = (path: string) =>
      ['src/', 'src/utils/', 'src/common/'].filter((dir) => path.startsWith(dir)).join();
    const excluded = /^src\/(?:.+\/)?(?:old|legacy|jiu)\//;
    let moved = 0;
    for (const level of LEVELS)
      for (const locale of LOCALES)
        for (const seed of SEEDS) {
          const { files } = refuctorProject(project, { level, locale, seed });
          for (const file of files) {
            if (file.status !== 'moved' && file.status !== 'added') continue;
            const name = `${level} ${locale} ${seed}: ${file.from} -> ${file.path}`;
            expect(excluded.test(file.path), name).toBe(false);
            if (file.status === 'moved' || file.by === 'dead-files')
              expect(zone(file.path), name).toBe(zone(file.from));
            if (file.status === 'moved') moved++;
          }
        }
    expect(moved).toBeGreaterThan(0);
  });

  it('keeps the folder tsc lays its output out from, when no rootDir says it', () => {
    const project = (compilerOptions: object): ProjectFile[] => [
      { path: 'package.json', code: '{ "type": "module", "main": "dist/core/index.js" }\n' },
      { path: 'tsconfig.json', code: JSON.stringify({ compilerOptions }) },
      {
        path: 'src/core/index.ts',
        code: "import { pad } from '../util.js';\nimport { twice } from './math.js';\nexport function label(n: number): string {\n  return pad(String(twice(n)));\n}\n",
      },
      {
        path: 'src/core/math.ts',
        code: 'export function twice(n: number): number {\n  return n * 2;\n}\n',
      },
      {
        path: 'src/util.ts',
        code: "export function pad(s: string): string {\n  return s.padStart(4, '0');\n}\n",
      },
    ];
    // Moved deeper, util.ts would leave every source in src/core, and the build in dist/.
    const moves = (compilerOptions: object) =>
      LOCALES.flatMap((locale) =>
        (['legacy', 'summit'] as const).flatMap((level) =>
          Array.from(
            { length: 12 },
            (_, i) =>
              refuctorProject(project(compilerOptions), { level, locale, seed: i + 1 }).files,
          ),
        ),
      )
        .flat()
        .filter((f) => f.status === 'moved')
        .map((f) => f.from);
    const rootless = moves({ outDir: 'dist', strict: true });
    expect(rootless).toContain('src/core/math.ts');
    expect(rootless).not.toContain('src/util.ts');
    expect(moves({ outDir: 'dist', rootDir: 'src', strict: true })).toContain('src/util.ts');
  });

  it('keeps the files a config lists in place, and moves the rest', () => {
    // Angular's tsconfig.app.json lists main.ts the same way: tsc finds the rest by its imports.
    const config = {
      compilerOptions: { strict: true, outDir: 'dist' },
      files: ['src/index.ts', 'src/math/stats.ts'],
      include: ['src/**/*.d.ts'],
    };
    const project = edited(LEDGER, { 'tsconfig.json': JSON.stringify(config) });
    let moved = 0;
    for (const level of LEVELS)
      for (const locale of LOCALES)
        for (const seed of SEEDS) {
          const { files } = refuctorProject(project, { level, locale, seed });
          for (const listed of config.files) {
            const status = files.find((f) => f.path === listed)?.status;
            expect(status, `${level} ${locale} ${seed}: ${listed}`).toMatch(
              /^(?:unchanged|modified)$/,
            );
          }
          moved += files.filter((f) => f.status === 'moved').length;
        }
    expect(moved).toBeGreaterThan(0);
  });
});

describe('a TypeScript project', () => {
  const outputs = LEVELS.flatMap((level) =>
    LOCALES.flatMap((locale) =>
      SEEDS.map((seed) => ({
        name: `${level} ${locale} ${seed}`,
        result: refuctorProject(LEDGER, { level, locale, seed }),
      })),
    ),
  );

  it('gets messed up at every level', () => {
    for (const { name, result } of outputs) {
      expect(result.droppedIn, name).toEqual([]);
      expect(result.skipped, name).toEqual([]);
      expect(result.files.filter((f) => f.status !== 'unchanged').length, name).toBeGreaterThan(0);
    }
    const moved = outputs.flatMap(({ result }) => result.files.filter((f) => f.status === 'moved'));
    expect(moved.length).toBeGreaterThan(0);
  });

  it('leaves declaration files as they are, and them and the code they describe in place', () => {
    for (const { name, result } of outputs) {
      for (const file of LEDGER.filter((f) => isDeclarationFile(f.path))) {
        const out = result.files.find((f) => f.path === file.path);
        expect(out?.status === 'unchanged' && out.code, `${name}: ${file.path}`).toBe(file.code);
      }
      const legacy = result.files.find((f) => f.path === 'src/legacy.js');
      expect(legacy?.status, name).toMatch(/^(?:unchanged|modified)$/);
    }
  });

  it('keeps every type-only import and export type-only, through moves and relays', () => {
    for (const { name, result } of outputs)
      for (const file of kept(result.files)) {
        const input = 'from' in file && file.status === 'moved' ? file.from : file.path;
        const original = LEDGER.find((f) => f.path === input);
        if (!original || file.status === 'added') continue;
        expect(typeOnly(file.code, file.path), `${name}: ${file.path}`).toEqual(
          typeOnly(original.code, original.path),
        );
      }
  });

  it('points every import at a file that is there', () => {
    for (const { name, result } of outputs) {
      const files = kept(result.files);
      const paths = new Set(files.map((f) => f.path));
      for (const file of files) {
        const syntax = syntaxOf(file.path);
        const parsed =
          syntax && !isDeclarationFile(file.path) ? parse(file.code, syntax) : undefined;
        if (!parsed?.ok) continue;
        for (const { literal } of moduleRefs(parsed.file).refs)
          expect(
            resolveFrom(paths, file.path, literal.value),
            `${name}: ${file.path} ${literal.value}`,
          ).toBeDefined();
      }
    }
  });

  it('type-checks with tsc as well as the input, isolatedModules and all', () => {
    expect(typeErrors(LEDGER, outputs)).toBe('');
  }, 120_000);
});

describe('copies of TypeScript', () => {
  /** Modules whose types tsc tells from a copy's, and types elsewhere that name them. */
  const NOMINAL: ProjectFile[] = [
    { path: 'package.json', code: '{ "type": "module", "main": "dist/index.js" }\n' },
    { path: 'tsconfig.json', code: LEDGER.find((f) => f.path === 'tsconfig.json')?.code ?? '' },
    {
      path: 'src/index.ts',
      code: `import { Box } from './box.js';
import { Color, paint } from './color.js';
import { mark, MARK } from './mark.js';
import { Secret } from './secret.js';
import { twice } from './plain.js';

export function run(): string {
  const [first] = new Secret(twice(2)).pair();
  return [new Box(first.show()).widen().read(), paint({ color: Color.Red }), String(mark()[MARK])].join(' ');
}
`,
    },
    {
      path: 'src/kinds.ts',
      code: `import type { Box } from './box.js';
import type { Color } from './color.js';
import type { MARK } from './mark.js';
import type { Secret } from './secret.js';

export type Wide<T> = Box<T & { wide: true }>;
export interface Options { color: Color }
export type Marked = { readonly [K in typeof MARK]: true };
export type Pair = [Secret, Secret];
`,
    },
    {
      path: 'src/box.ts',
      code: `import type { Wide } from './kinds.js';

export class Box<T> {
  readonly #value: unknown;
  constructor(value: unknown) {
    this.#value = value;
  }
  widen(): Wide<T> {
    return new Box(this.#value);
  }
  read(): string {
    return String(this.#value);
  }
}
`,
    },
    {
      path: 'src/secret.ts',
      code: `import type { Pair } from './kinds.js';

export class Secret {
  private readonly code: number;
  constructor(code: number) {
    this.code = code;
  }
  pair(): Pair {
    return [this, new Secret(this.code + 1)];
  }
  show(): string {
    return String(this.code);
  }
}
`,
    },
    {
      path: 'src/mark.ts',
      code: `import type { Marked } from './kinds.js';

export const MARK: unique symbol = Symbol('mark');
export function mark(): Marked {
  return { [MARK]: true };
}
`,
    },
    {
      path: 'src/color.ts',
      code: `import type { Options } from './kinds.js';

export enum Color {
  Red = 'red',
  Blue = 'blue',
}
export function paint(options: Options): string {
  return options.color;
}
export const RED: Options = { color: Color.Red };
`,
    },
    {
      path: 'src/plain.ts',
      code: `export function twice(value: number): number {
  const doubled = value * 2;
  return doubled;
}
`,
    },
  ];
  const outputs = LEVELS.flatMap((level) =>
    LOCALES.flatMap((locale) =>
      SEEDS.map((seed) => ({
        name: `${level} ${locale} ${seed}`,
        result: refuctorProject(NOMINAL, { level, locale, seed }),
      })),
    ),
  );

  it('copies no module with an enum, a private member or a unique symbol', () => {
    const copied = outputs.flatMap(({ result }) =>
      result.files.flatMap((f) => (f.status === 'added' && f.by === 'dead-files' ? [f.from] : [])),
    );
    expect(copied.length).toBeGreaterThan(0);
    expect(new Set(copied)).toEqual(
      new Set(copied.filter((path) => !/\/(?:box|secret|mark|color)\.ts$/.test(path))),
    );
  });

  it('type-checks with tsc as well as the input', () => {
    expect(typeErrors(NOMINAL, outputs)).toBe('');
  }, 120_000);
});

describe('a project of TypeScript and JavaScript', () => {
  const MIXED: ProjectFile[] = [
    { path: 'index.html', code: '<script type="module" src="/src/main.js"></script>\n' },
    {
      path: 'src/main.js',
      code: `import { greet } from './greet';
import { shout } from './util.js';
document.body.textContent = shout(greet('you'));
`,
    },
    {
      path: 'src/greet.ts',
      code: `import { shout } from './util.js';
export function greet(name: string): string {
  const words = ['hello', name];
  return words.join(' ');
}
export const loud = (name: string): string => shout(greet(name));
`,
    },
    {
      path: 'src/util.js',
      code: 'export function shout(text) {\n  return text.toUpperCase() + "!";\n}\n',
    },
  ];

  it('resolves imports either way, before and after', () => {
    expect(findEntries(new Map(MIXED.map((f) => [f.path, f.code])))).toEqual(['src/main.js']);
    for (const level of LEVELS)
      for (const seed of SEEDS) {
        const result = refuctorProject(MIXED, { level, locale: 'en', seed });
        expect(result.droppedIn).toEqual([]);
        const files = kept(result.files);
        const paths = new Set(files.map((f) => f.path));
        for (const file of files) {
          const syntax = syntaxOf(file.path);
          const parsed = syntax ? parse(file.code, syntax) : undefined;
          if (!parsed?.ok) continue;
          for (const { literal } of moduleRefs(parsed.file).refs)
            expect(
              resolveFrom(paths, file.path, literal.value),
              `${level} ${seed} ${file.path}`,
            ).toBeDefined();
        }
      }
  });
});
