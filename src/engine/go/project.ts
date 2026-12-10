/**
 * The Go engine for a project's Go files. Each file is messed up as a single file is, seeing the
 * names its package declares at top level in its other files, and at the levels with backups
 * some get a forgotten copy beside them (config.old.go, config - 副本.go) that the go command
 * never builds: `//go:build ignore` is its first line.
 *
 * The go command builds the `.go` files of a folder as one package, and leaves some files and
 * folders out (`layout.ts`): the engine leaves them as they are too. Given the files the go
 * command builds on this machine (`LanguageOptions`, from `go list`), it changes only those. The
 * others are built for another system, or never, and nothing here could check them.
 *
 * Code that reads line numbers (`runtime.Caller`, a logger's file:line flags, a logging package
 * that reports its caller) may read those of any Go file of the project: a main package that
 * sets the log's flags reads those of every package that logs, and a module the project
 * replaces another with reads those of whatever calls it. While any Go file reads them, no Go
 * file of the project has its lines moved.
 *
 * A file a `//go:embed` directive may embed (`layout.ts`) is data to the program, read as it is:
 * it stays exactly as it is. A backup goes into no folder such a directive may embed files from,
 * where it would be embedded too; nor does any engine's new file (`SharedPlaces`).
 *
 * A transform that declares something new at a package's top level, or takes a declaration
 * away from it, must know every name the package's other files spell (`PackageContext.words`).
 * The files change one at a time, in order, and each sees the others as they are by then: as
 * they came, or as they changed. Where code the go command does not check may reach the top
 * level by its names, it stays as it is: in a package with assembly or a `//go:linkname`
 * directive, in a package of the project that a directive of any of its files names by its import
 * path, and in the packages of Go's own source that other packages' directives reach into.
 */
import { byPath, ProjectLedger } from '../ledger.ts';
import { isAvoided, Places, sharedPlaces } from '../places.ts';
import { POOLS } from '../pools/index.ts';
import { Rng } from '../random.ts';
import { walk } from '../tree-sitter.ts';
import type {
  ProjectFile,
  ProjectOptions,
  ProjectResult,
  SharedPlaces,
  SyntaxProblem,
} from '../types.ts';
import { linkedNames, namesPackage, reachedByName, readsLines } from './hazards.ts';
import { type PackageContext, refuctorGoFile } from './index.ts';
import { goModules, isBuiltByGo, moduleOf } from './layout.ts';
import { parseGo } from './parse.ts';
import { buildScopes } from './scopes.ts';
import { idsAt } from './transforms/index.ts';
import { type GoNode, NAME_TYPES, textOf } from './tree.ts';
import { GO_TUNING } from './tuning.ts';

/** Copies Go projects end up with besides those every language's do. */
const GO_COPIES = ['{name}_backup', '{name}_copy', '{name}2'];

/** A line of a build constraint, in either of its forms. */
const CONSTRAINT = /^\/\/(?:go:build|\s*\+build)(?:\s|$)/;

const folderOf = (path: string) => path.slice(0, Math.max(0, path.lastIndexOf('/')));
const nameOf = (path: string) => path.slice(path.lastIndexOf('/') + 1);

/** The names a file declares at its package's top level. */
function topLevelNames(source: string, root: GoNode): string[] {
  return [...buildScopes(source, root).package.variables.keys()];
}

/** The names a file spells. */
function spelledIn(source: string, root: GoNode): Set<string> {
  const names = new Set<string>();
  walk(root, (node) => {
    if (NAME_TYPES.has(node.type)) names.add(textOf(source, node));
  });
  return names;
}

/** The package clause's name, which tells a folder's package from its external tests. */
function packageOf(source: string, root: GoNode): string {
  const clause = root.children.find((child) => child.type === 'package_clause');
  const name = clause?.children.find((child) => child.type === 'package_identifier');
  return name ? textOf(source, name) : '';
}

