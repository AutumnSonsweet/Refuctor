/**
 * Line diffs, for the page's diff view and the counts of added and removed lines the page and
 * the command line print. Myers' algorithm in linear space, as git and most editors use.
 *
 * Lines that only one side has cannot be in common, so they are left out of the search first,
 * as git does: after a heavy rewrite few lines are left to match. A search that runs past its
 * budget stops, and the part it had not split yet counts as replaced, so a huge file costs time
 * in proportion to its size and its diff is still correct, only less tight.
 */

/** A run of items: the same on both sides, or replaced, where either side may be empty. */
export interface Block {
  same: boolean;
  /** Where the run starts and ends in the old items and in the new ones. */
  a: number;
  aEnd: number;
  b: number;
  bEnd: number;
}

/** Steps the search may take for each item it looks at, and at least. */
const BUDGET_PER_ITEM = 200;
const MIN_BUDGET = 100_000;

/** The blocks that turn `a` into `b`, in order, with the fewest changed items it can find. */
export function diff<T>(a: readonly T[], b: readonly T[]): Block[] {
  const ids = new Map<T, number>();
  const idOf = (item: T) => {
    let id = ids.get(item);
    if (id === undefined) {
      id = ids.size;
      ids.set(item, id);
    }
    return id;
  };
  const aIds = Int32Array.from(a, idOf);
  const bIds = Int32Array.from(b, idOf);
  const inA = new Uint8Array(ids.size);
  const inB = new Uint8Array(ids.size);
  for (const id of aIds) inA[id] = 1;
  for (const id of bIds) inB[id] = 1;
  const aKept = keptWhere(aIds, inB);
  const bKept = keptWhere(bIds, inA);
  const runs = common(pick(aIds, aKept), pick(bIds, bKept));

  const blocks: Block[] = [];
  let i = 0;
  let j = 0;
  const push = (same: boolean, aEnd: number, bEnd: number) => {
    if (aEnd === i && bEnd === j) return;
    const last = blocks.at(-1);
    if (last && last.same === same) {
      last.aEnd = aEnd;
      last.bEnd = bEnd;
    } else blocks.push({ same, a: i, aEnd, b: j, bEnd });
    i = aEnd;
    j = bEnd;
  };
  for (const run of runs) {
    for (let k = 0; k < run.length; k++) {
      const x = aKept[run.x + k] as number;
      const y = bKept[run.y + k] as number;
      push(false, x, y);
      push(true, x + 1, y + 1);
    }
  }
  push(false, a.length, b.length);
  return blocks;
}

export interface LineChanges {
  added: number;
  removed: number;
}

/** Lines removed and added between two texts. */
export function lineChanges(before: string, after: string): LineChanges {
  let added = 0;
  let removed = 0;
  for (const block of diff(linesOf(before), linesOf(after))) {
    if (block.same) continue;
    removed += block.aEnd - block.a;
    added += block.bEnd - block.b;
  }
  return { added, removed };
}

/** A text's lines, without the empty one after a final line break. */
export function linesOf(text: string): string[] {
  if (text === '') return [];
  const lines = text.split(/\r?\n/);
  if (lines.at(-1) === '') lines.pop();
  return lines;
}

function keptWhere(ids: Int32Array, present: Uint8Array): Int32Array {
  const kept: number[] = [];
  ids.forEach((id, index) => {
    if (present[id]) kept.push(index);
  });
  return Int32Array.from(kept);
}

const pick = (ids: Int32Array, at: Int32Array) => at.map((index) => ids[index] as number);

/** Items in common, as runs: `length` items from `x` in the first list and `y` in the second. */
interface Run {
  x: number;
  y: number;
  length: number;
}

