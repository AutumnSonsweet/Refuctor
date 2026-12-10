/**
 * Runs a Go program compiled for WASI (GOOS=wasip1 GOARCH=wasm) in a sandbox: a child Node that
 * runs it with node:wasi under Node's permission model.
 *
 * - WASI gives the program no folder at all, so it can neither read nor write a file; it has no
 *   way to start a process; its network is Go's in-memory stand-in for wasip1, which reaches
 *   nothing. It sees the arguments and environment given here and nothing else.
 * - The permission model keeps the Node around it from reading anything but the program, and
 *   from writing, starting processes or loading addons: should the program find a way out of
 *   WASI, it lands in a process that may do nothing.
 *
 * The runner checks that it is under the permission model before it runs anything, and refuses
 * if it is not: there is no unsandboxed way to run a program here.
 */
import { spawn } from 'node:child_process';
import { countdown } from '../countdown.ts';

/** What the runner says on stderr, and exits with, when it is not sandboxed. */
const REFUSAL = 'refuctor: not sandboxed';
const REFUSAL_CODE = 97;

/**
 * The runner, run with `node -e`: the program's path is its first argument. Written as plain
 * JavaScript that Node runs as it is.
 */
const RUNNER = `
const permission = process.permission;
if (!permission || permission.has('fs.write') || permission.has('child') || permission.has('worker')) {
  process.stderr.write(${JSON.stringify(`${REFUSAL}\n`)});
  process.exit(${REFUSAL_CODE});
}
const { readFileSync } = require('node:fs');
const { WASI } = require('node:wasi');
const wasi = new WASI({ version: 'preview1', args: ['main'], env: {}, preopens: {}, returnOnExit: true });
const module = new WebAssembly.Module(readFileSync(process.argv[1]));
const instance = new WebAssembly.Instance(module, wasi.getImportObject());
process.exitCode = wasi.start(instance);
`;

/** How a sandboxed run ended. */
export type SandboxRun =
  | { ok: true; exitCode: number; stdout: string; stderr: string }
  | {
      ok: false;
      reason: 'timeout' | 'too-much-output' | 'not-sandboxed' | 'failed';
      detail: string;
    };

export interface SandboxOptions {
  /**
   * How long the run may take before it is killed, counted by `countdown`: time this process was
   * held up, as on a machine too busy to run either, does not count.
   */
  timeoutMs: number;
  /** The most output, stdout and stderr together, before the run is killed. */
  maxOutput?: number;
  /** For tests: start the runner without the permission model, which it must refuse. */
  unsandboxed?: true;
}

/** At most 1 GiB of memory for the program, in pages of 64 KiB. */
const MEMORY_PAGES = 16_384;

/**
 * Whether this Node has the permission model and lets WASI through it (Node 20.16 and 22.3 on):
 * an older one would not start the runner at all, and say so in what would pass for the
 * program's output.
 */
const SANDBOXES = ['--permission', '--allow-wasi'].every((flag) =>
  process.allowedNodeEnvironmentFlags.has(flag),
);

/** Runs the wasip1 program at `wasm`, an absolute path, in the sandbox. */
export function runSandboxed(wasm: string, options: SandboxOptions): Promise<SandboxRun> {
  if (!SANDBOXES && !options.unsandboxed) {
    const detail = `Node ${process.version} has no --permission with --allow-wasi`;
    return Promise.resolve({ ok: false, reason: 'not-sandboxed', detail });
  }
  const maxOutput = options.maxOutput ?? 4 * 1024 * 1024;
  const sandbox = options.unsandboxed
    ? []
    : ['--permission', `--allow-fs-read=${wasm}`, '--allow-wasi'];
  const args = [
    ...sandbox,
    // Node warns that WASI is experimental and could get round the permission model (WASI here
    // has no folders): warnings would land among the program's own output.
    '--no-warnings',
    `--wasm-max-mem-pages=${MEMORY_PAGES}`,
    '-e',
    RUNNER,
    wasm,
  ];
  return new Promise((resolve) => {
    const child = spawn(process.execPath, args, {
      stdio: ['ignore', 'pipe', 'pipe'],
      // Nothing of this process's environment, but what Windows needs to start a process.
      env: process.env.SystemRoot ? { SystemRoot: process.env.SystemRoot } : {},
      windowsHide: true,
    });
    const stdout: Buffer[] = [];
    const stderr: Buffer[] = [];
    let size = 0;
    let settled = false;
    const settle = (run: SandboxRun) => {
      if (settled) return;
      settled = true;
      clock.stop();
      child.kill();
      resolve(run);
    };
    const clock = countdown(options.timeoutMs, () =>
      settle({ ok: false, reason: 'timeout', detail: `${options.timeoutMs} ms` }),
    );
    const collect = (into: Buffer[]) => (chunk: Buffer) => {
      size += chunk.length;
      if (size > maxOutput)
        settle({ ok: false, reason: 'too-much-output', detail: `${size} bytes` });
      else into.push(chunk);
    };
    child.stdout.on('data', collect(stdout));
    child.stderr.on('data', collect(stderr));
    child.on('error', (error) => settle({ ok: false, reason: 'failed', detail: error.message }));
    child.on('close', (code) => {
      const err = Buffer.concat(stderr).toString('utf8');
      if (code === REFUSAL_CODE && err.startsWith(REFUSAL)) {
        settle({ ok: false, reason: 'not-sandboxed', detail: err.trim() });
      }
      const out = Buffer.concat(stdout).toString('utf8');
      settle({ ok: true, exitCode: code ?? -1, stdout: out, stderr: err });
    });
  });
}
