import type { NodePath } from '@babel/traverse';
import type * as t from '@babel/types';
import type { Pools } from '../pools/types.ts';
import type { UnusedOption } from '../project/unused-checks.ts';
import type { Rng } from '../random.ts';
import type { Tuning } from '../tuning.ts';
import type { FileRole, SourceMode, Syntax, TransformId } from '../types.ts';
import type { PageReach } from './shared/scope-rules.ts';

/** What every file of a run shares. */
export interface ProjectState {
  /**
   * Every identifier spelled in any JavaScript file of the project, plus every global name a
   * transform has taken since. A new global must stay out of it.
   */
  readonly globals: Set<string>;
  /** How the page reaches the top of its classic scripts, read before any transform ran. */
  readonly reach: PageReach;
  /**
   * Files that may run before their own top level has: part of an import cycle, or unsure.
   * Worked out again after a transform adds or moves files.
   */
  cyclic: ReadonlySet<string>;
  /** The name of the global bag, once a transform has chosen it, so every file shares one. */
  bag?: string;
  /**
   * Whether some file captures the stack where it runs (`capturesStack`): the trace names the
   * functions of every file it passes through, so no file's may change.
   */
  readonly stackCaptured: boolean;
}

export interface TransformContext {
  readonly file: t.File;
  /**
   * A path to the program with scopes rebuilt for this transform, so its bindings match what
   * earlier transforms left behind. They are built when first read, which a transform does
   * before it edits anything; a transform that needs no scopes never pays for them. They go
   * stale as the transform edits nodes directly; one that needs them again afterwards calls
   * programPath() itself.
   */
  readonly program: NodePath<t.Program>;
  readonly mode: SourceMode;
  /**
   * TypeScript. What a transform writes must type-check, so new code carries types where
   * TypeScript cannot infer them, and code whose types a rewrite would lose is left alone.
   */
  readonly typed: boolean;
  /**
   * What tsc refuses in this file of names nobody reads, by the project's configs: a transform
   * leaves no such name behind, or gives it a name tsc lets go unread, such as `_flag` for a
   * parameter. Empty for a snippet.
   */
  readonly refused: ReadonlySet<UnusedOption>;
  /** Where the file sits in its project. */
  readonly path: string;
  readonly role: FileRole;
  /** How far the level goes (`tuning.ts`). */
  readonly tuning: Tuning;
  /** Length of the file as it came in, for transforms that grow it. */
  readonly size: number;
  readonly pools: Pools;
  readonly rng: Rng;
  readonly project: ProjectState;
  /** Declaring identifiers that an earlier rename gave a new name. */
  readonly renamed: WeakSet<t.Identifier>;
  /** Declaring identifiers whose names a transform chose on purpose. Renames leave them alone. */
  readonly fixed: WeakSet<t.Identifier>;
  /**
   * Declaring identifiers at the top of a classic script that have an alias under their first
   * name, each with the name the alias reads, which follows the binding's later names.
   */
  readonly aliased: WeakMap<t.Identifier, t.Identifier>;
}

/**
 * One behaviour-preserving rewrite. `run` mutates the tree in place and returns how many places
 * it changed.
 *
 * The rules every transform keeps:
 * - It rewrites only code it can prove keeps its behaviour, and skips everything else. Parsing
 *   the result again and the verifier's runs are a safety net, not the plan.
 * - Every random choice comes from `ctx.rng`, in a fixed order: one extra draw changes everything
 *   after it, so the same seed must always mean the same output.
 * - New names come from a NameBook, which refuses any name that could capture or hide another.
 * - Names a transform picks on purpose go into `ctx.fixed`, so later renames keep them.
 * - It gives a binding another name, or sends a function's calls elsewhere, only as the scope
 *   rules allow (`rulesFor` in shared/scope-rules.ts).
 *
 * Some state outlives a call to `run`, kept by node or by context rather than passed around:
 * - Babel keeps the scopes it built for a program's paths in `traverse.cache`, which
 *   `allBindings` reads; `ctx.program` builds them again for each transform.
 * - The scope rules and the TypeScript facts they read are worked out once per context, before
 *   the transform edits anything, and hold for its whole run. Which functions may recurse is
 *   worked out once per file, before god-function merges any (shared/scope-rules.ts). How the
 *   page reaches the top of its classic scripts is read once per run, before any transform
 *   (`project.reach`).
 * - The bag's name, once declared in a file, is kept by file (shared/bag.ts), so the transforms
 *   that use the bag declare it once.
 */
