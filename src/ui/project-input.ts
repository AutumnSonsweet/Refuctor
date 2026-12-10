/**
 * The ways a project reaches the page: a folder from the picker, a zip, or folders and files
 * dropped on it. Each one ends as the project's name and its files, without node_modules, .git,
 * what the system leaves in folders and what git leaves out, within the page's limits.
 */
import { GIT_INDEX, isGitignore, untrackedIgnored } from '../files/gitignore.ts';
import {
  type Entry,
  environmentsIn,
  isInEnvironment,
  isSkipped,
  isSystemJunk,
  PAGE_LIMITS,
  tally,
  topFolder,
} from '../files/project.ts';
import type { ZipProblem } from '../files/zip.ts';
import { TimeoutError } from '../workers/rpc.ts';
import { type Drop, isZip } from './drop.ts';
import type { ProjectApi } from './services.ts';

export interface Project {
  name: string;
  entries: readonly Entry[];
  /** Left out as git leaves them out: ignored, and not tracked. */
  ignored: readonly string[];
  /** Files of a zip left out because their names lead out of it. */
  outside?: readonly string[];
}

export type LoadProblem =
  | ZipProblem
  | 'zip-too-large'
  /** The engine worker took longer to unzip it than a project may take. */
  | 'unzip-too-slow'
  | 'too-many-to-walk'
  | 'empty'
  | 'unreadable';
export type Loaded = { ok: true; project: Project } | { ok: false; problem: LoadProblem };

/** A file of the project before it is read, with its path from the folder that was opened. */
interface Picked {
  path: string;
  file: File;
}

/** What was given: a zip, or files with their paths. */
export type Source = { kind: 'zip'; file: File } | { kind: 'files'; files: Promise<Picked[]> };

/** The name of loose files, which come in no folder. */
const LOOSE_NAME = 'project';

const keeps = (path: string) => !isSkipped(path) && !isSystemJunk(path);

/** The files a folder picker or a file input gave. */
export function picked(files: Iterable<File>): Source {
  const list = [...files];
  const [only] = list;
  // One zip on its own, not a folder that holds one.
  if (list.length === 1 && only && !only.webkitRelativePath && isZip(only)) {
    return { kind: 'zip', file: only };
  }
  return {
    kind: 'files',
    files: Promise.resolve(
      list.map((file) => ({ path: file.webkitRelativePath || file.name, file })),
    ),
  };
}

/**
 * What was dropped. Folders are walked without going into node_modules and the like or Python
 * environments, and of .git only the index is taken.
 */
export function dropped({ entries, files }: Drop): Source {
  if (entries.length === 0) return picked(files);
  const [only] = entries;
  const [file] = files;
  if (entries.length === 1 && only?.isFile && file && isZip(file)) return { kind: 'zip', file };
  return { kind: 'files', files: walk(entries) };
}

/**
 * How many files and folders a walk looks at before it gives up, however few it keeps: what git
 * leaves out is still listed, for the page to say how much, and a drop of a whole drive could go
 * on for minutes.
 */
export const WALK_LIMIT = 50_000;

/** A dropped folder holds more than the walk looks at. */
class TooManyToWalk extends Error {}

/**
 * What git leaves out of the folders walked, learnt as the walk goes: the index first, then each
 * .gitignore before the files beside and below it, which are all the rules that can apply to
 * them. Paths are the project's, without the one folder that was dropped, as loadFiles has them.
 */
class GitRules {
  private readonly rules: Entry[] = [];
  private index: Uint8Array | undefined;
  private leftOut: (path: string) => boolean = () => false;

  private readonly base: string;

  constructor(base: string) {
    this.base = base;
  }

  /** The project's path of a path in the walk. */
  own(path: string): string {
    return path.startsWith(this.base) ? path.slice(this.base.length) : path;
  }

  isIndex(path: string): boolean {
    return this.own(path) === GIT_INDEX;
  }

  learn(path: string, bytes: Uint8Array): void {
    if (this.isIndex(path)) this.index = bytes;
    else this.rules.push({ path: this.own(path), bytes });
    this.leftOut = untrackedIgnored(this.rules, this.index);
  }

