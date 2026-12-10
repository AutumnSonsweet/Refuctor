/**
 * The Go engine: reads the code with tree-sitter, runs a level's transforms one after another,
 * each on the text the one before it left, and returns the result. Pure and synchronous like the
 * other engines, once the grammar is loaded (loadGo): the same input, options and seed always
 * give the same output.
 *
 * Each transform proves its own edits safe. As a second line of defence the file must read
 * cleanly again after every transform: a transform that throws or leaves code that does not is
 * left out, as if it had never run, and the result lists it as dropped.
 *
 * A file a tool generated, or a cgo file, comes back as it came (`hazards.ts`).
 */
import { POOLS } from '../pools/index.ts';
import { Rng } from '../random.ts';
import { type Failed, runSteps, type Stepper } from '../text/steps.ts';
import type { RefuctorOptions, RefuctorResult, SyntaxProblem, TransformRun } from '../types.ts';
import { type Analysis, analyze } from './analysis.ts';
import { Edits } from './edits.ts';
import type { KeptReason } from './hazards.ts';
import { GoNameBook } from './names.ts';
import { parseGo } from './parse.ts';
import { GO_POOLS } from './pools.ts';
import { GO_PIPELINE } from './transforms/index.ts';
import type { GoContext } from './transforms/types.ts';
import type { GoNode } from './tree.ts';
import { GO_TUNING } from './tuning.ts';

/** The name a pasted snippet goes by, which its random streams derive from. */
const SNIPPET = 'input.go';

/** What became of a file, and the transforms that failed in it. */
export type GoFileResult =
  | {
      ok: true;
      code: string;
      runs: TransformRun[];
      /** `detail`: for one that threw, what it threw (`ProjectResult.droppedIn`). */
      failed: Failed[];
      /** Why the file came back as it was, when it was left alone on purpose. */
      kept?: KeptReason;
    }
  | { ok: false; error: SyntaxProblem };

/** The file as one transform leaves it for the next. */
interface State {
  source: string;
  root: GoNode;
  analysis: Analysis;
  renamed: ReadonlySet<string>;
  /** The length of the file as it came in. */
  size: number;
  /** The names the package's other files declare at its top level. */
  packageNames: ReadonlySet<string>;
  /** The names they spell, when the package's top level may change (`PackageContext.words`). */
  packageWords: Words | undefined;
  /** The Go version the file is built with, when known. */
  goVersion: string | undefined;
  /** The name of the bag a transform put at the file's top level, once one has. */
  bag: string | undefined;
}

/** What a file of a package sees of the package's other files. */
export interface PackageContext {
  /** The names they declare at the package's top level, which this file sees too. */
  names: ReadonlySet<string>;
  /**
   * Whether any Go file of the project may read line numbers: a main package that logs with
   * file:line, or a helper that reads its caller's, may read this file's.
   */
  readsLines: boolean;
  /**
   * Every name they spell: a new name at the package's top level may be none of them, and a
   * declaration may leave the top level only if its name is none of them. Left out where that is
   * not known, as when one of them does not read, and where code the go command does not check
   * may reach the top level by its names (assembly, `//go:linkname`): then the top level keeps
   * every declaration as it is.
   */
  words?: Words;
  /** The Go version the file is built with, such as `1.22`, when known. */
  version?: string;
}

/** Names to look up, as a set of them is. */
export type Words = Pick<ReadonlySet<string>, 'has'>;

/** A file of a package nothing is known of: its top level stays as it is. */
const UNKNOWN: PackageContext = { names: new Set(), readsLines: false };

/** How a Go transform runs on a file, and what the file is after its edits. */
function stepper(options: RefuctorOptions): Stepper<State, GoContext> {
  return {
    parse: parseGo,
    open(state, rng) {
      const renamed = new Set(state.renamed);
      const bag = { name: state.bag };
      const edits = new Edits(state.source);
      const book = new GoNameBook(state.source, state.root, state.analysis);
      const ctx: GoContext = {
        ...state,
        edits,
        book,
        level: options.level,
        tuning: GO_TUNING[options.level],
        pools: POOLS[options.locale],
        goPools: GO_POOLS[options.locale],
        rng,
        renamed,
        bag,
      };
      const close = (source: string, root: GoNode): State => ({
        ...state,
        source,
        root,
        analysis: analyze(source, root),
        renamed,
        bag: bag.name,
      });
      return { ctx, edits, close };
    },
  };
}

/** Rewrites one Go file into a mess that behaves the same. */
export function refuctorGo(input: string, options: RefuctorOptions): RefuctorResult {
  // A snippet is a package of its own: no other file spells anything.
  const alone: PackageContext = {
    names: new Set(),
    readsLines: false,
    words: new Set(),
    ...(options.languages?.go?.version ? { version: options.languages.go.version } : {}),
  };
  const result = refuctorGoFile(input, options, SNIPPET, alone);
  if (!result.ok) return result;
  const kept = result.kept === 'generated' ? { kept: result.kept } : {};
  return { ok: true, code: result.code, mode: 'module', runs: result.runs, ...kept };
}

/**
 * Rewrites one file of a package, or a snippet, into a mess that behaves the same. `path` is
 * the file's path, which its random streams derive from; `pkg`, what it sees of the package's
 * other files. Left out, nothing is known of them, and its top level stays as it is.
 */
export function refuctorGoFile(
  input: string,
  options: RefuctorOptions,
  path: string,
  pkg: PackageContext = UNKNOWN,
): GoFileResult {
  const parsed = parseGo(input);
  if (!parsed.ok) return { ok: false, error: parsed.error };
  const analysis = analyze(parsed.source, parsed.root);
  const pipeline = GO_PIPELINE[options.level];
  if (analysis.kept) {
    const runs = pipeline.map(({ id }): TransformRun => ({ id, changes: 0 }));
    return { ok: true, code: parsed.source, runs, failed: [], kept: analysis.kept };
  }
  const held: { state: State } = {
    state: {
      source: parsed.source,
      root: parsed.root,
      analysis,
      renamed: new Set(),
      size: parsed.source.length,
      packageNames: pkg.names,
      packageWords: pkg.words,
      goVersion: pkg.version,
      bag: undefined,
    },
  };
  const { runs, failed } = runSteps(pipeline, held, stepper(options), {
    random: new Rng(options.seed).fork(path),
    skip: options.skip,
    // Code whose line numbers may be read keeps every line where it is.
    mayRun: (transform, state) =>
      !(transform.movesLines && (pkg.readsLines || state.analysis.readsLines)),
  });
  return { ok: true, code: held.state.source, runs, failed };
}
