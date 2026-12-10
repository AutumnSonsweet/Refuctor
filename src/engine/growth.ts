/**
 * How far a file may grow, for every language: fuck-u-code skips files over 500 KB, so the
 * transforms that grow a file do less of their work as it nears the cap.
 */

/** The most a file may grow to. */
export const SIZE_CAP = 470_000;

/** What the budgeted transforms may fill, leaving room for comments and the other small growers. */
const HEADROOM = 0.85;

/**
 * How much of its usual work a transform that grows a file of `size` characters may do, from 0
 * to 1: all of it while there is room for its usual `growth` (0.3 for a third more), less as the
 * file nears the cap.
 */
export function shareOf(size: number, growth: number): number {
  const room = SIZE_CAP * HEADROOM - size;
  return room <= 0 ? 0 : Math.min(1, room / (size * growth));
}