  leavesOut(path: string): boolean {
    return this.leftOut(this.own(path));
  }
}

/**
 * The files of what was dropped, those git leaves out included, which loadFiles tells apart
 * again. It stops once it has one file more than the page takes that git does not leave out,
 * which is enough to refuse it, and fails with TooManyToWalk past WALK_LIMIT looked at. Once it
 * fails, the folders still being read go no further, and the files asked for that fail after it
 * are let go.
 */
async function walk(roots: readonly FileSystemEntry[]): Promise<Picked[]> {
  const [first] = roots;
  const git = new GitRules(roots.length === 1 && first?.isDirectory ? `${first.name}/` : '');
  const found: Promise<Picked>[] = [];
  let looked = 0;
  let kept = 0;
  let failed = false;
  const take = (entry: FileSystemFileEntry, path: string) => {
    const file = fileOf(entry).then((file) => ({ path, file }));
    // Awaited all together at the end, if the walk gets there.
    file.catch(() => undefined);
    found.push(file);
  };
  /** A file that says what git leaves out, read before anything it could leave out. */
  const learn = async (entry: FileSystemFileEntry, path: string) => {
    take(entry, path);
    git.learn(path, await bytesOf(await fileOf(entry)));
  };
  const visitAll = async (entries: readonly FileSystemEntry[], folder: string) => {
    looked += entries.length;
    if (looked > WALK_LIMIT) throw new TooManyToWalk();
    // A Python environment is left out whole.
    if (entries.some((e) => e.isFile && e.name === 'pyvenv.cfg') && folder !== '') return;
    const pathOf = (entry: FileSystemEntry) => (folder ? `${folder}/${entry.name}` : entry.name);
    for (const entry of entries) {
      const index = `${pathOf(entry)}/index`;
      if (isDirectoryEntry(entry) && entry.name === '.git' && git.isIndex(index)) {
        const file = await childFile(entry, 'index');
        if (file) await learn(file, index);
      }
    }
    for (const entry of entries) {
      if (isFileEntry(entry) && isGitignore(pathOf(entry)) && keeps(pathOf(entry)))
        await learn(entry, pathOf(entry));
    }
    await Promise.all(entries.map((entry) => visit(entry, pathOf(entry))));
  };
  const visit = async (entry: FileSystemEntry, path: string): Promise<void> => {
    // Past the limit the count is enough to refuse it: the rest need not be found.
    if (failed || kept > PAGE_LIMITS.files || entry.name === '.git') return;
    if (isFileEntry(entry)) {
      if (!keeps(path) || isGitignore(path)) return;
      take(entry, path);
      if (!git.leavesOut(path)) kept++;
    } else if (isDirectoryEntry(entry) && keeps(`${path}/`)) {
      await visitAll(await childrenOf(entry), path);
    }
  };
  try {
    await visitAll(roots, '');
  } catch (error) {
    failed = true;
    throw error;
  }
  return Promise.all(found);
}

const isFileEntry = (entry: FileSystemEntry): entry is FileSystemFileEntry => entry.isFile;
const isDirectoryEntry = (entry: FileSystemEntry): entry is FileSystemDirectoryEntry =>
  entry.isDirectory;

const fileOf = (entry: FileSystemFileEntry) =>
  new Promise<File>((resolve, reject) => entry.file(resolve, reject));

/** A file in a folder, or nothing when there is none. */
const childFile = (folder: FileSystemDirectoryEntry, name: string) =>
  new Promise<FileSystemFileEntry | undefined>((resolve) =>
    folder.getFile(
      name,
      {},
      (entry) => resolve(isFileEntry(entry) ? entry : undefined),
      () => resolve(undefined),
    ),
  );

/** A folder's entries. The browser hands them over in batches, until an empty one. */
async function childrenOf(folder: FileSystemDirectoryEntry): Promise<FileSystemEntry[]> {
  const reader = folder.createReader();
  const all: FileSystemEntry[] = [];
  for (;;) {
    const batch = await new Promise<FileSystemEntry[]>((resolve, reject) =>
      reader.readEntries(resolve, reject),
    );
    if (batch.length === 0) return all;
    all.push(...batch);
  }
}

