/**
 * A project folder on the command line: refuctored into a copy, then checked that the copy still
 * behaves the same, with the project's own tests and by calling what its entry modules export.
 * When a check fails, the changes that broke it are found and left out. The folder is only read;
 * every check runs in the copy. The project's Python has its part in `folder-python.ts`, its Go
 * in `folder-go.ts`, and what is said at the end is put together in `folder-report.ts`.
 */
import { stat } from 'node:fs/promises';
import { resolve } from 'node:path';
import { refuctorProject } from '../engine/index.ts';
import { findEntries } from '../engine/project/entries.ts';
import type { LanguageEngines, ProjectOptions } from '../engine/types.ts';
import { projectLanguageOf } from '../languages.ts';
import { locateEngineWasm } from '../snippets.ts';
import { CheckCut } from '../verify/blame.ts';
import { type Check, type Repaired, repairProject, unchangedFiles } from '../verify/repair.ts';
import type { CliOptions } from './args.ts';
import { canRunPlans } from './child-run.ts';
import { runCommand } from './command.ts';
import { engineWasm } from './engine-wasm.ts';
import { callableEntries, entryCheck, runEntry } from './entry-calls.ts';
import { type FolderGo, folderGo, type GoCopy, goCopy } from './folder-go.ts';
import {
  type FolderPython,
  folderPython,
  pythonCalls,
  refuseImportsElsewhere,
} from './folder-python.ts';
import {
  type Checked,
  type Failure,
  failureText,
  passedLines,
  removesCopy,
  type TestRun,
} from './folder-report.ts';
import { GO_MESSAGES } from './go-messages.ts';
import type { Messages } from './messages.ts';
import { DONE, FAILED, progress, refuse } from './output.ts';
import {
  copyProject,
  type Ignored,
  ignoredIn,
  insideOf,
  isEmptyFolder,
  linkedScripts,
  type Project,
  readProject,
  removeCopy,
} from './project-files.ts';

locateEngineWasm(engineWasm);

/** The folder as read, where its copy goes, and the options the engine runs with. */
interface Folder {
  from: string;
  to: string;
  project: Project;
  /** The entries --entry names, as paths in the project. */
  typed: string[];
  /** Those and the ones found, which the engine keeps in place. */
  entries: string[];
  engineOptions: ProjectOptions;
}

/** Brings the copy in line with a run's results (`copyProject`). */
type Write = Awaited<ReturnType<typeof copyProject>>;

/** One way to refuctor the project, keeping new files off the paths given. */
type Attempt<F> = (avoid: readonly string[]) => Promise<Repaired<F>>;

/** `from` is an absolute path to a folder. */
export async function refuctorFolder(
  from: string,
  options: CliOptions,
  m: Messages,
): Promise<number> {
  const folder = await readFolder(from, options, m);
  if (typeof folder === 'number') return folder;
  const go = folderGo(folder.project, options);
  if (typeof go === 'number') return go;
  const python = await folderPython(
    from,
    folder.to,
    folder.project,
    options,
    m,
    go.tested.length > 0,
  );
  if (typeof python === 'number') return python;
  const { to, project } = folder;

  const made = await isMissing(to);
  const write = await copyProject(project, from, to);
  const refused = await refuseImportsElsewhere(python, project, to, made, m);
  if (refused !== undefined) return refused;
  // The go command lists what it builds of the copy as the project is.
  if (go.toolchain) await write(unchangedFiles(project.files));
  const goOfCopy = await goCopy(go, project, to, options);

  const checked = entryChecks(folder, python, go, goOfCopy, options);
  const repaired = await refuctorChecked(folder, checked, write, options, m);
  const goWords = GO_MESSAGES[options.locale];
  if (repaired.kind !== 'passed') {
    const removes = removesCopy(repaired);
    if (!removes) await write(unchangedFiles(project.files));
    const stuck = removes && !(await removeCopy(to, made));
    console.error(failureText(m, goWords, repaired, to, stuck));
    return FAILED;
  }
  await write(repaired.result.files);
  console.log(`\n${passedLines(m, goWords, options, project, checked, repaired, to).join('\n')}`);
  return DONE;
}

/** A project path from a path the user typed relative to the project. */
const projectPath = (typed: string) => typed.replace(/\\/g, '/').replace(/^(?:\.\/)+/, '');

/** Reads the folder, or refuses options that do not fit it: a number to exit with then. */
async function readFolder(
  from: string,
  options: CliOptions,
  m: Messages,
): Promise<Folder | number> {
  if (options.language) return refuse(m.fileOnly('--language'));
  const to = resolve(options.out ?? `${from}-refuctored`);
  if (insideOf(from, to) !== undefined) return refuse(m.outInProject);
  if (!(await isEmptyFolder(to))) return refuse(m.outNotEmpty(to));

  const project = await readProject(from);
  const total = project.files.length + project.others.length;
  if (total === 0) return refuse(m.emptyProject(from));
  const paths = new Set(project.files.map((f) => f.path));
  const typed = options.entries.map(projectPath);
  const missing = typed.find((path) => !paths.has(path));
  if (missing) return refuse(m.noEntry(missing));
  const found = findEntries(new Map(project.files.map((f) => [f.path, f.code])));
  const entries = [...new Set([...found, ...typed, ...linkedScripts(project)])].sort();
  progress(m.reading(from, total, project.files.filter((f) => projectLanguageOf(f.path)).length));

  const engineOptions: ProjectOptions = {
    level: options.level,
    seed: options.seed,
    locale: options.locale,
    entries,
    others: project.others,
    languages: { python: { unreadable: project.unreadable } },
    progress: (step) =>
      progress(step.kind === 'again' ? m.engineAgain(step.left) : m.engineLeftOut(step.id)),
  };
  return { from, to, project, typed, entries, engineOptions };
}

