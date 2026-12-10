/**
 * What the command line says at the end of a project folder's run (`folder.ts`): on stdout what
 * the copy is and what checked it, or on stderr why the copy was put back.
 */
import { isGeneratedFile } from '../engine/generated.ts';
import { testFramework } from '../engine/python/layout.ts';
import type { ProjectResult } from '../engine/types.ts';
import { changedLines } from '../files/project.ts';
import { type LanguageId, projectLanguageOf } from '../languages.ts';
import type { GoProjectFailure } from '../verify/go/project.ts';
import type { Repaired } from '../verify/repair.ts';
import { uncoveredChanges } from '../verify/uncovered.ts';
import type { CliOptions } from './args.ts';
import { canRunPlans } from './child-run.ts';
import { type Command, type CommandResult, commandLine } from './command.ts';
import type { callableEntries, EntryFailure, entryCheck } from './entry-calls.ts';
import type { FolderGo, GoCopy } from './folder-go.ts';
import type { FolderPython, pythonCalls } from './folder-python.ts';
import type { GoMessages } from './go-messages.ts';
import type { Messages } from './messages.ts';
import type { Project } from './project-files.ts';
import { MAX_PYTHON_ENTRIES } from './python-calls.ts';

export type Failure =
  | { kind: 'tests'; test: TestRun; result: CommandResult; ranOut?: RanOut }
  | { kind: 'calls'; failure: EntryFailure }
  /** `original`: a go command that ran out of time did on the original. */
  | { kind: 'go'; failure: GoProjectFailure; original?: true };

/**
 * Tests that ran past --timeout: on the original or the new version, the time they had, and how
 * long they took on the original the last time they passed there, if they did.
 */
export interface RanOut {
  original: boolean;
  limitMs: number;
  originalMs?: number;
}

/** A test command, and where it runs. */
export interface TestRun {
  command: Command;
  /** The folder of the copy it runs in. */
  cwd: string;
  /** The same as a project path: '' for the top. */
  folder: string;
  /** What it runs with besides the user's environment. */
  env: Record<string, string>;
}

/**
 * What checks the copy, besides the engine: the tests, the calls to the entries, and the go
 * command's builds and vets.
 */
export interface Checked {
  tests: TestRun[];
  runs: ReturnType<typeof entryCheck>[];
  /** The JavaScript entries, when they are called. */
  calls: ReturnType<typeof callableEntries> | undefined;
  python: FolderPython;
  /** The Python entries, when they are called. */
  pyCalls: ReturnType<typeof pythonCalls>['calls'];
  /** The Python's version, when it is too old to call the entries with. */
  tooOld: string | undefined;
  go: FolderGo;
  goCopy: GoCopy;
}

/** A repair that ended short of a pass. */
type Unrepaired = Exclude<Repaired<Failure>, { kind: 'passed' }>;

/**
 * Whether the copy is taken away: when the original fails its checks, or a check did not finish,
 * so that the run can be repeated, which needs the output folder empty. A copy a change failed
 * the checks in is left as the project is.
 */
export const removesCopy = (repaired: Unrepaired) =>
  repaired.kind === 'baseline' || repaired.kind === 'cut';

/**
 * Why the copy was put back as the project was, or removed: the check that failed, and how.
 * `stuck`: some of a copy to remove could not be.
 */
export function failureText(
  m: Messages,
  go: GoMessages,
  repaired: Unrepaired,
  to: string,
  stuck = false,
): string {
  const left = !removesCopy(repaired) ? m.restored(to) : stuck ? m.notRemoved(to) : m.removed(to);
  if (repaired.kind === 'cut') {
    const { cut, failure } = repaired;
    const how = [...(failure ? [howFailed(m, go, failure)] : []), howFailed(m, go, cut, true)];
    return `\n${failure ? m.cutFailing : m.cut}\n${how.join('\n')}\n${left}`;
  }
  const { failure } = repaired;
  const why =
    repaired.kind === 'baseline'
      ? baselineWhy(m, failure)
      : repaired.kind === 'unstable'
        ? m.unstable
        : m.failing(repaired.blamed.length);
  return `\n${why}\n${howFailed(m, go, failure)}\n${left}`;
}

/** Why the original is no baseline: it fails the checks, or they did not finish on it. */
function baselineWhy(m: Messages, failure: Failure): string {
  if (failure.kind === 'tests' && failure.result.timedOut) return m.baselineTimedOut;
  if (failure.kind === 'go' && failure.failure.kind === 'cut') return m.baselineCut;
  return m.baseline;
}

