import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { Plan } from '../../src/verify/types.ts';
import type { PythonMessage } from '../../src/workers/pyodide.ts';
import { createPythonRuntime } from '../../src/workers/python-host.ts';
import type { RuntimeState } from '../../src/workers/python-runtime.ts';

/** Stands in for the Python worker: says what the test tells it to. */
class FakeWorker {
  onmessage: ((event: { data: PythonMessage }) => void) | null = null;
  onerror: ((event: { preventDefault(): void }) => void) | null = null;
  terminated = false;

  postMessage(): void {}

  terminate(): void {
    this.terminated = true;
  }

  say(message: PythonMessage): void {
    this.onmessage?.({ data: message });
  }
}

let workers: FakeWorker[];
/** Time the page and its worker lost, held up together, which no timer saw pass. */
let held: number;

/** Holds the page and its worker up for `ms`, then lets their timers catch up. */
function hold(ms: number): void {
  held += ms;
  vi.advanceTimersByTime(0);
}

/** Starts Python for a run, and hands back the worker and every state the page heard. */
async function starting() {
  const runtime = createPythonRuntime(() => false);
  const states: RuntimeState[] = [];
  runtime.watch((state) => states.push(state));
  const run = runtime.run('', {} as Plan, new AbortController().signal).catch((error) => error);
  for (let i = 0; i < 5 && workers.length === 0; i++) await Promise.resolve();
  const worker = workers[0] as FakeWorker;
  return { runtime, worker, run, state: () => states.at(-1) };
}

const progress = (loaded: number): PythonMessage => ({ type: 'progress', loaded, total: 100 });

beforeEach(() => {
  workers = [];
  held = 0;
  vi.useFakeTimers();
  vi.spyOn(performance, 'now').mockImplementation(() => Date.now() + held);
  vi.stubGlobal(
    'Worker',
    class extends FakeWorker {
      constructor() {
        super();
        workers.push(this);
      }
    },
  );
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it('waits for a byte of the download 30 s, counted again from each one', async () => {
  const { worker, run, state } = await starting();
  worker.say(progress(10));
  vi.advanceTimersByTime(20_000);
  worker.say(progress(20));
  vi.advanceTimersByTime(29_900);
  expect(state()).toMatchObject({ kind: 'downloading', loaded: 20 });
  vi.advanceTimersByTime(100);
  expect(state()).toEqual({ kind: 'failed', problem: 'download' });
  expect(worker.terminated).toBe(true);
  expect(await run).toMatchObject({ problem: 'download' });
});

it('lets a slow download go on past a minute while bytes keep coming', async () => {
  const { worker, state } = await starting();
  for (let loaded = 1; loaded < 10; loaded++) {
    worker.say(progress(loaded));
    vi.advanceTimersByTime(25_000);
  }
  expect(state()).toMatchObject({ kind: 'downloading', loaded: 9 });
  expect(worker.terminated).toBe(false);
});

it('does not count a download held up as the tab was put away, however long', async () => {
  const { worker, state } = await starting();
  worker.say(progress(10));
  hold(5 * 60_000);
  // The tick after the hold counts half a second of it.
  vi.advanceTimersByTime(29_500);
  expect(state()).toMatchObject({ kind: 'downloading' });
  vi.advanceTimersByTime(100);
  expect(state()).toEqual({ kind: 'failed', problem: 'download' });
});

it('gives Python 30 s to start, not counting the time the page was held up', async () => {
  const { worker, run, state } = await starting();
  worker.say(progress(100));
  hold(20_000);
  vi.advanceTimersByTime(29_500);
  expect(state()).toEqual({ kind: 'starting' });
  vi.advanceTimersByTime(100);
  expect(state()).toEqual({ kind: 'failed', problem: 'start' });
  expect(await run).toMatchObject({ problem: 'start' });
});

it('fails a start held up past a minute', async () => {
  const { worker, state } = await starting();
  worker.say(progress(100));
  hold(40_000);
  vi.advanceTimersByTime(100);
  expect(state()).toEqual({ kind: 'starting' });
  hold(20_000);
  vi.advanceTimersByTime(100);
  expect(state()).toEqual({ kind: 'failed', problem: 'start' });
});

it('stops counting once Python is ready', async () => {
  const { worker, state } = await starting();
  worker.say(progress(100));
  worker.say({ type: 'ready' });
  vi.advanceTimersByTime(120_000);
  expect(state()).toEqual({ kind: 'ready' });
  expect(worker.terminated).toBe(false);
});

it('fails the runs queued behind a failed download the same way, without a second worker', async () => {
  const { runtime, worker, run } = await starting();
  const queued = runtime.run('', {} as Plan, new AbortController().signal).catch((e) => e);
  worker.say({ type: 'failed', problem: 'download' });
  expect(await run).toMatchObject({ problem: 'download' });
  expect(await queued).toMatchObject({ problem: 'download' });
  const later = await runtime.run('', {} as Plan, new AbortController().signal).catch((e) => e);
  expect(later).toMatchObject({ problem: 'download' });
  expect(workers).toHaveLength(1);
});

it('tries to start Python again once asked to', async () => {
  const { runtime, worker, run } = await starting();
  worker.say({ type: 'failed', problem: 'start' });
  await run;
  runtime.retry();
  void runtime.run('', {} as Plan, new AbortController().signal).catch(() => {});
  for (let i = 0; i < 5 && workers.length < 2; i++) await Promise.resolve();
  expect(workers).toHaveLength(2);
});

it('never starts a run whose job was replaced before its turn came', async () => {
  const done = new AbortController();
  done.abort();
  const runtime = createPythonRuntime(() => false);
  await expect(runtime.run('', {} as Plan, done.signal)).rejects.toBe(done.signal.reason);
  expect(workers).toHaveLength(0);

  const { runtime: busy, worker, run } = await starting();
  const replaced = new AbortController();
  const queued = busy.run('', {} as Plan, replaced.signal).catch((e) => e);
  replaced.abort();
  expect(await queued).toBe(replaced.signal.reason);
  // Python may try again by the time its turn comes: a run that started would start a worker.
  worker.say({ type: 'failed', problem: 'start' });
  busy.retry();
  expect(await run).toMatchObject({ problem: 'start' });
  for (let i = 0; i < 10; i++) await Promise.resolve();
  expect(workers).toHaveLength(1);
});

it('counts a run whose runner failed partway as died, and starts Python anew for the next', async () => {
  const { runtime, worker, run } = await starting();
  worker.say({ type: 'ready' });
  for (let i = 0; i < 10; i++) await Promise.resolve();
  const call = { entry: 'f', args: '[]', result: '1', logs: [], after: '[]' };
  worker.say({ type: 'loaded', loadLogs: [], loadError: undefined });
  worker.say({ type: 'called', calls: [call] });
  worker.say({ type: 'died' });
  expect(await run).toEqual({ ok: false, reason: 'died' });
  expect(worker.terminated).toBe(true);
  void runtime.run('', {} as Plan, new AbortController().signal).catch(() => {});
  for (let i = 0; i < 10; i++) await Promise.resolve();
  expect(workers).toHaveLength(2);
});
