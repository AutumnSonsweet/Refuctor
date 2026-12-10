/**
 * Makes a TypeScript entry of a project copy runnable by Node, the way the page runs a snippet of
 * TypeScript: as the JavaScript the engine strips it to. Every TypeScript file the entry reaches
 * through relative imports gets a sidecar next to it, a.ts an a.ts.refuctor.mjs, whose imports
 * load the other sidecars in place of their TypeScript, and JavaScript files as they are. Each
 * import names the very file it loads, so imports tsc or a bundler would resolve load as well.
 *
 * A sidecar sits in its file's folder, so node_modules, `import.meta.url` and paths relative to
 * the file mean to it what they mean to the file. Sidecars last as long as one run, or until the
 * process exits when the run is cut short. They never take the place of a file that is there,
 * and are never written through a link that leads out of the copy.
 */
import { rmSync } from 'node:fs';
import { open, readFile, realpath, rm, stat, writeFile } from 'node:fs/promises';
import { isAbsolute, join, relative, sep } from 'node:path';
import { parse, print } from '../engine/ast.ts';
import { candidates, dirname, isDeclarationFile, syntaxOf } from '../engine/project/paths.ts';
import {
  hasQuery,
  isRelative,
  moduleRefs,
  relativePath,
  retarget,
} from '../engine/project/specifiers.ts';
import { stripTypes, type Untranslatable } from '../engine/strip.ts';
import { languageOf } from '../languages.ts';
import { watchSignals } from '../process-tree.ts';

/** The problem of an entry whose folder is a link that leads out of the copy. */
const OUTSIDE_COPY = 'outside-copy';

/**
 * Why an entry's code cannot run, reported as the error it throws as it loads: TypeScript it
 * reaches that has no JavaScript form or does not parse, or a folder that leads out of the copy.
 */
export type SidecarProblem = Untranslatable | 'SyntaxError' | typeof OUTSIDE_COPY;

/** The sidecars of one entry, by project path, or why its code cannot run. */
export type Sidecars = { entry: string; written: string[] } | { problem: SidecarProblem };

/** Sidecars on disk, by full path, removed as the process exits should a run be cut short. */
const onDisk = new Set<string>();
let watching = false;

function removeLeftovers(): void {
  for (const path of onDisk) rmSync(path, { force: true });
}

const isTypeScriptCode = (path: string) =>
  languageOf(path) === 'typescript' && !isDeclarationFile(path);

async function isFile(path: string): Promise<boolean> {
  return (await stat(path).catch(() => undefined))?.isFile() ?? false;
}

/**
 * The file a relative or root-relative specifier loads when the code runs: what tsc or a bundler
 * resolves it to, a.ts for `./a.js`, but never a declaration file, which holds no code.
 */
async function runtimeTarget(root: string, from: string, specifier: string) {
  if (!isRelative(specifier) || hasQuery(specifier)) return undefined;
  const base = specifier.startsWith('/') ? '' : dirname(from);
  const typed = languageOf(from) === 'typescript';
  for (const path of candidates(base, specifier.replace(/^\//, ''), typed))
    if (!isDeclarationFile(path) && (await isFile(join(root, path)))) return path;
  return undefined;
}

/**
 * Takes the sidecar's path, a.ts.refuctor.mjs, by creating it empty where no file is: numbered
 * on, a.ts.refuctor2.mjs, while one is there, so no file of the project is ever written over.
 */
async function claimSidecar(root: string, path: string): Promise<string> {
  if (!watching) {
    watching = true;
    watchSignals();
    process.on('exit', removeLeftovers);
  }
  for (let n = 1; ; n++) {
    const sidecar = `${path}.refuctor${n === 1 ? '' : n}.mjs`;
    const full = join(root, sidecar);
    try {
      await (await open(full, 'wx')).close();
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'EEXIST') continue;
      throw error;
    }
    onDisk.add(full);
    return sidecar;
  }
}

/** Whether the file's folder really lies inside the copy, links followed. */
async function inCopy(realRoot: string, root: string, path: string): Promise<boolean> {
  const real = await realpath(join(root, dirname(path))).catch(() => undefined);
  if (real === undefined) return false;
  const inside = relative(realRoot, real);
  return !(isAbsolute(inside) || inside === '..' || inside.startsWith(`..${sep}`));
}

/**
 * Claims and writes the sidecars from the entry on, into `sidecars`, by project path. Returns
 * the problem of a file that does not parse, or uses what stripping cannot turn into JavaScript.
 */
async function strip(
  root: string,
  realRoot: string,
  entry: string,
  sidecars: Map<string, string>,
): Promise<SidecarProblem | undefined> {
  sidecars.set(entry, await claimSidecar(root, entry));
  const queue = [entry];
  for (let i = 0; i < queue.length; i++) {
    const path = queue[i] as string;
    const parsed = parse(await readFile(join(root, path), 'utf8'), syntaxOf(path) ?? 'ts');
    if (!parsed.ok) return 'SyntaxError';
    const stripped = stripTypes(parsed.file);
    if (!stripped.ok) return stripped.construct;
    for (const { literal, kind } of moduleRefs(parsed.file).refs) {
      if (kind === 'resolve') continue;
      const target = await runtimeTarget(root, path, literal.value);
      if (target === undefined) continue;
      let runs = target;
      if (isTypeScriptCode(target) && (await inCopy(realRoot, root, target))) {
        if (!sidecars.has(target)) {
          sidecars.set(target, await claimSidecar(root, target));
          queue.push(target);
        }
        runs = sidecars.get(target) as string;
      }
      retarget(literal, relativePath(dirname(path), runs));
    }
    await writeFile(join(root, sidecars.get(path) as string), print(parsed.file));
  }
  return undefined;
}

/**
 * Writes the sidecars of the entry at `entry`, a project path in the copy at `root`. An entry
 * outside the copy, or a file it reaches that does not parse or uses what stripping cannot turn
 * into JavaScript, is the problem the run reports, as a load error.
 */
export async function writeSidecars(root: string, entry: string): Promise<Sidecars> {
  const realRoot = await realpath(root);
  if (!(await inCopy(realRoot, root, entry))) return { problem: OUTSIDE_COPY };
  const sidecars = new Map<string, string>();
  let problem: SidecarProblem | undefined;
  let ready = false;
  try {
    problem = await strip(root, realRoot, entry, sidecars);
    ready = problem === undefined;
  } finally {
    // Whatever it did write goes with a problem, or an error.
    if (!ready) await removeSidecars(root, [...sidecars.values()]);
  }
  return problem === undefined
    ? { entry: sidecars.get(entry) as string, written: [...sidecars.values()] }
    : { problem };
}

/** Removes the sidecars a run wrote, by project path. */
export async function removeSidecars(root: string, written: readonly string[]): Promise<void> {
  for (const path of written) {
    const full = join(root, path);
    await rm(full, { force: true });
    onDisk.delete(full);
  }
}