/** How a zip is read: by the engine worker, for the job that opens it. */
export type Unzip = (file: File) => ReturnType<ProjectApi['unzip']>;

/** Reads what was given into a project, or says why it cannot. */
export async function load(source: Source, unzip: Unzip): Promise<Loaded> {
  try {
    return source.kind === 'zip'
      ? await loadZip(source.file, unzip)
      : await loadFiles(await source.files);
  } catch (error) {
    return { ok: false, problem: problemOf(error) };
  }
}

function problemOf(error: unknown): LoadProblem {
  if (error instanceof TooManyToWalk) return 'too-many-to-walk';
  if (error instanceof TimeoutError) return 'unzip-too-slow';
  return 'unreadable';
}

async function loadZip(file: File, unzip: Unzip): Promise<Loaded> {
  if (file.size > PAGE_LIMITS.zipBytes) return { ok: false, problem: 'zip-too-large' };
  const unzipped = await unzip(file);
  if (!unzipped.ok) return unzipped;
  if (unzipped.entries.length === 0) return { ok: false, problem: 'empty' };
  const name = unzipped.folder ?? file.name.replace(/\.zip$/i, '');
  const { entries, ignored, outside } = unzipped;
  return { ok: true, project: { name, entries, ignored, ...(outside.length ? { outside } : {}) } };
}

const bytesOf = async (file: File) => new Uint8Array(await file.arrayBuffer());

/**
 * How many files are asked their size at a time. Chromium and WebKit ask the system for each one
 * the first time, and wait for it: about half a millisecond a file, which for the files the page
 * takes would hold the page still for over a second in one go.
 */
const SIZES_AT_ONCE = 50;

/** How many files are read at a time: starting thousands of reads at once holds the page still too. */
const READS_AT_ONCE = 200;

/**
 * Lets the page paint and take input before going on: a task of its own, which a background tab
 * does not hold back as it does timers.
 */
function nextTask(): Promise<void> {
  return new Promise((resolve) => {
    const channel = new MessageChannel();
    channel.port1.onmessage = () => {
      channel.port1.close();
      resolve();
    };
    channel.port2.postMessage(undefined);
  });
}

async function loadFiles(files: readonly Picked[]): Promise<Loaded> {
  const environments = environmentsIn(files.map((f) => f.path));
  const { folder, items } = topFolder(
    files.filter((f) => keeps(f.path) && !isInEnvironment(f.path, environments)),
  );
  if (items.length === 0) return { ok: false, problem: 'empty' };
  // First the few files that say what git leaves out, then only the files it keeps.
  const indexFile = files.find((f) => f.path === (folder ? `${folder}/${GIT_INDEX}` : GIT_INDEX));
  const rules = await Promise.all(
    items
      .filter((f) => isGitignore(f.path))
      .map(async (f) => ({ path: f.path, bytes: await bytesOf(f.file) })),
  );
  const leftOut = untrackedIgnored(rules, indexFile && (await bytesOf(indexFile.file)));
  const kept = items.filter((f) => !leftOut(f.path));
  const count = tally(PAGE_LIMITS);
  for (const [i, { path, file }] of kept.entries()) {
    if (i > 0 && i % SIZES_AT_ONCE === 0) await nextTask();
    const over = count(path, file.size);
    if (over) return { ok: false, problem: over };
  }
  const entries: Entry[] = [];
  for (let i = 0; i < kept.length; i += READS_AT_ONCE) {
    if (i > 0) await nextTask();
    const slice = kept.slice(i, i + READS_AT_ONCE);
    entries.push(
      ...(await Promise.all(
        slice.map(async ({ path, file }) => ({ path, bytes: await bytesOf(file) })),
      )),
    );
  }
  const ignored = items.filter((f) => leftOut(f.path)).map((f) => f.path);
  return { ok: true, project: { name: folder ?? LOOSE_NAME, entries, ignored } };
}

/** The example project, as if it had been opened. */
export function exampleProject(name: string, files: Readonly<Record<string, string>>): Project {
  const encoder = new TextEncoder();
  const entries = Object.entries(files).map(([path, code]) => ({
    path,
    bytes: encoder.encode(code),
  }));
  return { name, entries, ignored: [] };
}
