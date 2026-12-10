import { existsSync, mkdtempSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { runSandboxed } from '../../../src/verify/go/sandbox.ts';
import {
  checkGoFile,
  findGo,
  type GoToolchain,
  stderrToCompare,
} from '../../../src/verify/go/toolchain.ts';
import { finishedCheck, GO_HOOK_MS, GO_TEST_MS, go, goEnv } from '../../helpers/go.ts';
import { removeFolder } from '../../helpers/temp.ts';

describe('the Go sandbox', () => {
  it('refuses to run a program without the permission model', async () => {
    const run = await runSandboxed(join(tmpdir(), 'refuctor-none.wasm'), {
      timeoutMs: 30_000,
      unsandboxed: true,
    });
    expect(run).toMatchObject({ ok: false, reason: 'not-sandboxed' });
  });
});

describe.runIf(go)('Go programs in the sandbox', { timeout: GO_TEST_MS }, () => {
  let toolchain: GoToolchain;
  let folder: string;
  let server: Server;
  let connections = 0;

  beforeAll(async () => {
    const found = findGo(go, goEnv());
    if (!found.ok) throw new Error('go does not run');
    toolchain = found.toolchain;
    folder = mkdtempSync(join(tmpdir(), 'refuctor-sandbox-'));
    server = createServer((socket) => {
      connections++;
      socket.destroy();
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  }, GO_HOOK_MS);

  afterAll(() => {
    server?.close();
    if (folder) removeFolder(folder);
  });

  const run = async (code: string, runTimeoutMs = 30_000) =>
    finishedCheck(
      await checkGoFile(
        toolchain,
        { name: 'main.go', code },
        { run: true, runTimeoutMs, env: goEnv() },
      ),
    ).run;

  it('can write no file, read none, reach nothing and start nothing', async () => {
    const written = join(folder, 'written.txt');
    const secret = join(folder, 'secret.txt');
    writeFileSync(secret, 'secret');
    const address = server.address();
    const port = typeof address === 'object' && address ? address.port : 0;
    const quote = JSON.stringify;
    const code = `package main

import (
	"fmt"
	"net"
	"os"
)

func report(what string, err error) {
	if err != nil {
		fmt.Println(what, "failed")
	} else {
		fmt.Println(what, "worked")
	}
}

func main() {
	report("write", os.WriteFile(${quote(written)}, []byte("out"), 0o644))
	_, err := os.ReadFile(${quote(secret)})
	report("read", err)
	_, err = os.ReadDir(".")
	report("list", err)
	conn, err := net.Dial("tcp", "127.0.0.1:${port}")
	if err == nil {
		conn.Close()
	}
	report("dial", err)
	_, err = os.StartProcess(${quote(process.execPath)}, []string{"node", "-v"}, &os.ProcAttr{})
	report("start", err)
	fmt.Println("environment", len(os.Environ()), os.Args)
}
`;
    expect(await run(code)).toEqual({
      ok: true,
      exitCode: 0,
      stdout: [
        'write failed',
        'read failed',
        'list failed',
        'dial failed',
        'start failed',
        'environment 0 [main]',
        '',
      ].join('\n'),
      stderr: '',
    });
    expect(existsSync(written)).toBe(false);
    expect(connections).toBe(0);
  });

  it('stops a program that runs too long, and one that prints too much', async () => {
    const forever = 'package main\n\nfunc main() {\n\tfor {\n\t}\n}\n';
    expect(await run(forever, 3_000)).toMatchObject({ ok: false, reason: 'timeout' });
    const chatty = `package main

import (
	"fmt"
	"strings"
)

func main() {
	line := strings.Repeat("x", 1<<16)
	for {
		fmt.Println(line)
	}
}
`;
    expect(await run(chatty)).toMatchObject({ ok: false, reason: 'too-much-output' });
  });

  it('tells what a program that panics printed before its stack', async () => {
    const code = 'package main\n\nfunc main() {\n\tpanic("boom")\n}\n';
    const result = await run(code);
    expect(result).toMatchObject({ ok: true, exitCode: 2, stdout: '' });
    expect(result?.ok && stderrToCompare(result.stderr)).toBe('panic: boom');
  });
});