/** A copy's path by one of the pool's patterns: `{name}` is the stem, `{file}` the whole name. */
function copyPath(path: string, pattern: string): string {
  const name = nameOf(path);
  const stem = name.slice(0, -'.go'.length);
  const copy = pattern.includes('{file}')
    ? pattern.replace('{file}', name)
    : `${pattern.replace('{name}', stem)}.go`;
  const folder = folderOf(path);
  return folder ? `${folder}/${copy}` : copy;
}

/**
 * The file as a backup the go command leaves out: `//go:build ignore` and the note on top, in
 * place of the build constraints it had, as gofmt would have it.
 */
export function backupText(code: string, note: string): string {
  const parsed = parseGo(code);
  if (!parsed.ok) throw new Error('a backup of a file that does not read');
  const { source, root } = parsed;
  const clause = root.children.find((child) => child.type === 'package_clause');
  const at = clause?.start ?? 0;
  const constraints = root.children.filter(
    (child) =>
      child.type === 'comment' && child.end <= at && CONSTRAINT.test(textOf(source, child)),
  );
  let head = '';
  let from = 0;
  for (const constraint of constraints) {
    // Its whole line goes, the end of the line included.
    head += source.slice(from, source.lastIndexOf('\n', constraint.start) + 1);
    from = source.indexOf('\n', constraint.end) + 1 || constraint.end;
  }
  head += source.slice(from, at);
  // What the constraints leave, with no blank line first and none twice.
  head = head.replace(/^\n+/, '').replace(/\n{3,}/g, '\n\n');
  return `//go:build ignore\n\n// ${note}\n\n${head}${source.slice(at)}`;
}

/** A Go file read, with what its package needs to know of it. */
interface Read {
  path: string;
  code: string;
  /** The folder and package clause, which say what package it is in. */
  unit: string;
  /** The names it spells, as it is now. */
  spelled: Set<string>;
}

/** A package: the Go files of a folder that share a package clause. */
interface Unit {
  /** The names its files declare at top level. */
  names: Set<string>;
  /** How many of its files spell each name. */
  spelled: Map<string, number>;
  /** Whether its top level stays as it is (`PackageContext.words`). */
  fixed: boolean;
  /** The Go version of its module, when its go.mod says. */
  version: string | undefined;
  /** Its import path, when its module's go.mod says the module's. */
  importPath: string | undefined;
}

/** What a go.mod says: the module's path, and the Go version it is written for. */
interface Module {
  path: string | undefined;
  version: string | undefined;
}

/** The project's Go modules, by their folders (`goModules`), with what their go.mod says. */
function readModules(files: readonly ProjectFile[], paths: readonly string[]): Map<string, Module> {
  const folders = goModules(paths);
  const modules = new Map<string, Module>(folders.map((folder) => [folder, MODULE_UNKNOWN]));
  for (const { path, code } of files) {
    if (nameOf(path) !== 'go.mod' || !modules.has(folderOf(path))) continue;
    modules.set(folderOf(path), {
      path: /^module[ \t]+"?([^"\s]+)"?[ \t]*$/m.exec(code)?.[1],
      version: /^go[ \t]+(\d+\.\d+)(?:\.\d+)?[ \t]*$/m.exec(code)?.[1],
    });
  }
  return modules;
}

/** A module whose go.mod's text is not given. */
const MODULE_UNKNOWN: Module = { path: undefined, version: undefined };

/**
 * A new package of the folder, in a module of the project, if it is in one: its top level stays
 * as it is when it is one of Go's own that other packages reach into by `//go:linkname`, from
 * inside the standard library or outside it: the runtime, syscall and internal packages.
 */
