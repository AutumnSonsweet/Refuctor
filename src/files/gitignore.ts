/**
 * What git would leave out of a project, for the page, which has no git to ask.
 *
 * The rules of every .gitignore are rewritten to apply below its folder and all of them go to one
 * matcher, shallow folders first. A deeper file then overrides a shallower one, and nothing under
 * a folder that is left out comes back, as in git. Matching is case-sensitive, git's default.
 * Rules kept outside the project, in .git/info/exclude or a global excludes file, are not read.
 */
import ignore from 'ignore';
import { dirname } from '../engine/project/paths.ts';
import { trackedBy } from './git-index.ts';
import type { Entry } from './project.ts';

const GITIGNORE = /(?:^|\/)\.gitignore$/;
/** Where the index of the project's own repository is, when it came with the project. */
export const GIT_INDEX = '.git/index';
/** A .gitignore is read even when it is not UTF-8: its rules are nearly always ASCII. */
const lenient = new TextDecoder();

export const isGitignore = (path: string) => GITIGNORE.test(path);

/** Whether git would ignore a path, by the .gitignore files among the files given. */
export function gitignored(files: readonly Entry[]): (path: string) => boolean {
  const sources = files
    .filter((f) => isGitignore(f.path))
    .map((f) => ({ dir: dirname(f.path), text: lenient.decode(f.bytes) }))
    .sort((a, b) => depth(a.dir) - depth(b.dir));
  if (sources.length === 0) return () => false;
  const matcher = ignore({ ignorecase: false });
  for (const { dir, text } of sources) {
    matcher.add(dir ? text.split(/\r?\n/).map((line) => underFolder(dir, line)) : text);
  }
  return (path) => matcher.ignores(path);
}

/**
 * What git leaves out of a working copy: the files it ignores and does not track. Only the
 * repository's index says which files it tracks; without one nothing is left out, as when the
 * command line copies a folder that is not a repository. A zip from GitHub holds just the files
 * git tracks, ignored ones included.
 */
export function untrackedIgnored(
  files: readonly Entry[],
  index: Uint8Array | undefined,
): (path: string) => boolean {
  const tracked = index && trackedBy(index);
  if (!tracked) return () => false;
  const ignored = gitignored(files);
  return (path) => !tracked(path) && ignored(path);
}

const depth = (dir: string) => (dir === '' ? 0 : dir.split('/').length);

/**
 * A rule of the .gitignore in `dir` as a rule of the root's. A slash at its start or in its
 * middle ties a rule to its folder; without one it matches at any depth below it.
 */
function underFolder(dir: string, line: string): string {
  if (line.trim() === '' || line.startsWith('#')) return '';
  const negated = line.startsWith('!');
  const rule = negated ? line.slice(1) : line;
  const tied = rule.trimEnd().slice(0, -1).includes('/');
  const folder = dir.replace(/[\\*?[\]!#]/g, '\\$&');
  return `${negated ? '!' : ''}${folder}/${tied ? rule.replace(/^\//, '') : `**/${rule}`}`;
}
