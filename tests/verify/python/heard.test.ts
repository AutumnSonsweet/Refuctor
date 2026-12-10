import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { hearRun, type RunnerLine } from '../../../src/verify/python/heard.ts';
import type { RunMessage } from '../../../src/verify/types.ts';

const loaded: RunMessage = { type: 'loaded', loadLogs: ['log:"hi"'], loadError: undefined };
const called: RunMessage = {
  type: 'called',
  calls: [{ entry: 'f', args: '[]', result: '1', logs: [], after: '[]' }],
};

describe('hearing a run', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('ends when the runner says it is done, and lets go of the line', async () => {
    const line: RunnerLine = {};
    const stop = vi.fn();
    const heard = hearRun(line, 1000, stop);
    for (const message of [loaded, called, { type: 'done' } as const]) line.listen?.(message);
    const result = await heard;
    expect(result.ok && result.trace).toEqual({ loadLogs: ['log:"hi"'], calls: called.calls });
    expect(stop).not.toHaveBeenCalled();
    expect(line.listen).toBeUndefined();
    expect(line.gone).toBeUndefined();
  });

  it('cuts a run that outlasts its budget, keeping the calls heard so far', async () => {
    const line: RunnerLine = {};
    const stop = vi.fn();
    const heard = hearRun(line, 1000, stop);
    line.listen?.(loaded);
    line.listen?.(called);
    vi.advanceTimersByTime(1000);
    const result = await heard;
    expect(result.ok && result.trace.cut).toBe(true);
    expect(result.ok && result.trace.calls).toEqual(called.calls);
    expect(stop).toHaveBeenCalledOnce();
  });

  it('does not count the time its host was held up with the runner', async () => {
    let held = 0;
    vi.spyOn(performance, 'now').mockImplementation(() => Date.now() + held);
    const line: RunnerLine = {};
    const stop = vi.fn();
    const heard = hearRun(line, 1000, stop);
    line.listen?.(loaded);
    // As a machine too busy to run either for a few seconds.
    held += 3000;
    vi.advanceTimersByTime(100);
    line.listen?.(called);
    line.listen?.({ type: 'done' });
    const result = await heard;
    expect(result.ok && result.trace.cut).toBeFalsy();
    expect(result.ok && result.ms).toBe(500);
    expect(stop).not.toHaveBeenCalled();
  });

  it('counts a runner that goes before the code loaded as died', async () => {
    const line: RunnerLine = {};
    const stop = vi.fn();
    const heard = hearRun(line, 1000, stop);
    line.gone?.();
    expect(await heard).toEqual({ ok: false, reason: 'died' });
    expect(stop).toHaveBeenCalledOnce();
  });

  it('counts a runner that goes in the middle of the calls as died, not cut', async () => {
    const line: RunnerLine = {};
    const stop = vi.fn();
    const heard = hearRun(line, 1000, stop);
    line.listen?.(loaded);
    line.listen?.(called);
    line.gone?.();
    expect(await heard).toEqual({ ok: false, reason: 'died' });
    expect(stop).toHaveBeenCalledOnce();
    expect(line.gone).toBeUndefined();
  });

  it('counts a run whose runner says it failed as died, and stops the runner', async () => {
    const line: RunnerLine = {};
    const stop = vi.fn();
    const heard = hearRun(line, 1000, stop);
    line.listen?.(loaded);
    line.listen?.(called);
    line.listen?.({ type: 'died' });
    expect(await heard).toEqual({ ok: false, reason: 'died' });
    expect(stop).toHaveBeenCalledOnce();
    expect(line.listen).toBeUndefined();
  });
});
