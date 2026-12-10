/**
 * Reads a project folder and writes the refuctored copy. The input folder is only ever read.
 *
 * The engine gets every UTF-8 text file, and Python in any encoding it declares: it edits the code
 * it knows and reads the rest for entries and names that hold files in place. Other files are
 * copied byte for byte, and symbolic links made again. Files git ignores are left out when the
 * folder is in a git work tree; otherwise every file is, except node_modules, .git, Python's
 * virtual environments and the caches `isSkipped` lists, even where git keeps them. The copy gets
 * node_modules folders of its own whose packages link to the original's, so the project's tests
 * can run in it while what they write stays in the copy unless it goes into those packages;
 * workspace packages link to their copies instead.
 *
 * Whether a link points into the project is decided by where it really leads, however it is
 * spelt, and nothing is written through a link: a file under a linked folder is not listed, and
 * every write checks that it lands inside the copy.
 */
import { execFile, spawn } from 'node:child_process';
import {
  chmod,
  copyFile,
  lstat,
  mkdir,
  readdir,
  readFile,
  readlink,
  realpath,
  rm,
  rmdir,
  stat,
  symlink,
  writeFile,
} from 'node:fs/promises';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { promisify } from 'node:util';
import { dirname as projectDir } from '../engine/project/paths.ts';
import type { FileResult, ProjectFile } from '../engine/types.ts';
import { findProgram } from '../executable.ts';
import { gitignored, isGitignore } from '../files/gitignore.ts';
import {
  engineReads,
  environmentsIn,
  isInEnvironment,
  isSkipped,
  readText,
  sourceOf,
  type TextFormat,
  textToWrite,
} from '../files/project.ts';
import { declaringUtf8, latin1, readDeclared } from '../files/python-coding.ts';
import { languageOf, projectLanguageOf } from '../languages.ts';
import { unchangedFiles } from '../verify/repair.ts';

const run = promisify(execFile);

/**
 * How a file the engine gets was stored, so it goes back the same way. `declared`: the bytes of
 * Python in an encoding it declares other than UTF-8, which go back as they were when the file
 * is unchanged; a changed one is written in UTF-8 and says so (`python-coding.ts`).
 */
interface Format extends TextFormat {
  mode: number;
  declared?: Uint8Array;
}

export interface Project {
  /** The text files the engine gets, by project path. */
  files: ProjectFile[];
  /** Every other file and link, copied as it is. The engine gets their paths only. */
  others: string[];
  /** Python among them in an encoding that cannot be read (`LanguageOptions`). */
  unreadable: ProjectFile[];
  formats: ReadonlyMap<string, Format>;
  /** Links that lead into the project, and the project path each leads to. */
  links: ReadonlyMap<string, string>;
  /** Whether git listed the files, so its ignore rules apply. */
  git: boolean;
}

const isManifest = (path: string) => /(?:^|\/)package\.json$/.test(path);
const toProjectPath = (path: string) => path.split(sep).join('/');

/** Where an absolute path lies inside a folder, relative to it, if it does. */
export function insideOf(root: string, path: string): string | undefined {
  const inside = relative(root, path);
  const outside = isAbsolute(inside) || inside === '..' || inside.startsWith(`..${sep}`);
  return outside ? undefined : inside;
}

/** Project paths of every file and link to copy, sorted, and whether git listed them. */
async function listFiles(root: string): Promise<{ paths: string[]; git: boolean }> {
  const listed = await gitFiles(root);
  // A folder a parent repository ignores lists as empty.
  const git = Boolean(listed?.length);
  const paths = git && listed ? listed : await walk(root);

  // git lists tracked files under a folder that has since become a link: writing them would
  // write through it.
  const linked = new Map<string, boolean>();
  const underLink = async (path: string) => {
    for (let dir = projectDir(path); dir !== ''; dir = projectDir(dir)) {
      let isLink = linked.get(dir);
      if (isLink === undefined) {
        isLink = (await lstat(join(root, dir)).catch(() => undefined))?.isSymbolicLink() ?? false;
        linked.set(dir, isLink);
      }
      if (isLink) return true;
    }
    return false;
  };

  const environments = environmentsIn(paths);
  const files = new Set<string>();
  for (const path of paths) {
    // Even when git does not ignore them.
    if (isSkipped(path) || isInEnvironment(path, environments) || (await underLink(path))) continue;
    // git lists a file once per side of a merge conflict, tracked files that are gone, and
    // submodules and nested repositories, which are folders.
    const found = await lstat(join(root, path)).catch(() => undefined);
    if (found?.isFile() || found?.isSymbolicLink()) files.add(path);
    else if (found?.isDirectory()) for (const nested of await walk(root, path)) files.add(nested);
  }
  return { paths: [...files].sort(), git };
}

