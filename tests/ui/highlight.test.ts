import { expect, it } from 'vitest';
import { LEVELS, refuctor } from '../../src/engine/index.ts';
import { GO_EXAMPLES } from '../../src/examples/go.ts';
import { JAVASCRIPT_EXAMPLES } from '../../src/examples/javascript.ts';
import { PYTHON_EXAMPLES } from '../../src/examples/python.ts';
import { TYPESCRIPT_EXAMPLES } from '../../src/examples/typescript.ts';
import { linesOf } from '../../src/files/diff.ts';
import {
  HIGHLIGHT_LIMIT,
  highlight,
  highlightLines,
  linesHtml,
  tokensOf,
} from '../../src/ui/highlight/index.ts';

/** What the browser shows for the HTML: tags gone, entities decoded. */
function text(html: string): string {
  return html
    .replace(/<\/?span[^>]*>/g, '')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&');
}

const kinds = (html: string) =>
  [...html.matchAll(/<span class="tk-(\w+)">([^<]*)<\/span>/g)].map((m) => [m[1], m[2]]);

it('shows every character of the code exactly once', () => {
  for (const example of JAVASCRIPT_EXAMPLES) {
    for (const level of LEVELS) {
      const result = refuctor(example.code, { level, seed: 3, locale: 'zh' });
      if (!result.ok) throw new Error(result.error.message);
      expect(text(highlight(result.code, 'javascript')), example.id).toBe(result.code);
    }
  }
});

it('survives odd input', () => {
  const samples = [
    '',
    'a / b / c',
    'x = /[/]\\//g.test(s) ? 1 : 2',
    'return /a/.test(s)',
    // biome-ignore lint/suspicious/noTemplateCurlyInString: source text with a template literal in it.
    '`a ${b} c` + "d\\"e" + \'f',
    '/* never closed',
    '<div class="x">&amp;</div>',
    '0x1F + 1_000n + .5e-3 + 1.',
    'const 名字 = 你好();',
  ];
  for (const code of samples) expect(text(highlight(code, 'javascript')), code).toBe(code);
});

it('tells regex literals from division', () => {
  expect(kinds(highlight('const r = /ab+c/i;', 'javascript'))).toContainEqual(['re', '/ab+c/i']);
  expect(
    kinds(highlight('const half = total / 2 / 1;', 'javascript')).some(([kind]) => kind === 're'),
  ).toBe(false);
  expect(
    kinds(highlight('const r = (a + b) / 2 / c;', 'javascript')).some(([kind]) => kind === 're'),
  ).toBe(false);
});

it('leaves very large code plain', () => {
  const code = `${'x'.repeat(HIGHLIGHT_LIMIT)} <`;
  expect(highlight(code, 'javascript')).toBe(`${'x'.repeat(HIGHLIGHT_LIMIT)} &lt;`);
});

it('gives the same text line by line, split as diffs split it', () => {
  for (const example of JAVASCRIPT_EXAMPLES) {
    const result = refuctor(example.code, { level: 'summit', seed: 2, locale: 'zh' });
    if (!result.ok) throw new Error(result.error.message);
    expect(highlightLines(result.code, 'javascript').map(text)).toEqual(linesOf(result.code));
  }
  // Text in no language: plain, split the same way.
  expect(highlightLines('a\r\nb\r\n', undefined)).toEqual(['a', 'b']);
  expect(highlightLines('<b>/* x */</b>', undefined)).toEqual(['&lt;b&gt;/* x */&lt;/b&gt;']);
  expect(highlightLines('', 'javascript')).toEqual([]);
});

it('colours a comment over several lines on each of them', () => {
  const lines = highlightLines('/* one\ntwo */ x', 'javascript');
  expect(lines.map(kinds)).toEqual([[['co', '/* one']], [['co', 'two */']]]);
});

it('marks the ranges it is given, across and inside tokens', () => {
  const marks = new Map([[1, [[6, 9]] as const]]);
  const [first, second] = highlightLines('let a;\nconst bcd = 1;', 'javascript', marks);
  expect(first).toBe('<span class="tk-kw">let</span> a;');
  expect(second).toBe(
    '<span class="tk-kw">const</span> <span class="dw">bcd</span> = <span class="tk-nu">1</span>;',
  );
  const [inside] = highlightLines('const', 'javascript', new Map([[0, [[1, 3]] as const]]));
  expect(inside).toBe(
    '<span class="tk-kw">c</span><span class="tk-kw dw">on</span><span class="tk-kw">st</span>',
  );
});

