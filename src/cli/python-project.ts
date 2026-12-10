/**
 * What the command line needs to test a project's Python in the copy: a Python to run it with,
 * the command `--test auto` stands for, and an environment in which the tests import the copy's
 * code and nothing else's.
 *
 * A package installed from the project's own folder (`pip install -e .`) would have the tests
 * import the original instead of the copy, and pass whatever the copy does. The copy's import
 * roots go first on PYTHONPATH, which beats such an install in most of its forms; before the
 * tests run, the same Python looks for each of the project's top-level modules and packages,
 * without importing them, and when any is found outside the copy the run stops.
 */
import { spawn, spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { delimiter, join } from 'node:path';
import { findProgram } from '../executable.ts';

/** How long a Python gets to answer whether it runs at all. */
const ANSWER_MS = 20_000;

/** Whether the command runs as a Python: a path, or a name on the PATH. */
export function pythonRuns(command: string): boolean {
  const program = findProgram(command);
  if (!program) return false;
  const ran = spawnSync(program, ['-c', 'import sys'], {
    stdio: 'ignore',
    timeout: ANSWER_MS,
    windowsHide: true,
  });
  return ran.status === 0;
}

/** The Python of a virtual environment's folder. */
const pythonIn = (folder: string) =>
  process.platform === 'win32'
    ? join(folder, 'Scripts', 'python.exe')
    : join(folder, 'bin', 'python');

/**
 * The Python to run the project's tests with, if one runs: the one the active virtual environment
 * has, or else the one in the project's .venv or venv, or else python3 or python on the PATH.
 */
export function findProjectPython(project: string): string | undefined {
  const active = process.env.VIRTUAL_ENV;
  const environments = [...(active ? [active] : []), join(project, '.venv'), join(project, 'venv')];
  for (const folder of environments) {
    const python = pythonIn(folder);
    if (existsSync(python) && pythonRuns(python)) return python;
  }
  return ['python3', 'python']
    .map((name) => findProgram(name))
    .find((python) => python !== undefined && pythonRuns(python));
}

/**
 * The test command `--test auto` stands for: pytest when the Python has it, else unittest's own
 * discovery. pytest's cache stays off, so the run writes nothing into the copy that the next
 * one reads.
 */
export function autoTestCommand(python: string): { program: string; args: string[] } {
  const found = spawnSync(
    python,
    ['-c', 'import importlib.util, sys; sys.exit(importlib.util.find_spec("pytest") is None)'],
    { stdio: 'ignore', timeout: ANSWER_MS, windowsHide: true },
  );
  const args =
    found.status === 0
      ? ['-m', 'pytest', '-q', '-p', 'no:cacheprovider']
      : ['-m', 'unittest', 'discover'];
  return { program: python, args };
}

/**
 * What the environment of every test run in the copy adds: the copy's import roots first on
 * PYTHONPATH, and no bytecode written next to the code.
 */
export function pythonTestEnv(copy: string, roots: readonly string[]): Record<string, string> {
  const paths = roots.map((root) => join(copy, root));
  if (process.env.PYTHONPATH) paths.push(process.env.PYTHONPATH);
  return { PYTHONPATH: paths.join(delimiter), PYTHONDONTWRITEBYTECODE: '1' };
}

/**
 * Looks each name up as `import name` would, from the copy and with what it is given added to the
 * environment, leaving out the folder a script starts in, which a test runner may not have.
 * Names of the standard library's modules are passed over: no install of the project puts one
 * there, and Python may have loaded its own already.
 */
const LOOKUP = `
import importlib.util, os, sys
copy = os.path.normcase(os.path.realpath(sys.argv[1]))
sys.path[:] = [p for p in sys.path if p != '']
for name in sys.argv[2:]:
    if name in getattr(sys, 'stdlib_module_names', ()):
        continue
    try:
        spec = importlib.util.find_spec(name)
    except Exception:
        continue
    if spec is None or not spec.has_location or not spec.origin:
        continue
    place = os.path.normcase(os.path.realpath(spec.origin))
    try:
        inside = os.path.commonpath([place, copy]) == copy
    except ValueError:
        inside = False
    if not inside:
        print(name + "\\t" + spec.origin)
`;

/** A top-level module of the project that the copy's tests would import from somewhere else. */
export interface ImportedElsewhere {
  name: string;
  /** Where it is found instead. */
  place: string;
}

/** The first of the names that the Python finds outside the copy, if any is. */
export function importedElsewhere(
  python: string,
  copy: string,
  names: readonly string[],
  env: Record<string, string>,
): Promise<ImportedElsewhere | undefined> {
  if (names.length === 0) return Promise.resolve(undefined);
  return new Promise((done) => {
    const child = spawn(python, ['-c', LOOKUP, copy, ...names], {
      cwd: copy,
      env: { ...process.env, ...env, PYTHONIOENCODING: 'utf-8' },
      stdio: ['ignore', 'pipe', 'ignore'],
      windowsHide: true,
    });
    let out = '';
    child.stdout.setEncoding('utf8').on('data', (chunk: string) => {
      out += chunk;
    });
    const timer = setTimeout(() => child.kill(), ANSWER_MS);
    const finish = () => {
      clearTimeout(timer);
      const [name, place] = out.split(/\r?\n/)[0]?.split('\t') ?? [];
      done(name && place ? { name, place } : undefined);
    };
    child.on('close', finish);
    child.on('error', finish);
  });
}
