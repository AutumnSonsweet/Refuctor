/**
 * Python written as it was before the language grew its idioms: comprehensions spelled out as
 * loops, `range(len(xs))`, `d.keys()`, `.format` for f-strings, `super(Cls, self)`,
 * `class Shape(object):`, parentheses around tests and semicolons between statements, and in
 * legacy code and worse, loops that call `next()` themselves. Each rewrite is in ./idioms with
 * the reason it changes nothing; none of them touches what another already rewrote.
 */
import { Claims } from '../../text/claims.ts';
import { extraParentheses, joinedLines } from './idioms/crowded.ts';
import { formatCalls } from './idioms/format.ts';
import { indexedLoops, keysViews } from './idioms/loops.ts';
import { explicitSuper, objectBases } from './idioms/old-classes.ts';
import { unrolledComprehensions } from './idioms/unrolled.ts';
import { whileLoops } from './idioms/while-loops.ts';
import type { PyContext, PyTransform } from './types.ts';

/** The rewrites in the order they claim source: whole statements first, single tokens last. */
const REWRITES: ((ctx: PyContext, claims: Claims) => number)[] = [
  unrolledComprehensions,
  indexedLoops,
  keysViews,
  whileLoops,
  formatCalls,
  explicitSuper,
  objectBases,
  extraParentheses,
  joinedLines,
];

export const oldIdioms: PyTransform = {
  id: 'old-idioms',
  run(ctx) {
    const claims = new Claims();
    return REWRITES.reduce((changes, rewrite) => changes + rewrite(ctx, claims), 0);
  },
};