/**
 * How git starts here: in the project's folder, with nothing its settings name run. A repository's
 * own settings may name a program for git to start when it reads the index (core.fsmonitor).
 */
const gitIn = (root: string) => ['-C', root, '-c', 'core.fsmonitor=false'];

async function gitFiles(root: string): Promise<string[] | undefined> {
  const git = findProgram('git');
  if (!git) return undefined;
  try {
    const { stdout } = await run(
      git,
      [...gitIn(root), 'ls-files', '--cached', '--others', '--exclude-standard', '-z'],
      { maxBuffer: 256 * 1024 * 1024 },
    );
    // A nested repository lists as its folder, with a slash on the end.
    return stdout
      .split('\0')
      .filter(Boolean)
      .map((path) => path.replace(/\/$/, ''));
  } catch {
    return undefined;
  }
}

/** Every file and link under the folder, but those in skipped folders and virtual environments. */
async function walk(root: string, dir = ''): Promise<string[]> {
  const out: string[] = [];
  const entries = await readdir(join(root, dir), { withFileTypes: true });
  if (dir !== '' && entries.some((entry) => entry.name === 'pyvenv.cfg')) return out;
  for (const entry of entries) {
    const path = dir ? `${dir}/${entry.name}` : entry.name;
    if (isSkipped(entry.name)) continue;
    if (entry.isDirectory()) out.push(...(await walk(root, path)));
    else if (entry.isFile() || entry.isSymbolicLink()) out.push(path);
  }
  return out;
}

/** The files of the project at `root`, read for the engine, and the rest to copy as it is. */
export async function readProject(root: string): Promise<Project> {
  const files: ProjectFile[] = [];
  const others: string[] = [];
  const unreadable: ProjectFile[] = [];
  const formats = new Map<string, Format>();
  const links = new Map<string, string>();
  const realRoot = await realpath(root);
  const { paths, git } = await listFiles(root);
  for (const path of paths) {
    const full = join(root, path);
    const info = await lstat(full);
    if (info.isSymbolicLink()) {
      const real = await realpath(full).catch(() => undefined);
      const inside = real === undefined ? undefined : insideOf(realRoot, real);
      if (inside !== undefined) links.set(path, toProjectPath(inside));
    }
    const bytes = info.isFile() && engineReads(path, info.size) ? await readFile(full) : undefined;
    // As Python reads it: in the encoding it declares, even where its bytes are UTF-8 too.
    const declared = bytes && languageOf(path) === 'python' ? readDeclared(bytes) : undefined;
    const text = declared ?? (bytes && readText(bytes));
    if (text === undefined) {
      others.push(path);
      if (bytes && languageOf(path) === 'python') unreadable.push({ path, code: latin1(bytes) });
      continue;
    }
    files.push({ path, code: text.code });
    formats.set(path, {
      ...text.format,
      mode: info.mode,
      ...(declared ? { declared: bytes } : {}),
    });
  }
  return { files, others, unreadable, formats, links, git };
}

/**
 * The scripts links lead to, and those in folders they lead to. Something finds them by a path
 * the engine cannot see, so they keep their place and their names, as entries do.
 */
export function linkedScripts(project: Project): string[] {
  const targets = [...project.links.values()];
  return project.files
    .map((f) => f.path)
    .filter((path) => projectLanguageOf(path))
    .filter((path) => targets.some((t) => t === '' || path === t || path.startsWith(`${t}/`)));
}

/** Of the paths given, which need not exist yet, those a commit of the project would lose. */
export type Ignored = (paths: readonly string[]) => Promise<string[]>;

/**
 * What says which paths a commit of the project would lose: git, when it listed the files, or
 * else the project's .gitignore files, read as the page reads them (`gitignore.ts`). Undefined
 * when there is neither.
 */
export async function ignoredIn(root: string, project: Project): Promise<Ignored | undefined> {
  if (project.git) return (paths) => ignoredPaths(root, paths);
  const rules = [...project.files.map((f) => f.path), ...project.others].filter(isGitignore);
  if (rules.length === 0) return undefined;
  const read = async (path: string) => ({ path, bytes: await readFile(join(root, path)) });
  const ignored = gitignored(await Promise.all(rules.map(read)));
  return async (paths) => paths.filter(ignored);
}