it('gives any run of lines as the whole would have them', () => {
  const code = 'let a = 1; /* one\ntwo\nthree */ f(`x\ny`);\n"s"\n\nreturn /r/;\n';
  const all = highlightLines(code, 'javascript');
  const tokens = tokensOf(code, 'javascript');
  for (let from = 0; from <= all.length; from++) {
    for (let to = from; to <= all.length + 2; to++) {
      expect(linesHtml(code, tokens, { from, to }), `${from}-${to}`).toEqual(all.slice(from, to));
    }
  }
});

it('shows every character of TypeScript exactly once', () => {
  for (const example of TYPESCRIPT_EXAMPLES) {
    for (const level of LEVELS) {
      const result = refuctor(example.code, { level, seed: 3, locale: 'zh' }, 'typescript');
      if (!result.ok) throw new Error(result.error.message);
      expect(text(highlight(result.code, 'typescript')), example.id).toBe(result.code);
    }
  }
});

it("colours TypeScript's own words as keywords, except where they are names", () => {
  const words = (code: string, language: 'javascript' | 'typescript') =>
    kinds(highlight(code, language))
      .filter(([kind]) => kind === 'kw')
      .map(([, word]) => word);
  const code =
    'type Kind = { type?: string; readonly size: number };\nconst k = event.type as Kind;';
  expect(words(code, 'typescript')).toEqual([
    'type',
    'string',
    'readonly',
    'number',
    'const',
    'as',
  ]);
  expect(words(code, 'javascript')).toEqual(['const', 'as']);
});

it('shows every character of Python exactly once, odd input too', () => {
  const odd = ['', '"""', "f'{x", 'def f(:\n  return \\', '# only', 'x = 1_000.5e-3j\n0xFF'];
  for (const code of [...PYTHON_EXAMPLES.map((e) => e.code), ...odd])
    expect(text(highlight(code, 'python'))).toBe(code);
});

it("colours Python's words, strings with their prefixes, comments and calls", () => {
  const code = [
    'import json',
    'def f(x=None):',
    '    s = rb"\\x00" + f"{x!r}" + """long',
    'still"""  # done',
    '    return print(True, 1_000, 2.5j)',
  ].join('\n');
  expect(kinds(highlight(code, 'python'))).toEqual([
    ['kw', 'import'],
    ['kw', 'def'],
    ['fn', 'f'],
    ['li', 'None'],
    ['st', 'rb"\\x00"'],
    ['st', 'f"{x!r}"'],
    ['st', '"""long\nstill"""'],
    ['co', '# done'],
    ['kw', 'return'],
    ['fn', 'print'],
    ['li', 'True'],
    ['nu', '1_000'],
    ['nu', '2.5j'],
  ]);
});

it('colours match, case and type as keywords only where a statement starts with them', () => {
  const code = 'match point:\n    case (0, 0):\n        type = match(case)\ntype Pair = tuple';
  expect(kinds(highlight(code, 'python')).filter(([kind]) => kind === 'kw')).toEqual([
    ['kw', 'match'],
    ['kw', 'case'],
    ['kw', 'type'],
  ]);
});

it('shows every character of Go exactly once, odd input too', () => {
  const odd = ['', '`', '"\\', "'", '/* open', '0x1p-2i 0b1_0 .5e3', 'func f( {'];
  for (const code of [...GO_EXAMPLES.map((e) => e.code), ...odd])
    expect(text(highlight(code, 'go'))).toBe(code);
});

it("colours Go's words, its three kinds of string, comments, numbers and calls", () => {
  const code = [
    'package main',
    '// says hi',
    'func f(r rune) any {',
    '\ts := `raw',
    'still` + "\\t" + string(\'x\')',
    '\treturn fmt.Sprint(nil, true, 0x1F, 1_000, 2.5i) /* done */',
    '}',
  ].join('\n');
  expect(kinds(highlight(code, 'go'))).toEqual([
    ['kw', 'package'],
    ['co', '// says hi'],
    ['kw', 'func'],
    ['fn', 'f'],
    ['st', '`raw\nstill`'],
    ['st', '"\\t"'],
    ['fn', 'string'],
    ['st', "'x'"],
    ['kw', 'return'],
    ['fn', 'Sprint'],
    ['li', 'nil'],
    ['li', 'true'],
    ['nu', '0x1F'],
    ['nu', '1_000'],
    ['nu', '2.5i'],
    ['co', '/* done */'],
  ]);
});
