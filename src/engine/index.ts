/**
 * The engine: parses JavaScript and TypeScript with Babel, runs a level's transforms over every
 * file and prints the result. Pure and synchronous, with no DOM, so it runs the same in a worker,
 * in Node and in tests, and the same input, options and seed always give the same output.
 *
 * refuctor() takes one snippet; refuctorProject() takes a project's files and treats them as one
 * program, so new global names stay unique across files and every file shares one global bag.
 */
import type { NodePath } from '@babel/traverse';
import type * as t from '@babel/types';
import { languageOf } from '../languages.ts';
import {
  hasDynamicScope,
  liftExportComments,
  modeOf,
  parse,
  parseSnippet,
  print,
  programPath,
} from './ast.ts';
import {
  markDirectives,
  mayHaveDirectives,
  placeDirectives,
  printWithDirectives,
} from './directives.ts';
import { isGenerated } from './generated.ts';
import { byPath } from './ledger.ts';
import { isAvoided, sharedPlaces } from './places.ts';
import { POOLS } from './pools/index.ts';
import { editsOf } from './print-edits.ts';
import { findEntries, roleOf } from './project/entries.ts';
import { cyclicFiles } from './project/graph.ts';
import { mayLoadModules } from './project/layout.ts';
import { isDeclarationFile, syntaxOf } from './project/paths.ts';
import { moduleRefs } from './project/specifiers.ts';
import { type UnusedChecks, unusedChecks } from './project/unused-checks.ts';
import { Rng } from './random.ts';
import { thrown } from './thrown.ts';
import { TRANSFORMS } from './transforms/index.ts';
import { addPageNames, capturesStack, readPage } from './transforms/shared/scope-rules.ts';
import {
  isProjectTransform,
  isTextual,
  type ProjectContext,
  type ProjectState,
  type ProjectTransform,
  type ProjectUnit,
  type Transform,
  type TransformContext,
} from './transforms/types.ts';
import { TUNING } from './tuning.ts';
import type {
  DropReason,
  FileResult,
  FileRole,
  LanguageEngines,
  Level,
  OwnLanguage,
  ProjectFile,
  ProjectOptions,
  ProjectResult,
  RefuctorOptions,
  RefuctorResult,
  ScriptLanguage,
  ScriptTransformId,
  SharedPlaces,
  SourceMode,
  Syntax,
  SyntaxProblem,
  TransformId,
  TransformRun,
} from './types.ts';
import { TYPESCRIPT_TRANSFORM_IDS } from './types.ts';
import { hasInstantiatedNamespace } from './typescript.ts';

export * from './types.ts';

const CONTRACTOR: readonly ScriptTransformId[] = [
  'arrow-code',
  'boolean-detour',
  'useless-ops',
  'rename-lying',
  'rename-meaningless',
  'clone-functions',
  'rename-style',
  'lying-types',
  'comments',
];

const LEGACY: readonly ScriptTransformId[] = [
  'god-function',
  'lasagna',
  'arrow-code',
  'boolean-detour',
  'useless-ops',
  'reuse-variables',
  'rename-lying',
  'rename-meaningless',
  'clone-functions',
  'rename-style',
  'global-bag',
  'write-only',
  'discarded-calls',
  'any-types',
  'lying-types',
  'type-dolls',
  'comments',
];

/**
 * The order transforms run in at each level. Functions merge and get layers first, so later
 * transforms work on the result. Renames follow the structure changes, so clones can borrow their
 * original's new name, and the global bag comes after them, so its fields carry the mangled names.
 * TypeScript's own transforms come after them, so the ones before see types as they were written:
 * `any` first, so no alias that lies is left with nothing using it. Comments come last, except
 * at summit, where dead code copies the finished functions, comments and all, so its estimate of
 * how much the file grows holds. In a project, files move and relays appear before anything
 * else, so every file is messed up where it ends; forgotten copies are made last, of the
 * finished files.
 */
