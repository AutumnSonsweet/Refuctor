import { expect, it } from 'vitest';
import { createJobs } from '../../src/ui/jobs.ts';

it('stops the job before when a new one is claimed', () => {
  const jobs = createJobs();
  const first = jobs.claim();
  expect([first.current(), first.signal.aborted]).toEqual([true, false]);
  const second = jobs.claim();
  expect([first.current(), first.signal.aborted]).toEqual([false, true]);
  expect([second.current(), second.signal.aborted]).toEqual([true, false]);
});

it('is working from the claim until the job shows a result or gives up', () => {
  const jobs = createJobs();
  expect(jobs.working()).toBe(false);
  const first = jobs.claim();
  expect(jobs.working()).toBe(true);
  first.settle();
  expect(jobs.working()).toBe(false);
  // A stopped job settling says nothing of the one after it.
  const second = jobs.claim();
  first.settle();
  expect(jobs.working()).toBe(true);
  second.settle();
  expect(jobs.working()).toBe(false);
});
