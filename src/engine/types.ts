import type { LanguageId } from '../languages.ts';
import { GO_IDS, type GoId } from './go/ids.ts';
import { PYTHON_IDS, type PythonId } from './python/ids.ts';
import {
  SCRIPT_TRANSFORM_IDS,
  type ScriptTransformId,
  TYPESCRIPT_TRANSFORM_IDS,
} from './transforms/ids.ts';

export {
  SCRIPT_TRANSFORM_IDS,
  type ScriptTransformId,
  TYPESCRIPT_TRANSFORM_IDS,
} from './transforms/ids.ts';

/** The languages this engine reads: Babel parses both, and every transform works on its tree. */
export type ScriptLanguage = Extract<LanguageId, 'javascript' | 'typescript'>;

/** How a file is read: JavaScript with JSX, TypeScript, or TypeScript with JSX. */
export type Syntax = 'js' | 'ts' | 'tsx';

/** The four levels, from mild to unbearable. Each one includes everything before it. */
export const LEVELS = ['intern', 'contractor', 'legacy', 'summit'] as const;
export type Level = (typeof LEVELS)[number];

export type Locale = 'zh' | 'en';

/** Every transform of every engine, each declared by its engine (`ids.ts`). */
export type TransformId = ScriptTransformId | PythonId | GoId;

/**
 * Every transform of every engine, once each: JavaScript's and TypeScript's in the order they are
 * declared, then those the other engines have as well, in the order they declare them.
 */
export const TRANSFORM_IDS: readonly TransformId[] = [
  ...new Set<TransformId>([
    ...SCRIPT_TRANSFORM_IDS,
    ...TYPESCRIPT_TRANSFORM_IDS,
    ...PYTHON_IDS,
    ...GO_IDS,
  ]),
];

export interface RefuctorOptions {
  level: Level;
  /** Same source, level, locale and seed always give the same output. */
  seed: number;
  /** Picks the flavour of names and comments. */
  locale: Locale;
  /** Transforms to leave out, for example after verification blamed one of them. */
  skip?: readonly TransformId[];
  /** What only one language's engine reads. */
  languages?: LanguageOptions;
}

/** What only one language's engine reads, by its language. */
interface LanguageOptions {
  python?: {
    /**
     * A file's: the names of the files and folders beside it where it runs, its own among them,
     * when it is a file on disk. Python finds a module there before the standard library's.
     */
    siblings?: readonly string[];
    /**
     * A project's: Python among the others (`ProjectOptions.others`) in an encoding that cannot
     * be decoded, as Latin-1 reads it. Copied as it is, it may name anything, so every word in it
     * is kept.
     */
    unreadable?: readonly ProjectFile[];
  };
  go?: {
    /**
     * A project's: the Go files the go command builds on this machine, when known. Then only
     * those change.
     */
    compiled?: ReadonlySet<string>;
    /**
     * A file's: the Go version it is built with, such as `1.22`, when known: its module's, or
     * else the toolchain's that checks it. A project's files go by their modules' go.mod.
     */
    version?: string;
  };
}

export interface TransformRun {
  id: TransformId;
  /** How many places the transform changed. Zero means it found nothing it could safely do. */
  changes: number;
  /** Left out: listed in options.skip, or it failed and the run was repeated without it. */
  dropped?: true;
}

export type SourceMode = 'module' | 'script';

export interface SyntaxProblem {
  message: string;
  line?: number;
  column?: number;
}

export type RefuctorResult =
  | {
      ok: true;
      code: string;
      mode: SourceMode;
      runs: TransformRun[];
      /** Why the code came back as it was, when it was left alone on purpose (`generated.ts`). */
      kept?: 'generated';
    }
  | { ok: false; error: SyntaxProblem };

/** One file of a project. Paths are relative to the project root and use forward slashes. */
export interface ProjectFile {
  path: string;
  code: string;
}

/**
 * What a file is to the rest of the project. An entry's location and exported names are public:
 * package entry points and scripts a page loads. Tests may change like any other file.
 */
export type FileRole = 'entry' | 'test' | 'internal';