const PIPELINE: Record<Level, readonly ScriptTransformId[]> = {
  intern: ['rename-lying', 'rename-meaningless', 'rename-style', 'comments'],
  contractor: [...CONTRACTOR, 'dead-files'],
  legacy: ['move-files', 'relay-files', ...LEGACY, 'dead-files'],
  summit: ['move-files', 'relay-files', ...LEGACY, 'dead-code', 'dead-files'],
};

const TYPESCRIPT_ONLY: ReadonlySet<ScriptTransformId> = new Set(TYPESCRIPT_TRANSFORM_IDS);

/** The transforms of the level, for TypeScript (`typed`) or for JavaScript, which has no types. */
export function pipelineFor(level: Level, typed = false): readonly ScriptTransformId[] {
  return typed ? PIPELINE[level] : PIPELINE[level].filter((id) => !TYPESCRIPT_ONLY.has(id));
}

/** What refuctor() runs on a snippet: one file has no layout to change. */
export function snippetPipelineFor(level: Level, typed = false): readonly ScriptTransformId[] {
  return pipelineFor(level, typed).filter((id) => !isProjectTransform(TRANSFORMS[id]));
}

/** A file of the run the engine parsed, and what the run has done to it so far. */
interface Unit extends ProjectUnit {
  path: string;
  /** How it was parsed, and how it must parse again after every change. */
  syntax: Syntax;
  /** The input file a drop or a blame is recorded under: its own input path, or the one it was added for. */
  anchor: string;
  /** Tells units apart across the replays findBreaking makes: the input path, or for an added file its anchor, transform and number. */
  key: string;
  /** The transform that added the file, for an added one. */
  by?: ScriptTransformId;
  /** Length of the source as it came in, or as it was first printed for an added file. */
  size: number;
  changes: number;
  renamed: WeakSet<t.Identifier>;
  fixed: WeakSet<t.Identifier>;
  aliased: WeakMap<t.Identifier, t.Identifier>;
}

/** What every attempt at a run starts from. */
interface Input {
  sources: ReadonlyMap<string, string>;
  /** What tsc refuses of names nobody reads, by the project's configs. */
  checks: UnusedChecks;
  /** How a file is parsed; undefined for one the run only reads as text. */
  readAs: (path: string) => Syntax | undefined;
  entries: ReadonlySet<string>;
  /** Paths of files the engine was not given the text of. */
  others: readonly string[];
  avoid: ReadonlySet<string>;
  embedded: ReadonlySet<string>;
}

/** Everything a run works on: the parsed files, and what the project transforms need besides. */
interface Run {
  units: Unit[];
  /** Every path in use, given or not, kept up to date as files move and appear. */
  paths: Set<string>;
  entries: ReadonlySet<string>;
  texts: ReadonlyMap<string, string>;
  unseenLoads: boolean;
  avoid: ReadonlySet<string>;
  embedded: ReadonlySet<string>;
  checks: UnusedChecks;
  skipped: { path: string; error: SyntaxProblem }[];
  /** Whether a file has a `@ts-expect-error` or `@ts-ignore` to keep above its line. */
  directives: boolean;
}

/** Why a transform was left out of a file, and for one that threw, what it threw. */
interface Dropped {
  reason: DropReason;
  detail?: string;
}

/** What a run leaves out: whole transforms, or a transform in one file and why. */
interface Drops {
  all: Set<TransformId>;
  byFile: Map<string, Map<TransformId, Dropped>>;
}

/**
 * A transform and the file it threw in or broke, which the next run leaves it out of; `detail`:
 * for one that threw, what it threw.
 */
interface Culprit {
  id: ScriptTransformId;
  path: string;
  detail?: string;
}

function isDropped(drops: Drops, id: ScriptTransformId, path: string): boolean {
  return drops.all.has(id) || Boolean(drops.byFile.get(path)?.has(id));
}

function drop(drops: Drops, { id, path, detail }: Culprit, reason: DropReason): void {
  const list = drops.byFile.get(path) ?? new Map<TransformId, Dropped>();
  list.set(id, detail === undefined ? { reason } : { reason, detail });
  drops.byFile.set(path, list);
}