/** The longest common subsequence of two lists of ids, as runs in order. */
function common(x: Int32Array, y: Int32Array): Run[] {
  const runs: Run[] = [];
  const budget = { left: Math.max(MIN_BUDGET, BUDGET_PER_ITEM * (x.length + y.length)) };
  // Ranges still to split: from and to in each list.
  const todo: [number, number, number, number][] = [[0, x.length, 0, y.length]];
  for (let range = todo.pop(); range; range = todo.pop()) {
    let [x0, x1, y0, y1] = range;
    let head = 0;
    while (x0 + head < x1 && y0 + head < y1 && x[x0 + head] === y[y0 + head]) head++;
    if (head) runs.push({ x: x0, y: y0, length: head });
    x0 += head;
    y0 += head;
    let tail = 0;
    while (x1 - tail > x0 && y1 - tail > y0 && x[x1 - tail - 1] === y[y1 - tail - 1]) tail++;
    if (tail) runs.push({ x: x1 - tail, y: y1 - tail, length: tail });
    x1 -= tail;
    y1 -= tail;
    if (x0 === x1 || y0 === y1) continue;
    const split = middle(x, x0, x1, y, y0, y1, budget);
    // No split: nothing in common, or out of budget. Either way the range is replaced.
    if (!split) continue;
    const [sx, sy] = split;
    todo.push([x0 + sx, x1, y0 + sy, y1], [x0, x0 + sx, y0, y0 + sy]);
  }
  return runs.sort((p, q) => p.x - q.x);
}

/**
 * A point on a shortest edit path through the range, found by searching from both ends at once
 * (Myers' middle snake, after diff-match-patch's `diff_bisect`). Relative to the range's start.
 */
function middle(
  x: Int32Array,
  x0: number,
  x1: number,
  y: Int32Array,
  y0: number,
  y1: number,
  budget: { left: number },
): [number, number] | undefined {
  const n = x1 - x0;
  const m = y1 - y0;
  const max = Math.ceil((n + m) / 2);
  const offset = max;
  const size = 2 * max + 2;
  const forward = new Int32Array(size).fill(-1);
  const backward = new Int32Array(size).fill(-1);
  forward[offset + 1] = 0;
  backward[offset + 1] = 0;
  const delta = n - m;
  // With an odd delta the paths meet while searching forward, with an even one backward.
  const odd = (delta & 1) !== 0;
  let fStart = 0;
  let fEnd = 0;
  let bStart = 0;
  let bEnd = 0;
  const inside = (split: [number, number]) =>
    (split[0] > 0 || split[1] > 0) && (split[0] < n || split[1] < m) ? split : undefined;

  for (let d = 0; d < max; d++) {
    budget.left -= 2 * d + 1;
    if (budget.left < 0) return undefined;
    for (let k = -d + fStart; k <= d - fEnd; k += 2) {
      const at = offset + k;
      const down =
        k === -d || (k !== d && (forward[at - 1] as number) < (forward[at + 1] as number));
      let fx = down ? (forward[at + 1] as number) : (forward[at - 1] as number) + 1;
      let fy = fx - k;
      while (fx < n && fy < m && x[x0 + fx] === y[y0 + fy]) {
        fx++;
        fy++;
      }
      forward[at] = fx;
      if (fx > n) fEnd += 2;
      else if (fy > m) fStart += 2;
      else if (odd) {
        const other = offset + delta - k;
        if (other >= 0 && other < size && backward[other] !== -1) {
          if (fx >= n - (backward[other] as number)) return inside([fx, fy]);
        }
      }
    }
    for (let k = -d + bStart; k <= d - bEnd; k += 2) {
      const at = offset + k;
      const down =
        k === -d || (k !== d && (backward[at - 1] as number) < (backward[at + 1] as number));
      let bx = down ? (backward[at + 1] as number) : (backward[at - 1] as number) + 1;
      let by = bx - k;
      while (bx < n && by < m && x[x1 - bx - 1] === y[y1 - by - 1]) {
        bx++;
        by++;
      }
      backward[at] = bx;
      if (bx > n) bEnd += 2;
      else if (by > m) bStart += 2;
      else if (!odd) {
        const other = offset + delta - k;
        if (other >= 0 && other < size && forward[other] !== -1) {
          const fx = forward[other] as number;
          const fy = offset + fx - other;
          if (fx >= n - bx) return inside([fx, fy]);
        }
      }
    }
  }
  return undefined;
}
