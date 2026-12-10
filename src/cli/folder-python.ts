/**
 * A project folder's Python on the command line (`folder.ts`): the engine that reads it, the
 * Python that runs its tests and calls its entries, and the options that cannot be done without
 * them.
 */
import { importRoots, testFramework, topLevelModules } from '../engine/python/layout.ts';
import type { ProjectEngine } from '../engine/types.ts';
import { findProgram } from '../executable.ts';
import { languageOf } from '../languages.ts';
import { pythonProjectEngine } from '../snippets.ts';
import { pythonVersion, runsRunner } from '../verify/python/local.ts';
import type { CliOptions } from './args.ts';
import type { Command } from './command.ts';
import { entryCheck } from './entry-calls.ts';
import type { Messages } from './messages.ts';
import { refuse } from './output.ts';
import { type Project, removeCopy } from './project-files.ts';
import { callablePythonEntries, runPythonEntry } from './python-calls.ts';
import {
  autoTestCommand,
  findProjectPython,
  importedElsewhere,
  pythonRuns,
  pythonTestEnv,
} from './python-project.ts';

/** The test command that stands for the project's own Python and Go tests. */
export const AUTO = 'auto';

export interface FolderPython {
  hasPython: boolean;
  /** The engine that reads the project's Python, when it has any. */
  engine: ProjectEngine | undefined;
  /** The Python that runs the tests and calls the entries, when the project has Python to check. */
  interpreter: string | undefined;
  /**
   * The test command, with `auto` made into the one that runs the project's Python tests; none
   * for `auto` when only Go has tests (`folder-go.ts`).
   */
  test: Command | undefined;
  /** Where the copy's Python finds the project's modules, for the tests. */
  testEnv: Record<string, string>;
  roots: readonly string[];
}

/**
 * Finds the project's Python, or refuses what cannot be done without it: a number to exit with
 * then. `goTests`: whether `auto` runs Go tests, which it then runs Python's beside only when
 * the project has Python tests.
 */
export async function folderPython(
  from: string,
  to: string,
  project: Project,
  options: CliOptions,
  m: Messages,
  goTests: boolean,
): Promise<FolderPython | number> {
  const hasPython = project.files.some((f) => languageOf(f.path) === 'python');
  if (options.test === AUTO && !hasPython && !goTests) return refuse(m.autoWithoutTests);
  const auto =
    options.test === AUTO && hasPython && (!goTests || testFramework(project.files) !== undefined);
  if (options.python !== undefined && !pythonRuns(options.python))
    return refuse(m.pythonFails(options.python));
  const engine = hasPython ? await pythonProjectEngine() : undefined;
  const interpreter =
    hasPython && (options.test !== undefined || options.calls)
      ? options.python !== undefined
        ? findProgram(options.python)
        : findProjectPython(from)
      : undefined;
  if (auto && !interpreter) return refuse(m.noPythonForTests);
  const test =
    options.test !== AUTO
      ? options.test
      : auto && interpreter
        ? autoTestCommand(interpreter)
        : undefined;
  const roots = importRoots(project.files);
  const testEnv = hasPython ? pythonTestEnv(to, roots) : {};
  return { hasPython, engine, interpreter, test, testEnv, roots };
}

/**
 * Refuses tests that would import the project's modules from outside the copy, and takes away
 * the copy, which a `made` one is whole. Undefined when the tests may run.
 */
export async function refuseImportsElsewhere(
  python: FolderPython,
  project: Project,
  to: string,
  made: boolean,
  m: Messages,
): Promise<number | undefined> {
  const { interpreter, test, roots, testEnv } = python;
  if (!interpreter || test === undefined) return undefined;
  const names = topLevelModules(project.files, roots);
  const elsewhere = await importedElsewhere(interpreter, to, names, testEnv);
  if (!elsewhere) return undefined;
  const refusal = m.importedElsewhere(elsewhere.name, elsewhere.place);
  const gone = await removeCopy(to, made);
  return refuse(gone ? refusal : `${refusal}\n${m.notRemoved(to)}`);
}

/** The Python entries to call, and the check that calls them, when there is a Python to. */
export function pythonCalls(
  python: FolderPython,
  project: Project,
  typed: readonly string[],
  to: string,
  options: CliOptions,
) {
  const { interpreter } = python;
  // The runner that calls the entries needs a newer Python than the tests may.
  const version = options.calls && interpreter ? pythonVersion(interpreter) : undefined;
  /** The Python's version, when it is too old to call the entries with. */
  const tooOld = version !== undefined && !runsRunner(version) ? version : undefined;
  const calls =
    options.calls && interpreter && !tooOld
      ? callablePythonEntries(
          project.files,
          typed.filter((path) => languageOf(path) === 'python'),
          project.others,
          project.unreadable.length > 0,
        )
      : undefined;
  const run =
    interpreter && calls?.callable.length
      ? entryCheck(calls.callable, (entry) => runPythonEntry(interpreter, to, entry, calls.roots))
      : undefined;
  return { tooOld, calls, run };
}