function newUnit(
  path: string,
  syntax: Syntax,
  file: t.File,
  role: FileRole,
  size: number,
  origin: { input: string } | { anchor: string; key: string; by: ScriptTransformId },
): Unit {
  const input = 'input' in origin ? origin.input : undefined;
  return {
    path,
    syntax,
    input,
    anchor: 'input' in origin ? origin.input : origin.anchor,
    key: 'input' in origin ? origin.input : origin.key,
    ...('by' in origin ? { by: origin.by } : {}),
    file,
    mode: modeOf(file),
    role,
    size,
    dynamic: hasDynamicScope(file) || hasInstantiatedNamespace(file),
    changes: 0,
    renamed: new WeakSet(),
    fixed: new WeakSet(),
    aliased: new WeakMap(),
  };
}

/**
 * Parses the files it can, in path order so the order files come in never matters. `trees` holds
 * files the caller has just parsed the same way, which this run may take over.
 */
function startRun(
  { sources, readAs, entries, others, avoid, embedded, checks }: Input,
  trees?: ReadonlyMap<string, t.File>,
): Run {
  const units: Unit[] = [];
  const skipped: Run['skipped'] = [];
  const texts = new Map<string, string>();
  let directives = false;
  for (const path of [...sources.keys()].sort()) {
    const code = sources.get(path) as string;
    const syntax = readAs(path);
    const tree = trees?.get(path);
    const parsed = tree
      ? { ok: true as const, file: tree }
      : syntax
        ? parse(code, syntax)
        : undefined;
    if (syntax && parsed?.ok) {
      if (mayHaveDirectives(code)) {
        markDirectives(parsed.file);
        directives = true;
      }
      const role = roleOf(path, entries);
      units.push(newUnit(path, syntax, parsed.file, role, code.length, { input: path }));
      continue;
    }
    if (parsed && !parsed.ok) skipped.push({ path, error: parsed.error });
    texts.set(path, code);
  }
  return {
    units,
    paths: new Set([...sources.keys(), ...others]),
    entries,
    texts,
    unseenLoads: others.some(mayLoadModules),
    avoid,
    embedded,
    checks,
    skipped,
    directives,
  };
}

function cyclicOf(run: Run): Set<string> {
  return cyclicFiles(new Map(run.units.map((u) => [u.path, moduleRefs(u.file)])), run.paths);
}

/** What the files of a run share, read from the files before any transform runs. */
function projectState(run: Run): ProjectState {
  const globals = new Set<string>();
  const reach = readPage(
    globals,
    run.units.map((u) => u.file),
    run.texts,
  );
  const stackCaptured = run.units.some((u) => capturesStack(u.file.program));
  return { globals, reach, cyclic: cyclicOf(run), stackCaptured };
}

/** The view a project transform gets: the run's files, and ways to change them. */
function projectContext(run: Run, id: ScriptTransformId, options: RefuctorOptions): ProjectContext {
  const added = new Map<string, number>();
  return {
    tuning: TUNING[options.level],
    pools: POOLS[options.locale],
    units: run.units,
    paths: run.paths,
    entries: run.entries,
    texts: run.texts,
    unseenLoads: run.unseenLoads,
    avoid: run.avoid,
    embedded: run.embedded,
    changed(unit) {
      (unit as Unit).changes++;
    },
    move(unit, to) {
      run.paths.delete(unit.path);
      run.paths.add(to);
      (unit as Unit).path = to;
      (unit as Unit).changes++;
    },
    add(path, file, anchor) {
      const n = (added.get(anchor) ?? 0) + 1;
      added.set(anchor, n);
      // A copy named math.js.orig is still read the way the file it copies is.
      const syntax = syntaxOf(path) ?? run.units.find((u) => u.input === anchor)?.syntax;
      if (!syntax) throw new Error(`${path} was added for ${anchor}, which is no parsed file`);
      const unit = newUnit(path, syntax, file, 'internal', print(file).length, {
        anchor,
        key: `${anchor}>${id}#${n}`,
        by: id,
      });
      unit.changes = 1;
      run.units.push(unit);
      run.paths.add(path);
    },
  };
}

