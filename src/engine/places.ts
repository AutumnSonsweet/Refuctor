/**
 * Where a project's new files may go: a backup, a relay, a module that moved. Shared by the
 * engines.
 */
import { goEmbeds } from './go/layout.ts';
import type { ProjectFile, ProjectOptions, SharedPlaces } from './types.ts';

const folderOf = (path: string) => path.slice(0, Math.max(0, path.lastIndexOf('/')));

/**
 * Whether a new file must keep off a path, as `ProjectOptions.avoid` says: the path itself, or
 * a folder it is in, given as `folder/` (`/` for the whole project).
 */
export function isAvoided(avoid: ReadonlySet<string>, path: string): boolean {
  if (avoid.has(path)) return true;
  for (let dir = folderOf(path); ; dir = folderOf(dir)) {
    if (avoid.has(`${dir}/`)) return true;
    if (dir === '') return false;
  }
}

/**
 * What every engine of a project keeps to, from the project as it was given: what Go embeds, and
 * where no new file may go, the folders Go embeds files from among them. An engine run alone
 * keeps to the same.
 */
export function sharedPlaces(files: readonly ProjectFile[], options: ProjectOptions): SharedPlaces {
  const others = options.others ?? [];
  const embedded = goEmbeds(files, files.map((f) => f.path).concat(others));
  const folders = embedded.filter((path) => path.endsWith('/'));
  return {
    embedded: new Set(embedded),
    avoid: new Set([...(options.avoid ?? []), ...folders]),
    others,
  };
}

/** Where new files may go: none on a path in use in any case, or one a caller keeps clear. */
export class Places {
  private readonly avoid: ReadonlySet<string>;
  /** Every path in use, in lower case. */
  private readonly lower = new Set<string>();
  /** Every folder a path in use is in, in lower case and with its `/`, to how the paths spell it. */
  private readonly folders = new Map<string, Set<string>>();

  constructor(paths: Iterable<string>, avoid: ReadonlySet<string>) {
    this.avoid = avoid;
    for (const path of paths) this.take(path);
  }

  /**
   * The path itself, a file where it needs a folder or a folder where it needs a file, or a
   * folder on its way spelt in another case, which a case-insensitive file system would merge.
   */
  free(path: string): boolean {
    if (isAvoided(this.avoid, path)) return false;
    const lower = path.toLowerCase();
    if (this.lower.has(lower) || this.folders.has(`${lower}/`)) return false;
    for (let i = lower.indexOf('/'); i !== -1; i = lower.indexOf('/', i + 1))
      if (this.lower.has(lower.slice(0, i))) return false;
    for (let dir = folderOf(path); dir !== ''; dir = folderOf(dir)) {
      const spellings = this.folders.get(`${dir.toLowerCase()}/`);
      if (spellings && (spellings.size > 1 || !spellings.has(`${dir}/`))) return false;
    }
    return true;
  }

  take(path: string): void {
    this.lower.add(path.toLowerCase());
    for (let i = path.indexOf('/'); i !== -1; i = path.indexOf('/', i + 1)) {
      const folder = path.slice(0, i + 1);
      const key = folder.toLowerCase();
      const spellings = this.folders.get(key);
      if (spellings) spellings.add(folder);
      else this.folders.set(key, new Set([folder]));
    }
  }
}
