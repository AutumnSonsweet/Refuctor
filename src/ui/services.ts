/** Runs on the page: its handles on the workers. Each worker starts the first time it is needed. */

import type { LanguageId } from '../languages.ts';
import { runStripped, type Services } from '../verify/verifier.ts';
import type { EngineApi } from '../workers/engine.worker.ts';
import {
  lazyPythonRuntime,
  PYTHON_RUN_BUDGET_MS,
  type PythonRuntime,
} from '../workers/python-runtime.ts';
import { connect, type Remote, retire, signalled } from '../workers/rpc.ts';
import { RUN_BUDGET_MS, runInSandbox } from '../workers/sandbox.ts';
import type { ScoreApi } from '../workers/score.worker.ts';

/** A transform run on a large file can take a while on a slow phone; a hang takes forever. */
const ENGINE_TIMEOUT_MS = 30_000;
/** A whole project on a slow phone takes longer. */
const PROJECT_TIMEOUT_MS = 180_000;
const SCORE_TIMEOUT_MS = 30_000;

/**
 * Code this long leaves the engine worker holding some ten times its length after a run: Babel
 * keeps a buffer of eight bytes a character for the longest code it has read, and never makes it
 * smaller. Only a fresh worker gives that back.
 */
const RETIRE_AFTER_CHARS = 1_000_000;

type Engine = Remote<EngineApi>;

/** Where a snippet in each language runs, to be compared with the original. */
const RUNNERS: Record<LanguageId, (engine: Engine, python: PythonRuntime) => Services['run']> = {
  javascript: () => runInSandbox,
  typescript: (engine) =>
    runStripped((code, signal) => signalled(engine, signal).toJavaScript(code), runInSandbox),
  python: (_, python) => python.run,
  // Never asked: the Go engine's survey says Go has to be compiled to run, which the page cannot.
  go: () => async () => {
    throw new Error('Go does not run on the page');
  },
};

/** How long one version may run there. */
export const RUN_BUDGETS: Record<LanguageId, number> = {
  javascript: RUN_BUDGET_MS,
  typescript: RUN_BUDGET_MS,
  python: PYTHON_RUN_BUDGET_MS,
  go: RUN_BUDGET_MS,
};

/** Whether the browser says the user saves data, where it says so at all: Chrome on Android. */
const savesData = () =>
  (navigator as { connection?: { saveData?: boolean } }).connection?.saveData === true;

/** Calls about one snippet, which have to be quick. */
const SNIPPET_METHODS = new Set<keyof EngineApi>(['detect', 'refuctor', 'survey', 'toJavaScript']);

/** A worker call that takes the signal of the job it is for, last. */
type ForJob<F extends (...args: never[]) => unknown> = (
  ...args: [...Parameters<F>, signal: AbortSignal]
) => ReturnType<F>;

export interface ProjectApi {
  unzip: ForJob<Engine['unzip']>;
  refuctorProject: ForJob<Engine['refuctorProject']>;
  zipProject: Engine['zipProject'];
}

export interface PageServices {
  /**
   * What the code is: the language that reads it, or else what it looks like (`identifyCode`).
   * `signal`: the job it is for, if any.
   */
  detect(source: string, signal?: AbortSignal): ReturnType<Engine['detect']>;
  /** What the verifier needs, for snippets in one language. */
  snippet(language: LanguageId): Services;
  score: Remote<ScoreApi>['score'];
  project: ProjectApi;
  /** The Python the tests of Python code run on: how its start goes, and leave to download it. */
  python: Pick<PythonRuntime, 'watch' | 'allow' | 'retry'>;
}

export function createServices(): PageServices {
  const engine = connect<EngineApi>(
    () => new Worker(new URL('../workers/engine.worker.ts', import.meta.url), { type: 'module' }),
    (method) => (SNIPPET_METHODS.has(method) ? ENGINE_TIMEOUT_MS : PROJECT_TIMEOUT_MS),
  );
  const scorer = connect<ScoreApi>(
    () => new Worker(new URL('../workers/score.worker.ts', import.meta.url), { type: 'module' }),
    SCORE_TIMEOUT_MS,
  );
  const python = lazyPythonRuntime(savesData);
  /** The engine for a call: one a job makes leaves with the job, if the worker is not on it yet. */
  const on = (signal?: AbortSignal) => (signal ? signalled(engine, signal) : engine);
  return {
    detect: (source, signal) => on(signal).detect(source),
    snippet: (language) => ({
      refuctor: (source, options, signal) => on(signal).refuctor(language, source, options),
      survey: (source, signal) => on(signal).survey(language, source),
      run: RUNNERS[language](engine, python),
    }),
    // Scores are kept and shared by the jobs that show the same code, so none leaves with a job.
    score: (language, source) => scorer.score(language, source),
    project: {
      unzip: (file, signal) => on(signal).unzip(file),
      refuctorProject: async (entries, options, signal) => {
        const run = await on(signal).refuctorProject(entries, options);
        const longest = Math.max(
          0,
          ...run.result.files.map((f) => (f.status === 'deleted' ? 0 : f.code.length)),
        );
        if (longest >= RETIRE_AFTER_CHARS) retire(engine);
        return run;
      },
      zipProject: (folder, entries, files) => engine.zipProject(folder, entries, files),
    },
    python,
  };
}
