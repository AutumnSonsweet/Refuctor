/**
 * What a project's paths say of its Go before any Go is read: which files the go command builds,
 * which modules they are in, and what its `//go:embed` directives may embed. The Go engine
 * (`project.ts`), every engine of a project (`../index.ts`), the command line's checks and the
 * page all go by it.
 *
 * The go command builds the `.go` files of a folder as one package. It leaves out files and
 * folders whose names start with `.` or `_`, folders named testdata, and, matching `./...`,
 * vendor folders.
 */
import type { ProjectFile } from '../types.ts';

const folderOf = (path: string) => path.slice(0, Math.max(0, path.lastIndexOf('/')));
const nameOf = (path: string) => path.slice(path.lastIndexOf('/') + 1);
const inFolder = (folder: string, path: string) =>
  folder && path ? `${folder}/${path}` : folder || path;

/** Whether the go command leaves out a folder, or a folder it is in, matching `./...`. */
function isLeftOutByGo(folder: string): boolean {
  return (
    folder !== '' &&
    folder.split('/').some((part) => /^[._]/.test(part) || part === 'testdata' || part === 'vendor')
  );
}

/**
 * Whether the go command builds a file at this path, when its build constraints allow: a `.go`
 * file under no name it leaves out, in no folder it leaves out.
 */
export function isBuiltByGo(path: string): boolean {
  return path.endsWith('.go') && !/^[._]/.test(nameOf(path)) && !isLeftOutByGo(folderOf(path));
}

/** Whether a file at this path is a Go test that `go test` runs, when its constraints allow. */
export function isGoTest(path: string): boolean {
  return isBuiltByGo(path) && path.endsWith('_test.go');
}

/** The folders of the project's Go modules, those with a go.mod, as project paths: '' for the top. */
export function goModules(paths: readonly string[]): string[] {
  return paths
    .filter((path) => nameOf(path) === 'go.mod' && !isLeftOutByGo(folderOf(path)))
    .map(folderOf)
    .sort();
}

/** The module a project path is in: the nearest of the modules' folders it is under. */
export function moduleOf(path: string, modules: readonly string[]): string | undefined {
  let nearest: string | undefined;
  for (const module of modules) {
    const under = module === '' || path.startsWith(`${module}/`);
    if (under && (nearest === undefined || module.length > nearest.length)) nearest = module;
  }
  return nearest;
}

/** A `//go:embed` line, indented as in a `var (...)` block or not, and the patterns after it. */
const EMBED = /^[ \t]*\/\/go:embed[ \t]+(.*)$/gm;
/** A pattern, bare or quoted as a Go string is. */
const PATTERN = /"((?:[^"\\]|\\.)*)"|`([^`]*)`|(\S+)/g;
/** Characters that make an element of a pattern a glob, as `path.Match` reads them. */
const GLOB = /[*?[\\]/;

/**
 * What the `//go:embed` directives may embed, found by the paths alone: from the folder of the
 * Go file, a pattern that names a file of the project embeds that file; one that names a folder,
 * or nothing there, all of that folder and below; a glob all of the folder before its first glob.
 * Spelt as `ProjectOptions.avoid` spells paths, a folder as `folder/` (`/` for the whole
 * project), so `isAvoided` (`../places.ts`) tells whether a path is among them. The program
 * serves or reads these as they are: a new file there would be embedded too, and one moved away,
 * or loaded from a new place, would no longer be. `paths`: every path of the project, which tell
 * files from folders, when `files` are not all of them.
 */
export function goEmbeds(
  files: readonly ProjectFile[],
  paths: Iterable<string> = files.map((f) => f.path),
): string[] {
  const existing = new Set(paths);
  const embeds = new Set<string>();
  for (const { path, code } of files) {
    if (!isBuiltByGo(path) || !code.includes('//go:embed')) continue;
    const folder = folderOf(path);
    for (const [, list = ''] of code.matchAll(EMBED)) {
      for (const [, quoted, raw, bare] of list.matchAll(PATTERN)) {
        const pattern = (quoted?.replace(/\\(.)/g, '$1') ?? raw ?? bare ?? '').replace(/^all:/, '');
        const parts = pattern.split('/');
        if (pattern === '' || parts.some((part) => part === '' || part === '.' || part === '..'))
          continue;
        const glob = parts.findIndex((part) => GLOB.test(part));
        const reached = inFolder(folder, (glob < 0 ? parts : parts.slice(0, glob)).join('/'));
        embeds.add(glob < 0 && existing.has(reached) ? reached : `${reached}/`);
      }
    }
  }
  return [...embeds].sort();
}
