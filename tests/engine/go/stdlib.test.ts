import { mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join, relative } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { refuctorGoFile } from '../../../src/engine/go/index.ts';
import { parseGo } from '../../../src/engine/go/parse.ts';
import { GoPackages } from '../../../src/engine/go/project.ts';
import type { Level, ProjectFile, TransformId } from '../../../src/engine/types.ts';
import {
  go,
  type JudgedFile,
  judgePackages,
  loadGoGrammar,
  packageFiles,
  runGo,
} from '../../helpers/go.ts';
import { removeFolder } from '../../helpers/temp.ts';
import { compareWithJudge, meanings } from './judge.ts';

beforeAll(loadGoGrammar);

/**
 * Packages that between them hold most of what Go code does, checked at every level but the
 * summit's: generics and iterators, reflection, closures by the dozen, goto and labels, build
 * constraints, line numbers read at run time, internal and external tests, and generated files.
 */
const SAMPLE = [
  'bufio',
  'cmp',
  'container/heap',
  'encoding/csv',
  'encoding/json',
  'errors',
  'flag',
  'go/scanner',
  'iter',
  'log',
  'maps',
  'net/url',
  'path/filepath',
  'regexp/syntax',
  'slices',
  'strconv',
  'strings',
  'text/template/parse',
  'time',
  'unicode/utf8',
];

/** With REFUCTOR_GO_FULL=1, the whole standard library, which takes a few minutes. */
const FULL = process.env.REFUCTOR_GO_FULL === '1';

/** How many pieces the whole standard library is checked in, each one package in so many. */
const PIECES = 8;

/**
 * The level each piece is messed up at besides the intern's, in turn. Its transforms move code
 * around, so names keep their meanings but not their places: go/types only checks that what it
 * read without errors it still does.
 */
const ABOVE: Level[] = ['contractor', 'legacy'];

const exe = process.platform === 'win32' ? '.exe' : '';

/** The transforms that change a package's top level, which go/types checks across its files. */
const TOP_LEVEL: TransformId[] = ['god-function', 'lasagna', 'global-bag', 'write-only'];