/** One pass of the transforms over a run, and what every transform in it shares. */
interface Pass {
  run: Run;
  options: ProjectOptions;
  drops: Drops;
  root: Rng;
  project: ProjectState;
  /**
   * Where a transform threw: the pass ends after that transform, and its files are no use. A
   * transform goes on to its other files and anchors, so a run finds every one it throws in.
   */
  threw: Culprit[];
}

/**
 * Runs a project transform on the files it picks; returns how many changes it made. Its plan
 * only looks the project over, so a plan that throws has changed nothing: the transform is left
 * out everywhere, and the pass goes on as a pass without it would. An anchor that throws ends the
 * pass after the transform, as what it moved and added so far may span files; the other anchors
 * still run, to find every one that throws in the same run.
 */
function runOnProject(pass: Pass, id: ScriptTransformId, transform: ProjectTransform): number {
  const { run, options, drops, root, project, threw } = pass;
  if (drops.all.has(id)) return 0;
  let plan: ReturnType<ProjectTransform['plan']>;
  try {
    plan = transform.plan(projectContext(run, id, options));
  } catch {
    drops.all.add(id);
    options.progress?.({ kind: 'left-out', id });
    return 0;
  }
  let changes = 0;
  const earlier = threw.length;
  for (const anchor of plan.anchors) {
    if (isDropped(drops, id, anchor)) continue;
    try {
      changes += plan.apply(anchor, root.fork(anchor).fork(id));
    } catch (error) {
      threw.push({ id, path: anchor, detail: thrown(error) });
    }
  }
  if (threw.length > earlier) return changes;
  // New and moved files change the import graph, and bring names of their own.
  addPageNames(
    project.globals,
    run.units.map((u) => u.file),
  );
  project.cyclic = cyclicOf(run);
  return changes;
}

/**
 * Runs a file transform on every file it may change; returns how many changes it made. One that
 * throws in a file goes on with the others, so a run finds every file it throws in at once.
 */
function runOnFiles(pass: Pass, id: ScriptTransformId, transform: Transform): number {
  const { run, options, drops, root, project, threw } = pass;
  let changes = 0;
  for (const unit of run.units) {
    if (isDropped(drops, id, unit.anchor) || (unit.dynamic && !transform.blindToScope)) continue;
    let program: NodePath<t.Program> | undefined;
    const ctx: TransformContext = {
      file: unit.file,
      get program() {
        program ??= programPath(unit.file);
        return program;
      },
      mode: unit.mode,
      typed: unit.syntax !== 'js',
      refused: unit.syntax === 'js' ? run.checks.javascript : run.checks.typescript,
      path: unit.path,
      role: unit.role,
      tuning: TUNING[options.level],
      size: unit.size,
      pools: POOLS[options.locale],
      rng: root.fork(unit.key).fork(id),
      project,
      renamed: unit.renamed,
      fixed: unit.fixed,
      aliased: unit.aliased,
    };
    let made: number;
    try {
      made = transform.run(ctx);
    } catch (error) {
      threw.push({ id, path: unit.anchor, detail: thrown(error) });
      continue;
    }
    unit.changes += made;
    changes += made;
  }
  return changes;
}

/**
 * Runs the transforms over the files, one transform at a time across every file. Each file gets
 * its own random stream, keyed by where it came from, so adding, removing or moving a file leaves
 * the others as they were, unless a new global name would clash. A transform that throws ends
 * the run after it, with `threw` saying where. `stop`, asked after each transform, ends the run
 * early too.
 */
