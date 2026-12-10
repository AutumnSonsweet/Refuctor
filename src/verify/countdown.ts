/**
 * A time budget counted so that time the host was held up does not use it up: for a run, in the
 * page's sandbox (`workers/sandbox.ts`) and for Python (`python/heard.ts`), on the page and on
 * the command line, and in Go's sandbox on the command line (`go/sandbox.ts`); and on the page
 * for Python to download and start (`workers/python-host.ts`).
 * What is timed goes on apart from the host that counts, in a worker or a process, so the host is
 * free to look at the time meanwhile.
 */

/** How often the time had is added up. */
const TICK_MS = 100;
/**
 * The most one tick adds. A tick that comes later found the host held up together with what it
 * times, as when the machine is too busy to run them or a phone has put the tab away: that time
 * was not the code's, and counting it would call quick code slow.
 */
const MAX_TICK_MS = 500;
/**
 * However little has been counted, a run stops once this much time has passed: a host held up
 * again and again, as a tab long in the background that the browser wakes once a minute, would
 * otherwise let code that never ends run on for minutes. Every budget it bounds is shorter.
 */
export const MAX_WALL_MS = 60_000;

export interface Countdown {
  /** The time counted so far. */
  counted(): number;
  stop(): void;
}

/**
 * Calls `out` once `budgetMs` has been counted, tick by tick, or once `maxWallMs` has passed by
 * the clock. `Infinity` sets no such limit, for a wait that costs nothing while it goes on.
 */
export function countdown(
  budgetMs: number,
  out: () => void,
  maxWallMs: number = MAX_WALL_MS,
): Countdown {
  const begun = performance.now();
  let counted = 0;
  let last = begun;
  const count = () => {
    const at = performance.now();
    counted += Math.min(at - last, MAX_TICK_MS);
    last = at;
    return counted;
  };
  const stop = () => {
    clearInterval(timer);
    clearTimeout(limit);
  };
  const end = () => {
    stop();
    out();
  };
  const timer = setInterval(() => {
    if (count() >= budgetMs || last - begun >= maxWallMs) end();
  }, TICK_MS);
  // Ticks are a repeating timer, which a browser may wake only once a minute in a tab long in the
  // background; a single one it wakes on time.
  const limit = Number.isFinite(maxWallMs) ? setTimeout(end, maxWallMs) : undefined;
  return { counted: count, stop };
}