export interface ProjectOptions extends RefuctorOptions {
  /** Entry files. When left out they are read from package.json and HTML files in the project. */
  entries?: readonly string[];
  /** Transforms to leave out of single files, by path, for example after a test blamed them. */
  skipIn?: Readonly<Record<string, readonly TransformId[]>>;
  /**
   * Paths of the project's other files, whose text the engine is not given: images, or text in
   * an encoding it cannot read. No file moves or appears where it would clash with one, and when
   * one could load modules, as a script in another encoding could, no file moves or appears at
   * all, since what it loads is unknown.
   */
  others?: readonly string[];
  /**
   * Paths where nothing is but no file may move to or appear at either: ones git would ignore,
   * say, which a commit of the result would lose. One that ends in `/` is a folder that no file
   * may move to or appear anywhere in (`/` the whole project), as the folders Go embeds.
   */
  avoid?: readonly string[];
  /** Hears what the engine is doing on a run that takes a while. */
  progress?: (step: EngineStep) => void;
}

/**
 * What the engine is doing. `again`: the transforms in `left` threw in or broke the files named,
 * and the run starts over without them there. `left-out`: a transform that works on the whole
 * project failed, and the run goes on without it in every file.
 */
export type EngineStep =
  | { kind: 'again'; left: readonly { id: TransformId; path: string }[] }
  | { kind: 'left-out'; id: TransformId };

/**
 * What happened to one file. JavaScript that no transform touched comes back byte for byte, and
 * so does every other kind of file.
 */
export type FileResult =
  | { status: 'unchanged'; path: string; code: string }
  | { status: 'modified'; path: string; code: string }
  /**
   * `from`: the input file it was made for, the one it copies or the one whose import it relays;
   * `by`: the transform that made it.
   */
  | { status: 'added'; path: string; from: string; by: TransformId; code: string }
  | { status: 'moved'; path: string; from: string; code: string }
  | { status: 'deleted'; path: string };

/** Why a transform was left out of a file: the caller asked, it threw, or it broke the syntax. */
export type DropReason = 'asked' | 'threw' | 'syntax';

export interface ProjectResult {
  /** Every file of the project after the run, deleted ones included, sorted by path. */
  files: FileResult[];
  /** Every transform of the level with its changes summed over all files. */
  runs: TransformRun[];
  /**
   * Transforms left out of single files, and why. `detail`: for one that threw, what it threw,
   * its stack where it has one (the message first), for a bug report.
   */
  droppedIn: { path: string; id: TransformId; reason: DropReason; detail?: string }[];
  /** Code files that did not parse. They are left as they were. */
  skipped: { path: string; error: SyntaxProblem }[];
}

/**
 * What every engine of a project keeps to, worked out once from the project as it was given
 * (`sharedPlaces`). An engine reads these here, and not in its options.
 */
export interface SharedPlaces {
  /**
   * What Go embeds (`goEmbeds`), spelt as `ProjectOptions.avoid` spells paths: data to the
   * program, which stays exactly as it is.
   */
  readonly embedded: ReadonlySet<string>;
  /**
   * Where no new file may go (`ProjectOptions.avoid`), and the folders Go embeds files from,
   * where a new file would be embedded too.
   */
  readonly avoid: ReadonlySet<string>;
  /**
   * The paths of the project's other files (`ProjectOptions.others`), and the paths the engines
   * before this one added files at or moved files to.
   */
  readonly others: readonly string[];
}

/**
 * The engine of a language that loads on its own, for a project's files in that language: it
 * messes those up and returns every other file as it came.
 */
export type ProjectEngine = (
  files: readonly ProjectFile[],
  options: ProjectOptions,
  shared: SharedPlaces,
) => ProjectResult;

/** The languages whose engines load on their own: every one but JavaScript and TypeScript. */
export type OwnLanguage = Exclude<LanguageId, ScriptLanguage>;

/** The engines of the languages that load on their own, for a project with files in them. */
export type LanguageEngines = Partial<Record<OwnLanguage, ProjectEngine>>;