function newUnit(folder: string, modules: ReadonlyMap<string, Module>): Unit {
  const at = moduleOf(`${folder}/`, [...modules.keys()]);
  const module = at === undefined ? undefined : modules.get(at);
  const below = at === undefined ? '' : folder.slice(at === '' ? 0 : at.length + 1);
  const importPath = module?.path === 'cmd' ? `cmd/${below}` : below;
  const own = module?.path === 'std' || module?.path === 'cmd';
  const reachedInto =
    importPath === 'runtime' ||
    importPath === 'syscall' ||
    /(?:^|\/)internal(?:\/|$)/.test(importPath);
  const path = module?.path;
  return {
    names: new Set(),
    spelled: new Map(),
    fixed: own && reachedInto,
    version: module?.version,
    // Go's own packages go by their folders below the module's.
    importPath: own ? importPath : path && (below ? `${path}/${below}` : path),
  };
}

/**
 * What the Go files of a project see of each other, by package: the names each package's files
 * declare and spell, kept up to date as files change, and whether any file reads line numbers.
 * Every Go file the go command may build counts, whatever system it is for, tests included.
 */
export class GoPackages {
  /** The files that read, by path. */
  readonly read = new Map<string, Read>();
  /** The files that do not read. */
  readonly unreadable: { path: string; error: SyntaxProblem }[] = [];
  /** Whether any Go file may read line numbers. */
  readsLines = false;
  readonly #units = new Map<string, Unit>();

  /** `others`: the paths of the project's files whose text is not given. */
  constructor(files: readonly ProjectFile[], others: readonly string[] = []) {
    const paths = [...files.map((f) => f.path), ...others];
    const modules = readModules(files, paths);
    // Folders with assembly, which may refer to any top-level name of the package, and folders
    // with a file that does not read, whose package is not known.
    const unsure = new Set(paths.filter((path) => /\.s$/i.test(path)).map(folderOf));
    // Names of the project's packages that a directive of any Go file joins another to.
    const linked = files.flatMap(({ path, code }) =>
      path.endsWith('.go') ? linkedNames(code) : [],
    );
    for (const { path, code } of files) {
      if (!isBuiltByGo(path)) continue;
      const parsed = parseGo(code);
      if (parsed.ok) this.#readFile(path, code, parsed, modules);
      else {
        this.unreadable.push({ path, error: parsed.error });
        unsure.add(folderOf(path));
      }
    }
    for (const [key, unit] of this.#units) {
      if (unsure.has(key.slice(0, key.indexOf('\0')))) unit.fixed = true;
      if (unit.importPath !== undefined && namesPackage(linked, unit.importPath)) unit.fixed = true;
    }
  }

  /** Takes in a file that read: what it declares and spells, in the package it is in. */
  #readFile(
    path: string,
    code: string,
    { source, root }: { source: string; root: GoNode },
    modules: ReadonlyMap<string, Module>,
  ): void {
    const folder = folderOf(path);
    const key = `${folder}\0${packageOf(source, root)}`;
    const spelled = spelledIn(source, root);
    this.read.set(path, { path, code, unit: key, spelled });
    if (readsLines(source, root)) this.readsLines = true;
    const unit = this.#units.get(key) ?? newUnit(folder, modules);
    this.#units.set(key, unit);
    if (reachedByName(source, root)) unit.fixed = true;
    for (const name of topLevelNames(source, root)) unit.names.add(name);
    for (const name of spelled) unit.spelled.set(name, (unit.spelled.get(name) ?? 0) + 1);
  }

  /** What a file sees of its package's other files, if it read. */
  contextOf(path: string): PackageContext | undefined {
    const read = this.read.get(path);
    const unit = read && this.#units.get(read.unit);
    if (!read || !unit) return undefined;
    const others = (name: string) =>
      (unit.spelled.get(name) ?? 0) > (read.spelled.has(name) ? 1 : 0);
    return {
      names: unit.names,
      readsLines: this.readsLines,
      ...(unit.fixed ? {} : { words: { has: others } }),
      ...(unit.version ? { version: unit.version } : {}),
    };
  }

  /**
   * Takes a file's new text, which its package's other files see from then on: what it declares
   * at top level and spells now.
   */
  changed(path: string, code: string): void {
    const read = this.read.get(path);
    const unit = read && this.#units.get(read.unit);
    // Where the top level stays as it is, nothing new is declared there.
    if (!read || !unit || unit.fixed) return;
    const parsed = parseGo(code);
    if (!parsed.ok) return;
    const spelled = spelledIn(parsed.source, parsed.root);
    for (const name of read.spelled) unit.spelled.set(name, (unit.spelled.get(name) ?? 0) - 1);
    for (const name of spelled) unit.spelled.set(name, (unit.spelled.get(name) ?? 0) + 1);
    read.spelled = spelled;
    for (const name of topLevelNames(parsed.source, parsed.root)) unit.names.add(name);
  }
}

