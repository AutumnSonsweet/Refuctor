import { describe, expect, it } from 'vitest';
import { type Block, diff, lineChanges, linesOf } from '../../src/files/diff.ts';

/** A small deterministic random source, so a failure can be replayed. */
function random(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 2 ** 32;
  };
}

function lcsLength<T>(a: readonly T[], b: readonly T[]): number {
  const row = new Array<number>(b.length + 1).fill(0);
  for (const item of a) {
    let diagonal = 0;
    for (let j = 1; j <= b.length; j++) {
      const above = row[j] as number;
      row[j] = item === b[j - 1] ? diagonal + 1 : Math.max(above, row[j - 1] as number);
      diagonal = above;
    }
  }
  return row[b.length] as number;
}

/** The blocks cover both lists end to end, alternate, and the same ones really are the same. */
function expectValid<T>(a: readonly T[], b: readonly T[], blocks: readonly Block[]): number {
  let i = 0;
  let j = 0;
  let same = 0;
  blocks.forEach((block, index) => {
    expect([block.a, block.b]).toEqual([i, j]);
    if (index > 0) expect(block.same).not.toBe(blocks[index - 1]?.same);
    if (block.same) {
      expect(block.aEnd - block.a).toBe(block.bEnd - block.b);
      expect(a.slice(block.a, block.aEnd)).toEqual(b.slice(block.b, block.bEnd));
      same += block.aEnd - block.a;
    } else expect(block.aEnd - block.a + block.bEnd - block.b).toBeGreaterThan(0);
    i = block.aEnd;
    j = block.bEnd;
  });
  expect([i, j]).toEqual([a.length, b.length]);
  return same;
}

describe('diff', () => {
  it('finds a longest common subsequence', () => {
    const next = random(7);
    for (let round = 0; round < 3000; round++) {
      const letters = 1 + Math.floor(next() * 5);
      const list = () =>
        Array.from({ length: Math.floor(next() * 14) }, () => Math.floor(next() * letters));
      const a = list();
      const b = list();
      const same = expectValid(a, b, diff(a, b));
      expect(same, JSON.stringify({ a, b })).toBe(lcsLength(a, b));
    }
  });

  it('reads two texts as people would, line by line', () => {
    const a = ['function f() {', '  return 1;', '}', ''];
    const b = ['// hello', 'function f() {', '  return 2;', '}', ''];
    expect(diff(a, b)).toEqual([
      { same: false, a: 0, aEnd: 0, b: 0, bEnd: 1 },
      { same: true, a: 0, aEnd: 1, b: 1, bEnd: 2 },
      { same: false, a: 1, aEnd: 2, b: 2, bEnd: 3 },
      { same: true, a: 2, aEnd: 4, b: 3, bEnd: 5 },
    ]);
    expect(diff([], [])).toEqual([]);
    expect(diff(['x'], [])).toEqual([{ same: false, a: 0, aEnd: 1, b: 0, bEnd: 0 }]);
  });

  it('stays correct and quick on a large rewrite, past its budget', () => {
    const next = random(11);
    const a = Array.from({ length: 30_000 }, () => `line ${Math.floor(next() * 400)}`);
    const b = a.flatMap((line) => (next() < 0.5 ? [line] : [`${line}!`, line, '}']));
    const started = performance.now();
    const blocks = diff(a, b);
    expect(performance.now() - started).toBeLessThan(3000);
    expect(expectValid(a, b, blocks)).toBeGreaterThan(0);
  });
});

describe('lineChanges', () => {
  it('counts the lines removed and added', () => {
    expect(lineChanges('a\nb\nc\n', 'a\nB\nc\nd\n')).toEqual({ added: 2, removed: 1 });
    expect(lineChanges('', 'x\n')).toEqual({ added: 1, removed: 0 });
    expect(lineChanges('a\r\nb\r\n', 'a\nb\n')).toEqual({ added: 0, removed: 0 });
  });

  it('splits a text into lines without the empty one after the last break', () => {
    expect(linesOf('')).toEqual([]);
    expect(linesOf('a')).toEqual(['a']);
    expect(linesOf('a\n')).toEqual(['a']);
    expect(linesOf('a\n\n')).toEqual(['a', '']);
  });
});
