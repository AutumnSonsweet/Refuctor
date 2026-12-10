import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import {
  connect,
  moving,
  retire,
  serve,
  signalled,
  TimeoutError,
  WorkerError,
} from '../../src/workers/rpc.ts';

interface Sent {
  id: number;
  method: string;
  args: unknown[];
}

/** Stands in for a Worker: records what it is sent and answers when told to. */
class FakeWorker {
  onmessage: ((event: { data: unknown }) => void) | null = null;
  onerror: ((event: { message: string; preventDefault(): void }) => void) | null = null;
  sent: Sent[] = [];
  terminated = false;

  postMessage(message: Sent): void {
    structuredClone(message.args);
    this.sent.push(message);
  }

  terminate(): void {
    this.terminated = true;
  }

  answer(index: number, value: unknown): void {
    const request = this.sent[index] as Sent;
    this.onmessage?.({ data: { id: request.id, ok: true, value } });
  }
}

type Api = { slow: (n: number) => number; fast: (n: number) => number; fn: (f: unknown) => void };

const TIMEOUT = 1000;
let workers: FakeWorker[];

function remote() {
  return connect<Api>(() => {
    const worker = new FakeWorker();
    workers.push(worker);
    return worker as unknown as Worker;
  }, TIMEOUT);
}

beforeEach(() => {
  workers = [];
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

it('counts time from when the worker gets to a request, not from when it was queued', async () => {
  const api = remote();
  const first = api.slow(1);
  const second = api.fast(2);
  vi.advanceTimersByTime(TIMEOUT * 0.9);
  workers[0]?.answer(0, 10);
  // The second request has waited longer than the timeout, but has only run for 90% of it.
  vi.advanceTimersByTime(TIMEOUT * 0.9);
  workers[0]?.answer(1, 20);
  await expect(first).resolves.toBe(10);
  await expect(second).resolves.toBe(20);
  expect(workers).toHaveLength(1);
});

it('a request that hangs fails alone; the ones behind it go to a fresh worker', async () => {
  const api = remote();
  const hung = api.slow(1);
  const waiting = api.fast(2);
  const failed = expect(hung).rejects.toThrow(TimeoutError);
  vi.advanceTimersByTime(TIMEOUT);
  await failed;
  expect(workers[0]?.terminated).toBe(true);
  expect(workers[1]?.sent.map((s) => s.method)).toEqual(['fast']);
  workers[1]?.answer(0, 20);
  await expect(waiting).resolves.toBe(20);
});

it('gives each method its own time when asked to', async () => {
  const api = connect<Api>(
    () => {
      const worker = new FakeWorker();
      workers.push(worker);
      return worker as unknown as Worker;
    },
    (method) => (method === 'slow' ? TIMEOUT * 10 : TIMEOUT),
  );
  const slow = api.slow(1);
  vi.advanceTimersByTime(TIMEOUT * 5);
  workers[0]?.answer(0, 10);
  await expect(slow).resolves.toBe(10);
  const fast = expect(api.fast(2)).rejects.toThrow(WorkerError);
  vi.advanceTimersByTime(TIMEOUT);
  await fast;
});

it('a crash fails everything waiting, and the next call starts a new worker', async () => {
  const api = remote();
  const a = api.slow(1);
  const b = api.fast(2);
  workers[0]?.onerror?.({ message: 'boom', preventDefault() {} });
  await expect(a).rejects.toThrow('boom');
  await expect(b).rejects.toThrow('boom');
  const c = api.fast(3);
  workers[1]?.answer(0, 30);
  await expect(c).resolves.toBe(30);
});

it('arguments that cannot be sent fail that call and leave the rest working', async () => {
  const api = remote();
  await expect(api.fn(() => 1)).rejects.toThrow();
  const next = api.fast(1);
  workers[0]?.answer(0, 5);
  await expect(next).resolves.toBe(5);
  // The failed call left no clock running.
  vi.advanceTimersByTime(TIMEOUT * 2);
  expect(workers[0]?.terminated).toBe(false);
});

it('passes errors from the worker on', async () => {
  const api = remote();
  const call = api.fast(1);
  const request = workers[0]?.sent[0] as Sent;
  workers[0]?.onmessage?.({ data: { id: request.id, ok: false, error: 'bad input' } });
  await expect(call).rejects.toThrow(new WorkerError('bad input'));
  await expect(call).rejects.not.toBeInstanceOf(TimeoutError);
});

it('retires an idle worker, and the next call starts a fresh one', async () => {
  const api = remote();
  const first = api.fast(1);
  // Busy: retiring waits for nothing and stops nothing.
  retire(api);
  expect(workers[0]?.terminated).toBe(false);
  workers[0]?.answer(0, 10);
  await expect(first).resolves.toBe(10);
  retire(api);
  expect(workers[0]?.terminated).toBe(true);
  const second = api.fast(2);
  expect(workers).toHaveLength(2);
  workers[1]?.answer(0, 20);
  await expect(second).resolves.toBe(20);
});

it('never sends a request whose job was replaced while it waited', async () => {
  const api = remote();
  const job = new AbortController();
  const first = api.slow(1);
  const dropped = signalled(api, job.signal).fast(2);
  const kept = api.fast(3);
  // Waiting on the page, not with the worker.
  expect(workers[0]?.sent.map((s) => s.method)).toEqual(['slow']);
  job.abort();
  await expect(dropped).rejects.toThrow(/abort/i);
  workers[0]?.answer(0, 10);
  await expect(first).resolves.toBe(10);
  expect(workers[0]?.sent.map((s) => s.args[0])).toEqual([1, 3]);
  workers[0]?.answer(1, 30);
  await expect(kept).resolves.toBe(30);
  // Asked after the abort: not sent at all.
  await expect(signalled(api, job.signal).fast(4)).rejects.toThrow(/abort/i);
  expect(workers[0]?.sent).toHaveLength(2);
});

it('lets the worker finish a request whose job was replaced, then sends the next', async () => {
  const api = remote();
  const job = new AbortController();
  const running = signalled(api, job.signal).slow(1);
  const next = api.fast(2);
  job.abort();
  await expect(running).rejects.toThrow(/abort/i);
  // The worker is still on it: the next one waits, and its clock has not started.
  vi.advanceTimersByTime(TIMEOUT * 0.9);
  expect(workers[0]?.sent).toHaveLength(1);
  workers[0]?.answer(0, 10);
  vi.advanceTimersByTime(TIMEOUT * 0.9);
  workers[0]?.answer(1, 20);
  await expect(next).resolves.toBe(20);
  expect(workers).toHaveLength(1);
});

it('is not a thenable, so awaiting it by mistake does not hang', async () => {
  const api = remote();
  expect((api as unknown as { then?: unknown }).then).toBeUndefined();
  await expect(Promise.resolve(api)).resolves.toBe(api);
  expect(workers).toHaveLength(0);
});

it('answers in order on the worker side, even while a method waits', async () => {
  const replies: unknown[] = [];
  const scope = { postMessage: (m: unknown) => replies.push(m), onmessage: null as unknown };
  vi.stubGlobal('self', scope);
  let release = () => {};
  const loaded = new Promise<void>((resolve) => {
    release = resolve;
  });
  serve({
    slow: async () => {
      await loaded;
      return 'slow';
    },
    fast: () => 'fast',
  });
  const send = scope.onmessage as (event: { data: Sent }) => void;
  send({ data: { id: 1, method: 'slow', args: [] } });
  send({ data: { id: 2, method: 'fast', args: [] } });
  // Timers are fake in this file; letting pending promises settle is all it takes.
  const settle = async () => {
    for (let i = 0; i < 10; i++) await Promise.resolve();
  };
  await settle();
  expect(replies).toEqual([]);
  release();
  await settle();
  expect(replies).toEqual([
    { id: 1, ok: true, value: 'slow' },
    { id: 2, ok: true, value: 'fast' },
  ]);
  vi.unstubAllGlobals();
});

it('moves the buffers of a result handed over with moving, and copies the rest', async () => {
  const transfers: unknown[] = [];
  const scope = {
    postMessage: (_: unknown, options?: { transfer?: unknown[] }) =>
      transfers.push(options?.transfer),
    onmessage: null as unknown,
  };
  vi.stubGlobal('self', scope);
  const a = new Uint8Array(4);
  const b = new Uint8Array(8);
  serve({
    moved: () => moving({ files: [a, b, a.subarray(1)] }, [a.buffer, b.buffer, a.buffer]),
    copied: () => ({ files: [a] }),
  });
  const send = scope.onmessage as (event: { data: Sent }) => void;
  send({ data: { id: 1, method: 'moved', args: [] } });
  send({ data: { id: 2, method: 'copied', args: [] } });
  for (let i = 0; i < 10; i++) await Promise.resolve();
  // Each buffer once: one listed twice cannot be sent.
  expect(transfers).toEqual([[a.buffer, b.buffer], []]);
  vi.unstubAllGlobals();
});
