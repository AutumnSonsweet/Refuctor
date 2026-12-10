import { print } from '../../ast.ts';
import { SIZE_CAP, shareOf } from '../../growth.ts';
import type { TransformContext } from '../types.ts';

/** No run grows a file more than this many times before dead code, so smaller files never measure. */
const MOST_GROWTH = 12;

/**
 * How much of its usual work a transform that grows the file may do, from 0 to 1: all of it while
 * there is room for its usual `growth` (0.3 for a third more), less as the file nears the cap.
 */
export function share(ctx: TransformContext, growth: number): number {
  if (ctx.size * MOST_GROWTH < SIZE_CAP) return 1;
  return shareOf(print(ctx.file).length, growth);
}
