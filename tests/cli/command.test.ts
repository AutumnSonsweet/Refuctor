import { tmpdir } from 'node:os';
import { describe, expect, it } from 'vitest';
import { commandLine, runCommand } from '../../src/cli/command.ts';

// Nothing is written there. A folder of its own could not be removed on Windows while the
// process one test leaves running is still in it.
const cwd = tmpdir();

/** A shell command that runs a line of JavaScript; the line must not hold double quotes. */
const node = (script: string) => `"${process.execPath}" -e "${script}"`;

describe('runCommand', () => {
  it('passes on exit code 0 only, and keeps what the command printed', async () => {
    expect(await runCommand(node("console.log('fine')"), cwd, 30_000)).toMatchObject({
      passed: true,
      timedOut: false,
    });
    const failed = await runCommand(node("console.error('broke'); process.exit(2)"), cwd, 30_000);
    expect(failed.passed).toBe(false);
    expect(failed.output).toContain('broke');
  });

  it('runs a program with its arguments as they are, which no shell reads', async () => {
    const odd = `$(echo x) %OS% \`echo y\` ; & | "q"`;
    const program = {
      program: process.execPath,
      args: ['-e', 'console.log(process.argv[1])', odd],
    };
    const result = await runCommand(program, cwd, 30_000);
    expect(result.passed).toBe(true);
    expect(result.output.trim()).toBe(odd);
    expect(commandLine({ program: 'C:/Program Files/py.exe', args: ['-m', 'unittest'] })).toBe(
      '"C:/Program Files/py.exe" -m unittest',
    );
  });

  it('stops a command that runs past its time', async () => {
    const started = performance.now();
    const result = await runCommand(node('setTimeout(() => {}, 60000)'), cwd, 500);
    expect(result).toMatchObject({ passed: false, timedOut: true });
    // Well short of the minute it would run, however slowly a busy machine starts processes.
    expect(performance.now() - started).toBeLessThan(30_000);
  });

  it('does not wait for a process the command leaves running with its output', async () => {
    // The grandchild keeps the output pipe open after the command itself has exited.
    const leave = node(
      "require('child_process').spawn(process.execPath, ['-e', 'setTimeout(() => {}, 40000)'], { stdio: 'inherit', detached: true }).unref(); console.log('left')",
    );
    const started = performance.now();
    const result = await runCommand(leave, cwd, 60_000);
    expect(result).toMatchObject({ passed: true, timedOut: false });
    expect(result.output).toContain('left');
    // Well short of the grandchild's 40 seconds, however slowly a busy machine starts processes.
    expect(performance.now() - started).toBeLessThan(20_000);
  });

  it('reads UTF-8 output, even when the kept tail starts inside a character', async () => {
    const result = await runCommand(
      node('process.stdout.write(String.fromCharCode(0x4f60).repeat(10000))'),
      cwd,
      30_000,
    );
    expect(result.output).toMatch(/^你+$/);
    expect(result.output.length).toBeGreaterThan(5000);
  });

  it.runIf(process.platform === 'win32')('reads GBK output from a Chinese console', async () => {
    const gbk = await runCommand(
      node('process.stdout.write(Buffer.from([0xc4, 0xe3, 0xba, 0xc3]))'),
      cwd,
      30_000,
    );
    expect(gbk.output).toBe('你好');
  });
});