function attempt(
  run: Run,
  ids: readonly ScriptTransformId[],
  options: ProjectOptions,
  drops: Drops,
  stop?: (id: ScriptTransformId) => boolean,
): { runs: Map<ScriptTransformId, number>; threw: Culprit[] } {
  const pass: Pass = {
    run,
    options,
    drops,
    root: new Rng(options.seed),
    project: projectState(run),
    threw: [],
  };
  const runs = new Map<ScriptTransformId, number>(ids.map((id) => [id, 0]));
  for (const id of ids) {
    const transform = TRANSFORMS[id];
    const changes = isProjectTransform(transform)
      ? runOnProject(pass, id, transform)
      : runOnFiles(pass, id, transform);
    runs.set(id, (runs.get(id) ?? 0) + changes);
    if (pass.threw.length > 0 || stop?.(id)) break;
  }
  return { runs, threw: pass.threw };
}

/**
 * Replays the pipeline once, reading the files of `keys` again after each transform, and returns
 * for each the first transform after which it no longer parses.
 */
function findBreaking(
  input: Input,
  keys: ReadonlySet<string>,
  ids: readonly ScriptTransformId[],
  options: ProjectOptions,
  drops: Drops,
): Culprit[] {
  // Transforms only edit their own file, but what they may do depends on the others: the replay
  // runs them on every file.
  const run = startRun(input);
  const left = new Set(keys);
  const culprits: Culprit[] = [];
  attempt(run, ids, options, drops, (id) => {
    for (const unit of run.units) {
      if (!left.has(unit.key) || unit.changes === 0) continue;
      if (parse(print(unit.file), unit.syntax).ok) continue;
      culprits.push({ id, path: unit.anchor });
      left.delete(unit.key);
    }
    return left.size === 0;
  });
  return culprits;
}

/**
 * Runs allowed beyond one for each transform, which may each fail in a run of its own, before
 * the project transforms that failed are left out everywhere.
 */
const RETRY_LIMIT = 8;

interface Outcome {
  result: ProjectResult;
  modes: Map<string, SourceMode>;
}

/**
 * Rewrites a project into a mess that behaves the same.
 *
 * Each transform proves its own changes safe. As a second line of defence every changed file must
 * parse again: if a transform throws or breaks a file's syntax, the run is repeated without that
 * transform in that file, and the result lists it under `droppedIn`. Every file a run finds so is
 * left out at once, so a transform that fails in many files costs one more run, not one each.
 * A throw outside the transforms is a bug of the engine itself and is not caught.
 */
function runProject(
  files: readonly ProjectFile[],
  options: ProjectOptions,
  shared: SharedPlaces,
  ids: readonly ScriptTransformId[],
  readAs: Input['readAs'],
  trees?: ReadonlyMap<string, t.File>,
): Outcome {
  const input = inputOf(files, options, shared, readAs);
  const drops = askedDrops(options);
  // The project transforms that failed somewhere, which run out of tries leaves out everywhere.
  const failed = new Set<ScriptTransformId>();
  const limit = RETRY_LIMIT + ids.length;

  for (let tries = 0; tries <= limit + 1; tries++) {
    if (tries === limit + 1) {
      if (failed.size === 0) break;
      for (const id of failed) {
        drops.all.add(id);
        options.progress?.({ kind: 'left-out', id });
      }
    }
    // A run edits its trees, so only the first may take over the caller's.
    const done = runAndPrint(input, tries === 0 ? trees : undefined, ids, options, drops);
    let culprits: Culprit[];
    if ('threw' in done) {
      culprits = done.threw;
      for (const culprit of culprits) drop(drops, culprit, 'threw');
    } else {
      // Its trees are gone by now: a large file's would double what a second reading holds.
      const broken = done.units.filter(
        (u) => u.changed && !u.readBack && !parse(u.code, u.syntax).ok,
      );
      if (broken.length === 0) return finish(files, done, ids, drops);
      culprits = findBreaking(input, new Set(broken.map((u) => u.key)), ids, options, drops);
      if (culprits.length === 0) break;
      for (const culprit of culprits) drop(drops, culprit, 'syntax');
    }
    for (const { id } of culprits) if (isProjectTransform(TRANSFORMS[id])) failed.add(id);
    options.progress?.({ kind: 'again', left: culprits.map(({ id, path }) => ({ id, path })) });
  }

  // Out of retries: hand every file back as it was.
  for (const id of ids) drops.all.add(id);
  return finish(files, printRun(startRun(input), new Map()), ids, drops);
}