/** Whether nothing is at the path yet, so that the copy made there may be taken away whole. */
function isMissing(path: string): Promise<boolean> {
  return stat(path).then(
    () => false,
    () => true,
  );
}

/**
 * The tests and the calls to the entries that check the copy, each call with what it found to
 * say; and the go command's checks.
 */
function entryChecks(
  folder: Folder,
  python: FolderPython,
  go: FolderGo,
  goOfCopy: GoCopy,
  options: CliOptions,
): Checked {
  const { project, to } = folder;
  const calls =
    options.calls && canRunPlans ? callableEntries(project.files, folder.entries) : undefined;
  const entryRuns = calls?.callable.length
    ? entryCheck(calls.callable, (entry) => runEntry(to, entry))
    : undefined;
  const py = pythonCalls(python, project, folder.typed, to, options);
  const runs = [entryRuns, py.run].flatMap((r) => (r ? [r] : []));
  // The command given, or Python's for --test auto. A project with Go runs it without a workspace
  // above the copy, as the go command's own checks do.
  const env = { ...python.testEnv, ...(go.hasGo ? go.env : {}) };
  const tests: TestRun[] = [
    ...(python.test === undefined ? [] : [{ command: python.test, cwd: to, folder: '', env }]),
    ...goOfCopy.tests,
  ];
  return {
    tests,
    runs,
    calls,
    python,
    pyCalls: py.calls,
    tooOld: py.tooOld,
    go,
    goCopy: goOfCopy,
  };
}

/**
 * Refuctors the project; with tests, entries or Go to check it by, again without each change that
 * fails them. New files are kept off the paths git, or the project's .gitignore files, ignore.
 */
async function refuctorChecked(
  folder: Folder,
  checked: Checked,
  write: Write,
  options: CliOptions,
  m: Messages,
): Promise<Repaired<Failure>> {
  const { from, project } = folder;
  const { tests, runs } = checked;
  const { compiled } = checked.goCopy;
  const go = checked.goCopy.run;
  const checksBehaviour = tests.length > 0 || runs.length > 0 || go !== undefined;
  const engines: LanguageEngines = { python: checked.python.engine, go: checked.goCopy.engine };
  // Only the Go files the go command builds here change.
  const engineOptions: ProjectOptions = compiled
    ? {
        ...folder.engineOptions,
        languages: { ...folder.engineOptions.languages, go: { compiled } },
      }
    : folder.engineOptions;

  /** How long each test command took on the original, the last time it passed there. */
  const took = new Map<TestRun, number>();
  const check: Check<Failure> = async (files, again) => {
    await write(files);
    // Every change left out, or none made: the original.
    const original = files.every((f) => f.status === 'unchanged');
    // The go command's build and vet first: they are quick, and say most plainly what broke.
    const built = await go?.check();
    if (built?.kind === 'cut')
      throw new CheckCut<Failure>({ kind: 'go', failure: built, ...(original && { original }) });
    if (built) return { kind: 'go', failure: built };
    for (const test of tests) {
      const result = await runCommand(test.command, test.cwd, options.timeoutMs, test.env);
      // Tests that ran out of time tell nothing of the version, as slower code may: no change is
      // blamed for that.
      if (result.timedOut) {
        const originalMs = took.get(test);
        const ranOut = { original, limitMs: options.timeoutMs, ...(originalMs && { originalMs }) };
        throw new CheckCut<Failure>({ kind: 'tests', test, result, ranOut });
      }
      if (!result.passed) return { kind: 'tests', test, result };
      if (original) took.set(test, result.ms);
    }
    for (const { check } of runs) {
      const failure = await check(again);
      if (failure) return { kind: 'calls', failure };
    }
    return undefined;
  };
  const plain: Attempt<Failure> = async (avoid) => ({
    kind: 'passed',
    result: refuctorProject(project.files, { ...engineOptions, avoid }, engines),
    blamed: [],
  });
  const repairing: Attempt<Failure> = (avoid) =>
    repairProject(
      project.files,
      { ...engineOptions, avoid },
      check,
      (step) => progress(m.step(step)),
      engines,
    );

  const ignored = await ignoredIn(from, project);
  let avoid: readonly string[] = [];
  // Rounds of the bare engine are quick, and find most such paths before the tests run.
  if (ignored && checksBehaviour) ({ avoid } = await keepTracked(ignored, plain, avoid));
  const attempt = checksBehaviour ? repairing : plain;
  return ignored ? (await keepTracked(ignored, attempt, avoid)).repaired : attempt(avoid);
}

/**
 * Attempts again until no file the attempt adds or moves is one a commit of the copy would lose:
 * each round also keeps new files off the paths the last one found. Every round only takes paths
 * away, so it ends.
 */
async function keepTracked<F>(
  ignored: Ignored,
  attempt: Attempt<F>,
  avoid: readonly string[],
): Promise<{ repaired: Repaired<F>; avoid: readonly string[] }> {
  for (;;) {
    const repaired = await attempt(avoid);
    if (repaired.kind !== 'passed') return { repaired, avoid };
    const fresh = repaired.result.files.flatMap((f) =>
      f.status === 'moved' || f.status === 'added' ? [f.path] : [],
    );
    const lost = await ignored(fresh);
    if (lost.length === 0) return { repaired, avoid };
    avoid = [...avoid, ...lost];
  }
}
