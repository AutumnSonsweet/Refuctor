/** Which files import which, as far as static imports and literal loads tell. */
import { cycles } from '../cycles.ts';
import { isRelative, type ModuleRefs, resolveFrom } from './specifiers.ts';

/** The project files a file's relative loads reach, and whether any of them reach none. */
function loadedBy(
  path: string,
  refs: ModuleRefs['refs'],
  paths: ReadonlySet<string>,
): { targets: string[]; lost: boolean } {
  const targets: string[] = [];
  let lost = false;
  for (const { literal, kind } of refs) {
    // A resolve call hands over a path; it loads nothing.
    if (kind === 'resolve' || !isRelative(literal.value)) continue;
    const target = resolveFrom(paths, path, literal.value);
    if (target === undefined) lost = true;
    else targets.push(target);
  }
  return { targets, lost };
}

/**
 * Files that may be called into before their own top level has run: those in an import cycle,
 * and those whose loads cannot all be followed, a relative path the project does not have or a
 * computed one, since that file could import them back. Packages are assumed never to import
 * the project.
 */
export function cyclicFiles(
  loads: ReadonlyMap<string, ModuleRefs>,
  paths: ReadonlySet<string>,
): Set<string> {
  const edges = new Map<string, string[]>();
  const unsure = new Set<string>();
  for (const [path, { refs, computed }] of loads) {
    if (computed) unsure.add(path);
    const { targets, lost } = loadedBy(path, refs, paths);
    if (lost) unsure.add(path);
    edges.set(path, targets);
  }

  const cyclic = new Set(unsure);
  for (const component of cycles(edges.keys(), (path) => edges.get(path) ?? [])) {
    for (const member of component) cyclic.add(member);
  }
  return cyclic;
}
