/**
 * Checks a project copy's Python the way entry-calls.ts checks its JavaScript: by calling the
 * functions its entry modules hold, with the same plan for the original and each version, and
 * comparing the traces. The entries called are the modules others import the project by: those
 * a packaging config names (`pkg.cli:main`), the top-level packages of each import root, and the
 * ones `--entry` gives. A package's functions include those it takes from its own modules,
 * `from .cart import receipt`, as the modules' surveys guess their parameters.
 *
 * Each run is a new Python process in the copy, so no module and no singleton of one run is
 * there in the next. It imports the module by its name with the import roots first on
 * `sys.path`, so its imports, relative ones and installed packages too, load as they do for the
 * project; a module with a main block then runs once more as `python -m` would run it. The runner
 * refuses file writes, processes, threads and the network, as it does for a single file.
 */
import { pythonLayout } from '../engine/python/entries.ts';
import { moduleGraph } from '../engine/python/modules.ts';
import { allOf } from '../engine/python/new-files.ts';
import { fieldOf, type PyNode, textOf } from '../engine/python/tree.ts';
import type { ProjectFile } from '../engine/types.ts';
import { planFor } from '../verify/inputs.ts';
import { localPython } from '../verify/python/local.ts';
import { surveyPython } from '../verify/python/survey.ts';
import type { RunResult, Survey } from '../verify/types.ts';
import { PLAN_BUDGET_MS } from './child-run.ts';
import type { CallableEntry, Uncallable } from './entry-calls.ts';

/** The most entry modules called: each run of each starts a Python of its own. */
export const MAX_PYTHON_ENTRIES = 20;

/** The kinds of entry that are called, in the order they are, as `--entry` gives one first. */
const CALLED = ['given', 'config', 'package'];

export interface PythonEntry extends CallableEntry {
  /** Its dotted name, which the run imports it by. */
  module: string;
}

type Surveyed = Extract<Survey, { ok: true }>;

type Graph = ReturnType<typeof moduleGraph>;
type FromImport = ReturnType<Graph['fromImports']>[number];
/** A module as parsed. */
interface Parsed {
  source: string;
  root: PyNode;
}
/** A name a from-import takes: as the module it is from has it, and as it goes by here. */
type Taken = [name: string, as: string];

const isPublic = (name: string) => !name.startsWith('_');

/** The module's public functions, and those it takes from the project's modules by from-imports. */
function withTaken(
  path: string,
  graph: Graph,
  surveyOf: (path: string) => Surveyed | undefined,
): Surveyed | undefined {
  const own = surveyOf(path);
  const parsed = graph.files.get(path)?.parsed;
  if (!own || !parsed) return undefined;
  const entries = own.entries.filter((e) => isPublic(e.name));
  const strings = new Set(own.strings);
  const numbers = new Set(own.numbers);
  for (const imported of graph.fromImports(path)) {
    const from = takenFrom(imported, graph, surveyOf);
    if (!from || !take(entries, from.there, namesTaken(imported, parsed, from))) continue;
    for (const value of from.there.strings) strings.add(value);
    for (const value of from.there.numbers) numbers.add(value);
  }
  return { ...own, entries, strings: [...strings], numbers: [...numbers] };
}

/** The project's module a from-import in the module's own body takes from, surveyed and parsed. */
function takenFrom(
  imported: FromImport,
  graph: Graph,
  surveyOf: (path: string) => Surveyed | undefined,
): { there: Surveyed; theirs: Parsed } | undefined {
  if (!imported.top || !imported.target) return undefined;
  const there = surveyOf(imported.target);
  const theirs = graph.files.get(imported.target)?.parsed;
  return there && theirs ? { there, theirs } : undefined;
}

