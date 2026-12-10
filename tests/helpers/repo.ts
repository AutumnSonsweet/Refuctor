import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import type { Entry } from '../../src/files/project.ts';
import { removeFolder } from './temp.ts';

/** Git as a fresh install runs it: no settings from this machine. */
const env = {
  ...process.env,
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_CONFIG_GLOBAL: join(tmpdir(), 'refuctor-no-gitconfig'),
};

export interface Repo {
  /** The files written, as the project hands them over, without the repository itself. */
  entries: Entry[];
  /** The bytes of .git/index after the commands ran. */
  index: Uint8Array<ArrayBuffer>;
}

/**
 * Writes the files to a new repository, runs each git command there (`add` and the like, as
 * argument lists) and reads back its index. The folder is removed afterwards.
 */
export function repo(files: Record<string, string>, commands: readonly string[][]): Repo {
  const root = mkdtempSync(join(tmpdir(), 'refuctor-repo-'));
  try {
    const git = (args: readonly string[]) =>
      execFileSync('git', ['-c', 'core.autocrlf=false', ...args], {
        cwd: root,
        env,
        stdio: 'pipe',
      });
    git(['init', '-q']);
    for (const [path, text] of Object.entries(files)) {
      mkdirSync(join(root, dirname(path)), { recursive: true });
      writeFileSync(join(root, path), text);
    }
    for (const args of commands) git(args);
    const encode = (text: string) => new TextEncoder().encode(text);
    return {
      entries: Object.entries(files).map(([path, text]) => ({ path, bytes: encode(text) })),
      index: new Uint8Array(readFileSync(join(root, '.git', 'index'))),
    };
  } finally {
    removeFolder(root);
  }
}