/**
 * How a check failed, or what of it did not finish: tests that ran past --timeout after the
 * first run of the original, which was cut short, are said to have, with how long they took.
 */
function howFailed(m: Messages, go: GoMessages, failure: Failure, cut = false): string {
  if (failure.kind === 'tests') {
    const { test, result, ranOut } = failure;
    const command = commandLine(test.command);
    if (cut && ranOut) return m.testsCut(command, test.folder, ranOut);
    return m.testsFailed(command, test.folder, result.timedOut, result.output);
  }
  if (failure.kind === 'calls')
    return m.callsDiffer(failure.failure.path, failure.failure.mismatch);
  const told = failure.failure;
  return told.kind === 'cut'
    ? go.projectCut(told, failure.original === true)
    : go.projectDiffers(told);
}

/** The lines of a run whose copy passed every check. */
export function passedLines(
  m: Messages,
  go: GoMessages,
  options: CliOptions,
  project: Project,
  checked: Checked,
  repaired: Extract<Repaired<Failure>, { kind: 'passed' }>,
  to: string,
): string[] {
  const { result, blamed } = repaired;
  const lines = [
    m.heading(options.level, options.seed),
    ...summary(m, project, result),
    ...generatedLines(m, result),
    ...checkLines(m, options, checked),
    ...goLines(go, checked),
    ...uncheckedLines(m, go, options, project, checked, to),
    ...uncoveredLines(m, options, checked, result),
  ];
  if (blamed.length > 0) lines.push(m.blamed(blamed));
  const failed = result.droppedIn.filter((d) => d.reason !== 'asked');
  if (failed.length > 0) lines.push(m.failedIn(failed));
  lines.push(m.output(to));
  return lines;
}

/** The files that say a tool generated them, which every engine leaves as they are. */
function generatedLines(m: Messages, result: ProjectResult): string[] {
  const kept = result.files.filter(
    (f) => f.status === 'unchanged' && isGeneratedFile(f.path, f.code),
  );
  return kept.length > 0 ? [m.generatedKept(kept.map((f) => f.path))] : [];
}

function summary(m: Messages, project: Project, result: ProjectResult): string[] {
  const count = (status: string) => result.files.filter((f) => f.status === status).length;
  const unparsed = new Set(result.skipped.map((s) => s.path));
  const changes = Object.values(changedLines(project.files, result));
  const lines = [
    m.files({
      modified: count('modified'),
      renamed: count('moved'),
      added: count('added'),
      // Files the engine did not read are copied as they are. Ones that did not parse are named
      // on a line of their own.
      unchanged:
        result.files.filter((f) => f.status === 'unchanged' && !unparsed.has(f.path)).length +
        project.others.length,
      linesAdded: changes.reduce((sum, c) => sum + c.added, 0),
      linesRemoved: changes.reduce((sum, c) => sum + c.removed, 0),
    }),
  ];
  if (unparsed.size > 0) lines.push(m.unparsed([...unparsed]));
  const counts = result.runs.filter((run) => run.changes > 0);
  if (counts.length > 0) lines.push(m.changes(counts));
  return lines;
}

/** What the tests and the calls found, and the entries that could not be called. */
function checkLines(m: Messages, options: CliOptions, checked: Checked): string[] {
  const { tests, runs, calls, pyCalls } = checked;
  const lines: string[] = [];
  for (const { command, folder } of tests) lines.push(m.testsPassed(commandLine(command), folder));
  for (const { report } of runs) {
    for (const entry of report.compared) {
      lines.push(m.callsSame(entry.path, entry.functions, entry.calls));
      if (entry.masked > 0) lines.push(m.fileMasked(entry.masked));
      if (entry.refused > 0) lines.push(m.fileRefused(entry.refused));
    }
    for (const entry of report.unusable)
      lines.push(m.unusable(entry.path, entry.reason, entry.error));
  }
  for (const [reason, paths] of calls?.uncallable ?? []) lines.push(m.uncallable(paths, reason));
  for (const [reason, paths] of pyCalls?.uncallable ?? []) lines.push(m.uncallable(paths, reason));
  if (pyCalls?.left.length) lines.push(m.tooManyPythonEntries(pyCalls.left, MAX_PYTHON_ENTRIES));
  if (options.calls && !canRunPlans) lines.push(m.callsNeedNewerNode);
  return lines;
}