/** The paths git would ignore, of those given, which need not exist yet. */
function ignoredPaths(root: string, paths: readonly string[]): Promise<string[]> {
  const git = findProgram('git');
  if (paths.length === 0 || !git) return Promise.resolve([]);
  return new Promise((done) => {
    const child = spawn(git, [...gitIn(root), 'check-ignore', '--stdin', '-z'], {
      stdio: ['pipe', 'pipe', 'ignore'],
      windowsHide: true,
    });
    let out = '';
    child.stdout.setEncoding('utf8').on('data', (chunk: string) => {
      out += chunk;
    });
    // Exit code 1 means none is ignored; anything worse means git cannot tell.
    child.on('close', () => done(out.split('\0').filter(Boolean)));
    child.on('error', () => done([]));
    // git that stops early, outside a work tree, closes the pipe.
    child.stdin.on('error', () => {});
    child.stdin.end(paths.map((p) => `${p}\0`).join(''));
  });
}

/**
 * Copies the project into an empty folder and returns a writer that brings the copy in line
 * with a run's results: it writes what changed, and removes files an earlier run added or moved
 * that this one does not have. Files keep their line endings, byte order mark and mode.
 */
export async function copyProject(
  project: Project,
  from: string,
  to: string,
): Promise<(files: readonly FileResult[]) => Promise<void>> {
  await mkdir(to, { recursive: true });
  const realFrom = await realpath(from);
  const realTo = await realpath(to);
  for (const path of project.others) {
    await copyEntry(join(from, path), join(to, path), project.links.get(path), to);
  }
  await linkModules(project, from, to, realFrom);

  // Folders the original has, which stay even when a run moves every file out of one.
  const folders = new Set<string>();
  for (const path of [...project.others, ...project.files.map((f) => f.path)])
    for (let dir = projectDir(path); dir !== ''; dir = projectDir(dir)) folders.add(dir);

  /**
   * The file's place in the copy, once it is sure that no link on the way leads out of it: the
   * nearest folder on the way that exists must really be inside the copy.
   */
  const place = async (path: string) => {
    const target = join(to, path);
    for (let dir = dirname(target); ; dir = dirname(dir)) {
      const real = await realpath(dir).catch(() => undefined);
      if (real !== undefined) {
        if (insideOf(realTo, real) === undefined)
          throw new Error(`${path} would be written outside ${to}`);
        return target;
      }
    }
  };

  const sources = new Map(project.files.map((f) => [f.path, f.code]));
  /** The bytes to write for a file of a run. */
  const bytesOf = (file: Exclude<FileResult, { status: 'deleted' }>, format?: Format) => {
    if (!format?.declared) return Buffer.from(textToWrite(file, format));
    if (file.status === 'unchanged') return Buffer.from(format.declared);
    const code = declaringUtf8(sources.get(sourceOf(file)) ?? '', file.code);
    return Buffer.from(textToWrite({ ...file, code }, format));
  };

  let written = new Set<string>();
  const write = async (files: readonly FileResult[]) => {
    const wanted = new Map<string, { bytes: Buffer; mode: number | undefined }>();
    for (const file of files) {
      if (file.status === 'deleted') continue;
      const format = project.formats.get(sourceOf(file));
      const mode = file.status === 'added' ? undefined : format?.mode;
      wanted.set(file.path, { bytes: bytesOf(file, format), mode });
    }
    for (const path of written) {
      if (wanted.has(path)) continue;
      await rm(await place(path), { force: true });
      await prune(to, projectDir(path), folders);
    }
    for (const [path, { bytes, mode }] of wanted) {
      // Compared with what is there, since the project's tests may have written to it.
      if ((await readFile(join(to, path)).catch(() => undefined))?.equals(bytes)) continue;
      const target = await place(path);
      await mkdir(dirname(target), { recursive: true });
      await writeFile(target, bytes);
      // Scripts run directly need their executable bits; the owner must still be able to write.
      if (mode !== undefined && mode & 0o111 && process.platform !== 'win32')
        await chmod(target, (mode & 0o777) | 0o200);
    }
    written = new Set(wanted.keys());
  };
  await write(unchangedFiles(project.files));
  return write;
}