/** Runs the transforms once and prints the files, or says where transforms threw. */
function runAndPrint(
  input: Input,
  trees: ReadonlyMap<string, t.File> | undefined,
  ids: readonly ScriptTransformId[],
  options: ProjectOptions,
  drops: Drops,
): Printed | { threw: Culprit[] } {
  const run = startRun(input, trees);
  const { runs, threw } = attempt(run, ids, options, drops);
  if (threw.length > 0) return { threw };
  const textual = ids.every((id) => isTextual(TRANSFORMS[id]));
  return printRun(run, runs, textual ? input.sources : undefined);
}

/** What every attempt at a run of these files starts from. */
function inputOf(
  files: readonly ProjectFile[],
  options: ProjectOptions,
  shared: SharedPlaces,
  readAs: Input['readAs'],
): Input {
  const sources = new Map(files.map((f) => [f.path, f.code]));
  return {
    sources,
    checks: unusedChecks(sources),
    readAs,
    entries: new Set(options.entries ?? findEntries(sources)),
    others: shared.others,
    avoid: shared.avoid,
    embedded: shared.embedded,
  };
}

/** What the caller asked a run to leave out. */
function askedDrops(options: ProjectOptions): Drops {
  return {
    all: new Set(options.skip ?? []),
    byFile: new Map(
      Object.entries(options.skipIn ?? {}).map(([path, list]) => [
        path,
        new Map(list.map((id) => [id, { reason: 'asked' as const }])),
      ]),
    ),
  };
}

/** A run once printed: what is left to know of it without its trees. */
interface Printed {
  units: PrintedUnit[];
  runs: ReadonlyMap<ScriptTransformId, number>;
  skipped: Run['skipped'];
}

interface PrintedUnit
  extends Pick<Unit, 'path' | 'input' | 'syntax' | 'mode' | 'anchor' | 'key' | 'by'> {
  /** Whether the run changed it, so that it must parse again. */
  changed: boolean;
  /** Its code, for a file the run changed, as every file it added is; empty for the rest. */
  code: string;
  /** Whether its code was read back already, as the source's own text edited is. */
  readBack: boolean;
}

/**
 * Prints the files a run changed or added. Given the `sources` of a run whose transforms are all
 * `textual`, it makes their changes in the text of each file instead, where it can.
 */
function printRun(
  run: Run,
  runs: ReadonlyMap<ScriptTransformId, number>,
  sources?: ReadonlyMap<string, string>,
): Printed {
  // Directives go above the export after the comments lifted there.
  for (const unit of run.units) liftExportComments(unit.file);
  const edited = new Map<Unit, string>();
  for (const unit of sources ? run.units : []) {
    const source = unit.input === undefined ? undefined : sources?.get(unit.input);
    if (unit.changes === 0 || source === undefined) continue;
    const code = editsOf(source, unit.file, unit.syntax);
    if (code !== undefined) edited.set(unit, code);
  }
  if (run.directives)
    for (const unit of run.units) if (!edited.has(unit)) placeDirectives(unit.file);
  const units = run.units.map((unit): PrintedUnit => {
    const { path, input, syntax, mode, anchor, key, by, file } = unit;
    const changed = unit.changes > 0;
    const readBack = edited.has(unit);
    let code = edited.get(unit) ?? '';
    if (changed && !readBack) code = run.directives ? printWithDirectives(file) : print(file);
    return {
      path,
      input,
      syntax,
      mode,
      anchor,
      key,
      ...(by === undefined ? {} : { by }),
      changed,
      code,
      readBack,
    };
  });
  return { units, runs, skipped: run.skipped };
}

