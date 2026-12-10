import { spawn } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { removeCopy } from '../../src/cli/project-files.ts';
import { removeFolder } from '../helpers/temp.ts';

const roots: string[] = [];

afterEach(() => {
  for (const root of roots.splice(0)) removeFolder(root);
});

/** A copy with a file in a folder of it, in a folder of its own. */
function copy(): { to: string; inner: string } {
  const root = mkdtempSync(join(tmpdir(), 'refuctor-copy-'));
  roots.push(root);
  const to = join(root, 'out');
  const inner = join(to, 'src');
  mkdirSync(inner, { recursive: true });
  writeFileSync(join(inner, 'a.js'), 'export const a = 1;\n');
  writeFileSync(join(to, 'package.json'), '{}\n');
  return { to, inner };
}

/**
 * Keeps a folder from being removed until the function returned is called: on Windows a process
 * that works in it holds it, elsewhere the folder may not be written to.
 */
async function hold(folder: string): Promise<() => Promise<void>> {
  if (process.platform !== 'win32') {
    chmodSync(folder, 0o500);
    return async () => chmodSync(folder, 0o700);
  }
  // Said once it runs: the folder is held from then, not from when it was started.
  const script = "process.stdout.write('held'); setTimeout(() => {}, 60000);";
  const child = spawn(process.execPath, ['-e', script], {
    cwd: folder,
    stdio: ['ignore', 'pipe', 'ignore'],
  });
  await new Promise((resolve) => child.stdout.once('data', resolve));
  return async () => {
    const exited = new Promise((resolve) => child.once('exit', resolve));
    child.kill();
    await exited;
  };
}

describe('taking a copy away', () => {
  it('removes the folder it made, and empties the one it was given', async () => {
    const made = copy();
    expect(await removeCopy(made.to, true)).toBe(true);
    expect(existsSync(made.to)).toBe(false);
    const given = copy();
    expect(await removeCopy(given.to, false)).toBe(true);
    expect(readdirSync(given.to)).toEqual([]);
  });

  // A user that may write anywhere removes what it likes.
  it.skipIf(process.getuid?.() === 0)(
    'says when some of it could not be removed, and removes it once it can',
    async () => {
      const { to, inner } = copy();
      const release = await hold(inner);
      try {
        expect(await removeCopy(to, true)).toBe(false);
        expect(existsSync(inner)).toBe(true);
      } finally {
        await release();
      }
      expect(await removeCopy(to, true)).toBe(true);
      expect(existsSync(to)).toBe(false);
    },
  );
});
