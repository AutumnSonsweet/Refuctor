/**
 * A project's files as bytes, for the command line and the page alike: which ones are left out,
 * which ones the engine gets as text, and what to write back for each file of a run.
 */
import type { FileResult, ProjectFile, ProjectResult } from '../engine/types.ts';
import { projectLanguageOf } from '../languages.ts';
import { type LineChanges, lineChanges } from './diff.ts';

/**
 * Never copied: node_modules and Python's virtual environments are installed again, .git is not
 * part of the project, and the rest is what Python and its tools write as they run: bytecode,
 * the caches of pytest, mypy, ruff, Hypothesis and pytype, the environments tox and nox make,
 * and the metadata of a package installed from its folder.
 */
const SKIPPED = new Set([
  'node_modules',
  '.git',
  '.venv',
  '__pycache__',
  '.pytest_cache',
  '.mypy_cache',
  '.ruff_cache',
  '.hypothesis',
  '.pytype',
  '.tox',
  '.nox',
]);
/** Text files larger than this are copied without the engine reading them, code and pages aside. */
const TEXT_LIMIT = 1024 * 1024;

export const isSkipped = (path: string) =>
  path.split('/').some((part) => SKIPPED.has(part) || part.endsWith('.egg-info'));

/**
 * The folders that hold a Python virtual environment, whatever their names, with a slash on the
 * end: each has a pyvenv.cfg. Nothing in them is copied either.
 */
export function environmentsIn(paths: readonly string[]): string[] {
  return paths.flatMap((path) => {
    const folder = path.match(/^(.+\/)pyvenv\.cfg$/)?.[1];
    return folder === undefined ? [] : [folder];
  });
}

/** Whether a path is in one of the folders `environmentsIn` found. */
export const isInEnvironment = (path: string, environments: readonly string[]) =>
  environments.some((folder) => path.startsWith(folder));

/**
 * Files the system leaves behind in folders and zips, which no project means to have: macOS
 * writes `._` files beside every file it copies to a drive or share that is not its own.
 */
export const isSystemJunk = (path: string) =>
  /(?:^|\/)(?:__MACOSX\/|\._[^/]*$|\.DS_Store$|Thumbs\.db$|desktop\.ini$)/i.test(path);

/** A file of a project as it came in, from a folder or a zip: its path in the project and its bytes. */
export interface Entry {
  path: string;
  bytes: Uint8Array;
  /** Its Unix mode, kind and permissions, when a zip says. */
  mode?: number;
}

/** A symbolic link, whose bytes are the path it points to. */
export const isLink = (mode: number | undefined) =>
  mode !== undefined && (mode & 0o170000) === 0o120000;

/** The one folder every path is in, if there is one, and the items with their paths inside it. */
export function topFolder<T extends { path: string }>(
  items: readonly T[],
): { folder?: string; items: T[] } {
  const first = items[0]?.path.split('/')[0];
  const prefix = `${first}/`;
  if (first === undefined || !items.every((item) => item.path.startsWith(prefix))) {
    return { items: [...items] };
  }
  return {
    folder: first,
    items: items.map((item) => ({ ...item, path: item.path.slice(prefix.length) })),
  };
}

/**
 * The most the page takes, not counting what is left out: a phone has to hold all of it, and the
 * engine has to get through the code, at some 15 seconds a megabyte on a desktop, Go at 5 to 15,
 * and Python at 10 to 30, more the first time, as each of its transforms reads the file again. A
 * zip is read whole first, node_modules and all.
 */
export const PAGE_LIMITS = {
  files: 3000,
  bytes: 30 * 1024 * 1024,
  /** Code in every language the engine reads, Python included. */
  codeBytes: 2 * 1024 * 1024,
  pythonBytes: 512 * 1024,
  zipBytes: 256 * 1024 * 1024,
};

export type Limits = typeof PAGE_LIMITS;
export type LimitProblem = 'too-many' | 'too-large' | 'too-much-code' | 'too-much-python';

/** Adds up files one at a time against the limits, and says which one the last file went over. */
export function tally(limits: Limits): (path: string, size: number) => LimitProblem | undefined {
  let files = 0;
  let bytes = 0;
  let code = 0;
  let python = 0;
  return (path, size) => {
    files++;
    bytes += size;
    const language = projectLanguageOf(path);
    if (language) code += size;
    if (language === 'python') python += size;
    if (files > limits.files) return 'too-many';
    if (bytes > limits.bytes) return 'too-large';
    if (code > limits.codeBytes) return 'too-much-code';
    return python > limits.pythonBytes ? 'too-much-python' : undefined;
  };
}

/** Whether the engine gets the file's text, when it is text: code, manifests and pages always. */
export function engineReads(path: string, size: number): boolean {
  return (
    size <= TEXT_LIMIT ||
    projectLanguageOf(path) !== undefined ||
    /(?:^|\/)package\.json$|\.html?$/i.test(path)
  );
}

/** How a text file was stored, so that a changed file goes back the same way. */
export interface TextFormat {
  crlf: boolean;
  bom: boolean;
}

const utf8 = new TextDecoder('utf-8', { fatal: true });
const BOM = String.fromCharCode(0xfeff);

/** The file's text, without a byte order mark, and how it was stored, when it is UTF-8 text. */
export function readText(bytes: Uint8Array): { code: string; format: TextFormat } | undefined {
  let code: string;
  try {
    code = utf8.decode(bytes);
  } catch {
    return undefined;
  }
  if (code.includes('\0')) return undefined;
  const bom = bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf;
  return { code, format: { crlf: code.includes('\r\n'), bom } };
}

/** The input file a file of a run comes from: itself, or the one it was moved from or made for. */
export function sourceOf(file: FileResult): string {
  return file.status === 'moved' || file.status === 'added' ? file.from : file.path;
}

/**
 * Lines removed and added in each file a run changed, by its path after the run. A new file is
 * all added lines, even one that copies another.
 */
export function changedLines(
  files: readonly ProjectFile[],
  result: ProjectResult,
): Record<string, LineChanges> {
  const texts = new Map(files.map((f) => [f.path, f.code]));
  const lines: Record<string, LineChanges> = {};
  for (const file of result.files) {
    if (file.status === 'deleted' || file.status === 'unchanged') continue;
    const before = file.status === 'added' ? '' : (texts.get(sourceOf(file)) ?? '');
    lines[file.path] = lineChanges(before, file.code);
  }
  return lines;
}

/**
 * The text to write for a file of a run, stored like the file it comes from. The engine prints
 * \n, so a file it printed takes back that file's line endings; an unchanged one is as it was.
 */
export function textToWrite(
  file: Exclude<FileResult, { status: 'deleted' }>,
  format: TextFormat | undefined,
): string {
  const code =
    file.status !== 'unchanged' && format?.crlf ? file.code.replace(/\r?\n/g, '\r\n') : file.code;
  return format?.bom ? BOM + code : code;
}
