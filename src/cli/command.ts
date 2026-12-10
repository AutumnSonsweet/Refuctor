/** Runs the project's own test command in a folder and says whether it passed. */
import { spawn } from 'node:child_process';
import { OWN_GROUP, stopTree, track } from '../process-tree.ts';

/**
 * A command to run: a line for the shell, as given on the command line, or a program and its
 * arguments, which no shell reads, so nothing in a path is taken for shell syntax.
 */
export type Command = string | { program: string; args: readonly string[] };

/** The command as one line, to show. */
export function commandLine(command: Command): string {
  if (typeof command === 'string') return command;
  const word = (text: string) => (/^[\w./\\:-]+$/.test(text) ? text : `"${text}"`);
  return [command.program, ...command.args].map(word).join(' ');
}

export interface CommandResult {
  passed: boolean;
  timedOut: boolean;
  /** The end of what it printed, both streams interleaved. */
  output: string;
  /** How long it ran, in milliseconds, until it exited or was stopped. */
  ms: number;
}

/** How much of the output to keep: test runners print the failures last. */
const KEPT_OUTPUT = 16 * 1024;
/**
 * How long to wait for the rest of the output once the command exits. A process it left running
 * in the background may hold its output open forever.
 */
const DRAIN_MS = 1000;

/** Test output is UTF-8 almost always; a Chinese Windows console may still write GBK. */
function decode(bytes: Buffer): string {
  // The kept tail may start in the middle of a character.
  let start = 0;
  while (start < 3 && ((bytes[start] ?? 0) & 0xc0) === 0x80) start++;
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(start));
  } catch {
    return new TextDecoder(process.platform === 'win32' ? 'gb18030' : 'utf-8').decode(bytes);
  }
}

/** `env`: what to add to the environment the command runs in. */
export function runCommand(
  command: Command,
  cwd: string,
  timeoutMs: number,
  env: Record<string, string> = {},
): Promise<CommandResult> {
  return new Promise((resolve) => {
    const line = typeof command === 'string';
    const child = spawn(line ? command : command.program, line ? [] : command.args, {
      cwd,
      shell: line,
      // So that stopTree reaches everything the command starts.
      ...OWN_GROUP,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
      // CI keeps watch-mode runners such as vitest from waiting for changes.
      env: { ...process.env, CI: 'true', FORCE_COLOR: '0', NO_COLOR: '1', ...env },
    });
    const forget = track(child);
    const started = Date.now();
    let ended: number | undefined;
    let kept = Buffer.alloc(0);
    const keep = (chunk: Buffer) => {
      kept = Buffer.concat([kept, chunk]);
      if (kept.length > 2 * KEPT_OUTPUT) kept = kept.subarray(-KEPT_OUTPUT);
    };
    child.stdout?.on('data', keep);
    child.stderr?.on('data', keep);

    let timedOut = false;
    let exitCode: number | null = null;
    let drain: NodeJS.Timeout | undefined;
    const timer = setTimeout(() => {
      timedOut = true;
      ended = Date.now();
      void stopTree(child);
    }, timeoutMs);
    let done = false;
    const finish = (note?: string) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      clearTimeout(drain);
      forget();
      void stopTree(child);
      child.stdout?.destroy();
      child.stderr?.destroy();
      let output = decode(kept.subarray(-KEPT_OUTPUT));
      if (note) output += `\n${note}`;
      const ms = (ended ?? Date.now()) - started;
      resolve({ passed: exitCode === 0 && !timedOut, timedOut, output, ms });
    };
    child.on('error', (error) => finish(error.message));
    child.on('exit', (code) => {
      exitCode = code;
      ended ??= Date.now();
      drain = setTimeout(finish, DRAIN_MS);
    });
    child.on('close', () => finish());
  });
}
