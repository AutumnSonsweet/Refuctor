/**
 * What an engine of a project made of its files, written down as it goes: each file as it comes
 * out, the files it adds, the transforms it left out of a file, the files that did not parse, and
 * how many changes each transform made. Shared by the engines of the languages that load on
 * their own.
 */
import type { Failed } from './text/steps.ts';
import type {
  FileResult,
  ProjectFile,
  ProjectResult,
  SyntaxProblem,
  TransformId,
  TransformRun,
} from './types.ts';

/** In order of their paths, as a project's files and lists of them are. */
export const byPath = (a: { path: string }, b: { path: string }) =>
  a.path < b.path ? -1 : a.path > b.path ? 1 : 0;

type Added = Extract<FileResult, { status: 'added' }>;

export class ProjectLedger {
  private readonly files: FileResult[] = [];
  private readonly added: FileResult[] = [];
  private readonly droppedIn: ProjectResult['droppedIn'] = [];
  private readonly skippedFiles: ProjectResult['skipped'] = [];
  private readonly changes = new Map<TransformId, number>();

  /** Adds `n` to the changes a transform made. */
  count(id: TransformId, n: number): void {
    this.changes.set(id, (this.changes.get(id) ?? 0) + n);
  }

  /** A file as it came. */
  keep({ path, code }: ProjectFile): void {
    this.files.push({ status: 'unchanged', path, code });
  }

  /** What became of a file of the project. */
  put(file: FileResult): void {
    this.files.push(file);
  }

  /** A file the engine made. */
  add(file: Omit<Added, 'status'>): void {
    this.added.push({ status: 'added', ...file });
  }

  /** The transforms left out of a file: those the caller asked, then those that failed in it. */
  dropped(path: string, asked: readonly TransformId[], failed: readonly Failed[]): void {
    for (const id of asked) this.droppedIn.push({ path, id, reason: 'asked' });
    for (const failure of failed) this.droppedIn.push({ path, ...failure });
  }

  /** A file that did not parse. */
  skipped(path: string, error: SyntaxProblem): void {
    this.skippedFiles.push({ path, error });
  }

  /** The project's result: `ids`, the level's transforms, `left` the ones left out everywhere. */
  finish(ids: readonly TransformId[], left: ReadonlySet<TransformId>): ProjectResult {
    return {
      files: [...this.files, ...this.added].sort(byPath),
      runs: ids.map(
        (id): TransformRun => ({
          id,
          changes: this.changes.get(id) ?? 0,
          ...(left.has(id) ? { dropped: true as const } : {}),
        }),
      ),
      droppedIn: this.droppedIn,
      skipped: this.skippedFiles.sort(byPath),
    };
  }
}
