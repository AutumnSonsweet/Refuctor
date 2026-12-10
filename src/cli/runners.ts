/**
 * Where a single file's code runs on the command line, in each language, to be compared with the
 * original, in the file's own folder, so code that reads the files next to it finds them:
 * JavaScript in a fresh child Node process for every run, loaded at the file's own path, which
 * its stack traces and `import.meta.url` name; Python in this machine's CPython, one process for
 * all the runs of a file. Go has no calls to run: the Go toolchain checks it
 * (`go-file.ts`).
 */
import { dirname } from 'node:path';
import { toJavaScript } from '../engine/strip.ts';
import type { TransformId } from '../engine/types.ts';
import { findProgram } from '../executable.ts';
import type { LanguageId } from '../languages.ts';
import { findPython, localPython, pythonVersion, runsRunner } from '../verify/python/local.ts';
import { type Refuctored, runStripped, type Services } from '../verify/verifier.ts';
import { canRunPlans, PLAN_BUDGET_MS, runInChild } from './child-run.ts';

/** What the check of a single file came to. */
export interface FileCheck {
  /** The version to write: the first mess, or one with the transforms to blame left out. */
  result: Refuctored;
  blamed: TransformId[];
  /** What the check says, a line each. */
  lines: string[];
  /** What to say when the versions still differ, in which case nothing is written. */
  differs?: string;
}

/**
 * Runs for one file, and what ends them; or what this machine lacks to run them at all, with the
 * Python `--python` gave and its version when that is too old.
 */
export type FileRunner =
  | { ok: true; run: Services['run']; close(): void }
  | { ok: false; missing: 'node' | 'python'; old?: { command: string; version: string } };

const runJavaScript =
  (file: string): Services['run'] =>
  (code, plan, signal) =>
    runInChild({ code, plan, path: file }, dirname(file), PLAN_BUDGET_MS, signal);

const NODE_TOO_OLD: FileRunner = { ok: false, missing: 'node' };

/** The languages whose functions a single file's check calls. */
export type CalledLanguage = Exclude<LanguageId, 'go'>;

/**
 * The first argument: the absolute path of the file; the second, the Python to run Python with,
 * instead of the one found on the PATH.
 */
export const FILE_RUNNERS: Record<CalledLanguage, (file: string, python?: string) => FileRunner> = {
  javascript: (file) =>
    canRunPlans ? { ok: true, run: runJavaScript(file), close: () => {} } : NODE_TOO_OLD,
  typescript: (file) =>
    canRunPlans
      ? { ok: true, run: runStripped(toJavaScript, runJavaScript(file)), close: () => {} }
      : NODE_TOO_OLD,
  python: (file, given) => {
    const command = given === undefined ? findPython() : findProgram(given);
    if (!command) return { ok: false, missing: 'python' };
    const version = given === undefined ? undefined : pythonVersion(command);
    if (version !== undefined && !runsRunner(version))
      return { ok: false, missing: 'python', old: { command, version } };
    const python = localPython(command, PLAN_BUDGET_MS, dirname(file));
    return { ok: true, run: (code, plan) => python.run(code, plan), close: python.close };
  },
};