/** Removes folders a run created and left empty, up to the first one the original has. */
async function prune(root: string, dir: string, keep: ReadonlySet<string>): Promise<void> {
  for (; dir !== '' && !keep.has(dir); dir = projectDir(dir)) {
    try {
      await rmdir(join(root, dir));
    } catch {
      return;
    }
  }
}

/**
 * Copies a file, or makes a link again. A link that leads into the project, `inside` it, then
 * leads to the same place in the copy, by a relative path; any other keeps what it says.
 */
async function copyEntry(
  source: string,
  target: string,
  inside: string | undefined,
  to: string,
): Promise<void> {
  await mkdir(dirname(target), { recursive: true });
  if (!(await lstat(source)).isSymbolicLink()) return copyFile(source, target);
  const link =
    inside === undefined
      ? await readlink(source)
      : relative(dirname(target), join(to, inside)) || '.';
  const linked = await stat(source).catch(() => undefined);
  try {
    await symlink(link, target, linked?.isDirectory() ? 'dir' : 'file');
  } catch (error) {
    // Windows needs a privilege for symbolic links: a folder can take a junction instead, and a
    // file can be copied. A link to nothing cannot be copied.
    if (!linked) throw error;
    if (linked.isDirectory()) await symlink(resolve(dirname(target), link), target, 'junction');
    else await copyFile(source, target);
  }
}

/** Dot entries in node_modules worth linking: the rest are caches tools write to. */
const LINKED_DOT_ENTRIES = new Set(['.bin', '.pnpm']);

/**
 * Gives the copy a node_modules folder wherever the original has one next to a package.json,
 * each package in it a link to the original's. A package that leads into the project itself, as
 * a workspace package does, links to its copy instead, so it gets the refuctored code too.
 */
async function linkModules(
  project: Project,
  from: string,
  to: string,
  realFrom: string,
): Promise<void> {
  const dirs = new Set(['']);
  for (const { path } of project.files) if (isManifest(path)) dirs.add(projectDir(path));
  for (const dir of dirs) {
    const source = join(from, dir, 'node_modules');
    if (!(await stat(source).catch(() => undefined))?.isDirectory()) continue;
    await linkEntries(source, join(to, dir, 'node_modules'), realFrom, to, true);
  }
}

async function linkEntries(
  source: string,
  target: string,
  realFrom: string,
  to: string,
  top: boolean,
): Promise<void> {
  // Made here and nowhere else, so nothing can be in the way: a link there would be written
  // through.
  await mkdir(dirname(target), { recursive: true });
  await mkdir(target);
  for (const name of await readdir(source)) {
    if (name.startsWith('.') && !(top && LINKED_DOT_ENTRIES.has(name))) continue;
    const entry = join(source, name);
    // A scope folder holds packages, each linked on its own.
    if (top && name.startsWith('@') && (await lstat(entry)).isDirectory()) {
      await linkEntries(entry, join(target, name), realFrom, to, false);
      continue;
    }
    const real = await realpath(entry).catch(() => undefined);
    if (!real) continue;
    if (!(await stat(real)).isDirectory()) {
      await copyFile(real, join(target, name));
      continue;
    }
    const inside = insideOf(realFrom, real);
    // Packages the project keeps in node_modules, as pnpm does, are linked like any other.
    const local = inside !== undefined && !inside.split(sep).includes('node_modules');
    // A junction needs no special rights on Windows; elsewhere the type is ignored.
    await symlink(local ? join(to, inside) : entry, join(target, name), 'junction');
  }
}

/**
 * Takes a copy away again, when the run stops short: everything in the folder, which
 * `isEmptyFolder` found empty before the copy, and the folder itself when the copy made it. A link
 * in it goes, never what it leads to, such as the project's node_modules. False when some of it
 * could not be removed, as when a process still has a file or folder in it open.
 */
export async function removeCopy(path: string, made: boolean): Promise<boolean> {
  // Windows holds on to a file for a moment after the process that had it open ended.
  const all = { recursive: true, force: true, maxRetries: 5, retryDelay: 100 };
  try {
    if (made) await rm(path, all);
    else for (const name of await readdir(path)) await rm(join(path, name), all);
    return true;
  } catch {
    return false;
  }
}

/** True when the folder does not exist or holds nothing. */
export async function isEmptyFolder(path: string): Promise<boolean> {
  try {
    return (await readdir(path)).length === 0;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'ENOENT';
  }
}
