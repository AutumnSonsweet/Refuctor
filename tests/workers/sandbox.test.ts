import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { CallTrace, Plan, RunMessage } from '../../src/verify/types.ts';
import { RUN_BUDGET_MS, runInSandbox } from '../../src/workers/sandbox.ts';

/** Stands in for the sandbox worker: says what the test tells it to. */
class FakeWorker {
  onmessage: ((event: { data: RunMessage }) => void) | null = null;
  onerror: ((event: { preventDefault(): void }) => void) | null = null;
  terminated = false;

  postMessage(): void {}

  terminate(): void {
    this.terminated = true;
  }

  say(message: RunMessage): void {
    this.onmessage?.({ data: message });
  }
}

const PLAN = {} as Plan;
const CALL = { entry: 'f', args: '[]', result: '1', logs: [], after: '[]' } as unknown as CallTrace;

let workers: FakeWorker[];
/** Time the page and its workers lost, held up together, which no timer saw pass. */
let held: number;

/** Holds the page and its workers up for `ms`, then lets their timers catch up. */
function hold(ms: number): void {
  held += ms;
  vi.advanceTimersByTime(0);
}

function run() {
  const result = runInSandbox('', PLAN, new AbortController().signal);
  return { result, worker: workers.at(-1) as FakeWorker };
}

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

it('cuts a run that outlasts its budget', async () => {
  const { result, worker } = run();
  worker.say({ type: 'ready' });
  worker.say({ type: 'loaded', loadLogs: [], loadError: undefined });
  vi.advanceTimersByTime(RUN_BUDGET_MS - 100);
  expect(worker.terminated).toBe(false);
  vi.advanceTimersByTime(100);
  expect(worker.terminated).toBe(true);
  await expect(result).resolves.toMatchObject({ ok: true, trace: { cut: true } });
});

it('does not count the time the page was held up with its worker', async () => {
  const { result, worker } = run();
  worker.say({ type: 'ready' });
  vi.advanceTimersByTime(100);
  // As when the machine is too busy to run the browser, or a phone puts the tab away.
  hold(RUN_BUDGET_MS + 500);
  vi.advanceTimersByTime(100);
  expect(worker.terminated).toBe(false);
  worker.say({ type: 'loaded', loadLogs: [], loadError: undefined });
  worker.say({ type: 'called', calls: [CALL] });
  worker.say({ type: 'done' });
  const finished = await result;
  expect(finished).toMatchObject({ ok: true, trace: { calls: [CALL] } });
  expect(finished.ok && finished.trace.cut).toBeFalsy();
  expect(finished.ok && finished.ms).toBeLessThan(RUN_BUDGET_MS / 4);
});

it('still cuts code that runs on while the page is held up now and then', async () => {
  const { result, worker } = run();
  worker.say({ type: 'ready' });
  worker.say({ type: 'loaded', loadLogs: [], loadError: undefined });
  // Three holds, each counted as half a second with the tick that saw it, and 1.5 s besides.
  for (let i = 0; i < 3; i++) {
    vi.advanceTimersByTime(400);
    hold(2000);
  }
  vi.advanceTimersByTime(500);
  expect(worker.terminated).toBe(false);
  vi.advanceTimersByTime(100);
  expect(worker.terminated).toBe(true);
  await expect(result).resolves.toMatchObject({ ok: true, trace: { cut: true } });
});

it('calls a worker that never starts stuck, and does not count time held up while it starts', async () => {
  const { result, worker } = run();
  hold(20_000);
  vi.advanceTimersByTime(9000);
  expect(worker.terminated).toBe(false);
  vi.advanceTimersByTime(1500);
  expect(worker.terminated).toBe(true);
  await expect(result).resolves.toEqual({ ok: false, reason: 'stuck' });
});

it('counts a worker that fails partway, or that the code closes, as died, not cut', async () => {
  for (const end of ['error', 'closed'] as const) {
    const { result, worker } = run();
    worker.say({ type: 'ready' });
    worker.say({ type: 'loaded', loadLogs: [], loadError: undefined });
    worker.say({ type: 'called', calls: [CALL] });
    if (end === 'error') worker.onerror?.({ preventDefault() {} });
    else worker.say({ type: 'died' });
    expect(worker.terminated).toBe(true);
    await expect(result).resolves.toEqual({ ok: false, reason: 'died' });
  }
});
