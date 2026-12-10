/**
 * What the diff view draws a file's diff from: the line diff, the words changed inside changed
 * lines, every line as coloured HTML and how wide it is. Plain data from plain text, so a big
 * file's can be worked out in the diff worker (`workers/diff.worker.ts`) while the page goes on,
 * and a small file's on the page, at once.
 */
import { type Block, diff, linesOf } from '../files/diff.ts';
import type { LanguageId } from '../languages.ts';
import { highlightLines, type Ranges } from './highlight/index.ts';

/** Lines longer than this get no word marks. */
const WORD_LIMIT = 1000;

export interface DiffInput {
  before: string;
  after: string;
  /** The language to colour the code as; none for text in no language Refuctor reads. */
  language: LanguageId | undefined;
  /** False for a file that did not change, shown as it is. */
  changed: boolean;
}

export interface DiffData {
  blocks: Block[];
  /** Each line as HTML, coloured, with the words changed in it marked. */
  html: { a: string[]; b: string[] };
  /** How wide each line is, in characters of code. */
  widths: { a: number[]; b: number[] };
}

/** Characters two columns wide, as CJK ones, and tabs, which are two (`tab-size`). */
const WIDE = /[\t⺀-퟿豈-﫿＀-￯]/g;

const widthOf = (line: string) => line.length + (line.match(WIDE)?.length ?? 0);

export function diffData({ before, after, language, changed }: DiffInput): DiffData {
  const a = linesOf(before);
  const b = linesOf(after);
  const blocks = changed
    ? diff(a, b)
    : [{ same: true, a: 0, aEnd: a.length, b: 0, bEnd: b.length }];
  const marksA = new Map<number, Ranges>();
  const marksB = new Map<number, Ranges>();
  for (const block of blocks) {
    if (block.same) continue;
    const pairs = Math.min(block.aEnd - block.a, block.bEnd - block.b);
    for (let i = 0; i < pairs; i++) {
      const marks = wordMarks(a[block.a + i] as string, b[block.b + i] as string);
      if (!marks) continue;
      marksA.set(block.a + i, marks[0]);
      marksB.set(block.b + i, marks[1]);
    }
  }
  return {
    blocks,
    html: {
      a: highlightLines(before, language, marksA),
      b: highlightLines(after, language, marksB),
    },
    widths: { a: a.map(widthOf), b: b.map(widthOf) },
  };
}

const WORD = /[\p{L}\p{N}_$]+|\s+|[^\p{L}\p{N}_$\s]/gu;

/**
 * The words that differ between two lines, as ranges of each; nothing when the lines have too
 * little in common for marks to help, as editors leave such lines whole.
 */
export function wordMarks(a: string, b: string): [Ranges, Ranges] | undefined {
  if (a.length > WORD_LIMIT || b.length > WORD_LIMIT) return undefined;
  const aWords = a.match(WORD) ?? [];
  const bWords = b.match(WORD) ?? [];
  const longest = Math.max(a.replace(/\s/g, '').length, b.replace(/\s/g, '').length);
  // Too little in the words the lines share for what they keep to be enough: no need to look.
  if (sharedLength(aWords, bWords) * 2 < longest) return undefined;
  const aMarks: [number, number][] = [];
  const bMarks: [number, number][] = [];
  let kept = 0;
  let aAt = 0;
  let bAt = 0;
  const span = (list: readonly string[], from: number, to: number) =>
    list.slice(from, to).reduce((sum, word) => sum + word.length, 0);
  for (const block of wordBlocks(aWords, bWords)) {
    const aLength = span(aWords, block.a, block.aEnd);
    const bLength = span(bWords, block.b, block.bEnd);
    if (block.same) {
      kept += aWords.slice(block.a, block.aEnd).join('').replace(/\s/g, '').length;
    } else {
      if (aLength) aMarks.push([aAt, aAt + aLength]);
      if (bLength) bMarks.push([bAt, bAt + bLength]);
    }
    aAt += aLength;
    bAt += bLength;
  }
  return kept * 2 >= longest && (aMarks.length || bMarks.length) ? [aMarks, bMarks] : undefined;
}

/**
 * The length of the words two lines share, as many times as both have each, but spaces: the
 * most two lines can keep.
 */
function sharedLength(a: readonly string[], b: readonly string[]): number {
  const counts = new Map<string, number>();
  for (const word of a) counts.set(word, (counts.get(word) ?? 0) + 1);
  let length = 0;
  for (const word of b) {
    const count = counts.get(word);
    if (!count) continue;
    counts.set(word, count - 1);
    // A word is all spaces or has none.
    if (!/\s/.test(word)) length += word.length;
  }
  return length;
}

/**
 * The blocks `diff` gives for two lines' words, without its search when no word between their
 * common start and common end is on the other line, as when a name was renamed: `diff` leaves
 * such words out before it searches, and what is left is the same on both sides.
 */
export function wordBlocks(a: readonly string[], b: readonly string[]): Block[] {
  const most = Math.min(a.length, b.length);
  let head = 0;
  while (head < most && a[head] === b[head]) head++;
  let tail = 0;
  while (tail < most - head && a[a.length - 1 - tail] === b[b.length - 1 - tail]) tail++;
  const aEnd = a.length - tail;
  const bEnd = b.length - tail;
  const apart = (words: readonly string[], other: readonly string[]) =>
    words.every((word) => !other.includes(word));
  if (!apart(a.slice(head, aEnd), b) || !apart(b.slice(head, bEnd), a)) return diff(a, b);
  const blocks: Block[] = [];
  if (head) blocks.push({ same: true, a: 0, aEnd: head, b: 0, bEnd: head });
  if (aEnd > head || bEnd > head) blocks.push({ same: false, a: head, aEnd, b: head, bEnd });
  if (tail) blocks.push({ same: true, a: aEnd, aEnd: a.length, b: bEnd, bEnd: b.length });
  return blocks;
}
