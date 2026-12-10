/**
 * The Python engine: reads the code with tree-sitter, runs a level's transforms one after
 * another, each on the text the one before it left, and returns the result. Pure and
 * synchronous like the JavaScript engine, once the grammar is loaded (loadPython): the same
 * input, options and seed always give the same output.
 *
 * Each transform proves its own edits safe. As a second line of defence the file must read
 * cleanly again after every transform, by the same rules the input had to pass: a transform
 * that throws or leaves code that does not is left out, as if it had never run, and the result
 * lists it as dropped.
 */
import { isGenerated } from '../generated.ts';
import { POOLS } from '../pools/index.ts';
import { Rng } from '../random.ts';
import { type Failed, runSteps, type Stepper, step } from '../text/steps.ts';
import type { RefuctorOptions, RefuctorResult, SyntaxProblem, TransformRun } from '../types.ts';
import { type Analysis, analyze } from './analysis.ts';
import { Edits } from './edits.ts';
import { PyNameBook } from './names.ts';
import { type ModuleFacts, observeFile } from './observe.ts';
import { parsePython } from './parse.ts';
import { PY_POOLS } from './pools.ts';
import { PY_PIPELINE } from './transforms/index.ts';
import { keepNames } from './transforms/keep-names.ts';
import type { PyContext } from './transforms/types.ts';
import type { PyNode } from './tree.ts';
import { PY_TUNING } from './tuning.ts';

/** The name a pasted snippet goes by, which its random streams derive from. */
const SNIPPET = 'input.py';

/** Where a module is, and what the rest of its program shows (`observe.ts`). */
export interface PyModule {
  /** Its path, which its random streams derive from. */
  path: string;
  facts: ModuleFacts;
}

/** What became of a module, and the transforms that failed in it. */
export type ModuleResult =
  | {
      ok: true;
      code: string;
      runs: TransformRun[];
      /** `detail`: for one that threw, what it threw (`ProjectResult.droppedIn`). */
      failed: Failed[];
    }
  | { ok: false; error: SyntaxProblem };

/** The file as one transform leaves it for the next. */
interface State {
  source: string;
  root: PyNode;
  analysis: Analysis;
  renamed: ReadonlySet<string>;
  /** Names the module level was given with an underscore put in front. */
  underscored: ReadonlySet<string>;
  bag: string | undefined;
  /** The length of the file as it came in. */
  size: number;
  facts: ModuleFacts;
  /** The module-level names it came in with (`Analysis.isInterface`). */
  interface: ReadonlySet<string>;
  /** Whether renames may put function names back (`analyze`). */
  namesKept: boolean;
  /** The names to put back once all transforms are done (`PyContext.keptNames`). */
  keptNames: ReadonlyMap<string, string>;
  /** The functions god-function made (`PyContext.merged`). */
  merged: ReadonlySet<string>;
}

/**
 * How a Python transform runs on a module, and what the module is after its edits: read again by
 * the same rules the input had to pass.
 */
function stepper(options: RefuctorOptions): Stepper<State, PyContext> {
  return {
    parse: parsePython,
    open(state, rng) {
      const renamed = new Set(state.renamed);
      const keptNames = new Map(state.keptNames);
      const underscored = new Set(state.underscored);
      const merged = new Set(state.merged);
      const bag = { name: state.bag };
      const edits = new Edits(state.source, state.root);
      const book = new PyNameBook(state.source, state.analysis, underscored);
      const ctx: PyContext = {
        ...state,
        edits,
        book,
        level: options.level,
        tuning: PY_TUNING[options.level],
        pools: POOLS[options.locale],
        pyPools: PY_POOLS[options.locale],
        rng,
        renamed,
        keptNames,
        merged,
        bag,
      };
      const close = (source: string, root: PyNode): State | 'syntax' => {
        const { facts, namesKept } = state;
        const earlier = { interface: state.interface, merged };
        const analyzed = analyze(source, root, facts, namesKept, earlier);
        if (!analyzed.ok) return 'syntax';
        return {
          ...state,
          source,
          root,
          analysis: analyzed.analysis,
          renamed,
          underscored,
          keptNames,
          merged,
          bag: bag.name,
        };
      };
      return { ctx, edits, close };
    },
  };
}

/** Rewrites one Python module into a mess that behaves the same. */
export function refuctorPython(input: string, options: RefuctorOptions): RefuctorResult {
  if (isGenerated(input, 'hash')) {
    const parsed = parsePython(input);
    if (!parsed.ok) return { ok: false, error: parsed.error };
    const runs = PY_PIPELINE[options.level].map(({ id }) => ({ id, changes: 0 }));
    return { ok: true, code: input, mode: 'module', runs, kept: 'generated' };
  }
  const facts = observeFile(options.languages?.python?.siblings);
  const result = refuctorModule(input, options, { path: SNIPPET, facts });
  if (!result.ok) return result;
  return { ok: true, code: result.code, mode: 'module', runs: result.runs };
}

/**
 * The file as it came in, before any transform, held for the transforms to replace, or why it
 * cannot be read.
 */
function startState(
  input: string,
  facts: ModuleFacts,
  namesKept: boolean,
): { state: State } | { ok: false; error: SyntaxProblem } {
  const parsed = parsePython(input);
  if (!parsed.ok) return { ok: false, error: parsed.error };
  const analyzed = analyze(parsed.source, parsed.root, facts, namesKept);
  if (!analyzed.ok) return { ok: false, error: analyzed.error };
  const state: State = {
    source: parsed.source,
    root: parsed.root,
    analysis: analyzed.analysis,
    renamed: new Set(),
    underscored: new Set(),
    bag: undefined,
    size: parsed.source.length,
    facts,
    interface: new Set(analyzed.analysis.module.variables.keys()),
    namesKept,
    keptNames: new Map(),
    merged: new Set(),
  };
  return { state };
}

/**
 * Rewrites one module of a project, or a snippet, into a mess that behaves the same. Renamed
 * functions of a file that reads function names get their names back at the end; if that cannot
 * be done for every one of them, the module is made again with all of them keeping their names.
 */
export function refuctorModule(
  input: string,
  options: RefuctorOptions,
  module: PyModule,
  namesKept = true,
): ModuleResult {
  // Nothing but `held` holds the tree of the file as it came in, so the tree goes as soon as a
  // transform leaves a new one: a big file's tree and analysis take hundreds of megabytes.
  const held = startState(input, module.facts, namesKept);
  if ('error' in held) return held;
  const random = new Rng(options.seed).fork(module.path);
  const steps = stepper(options);
  const { runs, failed } = runSteps(PY_PIPELINE[options.level], held, steps, {
    random,
    skip: options.skip,
    // A file whose names cannot be followed keeps them all.
    mayRun: (transform, state) => !state.analysis.blind || Boolean(transform.blindToScope),
  });
  if (held.state.keptNames.size > 0) {
    const outcome = step(keepNames, held.state, steps, random.fork('keep-names'));
    if ('failed' in outcome) return refuctorModule(input, options, module, false);
    held.state = outcome.state;
  }
  return { ok: true, code: held.state.source, runs, failed };
}