/**
 * What the go command found of the project's modules, and the Go it left as it was: the modules
 * whose original does not build or that it could not list, and the files it does not build here.
 */
function goLines(go: GoMessages, checked: Checked): string[] {
  const { run, unlisted, notBuilt } = checked.goCopy;
  const lines: string[] = [];
  if (run?.report.compared.length)
    lines.push(go.projectSame(run.report.compared.length, run.report.unvetted));
  for (const { module, output } of run?.report.unbuilt ?? [])
    lines.push(go.unbuilt(module, output));
  for (const failed of unlisted) lines.push(go.unlisted(failed));
  if (notBuilt.length > 0) lines.push(go.notBuilt(notBuilt));
  return lines;
}

/**
 * What was not checked, and why: nothing ran the copy, the Python is missing or too old to call
 * the entries with, there is no Go, or the project's Python or Go tests were not run.
 */
function uncheckedLines(
  m: Messages,
  go: GoMessages,
  options: CliOptions,
  project: Project,
  checked: Checked,
  to: string,
): string[] {
  const { tests, runs, tooOld } = checked;
  const { interpreter } = checked.python;
  const { hasGo, toolchain, unfound } = checked.go;
  const lines: string[] = [];
  const compared =
    runs.reduce((sum, { report }) => sum + report.compared.length, 0) +
    (checked.goCopy.run?.report.compared.length ?? 0);
  // A project of Python alone that nothing checked hears of its tests, or that it has none, in
  // the same sentence; any other with Python tests hears of them on a line of their own.
  const pythonTests = tests.length === 0 && testFramework(project.files) !== undefined;
  const unchecked = tests.length === 0 && compared === 0;
  const pythonAlone = checked.python.hasPython && !hasOther(project, 'python');
  // The lines on Go say why a project of Go alone was not checked.
  const goAlone = hasGo && !hasOther(project, 'go');
  // A project of Python alone that nothing checked for want of a Python hears that instead.
  const noRunner = unchecked && pythonAlone && options.calls && (!interpreter || tooOld);
  const written = { folder: to };
  if (noRunner)
    lines.push(
      interpreter && tooOld ? m.pythonTooOld(interpreter, tooOld, written) : m.noPython(written),
    );
  else if (unchecked && !goAlone) lines.push(nothingChecked(m, pythonAlone, pythonTests));
  if (hasGo && !toolchain) lines.push(go.noGoForProject(unfound, to));
  if (interpreter && tooOld && !noRunner) lines.push(m.pythonCallsTooOld(interpreter, tooOld));
  if (pythonTests && !(unchecked && pythonAlone)) lines.push(m.pythonTests);
  if (tests.length === 0 && checked.go.tested.length > 0) lines.push(go.goTests);
  return lines;
}

/**
 * The changed files of each language no check covered, once something checked the copy: a test
 * command given with --test may check any language, `--test auto` runs the Python tests and the Go
 * ones, and the entries called check the language they are in, JavaScript and TypeScript as one.
 */
function uncoveredLines(
  m: Messages,
  options: CliOptions,
  checked: Checked,
  result: ProjectResult,
): string[] {
  const { tests, runs, goCopy } = checked;
  if (options.test !== undefined && options.test !== 'auto') return [];
  const called = runs.flatMap(({ report }) =>
    report.compared.map((e) => projectLanguageOf(e.path)),
  );
  const covered = new Set<LanguageId | undefined>(called);
  if (covered.has('javascript') || covered.has('typescript'))
    covered.add('javascript').add('typescript');
  if (tests.some((test) => checked.python.test === test.command)) covered.add('python');
  if (goCopy.tests.length > 0 || goCopy.run?.report.compared.length) covered.add('go');
  if (tests.length === 0 && covered.size === 0) return [];
  const uncovered = uncoveredChanges(result, (language) => covered.has(language));
  return [...uncovered].map(([language, paths]) => m.changedUnchecked(language, paths));
}

/** Whether the project has code in a language besides this one. */
function hasOther(project: Project, language: 'python' | 'go'): boolean {
  return project.files.some((f) => {
    const other = projectLanguageOf(f.path);
    return other !== undefined && other !== language;
  });
}

function nothingChecked(m: Messages, pythonAlone: boolean, pythonTests: boolean): string {
  if (!pythonAlone) return m.unchecked;
  return pythonTests ? m.uncheckedPython : m.uncheckedNoTests;
}
