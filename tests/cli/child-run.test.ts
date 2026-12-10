import { existsSync, rmSync } from 'node:fs';
import { isBuiltin } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { canRunPlans, runInChild } from '../../src/cli/child-run.ts';
import { compareRuns } from '../../src/verify/compare.ts';
import { planOf } from '../helpers/behaviour.ts';

// The code reads no files; a folder of its own would outlive the killed process on Windows.
const folder = tmpdir();

describe.skipIf(!canRunPlans)('a run in a child process', () => {
  it('counts a process the code ends partway as died, not cut', async () => {
    const code = [
      'export function scale(n) {',
      '  if (n > 3) process.exit(0);',
      '  return n * 2;',
      '}',
      '',
    ].join('\n');
    const result = await runInChild({ code, plan: planOf(code) }, folder, 5000);
    expect(result).toEqual({ ok: false, reason: 'died' });
  }, 30_000);

  it('cuts a run that outlasts its budget, keeping the calls it made', async () => {
    const code = [
      'export function scale(n) {',
      '  if (n > 3) for (;;) {}',
      '  return n * 2;',
      '}',
      '',
    ].join('\n');
    const result = await runInChild({ code, plan: planOf(code) }, folder, 1000);
    expect(result).toMatchObject({ ok: true, trace: { cut: true } });
  }, 30_000);

  it('names a file in a stack trace, not the code, as a file would', async () => {
    const code = [
      'export function traced(n) {',
      "  const stack = new Error('x').stack;",
      "  if (stack.includes('SOURCE' + 'TEXT')) return 'code';",
      "  return stack.includes('input.mjs:2') ? 'file' : n;",
      '}',
      '// SOURCETEXT',
      '',
    ].join('\n');
    const result = await runInChild({ code, plan: planOf(code) }, folder, 5000);
    if (!result.ok) throw new Error(result.reason);
    expect(new Set(result.trace.calls.map((call) => call.result))).toEqual(
      new Set(['{"o":[["ok","file"]]}']),
    );
  }, 30_000);

  it('asks no name server, by any of the ways node:dns has', async () => {
    const code = [
      "import dns from 'node:dns';",
      "import { lookup } from 'node:dns/promises';",
      "import { resolve4 } from 'node:dns';",
      'export async function probe(n) {',
      '  const asks = [',
      "    () => dns.promises.lookup('localhost'),",
      "    () => lookup('localhost'),",
      "    () => resolve4('localhost', () => {}),",
      "    () => new dns.Resolver().resolve4('localhost', () => {}),",
      "    () => new dns.promises.Resolver().resolveAny('localhost'),",
      "    () => dns.reverse('127.0.0.1', () => {}),",
      "    () => dns.lookupService('127.0.0.1', 80, () => {}),",
      '  ];',
      '  const out = [];',
      '  for (const ask of asks) {',
      '    try {',
      '      await ask();',
      "      out.push('asked');",
      '    } catch (error) {',
      '      out.push(error.code);',
      '    }',
      '  }',
      '  return [out.join(), n];',
      '}',
      '',
    ].join('\n');
    const plan = planOf(code, [], { builtin: isBuiltin });
    const result = await runInChild({ code, plan }, folder, 5000);
    if (!result.ok) throw new Error(result.reason);
    expect(result.trace.calls.length).toBeGreaterThan(0);
    const denied = Array.from({ length: 7 }, () => 'ERR_ACCESS_DENIED').join();
    for (const call of result.trace.calls) expect(call.result).toContain(`"${denied}"`);
  }, 30_000);

  it('marks a call refused the network even when the code catches the refusal', async () => {
    const code = [
      "import net from 'node:net';",
      'export function online(n) {',
      '  try {',
      "    net.connect(9, 'localhost');",
      "    return 'online';",
      '  } catch {',
      "    return 'offline';",
      '  }',
      '}',
      'export function add(a, b) {',
      '  return [a, b];',
      '}',
      '',
    ].join('\n');
    const plan = planOf(code, [], { builtin: isBuiltin });
    const result = await runInChild({ code, plan }, folder, 5000);
    if (!result.ok) throw new Error(result.reason);
    const refused = new Set(result.trace.calls.map((call) => `${call.entry} ${call.refused}`));
    expect([...refused].sort()).toEqual(['add undefined', 'online true']);
  }, 30_000);

  it('opens no database with node:sqlite, which writes files the permission model allows', async () => {
    const file = join(folder, 'refuctor-sqlite-test.db');
    const code = [
      "import { DatabaseSync } from 'node:sqlite';",
      'export function open(n) {',
      '  const asks = [',
      `    () => new DatabaseSync(${JSON.stringify(file)}).exec('create table t (x)'),`,
      "    () => new (process.getBuiltinModule('node:sqlite').DatabaseSync)(':memory:'),",
      '  ];',
      '  const said = (ask) => { try { ask(); return "opened"; } catch (e) { return e.code; } };',
      '  return [asks.map(said).join(), n];',
      '}',
      '',
    ].join('\n');
    try {
      const plan = planOf(code, [], { builtin: isBuiltin });
      const result = await runInChild({ code, plan }, folder, 5000);
      if (!result.ok) throw new Error(result.reason);
      expect(result.trace.calls.length).toBeGreaterThan(0);
      for (const call of result.trace.calls)
        expect(call.result).toContain('"ERR_ACCESS_DENIED,ERR_ACCESS_DENIED"');
      expect(existsSync(file)).toBe(false);
    } finally {
      rmSync(file, { force: true });
    }
  }, 30_000);

  it('hands the code none of the variables of the environment but what Node needs', async () => {
    const code = [
      'export function probe(n) {',
      '  return [process.env.REFUCTOR_PROBE_TOKEN ?? "none", typeof process.env.PATH, n];',
      '}',
      '',
    ].join('\n');
    process.env.REFUCTOR_PROBE_TOKEN = 'secret';
    try {
      const result = await runInChild({ code, plan: planOf(code) }, folder, 5000);
      if (!result.ok) throw new Error(result.reason);
      expect(result.trace.calls.length).toBeGreaterThan(0);
      for (const call of result.trace.calls) {
        expect(call.result).toContain('"none"');
        expect(call.result).toContain('"string"');
      }
    } finally {
      delete process.env.REFUCTOR_PROBE_TOKEN;
    }
  }, 30_000);

  it('runs a CommonJS file that imports a module as it runs, as Node would', async () => {
    const code = [
      'exports.eol = async function eol(n) {',
      "  const os = await import('node:os');",
      '  return [os.EOL.length > 0, n];',
      '};',
      '',
    ].join('\n');
    const plan = planOf(code, [], { builtin: isBuiltin });
    expect(plan.mode).toBe('commonjs');
    const result = await runInChild({ code, plan }, folder, 5000);
    if (!result.ok) throw new Error(result.reason);
    expect(result.trace.calls.length).toBeGreaterThan(0);
    for (const call of result.trace.calls) expect(call.result).toContain('[true,');
  }, 30_000);

  it('calls CommonJS through its exports alone, not a function left at its top level', async () => {
    const add = ['function add(a, b) {', '  return [a, b];', '}', ''].join('\n');
    const plan = planOf(`${add}module.exports = { add };\n`);
    expect(plan).toMatchObject({ mode: 'commonjs', entries: [{ name: 'add' }] });
    expect(plan.topLevel).toBeUndefined();
    const before = await runInChild({ code: `${add}exports.add = add;\n`, plan }, folder, 5000);
    // A new exports object, the one it was handed with something else on it, or nothing at all.
    for (const lost of ['module.exports = {};', 'exports.x = 1;', '']) {
      const after = await runInChild({ code: `${add}${lost}\n`, plan }, folder, 5000);
      if (!before.ok || !after.ok) throw new Error('a run did not finish');
      expect(compareRuns(before, after, 5000)).toMatchObject({ where: 'result' });
    }
    // Code that exports nothing is called through its top-level functions.
    const script = `const path = require('node:path');\n${add}`;
    const scripted = planOf(script, [], { builtin: isBuiltin });
    expect(scripted).toMatchObject({ mode: 'commonjs', topLevel: true });
    const ran = await runInChild({ code: script, plan: scripted }, folder, 5000);
    if (!ran.ok) throw new Error(ran.reason);
    expect(ran.trace.calls.every((call) => call.result.startsWith('{"o":[["ok"'))).toBe(true);
  }, 30_000);

  it("runs a CommonJS file that requires Node's own modules, as Node would", async () => {
    const code = [
      '#!/usr/bin/env node',
      "const { basename } = require('node:path');",
      "const util = require('util');",
      'module.exports = function base(p) {',
      "  return [basename(String(p)), util.format('%s', p), typeof __filename];",
      '};',
      '',
    ].join('\n');
    const plan = planOf(code, [], { builtin: isBuiltin });
    expect(plan.mode).toBe('commonjs');
    const result = await runInChild({ code, plan }, folder, 5000);
    if (!result.ok) throw new Error(result.reason);
    expect(result.trace.loadError).toBeUndefined();
    expect(result.trace.calls.length).toBeGreaterThan(0);
    expect(result.trace.calls.every((c) => c.entry === 'default')).toBe(true);
    expect(result.trace.calls.every((c) => c.result.includes('"string"'))).toBe(true);
  }, 30_000);
});

describe.skipIf(!canRunPlans)('signals from a run in a child process', () => {
  it('reach the process itself, and no other', async () => {
    // Signal 0 only asks whether the process is there.
    const code = [
      "import { kill } from 'node:process';",
      'export function probe(n) {',
      '  const ask = (send, pid) => { try { send(pid, 0); return "sent"; } catch (e) { return e.code; } };',
      '  const own = ask(process.kill, process.pid);',
      "  return [own, ask(process.kill, process.ppid), ask(kill, process.ppid), n > 0].join(' ');",
      '}',
      '',
    ].join('\n');
    const plan = planOf(code, [], { builtin: isBuiltin });
    const result = await runInChild({ code, plan }, folder, 5000);
    if (!result.ok) throw new Error(result.reason);
    const said = new Set(
      result.trace.calls.map((call) => call.result.replace(/ (true|false)/, '')),
    );
    expect([...said]).toEqual(['{"o":[["ok","sent ERR_ACCESS_DENIED ERR_ACCESS_DENIED"]]}']);
  }, 30_000);
});
