import { describe, expect, it } from 'vitest';
import { LEVELS, refuctor } from '../../src/engine/index.ts';
import { JAVASCRIPT_EXAMPLES } from '../../src/examples/javascript.ts';
import { TYPESCRIPT_EXAMPLES } from '../../src/examples/typescript.ts';
import { diff, linesOf } from '../../src/files/diff.ts';
import { diffData, wordBlocks, wordMarks } from '../../src/ui/diff-data.ts';

const marked = (text: string, ranges: readonly (readonly [number, number])[]) =>
  ranges.map(([from, to]) => text.slice(from, to));

it('marks the words two lines do not share', () => {
  const a = 'const total = sum(items);';
  const b = 'const diff = sum(temp1);';
  const marks = wordMarks(a, b);
  expect(marks).toBeDefined();
  const [inA, inB] = marks as NonNullable<typeof marks>;
  expect(marked(a, inA)).toEqual(['total', 'items']);
  expect(marked(b, inB)).toEqual(['diff', 'temp1']);
});

it('marks words only on the side that has them', () => {
  const a = 'return a + b;';
  const b = 'return a + b + c;';
  const [inA, inB] = wordMarks(a, b) as NonNullable<ReturnType<typeof wordMarks>>;
  expect(inA).toEqual([]);
  expect(marked(b, inB).join('')).toBe(' + c');
});

it('counts words in any script', () => {
  const a = 'let 总价 = 0;';
  const b = 'let 最终版 = 0;';
  const [inA, inB] = wordMarks(a, b) as NonNullable<ReturnType<typeof wordMarks>>;
  expect(marked(a, inA)).toEqual(['总价']);
  expect(marked(b, inB)).toEqual(['最终版']);
});

it('leaves lines with too little in common unmarked, as editors do', () => {
  expect(wordMarks('export function subtotal(items) {', '// 佛祖保佑，永无 BUG')).toBeUndefined();
  expect(wordMarks('same', 'same')).toBeUndefined();
  const long = 'x'.repeat(1001);
  expect(wordMarks(long, `${long}y`)).toBeUndefined();
});

it('finds the blocks of words a full diff finds, with or without searching', () => {
  const WORDS = /[\p{L}\p{N}_$]+|\s+|[^\p{L}\p{N}_$\s]/gu;
  const words = (line: string) => line.match(WORDS) ?? [];
  const pairs: [string[], string[]][] = [
    // Words that come again round what changed, which only the search places right.
    [
      ['w', 's', 's'],
      ['w', 'y', 's'],
    ],
    [
      ['a', 'X', 'c'],
      ['a', 'Y', 'X', 'Z', 'c'],
    ],
    [['x'], ['x', 'x']],
    [[], ['new']],
    [['same'], ['same']],
  ];
  const examples = [
    ...JAVASCRIPT_EXAMPLES.map((example) => ({ example, language: 'javascript' as const })),
    ...TYPESCRIPT_EXAMPLES.map((example) => ({ example, language: 'typescript' as const })),
  ];
  for (const { example, language } of examples) {
    for (const level of LEVELS) {
      const result = refuctor(example.code, { level, seed: 2, locale: 'zh' }, language);
      if (!result.ok) throw new Error(result.error.message);
      const a = linesOf(example.code);
      const b = linesOf(result.code);
      for (const block of diff(a, b)) {
        if (block.same) continue;
        const pairsHere = Math.min(block.aEnd - block.a, block.bEnd - block.b);
        for (let i = 0; i < pairsHere; i++)
          pairs.push([words(a[block.a + i] as string), words(b[block.b + i] as string)]);
      }
    }
  }
  expect(pairs.length).toBeGreaterThan(200);
  for (const [a, b] of pairs)
    expect(wordBlocks(a, b), `${a.join('')} | ${b.join('')}`).toEqual(diff(a, b));
});

it('marks lines that keep half of what the longer has', () => {
  expect(wordMarks('ab cd', 'ab ef')).toBeDefined();
  expect(wordMarks('ab cde', 'ab efg')).toBeUndefined();
});

describe('what the diff view draws from', () => {
  const before = 'const total = 1;\nlet name = "a";\n\tkeep();\n';
  const after = 'const total = 1;\nlet title = "a";\n\tkeep();\n// 合计\n';

  it('has the line diff, each line coloured with its changed words marked, and its width', () => {
    const data = diffData({ before, after, language: 'javascript', changed: true });
    expect(data.blocks).toEqual(diff(linesOf(before), linesOf(after)));
    expect(data.html.a[1]).toContain('<span class="dw">name</span>');
    expect(data.html.b[1]).toContain('<span class="dw">title</span>');
    expect(data.html.b[0]).toContain('<span class="tk-kw">const</span>');
    expect(data.html.b[1]).toContain('<span class="tk-st">"a"</span>');
    expect(data.html.b[3]).toBe('<span class="tk-co">// 合计</span>');
    // A tab and a CJK character are two columns wide.
    expect(data.widths.a).toEqual([16, 15, 9]);
    expect(data.widths.b).toEqual([16, 16, 9, 7]);
  });

  it('keeps a file that did not change in one block, and text in no language plain', () => {
    const data = diffData({ before, after: before, language: undefined, changed: false });
    expect(data.blocks).toEqual([{ same: true, a: 0, aEnd: 3, b: 0, bEnd: 3 }]);
    expect(data.html.b).toEqual(['const total = 1;', 'let name = "a";', '\tkeep();']);
  });

  it('goes to the worker and back as it is', () => {
    const data = diffData({ before, after, language: 'typescript', changed: true });
    expect(structuredClone(data)).toEqual(data);
  });
});
