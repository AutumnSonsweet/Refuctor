/**
 * Programs stopped with everything they started: a project's test command, which a shell or a
 * test runner starts, and the go command, which starts the compiler and the linker. `kill` alone
 * stops only the program itself, and the rest keep running, holding the folder they work in. On
 * Windows the tree goes while its root lives (taskkill /T); elsewhere the program runs in a
 * process group of its own, and the group goes, which also takes what it left running after it
 * exited.
 */
import { type ChildProcess, spawn, spawnSync } from 'node:child_process';
import { join } from 'node:path';

/** Windows' own taskkill, by its full path, which no folder of the project can stand in for. */
const TASKKILL = join(process.env.SystemRoot ?? 'C:/Windows', 'System32', 'taskkill.exe');

/** What to spawn a program with, so that `stopTree` reaches all it starts: a group of its own. */
export const OWN_GROUP = { detached: process.platform !== 'win32' } as const;

/** Programs still running, stopped on an interrupt. */
const running = new Set<ChildProcess>();
let watching = false;

/**
 * Keeps a program among those an interrupt stops (`watchSignals`), and returns what forgets it
 * once it is done.
 */
export function track(child: ChildProcess): () => void {
  watchSignals();
  running.add(child);
  return () => running.delete(child);
}

/**
 * Stops a program and everything it started. The promise settles once that is done: on Windows
 * when taskkill is, which `wait` waits for at once, for when the process is about to exit.
 */
export function stopTree(child: ChildProcess, wait = false): Promise<void> {
  if (child.pid === undefined) return Promise.resolve();
  if (process.platform === 'win32') {
    if (child.exitCode !== null || child.signalCode !== null) return Promise.resolve();
    const args = ['/pid', String(child.pid), '/T', '/F'];
    const options = { stdio: 'ignore', windowsHide: true } as const;
    if (wait) {
      spawnSync(TASKKILL, args, options);
      return Promise.resolve();
    }
    return new Promise((resolve) => {
      const taskkill = spawn(TASKKILL, args, options);
      taskkill.on('error', () => resolve());
      taskkill.on('close', () => resolve());
    });
  }
  try {
    process.kill(-child.pid, 'SIGKILL');
  } catch {
    // The group is gone already.
  }
  return Promise.resolve();
}

/**
 * On Ctrl+C, or when told to stop, takes the running programs down too, and exits with the
 * signal's code, so what waits for the process's `exit` event runs.
 */
export function watchSignals(): void {
  if (watching) return;
  watching = true;
  for (const [signal, code] of [
    ['SIGINT', 130],
    ['SIGTERM', 143],
  ] as const) {
    process.once(signal, () => {
      for (const child of running) void stopTree(child, true);
      process.exit(code);
    });
  }
}