function finish(
  files: readonly ProjectFile[],
  { units, runs, skipped }: Printed,
  ids: readonly ScriptTransformId[],
  drops: Drops,
): Outcome {
  const byInput = new Map(units.map((unit) => [unit.input, unit]));
  const sources = new Map(files.map((file) => [file.path, file.code]));
  const results: FileResult[] = files.map(({ path, code }) => {
    const unit = byInput.get(path);
    if (!unit?.changed) return { status: 'unchanged', path, code };
    const printed = endedAs(unit.code, code);
    if (unit.path !== path) return { status: 'moved', path: unit.path, from: path, code: printed };
    return { status: 'modified', path, code: printed };
  });
  // Added files are the units a transform made, ended as the file they were made for.
  for (const { by, path, anchor, code } of units) {
    if (by === undefined) continue;
    results.push({
      status: 'added',
      path,
      from: anchor,
      by,
      code: endedAs(code, sources.get(anchor)),
    });
  }
  results.sort(byPath);
  const reported: TransformRun[] = ids.map((id) => ({
    id,
    changes: runs.get(id) ?? 0,
    ...(drops.all.has(id) ? { dropped: true as const } : {}),
  }));
  const droppedIn = [...drops.byFile].flatMap(([path, list]) =>
    [...list].map(([id, dropped]) => ({ path, id, ...dropped })),
  );
  return {
    result: { files: results, runs: reported, droppedIn, skipped },
    modes: new Map(units.map((unit) => [unit.path, unit.mode])),
  };
}

/**
 * Code that ends in a line break when the source it was made from did, in any of the ways a line
 * ends. Code that ends in one already keeps it, as the source's own text edited does.
 */
function endedAs(printed: string, source: string | undefined): string {
  const ending = /[\n\r\u2028\u2029]$/;
  const ends = source === undefined || ending.test(source);
  return ends && printed !== '' && !ending.test(printed) ? `${printed}\n` : printed;
}

/**
 * A project's JavaScript and TypeScript files are parsed, and the rest read as text. So are
 * declaration files: they describe code that is elsewhere, often in a package or a file the
 * engine does not parse, so they stay as they are.
 */
const projectSyntaxOf = (path: string): Syntax | undefined =>
  isDeclarationFile(path) ? undefined : syntaxOf(path);

/**
 * The languages whose engines load on their own, in the order they mess up a project: a record,
 * so that the compiler names a language missing from it.
 */
const OWN_ORDER: Record<OwnLanguage, true> = { python: true, go: true };
const OWN_ENGINES = Object.keys(OWN_ORDER) as OwnLanguage[];

/**
 * `engines`: the engines that load on their own (`engine/python/project.ts`,
 * `engine/go/project.ts`), for a project with files in their languages; without one, a
 * language's files stay as they are. The project's JavaScript and TypeScript are messed up
 * first, then each other language's files by its own engine, and the results put together.
 * Each engine's new files keep clear of where the ones before it put theirs, and every engine's
 * keep out of the folders Go embeds files from, where they would be embedded too. A file Go
 * embeds is data to the program and stays exactly as it is, and while Go embeds any of a
 * language's files, that language's engine moves and copies none of its files.
 */
