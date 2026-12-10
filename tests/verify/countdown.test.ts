import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { countdown, MAX_WALL_MS } from '../../src/verify/countdown.ts';

/** Time the host lost, held up together with its run, which no timer saw pass. */
let held: number;

/** Holds the host up for `ms`, then lets its timers catch up. */
function hold(ms: number): void {
  held += ms;
  vi.advanceTimersByTime(0);
}

beforeEach(() => {
  held = 0;
  vi.useFakeTimers();
  vi.spyOn(performance, 'now').mockImplementation(() => Date.now() + held);
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

it('counts the time a run had, and a hold-up as half a second at most', () => {
  const out = vi.fn();
  const clock = countdown(3000, out);
  vi.advanceTimersByTime(1000);
  hold(5000);
  vi.advanceTimersByTime(100);
  expect(clock.counted()).toBe(1500);
  vi.advanceTimersByTime(1400);
  expect(out).not.toHaveBeenCalled();
  vi.advanceTimersByTime(100);
  expect(out).toHaveBeenCalledOnce();
  vi.advanceTimersByTime(10_000);
  expect(out).toHaveBeenCalledOnce();
});

it('stops a run held up again and again once a minute has passed, however little it counted', () => {
  const out = vi.fn();
  const clock = countdown(10_000, out);
  // As a tab long in the background, which the browser wakes only now and then: each wake counts
  // half a second of the ten it went without.
  const wake = () => {
    hold(9900);
    vi.advanceTimersByTime(100);
  };
  for (let i = 0; i < MAX_WALL_MS / 10_000 - 1; i++) wake();
  expect(out).not.toHaveBeenCalled();
  wake();
  expect(out).toHaveBeenCalledOnce();
  expect(clock.counted()).toBeLessThan(10_000);
});

it('stops a run after a minute by a timer of its own, which a browser wakes when ticks it may not', () => {
  // Ticks that never see the time go by.
  vi.spyOn(performance, 'now').mockReturnValue(0);
  const out = vi.fn();
  countdown(10_000, out);
  vi.advanceTimersByTime(MAX_WALL_MS - 1);
  expect(out).not.toHaveBeenCalled();
  vi.advanceTimersByTime(1);
  expect(out).toHaveBeenCalledOnce();
  vi.advanceTimersByTime(MAX_WALL_MS);
  expect(out).toHaveBeenCalledOnce();
});

it('sets no limit by the clock when told to, for a wait that costs nothing while it goes on', () => {
  const out = vi.fn();
  countdown(10_000, out, Number.POSITIVE_INFINITY);
  // Ten minutes, of which each wake counts half a second.
  for (let i = 0; i < 10; i++) {
    hold(59_900);
    vi.advanceTimersByTime(100);
  }
  vi.advanceTimersByTime(4900);
  expect(out).not.toHaveBeenCalled();
  vi.advanceTimersByTime(100);
  expect(out).toHaveBeenCalledOnce();
});

it('sets no timer of its own to stop a wait with no limit by the clock', () => {
  vi.spyOn(performance, 'now').mockReturnValue(0);
  const out = vi.fn();
  countdown(10_000, out, Number.POSITIVE_INFINITY);
  vi.advanceTimersByTime(10 * MAX_WALL_MS);
  expect(out).not.toHaveBeenCalled();
});

it('says nothing once stopped', () => {
  const out = vi.fn();
  countdown(1000, out).stop();
  vi.advanceTimersByTime(MAX_WALL_MS);
  expect(out).not.toHaveBeenCalled();
});
