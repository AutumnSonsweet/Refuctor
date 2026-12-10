/**
 * Runs on the page: the job a mode is on, one for each press of a button. A job is claimed at
 * once, on the press, and the mode reads what it needs off the page then: the code, the
 * language, the level. Claiming one stops the job before it: every worker call a job makes takes
 * its signal, so the calls of a stopped job that still wait their turn are never sent, and
 * nothing it finds is shown.
 */
export interface Job {
  /** Aborted once a newer job is claimed. */
  readonly signal: AbortSignal;
  /** Whether no newer job has been claimed since. */
  current(): boolean;
  /** Says the job has shown its first result, or has given up. */
  settle(): void;
}

export interface Jobs {
  /** A new job, which stops the one before it. */
  claim(): Job;
  /** Whether the job claimed last has yet to show its first result or give up. */
  working(): boolean;
}

export function createJobs(): Jobs {
  let latest: { controller: AbortController; settled: boolean } | undefined;
  return {
    claim() {
      latest?.controller.abort();
      const entry = { controller: new AbortController(), settled: false };
      latest = entry;
      return {
        signal: entry.controller.signal,
        current: () => latest === entry,
        settle: () => {
          entry.settled = true;
        },
      };
    },
    working: () => latest !== undefined && !latest.settled,
  };
}