describe.runIf(go)('Go of the standard library', () => {
  let folder: string;
  let goroot: string;
  beforeAll(() => {
    folder = mkdtempSync(join(tmpdir(), 'refuctor-go-std-'));
    goroot = runGo(['env', 'GOROOT']).stdout.trim();
  });
  // The messes of all of it are many thousands of files.
  afterAll(() => {
    if (folder) removeFolder(folder);
  }, 120_000);

  /** The folders of packages, by their import paths or a pattern such as `std`. */
  const foldersOf = (patterns: readonly string[]): string[] =>
    runGo(['list', '-e', '-f', '{{.Dir}}', ...patterns])
      .stdout.split('\n')
      .map((line) => line.trim())
      .filter(Boolean);

  /** The files gofmt would change, of a file or the files of a folder. */
  const unformatted = (path: string): string[] => {
    const gofmt = join(dirname(go as string), `gofmt${exe}`);
    return runGo(['-l', path], { command: gofmt })
      .stdout.split('\n')
      .map((line) => line.trim())
      .filter(Boolean);
  };

  /** A path as the project of Go's own source has it: under GOROOT, with forward slashes. */
  const inGoroot = (path: string) => relative(goroot, path).replaceAll('\\', '/');

  /**
   * What the files of the package in a folder see of each other, as in a project of Go's own
   * source with that package alone: every Go file of the folder, whatever system it is for, the
   * assembly beside them, and the go.mod that says they are the standard library. Alone, as the
   * packages that read line numbers (log, testing) keep every line of a project where it is.
   */
  const packageOf = (dir: string) => {
    const files: ProjectFile[] = [
      { path: 'src/go.mod', code: readFileSync(join(goroot, 'src', 'go.mod'), 'utf8') },
    ];
    const others: string[] = [];
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (!entry.isFile()) continue;
      if (entry.name.endsWith('.go'))
        files.push({ path: inGoroot(path), code: readFileSync(path, 'utf8') });
      else others.push(inGoroot(path));
    }
    return () => new GoPackages(files, others);
  };

  /**
   * Messes up every file at a level, in order, each seeing its package's other files as the
   * project engine has them, and writes the messes out to a folder of their own for gofmt.
   * Returns the messes by the paths of their originals, the transforms that failed, the messes
   * gofmt would change whose originals it would not, and how many changes each transform made.
   */
  const messUp = (
    sources: Map<string, string>,
    packages: ReadonlyMap<string, () => GoPackages>,
    level: Level,
    seed: number,
  ) => {
    const overlay: Record<string, string> = {};
    const failed: string[] = [];
    const changes = new Map<TransformId, number>();
    const copies = join(folder, `${seed}-${level}`);
    mkdirSync(copies);
    const originalOf = new Map<string, string>();
    const options = { level, seed, locale: seed % 2 ? 'en' : 'zh' } as const;
    // Each package as it stands so far: its files that changed, as they changed.
    const seen = new Map([...packages].map(([dir, start]) => [dir, start()]));
    const packageAt = (path: string) => seen.get(inGoroot(dirname(path))) as GoPackages;
    const paths = [...sources.keys()].sort((a, b) => (inGoroot(a) < inGoroot(b) ? -1 : 1));
    for (const path of paths) {
      const source = sources.get(path) as string;
      // go/types reads no line numbers: lines move but in a file that reads its own, as they did
      // before the package's other files were seen.
      const context = packageAt(path).contextOf(inGoroot(path));
      const alone = context && { ...context, readsLines: false };
      const result = refuctorGoFile(source, options, path, alone);
      if (!result.ok) throw new Error(`${path}: ${result.error.message}`);
      failed.push(...result.failed.map(({ id, reason }) => `${path}: ${id} ${reason}`));
      for (const { id, changes: made } of result.runs)
        changes.set(id, (changes.get(id) ?? 0) + made);
      if (result.code === source) continue;
      packageAt(path).changed(inGoroot(path), result.code);
      overlay[path] = result.code;
      const copy = `${originalOf.size}.go`;
      writeFileSync(join(copies, copy), result.code);
      originalOf.set(copy, path);
    }
    const messy = unformatted(copies).map((copy) => originalOf.get(basename(copy)) as string);
    return {
      overlay,
      failed,
      messy: messy.filter((path) => unformatted(path).length === 0),
      changes,
    };
  };

  /**
   * Messes up every file of the packages in these folders, at the intern's level and the levels
   * above, and has go/types read the originals and each level's messes in their place: the
   * engine's scopes must agree with what it makes of the originals, the intern's messes must
   * mean what their originals did, and those of a level above must type-check as they do.
   * Returns how many changes each transform made at each level.
   */
  const check = (dirs: readonly string[], seed: number, above: readonly Level[]) => {
    const paths = packageFiles(dirs);
    const rejected: string[] = [];
    const sources = new Map<string, string>();
    for (const path of paths) {
      const source = readFileSync(path, 'utf8');
      const parsed = parseGo(source);
      if (parsed.ok) sources.set(path, source);
      else rejected.push(`${path}: ${parsed.error.message}`);
    }
    expect(paths.length).toBeGreaterThan(100);
    // Syntax newer than the grammar, and the odd spot tree-sitter-go misreads.
    for (const problem of rejected) expect(problem).toMatch(/not supported yet|syntax error/);
    expect(rejected.length).toBeLessThan(paths.length / 100);

    const levels: Level[] = ['intern', ...above];
    const packages = new Map(dirs.map((dir) => [inGoroot(dir), packageOf(dir)]));
    const messes = levels.map((level) => messUp(sources, packages, level, seed));
    for (const [i, mess] of messes.entries()) {
      expect(mess.failed, levels[i]).toEqual([]);
      expect(mess.messy, levels[i]).toEqual([]);
    }
    const [originals = [], ...views] = judgePackages(
      dirs,
      messes.map((mess) => mess.overlay),
    );
    const disagreements = originals.flatMap((judged) => {
      const source = sources.get(judged.path);
      return source === undefined ? [] : compareWithJudge(source, judged).disagreements;
    });
    expect(disagreements).toEqual([]);

    for (const [i, view] of views.entries()) {
      const level = levels[i] as Level;
      const read = new Map(view.map((file) => [file.path, file]));
      const changed = originals.filter((original) => original.path in (messes[i]?.overlay ?? {}));
      for (const original of changed) {
        const mess = read.get(original.path) as JudgedFile;
        if (level === 'intern') {
          expect(mess.errors, original.path).toBe(original.errors);
          expect(meanings(mess), original.path).toEqual(meanings(original));
          continue;
        }
        // A copy of code go/types cannot read here (a package its tests need, say) repeats
        // its errors: only a package it reads all of must stay so.
        if (original.errors > 0) continue;
        expect(mess.errors, `${level}: ${original.path}`).toBe(0);
      }
    }
    return new Map(levels.map((level, i) => [level, messes[i]?.changes ?? new Map()]));
  };

  it.skipIf(FULL)(
    'a sample of packages: the scopes agree with go/types, and every mess means what its original did',
    () => {
      const dirs = foldersOf(SAMPLE);
      expect(dirs).toHaveLength(SAMPLE.length);
      const changes = check(dirs, 1, ABOVE).get('legacy');
      // The legacy level changes the top level of some of them, which go/types checked.
      for (const id of TOP_LEVEL) expect(changes?.get(id), id).toBeGreaterThan(0);
    },
    240_000,
  );

  describe.runIf(FULL)('all of it', () => {
    let packages: string[] = [];
    beforeAll(() => {
      packages = foldersOf(['std']);
    });

    it.each(Array.from({ length: PIECES }, (_, piece) => piece))(
      'piece %i: the scopes agree with go/types, and every mess means what its original did',
      (piece) => {
        const dirs = packages.filter((_, i) => i % PIECES === piece);
        check(dirs, piece, [ABOVE[piece % ABOVE.length] as Level]);
      },
      // A piece takes about a minute and a half alone, and a few times that on a busy machine.
      480_000,
    );
  });
});