export interface Transform {
  readonly id: TransformId;
  /**
   * Set when the transform cannot change behaviour even where bindings are hidden: eval, with and
   * new Function make a file's bindings unknowable, and every other transform skips such a file.
   */
  readonly blindToScope?: true;
  /**
   * Set when the transform only renames bindings and puts comments above statements, and adds
   * no statement but at the end of the program: then its changes can be made in the source's own
   * text, which keeps the file's layout (`print-edits.ts`).
   */
  readonly textual?: true;
  run(ctx: TransformContext): number;
}

/** A JavaScript file of a run, as transforms that work on the whole project see it. */
export interface ProjectUnit {
  /** Where it sits now. */
  readonly path: string;
  /** Where it was in the input; undefined for a file a transform added. */
  readonly input: string | undefined;
  readonly file: t.File;
  /** How it parses: JavaScript, TypeScript or TSX. */
  readonly syntax: Syntax;
  readonly mode: SourceMode;
  readonly role: FileRole;
  /**
   * Uses eval, with or new Function, or has a TypeScript namespace with values in it, whose
   * names are also properties of the namespace. Only transforms blind to scope touch it.
   */
  readonly dynamic: boolean;
}

export interface ProjectContext {
  /** How far the level goes (`tuning.ts`). */
  readonly tuning: Tuning;
  readonly pools: Pools;
  /** The code files that parsed, added ones included, in a fixed order. */
  readonly units: readonly ProjectUnit[];
  /** Every path the project uses now, code or not: a new file must not take one. */
  readonly paths: ReadonlySet<string>;
  /** Entry files, by input path. They keep their place. */
  readonly entries: ReadonlySet<string>;
  /** Every other text file, by path: code that did not parse, and declaration files. */
  readonly texts: ReadonlyMap<string, string>;
  /** Some file that could load modules was not given as text, so what it loads is unknown. */
  readonly unseenLoads: boolean;
  /** Paths a new file must not take though no file is there, as ProjectOptions.avoid says. */
  readonly avoid: ReadonlySet<string>;
  /** What Go embeds (`SharedPlaces.embedded`). */
  readonly embedded: ReadonlySet<string>;
  /** Marks a file the transform edited, so it is printed again. */
  changed(unit: ProjectUnit): void;
  move(unit: ProjectUnit, to: string): void;
  /** Adds a file made for `anchor`, an input path, which owns it when a check blames it. */
  add(path: string, file: t.File, anchor: string): void;
}

/** What a project transform will do: the anchors to visit, in order, and the work for each. */
interface ProjectPlan {
  readonly anchors: readonly string[];
  /** Acts for one anchor and returns how many changes it made. */
  apply(anchor: string, rng: Rng): number;
}

/**
 * A rewrite of the project's layout: files that move, or new files. It looks the project over
 * once, then works one anchor at a time, an input file it acts for, so a failure is pinned on
 * that file and leaving the transform out of it works the way it does for a transform of single
 * files. Each anchor gets its own random stream. The rules on Transform hold here too.
 */
export interface ProjectTransform {
  readonly id: TransformId;
  plan(ctx: ProjectContext): ProjectPlan;
}

/** Whether a transform's changes can be made in the source's own text (`Transform.textual`). */
export function isTextual(transform: Transform | ProjectTransform): boolean {
  return !isProjectTransform(transform) && transform.textual === true;
}

export function isProjectTransform(
  transform: Transform | ProjectTransform,
): transform is ProjectTransform {
  return 'plan' in transform;
}