/** The names a from-import takes from a module of the project. */
function namesTaken(
  imported: FromImport,
  parsed: Parsed,
  { there, theirs }: { there: Surveyed; theirs: Parsed },
): Taken[] {
  return imported.node.children.flatMap((child): Taken[] => {
    if (child.type === 'wildcard_import') return starred(there, theirs);
    if (child.field !== 'name') return [];
    const aliased = child.type === 'aliased_import';
    const name = aliased ? fieldOf(child, 'name') : child;
    const alias = aliased ? fieldOf(child, 'alias') : child;
    return name && alias ? [[textOf(parsed.source, name), textOf(parsed.source, alias)]] : [];
  });
}

/** The functions `from module import *` takes: those its `__all__` lists, or else public ones. */
function starred(there: Surveyed, theirs: Parsed): Taken[] {
  const listed = allOf(theirs.source, theirs.root);
  const takes = (name: string) =>
    listed.has ? (listed.names?.has(name) ?? false) : isPublic(name);
  return there.entries.filter(({ name }) => takes(name)).map(({ name }) => [name, name]);
}

/**
 * Adds to the entries the functions of `there` taken under a public name they do not have yet.
 * Whether it added any.
 */
function take(entries: Surveyed['entries'], there: Surveyed, taken: readonly Taken[]): boolean {
  let took = false;
  for (const [name, as] of taken) {
    const fn = there.entries.find((e) => e.name === name);
    if (!fn || !isPublic(as) || entries.some((e) => e.name === as)) continue;
    entries.push({ name: as, params: fn.params });
    took = true;
  }
  return took;
}

/**
 * The project's Python entries to call, at most MAX_PYTHON_ENTRIES of them, with a plan each;
 * those with no function to call; and those past the most, which are not called.
 */
export function callablePythonEntries(
  files: readonly ProjectFile[],
  given: readonly string[],
  others: readonly string[],
  unreadable: boolean,
): {
  callable: PythonEntry[];
  uncallable: Map<Uncallable, string[]>;
  left: string[];
  roots: readonly string[];
} {
  const graph = moduleGraph(files);
  const layout = pythonLayout(files, graph, given, others, unreadable);
  const surveys = new Map<string, Surveyed | undefined>();
  const surveyOf = (path: string) => {
    if (!surveys.has(path)) {
      const code = files.find((f) => f.path === path)?.code;
      const surveyed = code === undefined ? undefined : surveyPython(code, { packages: true });
      surveys.set(path, surveyed?.ok ? surveyed : undefined);
    }
    return surveys.get(path);
  };
  const rank = (kind: string) => CALLED.indexOf(kind);
  const entries = [...layout.entries]
    .filter(([, kind]) => rank(kind) >= 0)
    .sort(([a, x], [b, y]) => rank(x) - rank(y) || (a < b ? -1 : a > b ? 1 : 0));
  const callable: PythonEntry[] = [];
  const left: string[] = [];
  const uncallable = new Map<Uncallable, string[]>();
  const skip = (path: string, reason: Uncallable) => {
    const paths = uncallable.get(reason);
    if (paths) paths.push(path);
    else uncallable.set(reason, [path]);
  };
  for (const [path] of entries) {
    const module = graph.files.get(path)?.name;
    // A file no import can name, in a folder such as my-scripts, has nothing to call it by.
    if (!module) {
      skip(path, 'not-importable');
      continue;
    }
    const whole = withTaken(path, graph, surveyOf);
    if (!whole || whole.entries.length === 0) skip(path, 'no-functions');
    else if (callable.length === MAX_PYTHON_ENTRIES) left.push(path);
    else callable.push({ path, module, plan: planFor(whole) });
  }
  return { callable, uncallable, left, roots: graph.roots };
}

/** One run of one entry, in a new Python process in the copy, ended when the run is. */
export async function runPythonEntry(
  python: string,
  copy: string,
  entry: PythonEntry,
  roots: readonly string[],
  budgetMs = PLAN_BUDGET_MS,
): Promise<RunResult> {
  const runner = localPython(python, budgetMs, copy);
  try {
    return await runner.run({ module: entry.module, roots }, entry.plan);
  } finally {
    await runner.close();
  }
}