/** Messes up the project's Go files and returns every other file as it came. */
export function refuctorGoProject(
  files: readonly ProjectFile[],
  options: ProjectOptions,
  shared: SharedPlaces = sharedPlaces(files, options),
): ProjectResult {
  const compiled = options.languages?.go?.compiled;
  const ledger = new ProjectLedger();
  const packages = new GoPackages(files, options.others);
  // One the go command builds here, or may, must have read.
  for (const { path, error } of packages.unreadable)
    if (!compiled || compiled.has(path)) ledger.skipped(path, error);
  const run: FileRun = {
    options,
    packages,
    // The files Go embeds are in use, so no new file takes their paths.
    places: new Places(files.map((f) => f.path).concat(shared.others), shared.avoid),
    ledger,
  };
  for (const file of [...files].sort(byPath)) {
    const { path } = file;
    const read = packages.read.get(path);
    if (!read || (compiled && !compiled.has(path)) || isAvoided(shared.embedded, path))
      ledger.keep(file);
    else goFile(run, read);
  }
  return ledger.finish(idsAt(options.level), new Set(options.skip));
}

/** What every Go file of a project's run shares. */
interface FileRun {
  options: ProjectOptions;
  packages: GoPackages;
  places: Places;
  ledger: ProjectLedger;
}

/** Messes up one Go file, and at the levels with backups may leave a copy of it beside it. */
function goFile(run: FileRun, { path, code }: Read): void {
  const { options, packages, ledger } = run;
  const asked = options.skipIn?.[path] ?? [];
  const skip = [...(options.skip ?? []), ...asked];
  const result = refuctorGoFile(code, { ...options, skip }, path, packages.contextOf(path));
  if (!result.ok) {
    // It read once already, so this does not happen.
    ledger.keep({ path, code });
    ledger.skipped(path, result.error);
    return;
  }
  ledger.dropped(path, asked, result.failed);
  for (const { id, changes } of result.runs) ledger.count(id, changes);
  const changed = result.runs.some((r) => r.changes > 0);
  if (changed) {
    ledger.put({ status: 'modified', path, code: result.code });
    packages.changed(path, result.code);
  } else ledger.keep({ path, code });
  if (skip.includes('dead-files') || result.kept) return;
  const copy = backupOf(path, result.code, options, run.places);
  if (!copy) return;
  ledger.add({ path: copy.path, from: path, by: 'dead-files', code: copy.code });
  ledger.count('dead-files', 1);
}

/**
 * A backup of a file, at the levels with backups and as its random stream draws: a copy by one
 * of the patterns, the drawn one first and then the others in order, where the first is free.
 */
function backupOf(
  path: string,
  code: string,
  options: ProjectOptions,
  places: Places,
): { path: string; code: string } | undefined {
  const share = GO_TUNING[options.level].deadFiles;
  if (!share) return undefined;
  const pools = POOLS[options.locale];
  const rng = new Rng(options.seed).fork(path).fork('dead-files');
  if (!rng.chance(share)) return undefined;
  const copies = [...pools.files.copies, ...GO_COPIES];
  const drawn = rng.int(copies.length);
  const order = copies.map((_, i) => copies[(drawn + i) % copies.length] as string);
  const copy = order.map((pattern) => copyPath(path, pattern)).find((p) => places.free(p));
  const note = rng.pick(pools.files.copyNotes);
  if (!copy) return undefined;
  places.take(copy);
  return { path: copy, code: backupText(code, note) };
}
