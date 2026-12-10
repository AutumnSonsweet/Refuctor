import { describe, expect, it } from 'vitest';
import { callBatches, runPlan } from '../../src/verify/run.ts';
import type { CallTrace } from '../../src/verify/types.ts';
import { planOf } from '../helpers/behaviour.ts';
import { nodeRealm } from '../helpers/realm.ts';

describe('runPlan', () => {
  it('waits for what an async function returns, in a realm of its own too', async () => {
    const script = 'async function f(a) { return [a]; }';
    const module = 'export async function f(a) { return [a]; }';
    const inContext = await runPlan(script, planOf(script), nodeRealm('script'));
    const here = await runPlan(module, planOf(module), nodeRealm('module'));
    expect(inContext.calls.length).toBeGreaterThan(0);
    expect(inContext.calls.map((c) => c.result)).toEqual(here.calls.map((c) => c.result));
    expect(inContext.calls[0]?.result).not.toContain('promise');
  });

  it('runs a generator a call returns, plain or async, and tells what it yields', async () => {
    const results = async (code: string) => {
      const ran = await runPlan(code, planOf(code), nodeRealm('module'));
      return ran.calls.map((call) => call.result);
    };
    const generator = (star: string, body: string) =>
      `export ${star} f(n) {\n  ${body}\n  return 'end';\n}\n`;
    for (const star of ['function*', 'async function*']) {
      const doubled = await results(generator(star, 'yield n * 2;'));
      const tripled = await results(generator(star, 'yield n * 3;'));
      expect(doubled.length).toBeGreaterThan(0);
      expect(doubled).not.toEqual(tripled);
      expect(doubled[0]).toContain('["returned","end"]');
    }
    const endless = generator('function*', 'for (;;) yield n;');
    expect((await results(endless))[0]).toContain('["more",true]');
  });

  it('marks a call that fetches as refused, whether it lets the refusal out or catches it', async () => {
    const code = [
      'export async function load(a) {',
      "  const reply = await fetch('https://example.com/' + a);",
      '  return reply.status;',
      '}',
      'export async function tryLoad(a) {',
      '  try {',
      "    return (await fetch('https://example.com/' + a)).status;",
      '  } catch {',
      '    return 0;',
      '  }',
      '}',
      'export function add(a, b) {',
      '  return a + b;',
      '}',
    ].join('\n');
    const { calls } = await runPlan(code, planOf(code), nodeRealm('module'));
    const refused = (entry: string) =>
      calls.filter((c) => c.entry === entry).every((c) => c.refused === true);
    expect(calls.some((c) => c.entry === 'load')).toBe(true);
    expect(refused('load')).toBe(true);
    expect(refused('tryLoad')).toBe(true);
    expect(calls.filter((c) => c.entry === 'add' && c.refused)).toEqual([]);
  });
});

const call = (n: number): CallTrace => ({
  entry: 'f',
  args: String(n),
  result: '',
  logs: [],
  after: '',
});

/** Batches sent, as the numbers of the calls in each, with a clock the test moves by hand. */
function batches() {
  const sent: number[][] = [];
  let clock = 0;
  const calls = callBatches(
    (batch) => sent.push(batch.map((c) => Number(c.args))),
    () => clock,
  );
  return {
    sent,
    calls,
    tick: (ms: number) => {
      clock += ms;
    },
  };
}

describe('callBatches', () => {
  it('sends the first hundred calls one by one, then a batch at most every 20 ms', () => {
    const { sent, calls, tick } = batches();
    for (let n = 0; n < 100; n++) calls.add(call(n));
    expect(sent).toEqual(Array.from({ length: 100 }, (_, n) => [n]));

    calls.add(call(100));
    tick(10);
    calls.add(call(101));
    expect(sent).toHaveLength(100);
    tick(10);
    calls.add(call(102));
    expect(sent.at(-1)).toEqual([100, 101, 102]);

    calls.add(call(103));
    calls.flush();
    expect(sent.at(-1)).toEqual([103]);
    expect(sent.flat()).toEqual(Array.from({ length: 104 }, (_, n) => n));
  });

  it('sends nothing on a flush with nothing waiting', () => {
    const { sent, calls } = batches();
    calls.flush();
    calls.add(call(0));
    calls.flush();
    expect(sent).toEqual([[0]]);
  });
});