export function refuctorProject(
  files: readonly ProjectFile[],
  options: ProjectOptions,
  engines: LanguageEngines = {},
): ProjectResult {
  const shared = sharedPlaces(files, options);
  // A script a Go program embeds is read as text: as data to the program, it stays as it is; and
  // so does one a tool generated.
  const generated = new Set(
    files
      .filter((f) => projectSyntaxOf(f.path) && isGenerated(f.code, 'slashes'))
      .map((f) => f.path),
  );
  const readAs = (path: string) =>
    isAvoided(shared.embedded, path) || generated.has(path) ? undefined : projectSyntaxOf(path);
  const own = OWN_ENGINES.flatMap((language) => {
    const engine = engines[language];
    return engine && files.some((f) => languageOf(f.path) === language)
      ? [{ language, engine }]
      : [];
  });
  const scripts = files.map((f) => readAs(f.path)).filter((syntax) => syntax);
  let result: ProjectResult | undefined;
  if (scripts.length > 0 || own.length === 0) {
    const typed = scripts.some((syntax) => syntax !== 'js');
    const ids = pipelineFor(options.level, typed);
    result = runProject(files, options, shared, ids, readAs).result;
  }
  for (const { language, engine } of own) {
    if (!result) {
      result = engine(files, options, shared);
      continue;
    }
    const taken = result.files.flatMap((f) =>
      f.status === 'added' || f.status === 'moved' ? [f.path] : [],
    );
    const others = [...shared.others, ...taken];
    const next = engine(files, options, taken.length > 0 ? { ...shared, others } : shared);
    result = together(result, next, language);
  }
  return result as ProjectResult;
}

/**
 * One project's results from two engines, the second of which messes up the files of
 * `language` and returns every other file as it came, as the first returns those: the second's
 * files of the language over the first's, wherever the second moved them, and the files the
 * second added. Neither moves or changes a file of the other's.
 */
function together(
  first: ProjectResult,
  second: ProjectResult,
  language: OwnLanguage,
): ProjectResult {
  const isOwn = (path: string) => languageOf(path) === language;
  const own = new Map<string, FileResult>();
  for (const f of second.files)
    if (f.status === 'moved') own.set(f.from, f);
    else if (isOwn(f.path) && f.status !== 'added') own.set(f.path, f);
  const added = second.files.filter((f) => f.status === 'added');
  const runs = new Map(first.runs.map((run) => [run.id, { ...run }]));
  for (const run of second.runs) {
    const before = runs.get(run.id);
    if (before) before.changes += run.changes;
    else runs.set(run.id, { ...run });
  }
  return {
    files: [...first.files.map((f) => (isOwn(f.path) ? (own.get(f.path) ?? f) : f)), ...added].sort(
      byPath,
    ),
    runs: [...runs.values()],
    // The Babel engine lists every pair the caller asked to leave out, other languages' too.
    droppedIn: [...first.droppedIn.filter((d) => !isOwn(d.path)), ...second.droppedIn],
    skipped: [...first.skipped, ...second.skipped].sort(byPath),
  };
}

/** The name a pasted snippet goes by inside the engine, by how it parses. */
const SNIPPET: Record<Syntax, string> = { js: 'input.js', ts: 'input.ts', tsx: 'input.tsx' };

/**
 * Rewrites one piece of code: a project of one file, which is also its only entry. TypeScript
 * comes out as TypeScript that still type-checks.
 */
export function refuctor(
  source: string,
  options: RefuctorOptions,
  language: ScriptLanguage = 'javascript',
): RefuctorResult {
  const parsed = parseSnippet(source, language);
  if (!parsed.ok) return parsed;
  const pipeline = snippetPipelineFor(options.level, parsed.syntax !== 'js');
  if (isGenerated(source, 'slashes')) {
    const runs = pipeline.map((id) => ({ id, changes: 0 }));
    return { ok: true, code: source, mode: modeOf(parsed.file), runs, kept: 'generated' };
  }
  const path = SNIPPET[parsed.syntax];
  const files = [{ path, code: source }];
  const { result, modes } = runProject(
    files,
    { ...options, entries: [path] },
    sharedPlaces(files, options),
    pipeline,
    syntaxOf,
    new Map([[path, parsed.file]]),
  );
  const problem = result.skipped[0];
  if (problem) return { ok: false, error: problem.error };
  const file = result.files[0] as Extract<FileResult, { code: string }>;
  const failed = new Set(result.droppedIn.map((d) => d.id));
  const runs = result.runs.map((run) =>
    failed.has(run.id) ? { ...run, dropped: true as const } : run,
  );
  return { ok: true, code: file.code, mode: modes.get(path) as SourceMode, runs };
}
