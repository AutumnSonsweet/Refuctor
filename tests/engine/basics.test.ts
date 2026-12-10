import { describe, expect, it } from 'vitest';
import { cycles } from '../../src/engine/cycles.ts';
import { LEVELS, refuctor } from '../../src/engine/index.ts';
import { EN } from '../../src/engine/pools/en.ts';
import { ZH } from '../../src/engine/pools/zh.ts';
import { Rng } from '../../src/engine/random.ts';
import { JAVASCRIPT_EXAMPLES } from '../../src/examples/javascript.ts';
import { TYPESCRIPT_EXAMPLES } from '../../src/examples/typescript.ts';

const draws = (rng: Rng, n = 5) => Array.from({ length: n }, () => rng.next());

describe('cycles', () => {
  it('finds groups that reach each other and nodes that call themselves', () => {
    const edges: Record<string, string[]> = { a: ['b'], b: ['a', 'c'], c: ['c'], d: ['a'] };
    const found = cycles(Object.keys(edges), (n) => edges[n] ?? []).map((group) => group.sort());
    expect(found.sort()).toEqual([['a', 'b'], ['c']]);
  });

  it('walks a long chain without running out of stack', () => {
    const size = 200_000;
    const next = (n: number) => [(n + 1) % size];
    const [only, ...rest] = cycles(
      Array.from({ length: size }, (_, i) => i),
      next,
    );
    expect(only?.length).toBe(size);
    expect(rest).toEqual([]);
  });
});

describe('Rng', () => {
  it('repeats itself for the same seed only', () => {
    expect(draws(new Rng(7))).toEqual(draws(new Rng(7)));
    expect(draws(new Rng(7))).not.toEqual(draws(new Rng(8)));
  });

  it('forks by label without moving the parent', () => {
    const parent = new Rng(7);
    expect(draws(parent.fork('a'))).toEqual(draws(new Rng(7).fork('a')));
    expect(draws(parent.fork('a'))).not.toEqual(draws(parent.fork('b')));
    expect(draws(parent)).toEqual(draws(new Rng(7)));
  });

  it('shuffles into a permutation and refuses to pick from nothing', () => {
    const items = [1, 2, 3, 4, 5, 6];
    const shuffled = new Rng(3).shuffle(items);
    expect([...shuffled].sort()).toEqual(items);
    expect(shuffled).toEqual(new Rng(3).shuffle(items));
    expect(() => new Rng(1).pick([])).toThrow();
  });
});

describe('output', () => {
  // A change here is a change every user sees for the same seed: update the snapshot on purpose.
  it.each(LEVELS)('stays the same for the same seed at %s', (level) => {
    const example = JAVASCRIPT_EXAMPLES.find((e) => e.id === 'cart');
    const result = refuctor(example?.code as string, { level, seed: 1, locale: 'zh' });
    expect(result.ok && result.code).toMatchSnapshot();
  });

  it('keeps the blank lines between top-level statements, and the line break at the end', () => {
    const source = [
      "import { join } from 'node:path';",
      '',
      'const LIMIT = 10;',
      'const ROOT = "/";',
      '',
      'function clamp(n) {',
      '  return Math.min(n, LIMIT);',
      '}',
      '',
      'export function where(name) {',
      '  return join(ROOT, name, String(clamp(name.length)));',
      '}',
      '',
    ].join('\n');
    for (const level of LEVELS) {
      const result = refuctor(source, { level, seed: 4, locale: 'en' });
      if (!result.ok) throw new Error(result.error.message);
      const { code } = result;
      expect(code.endsWith('}\n') || code.endsWith(';\n'), level).toBe(true);
      // The blank lines of the source, each before the statement it was before.
      expect(code, level).toMatch(/node:path';\n(?:.*\n)*?\nconst \w+ = 10;/);
      expect(code, level).not.toMatch(/= 10;\n\n/);
      expect(code.split('\n\n').length, level).toBeGreaterThanOrEqual(4);
    }
    // Nor more line breaks than the source had.
    const flat = refuctor('const a = 1;\nconst b = a + 1;', {
      level: 'intern',
      seed: 1,
      locale: 'en',
    });
    expect(flat.ok && flat.code).not.toMatch(/\n$|\n\n/);
  });

  it('counts lines as Babel does, whatever ends them', () => {
    const options = { level: 'contractor', seed: 1, locale: 'en', skip: ['comments'] } as const;
    const lines = ['const a = 1;', 'const b = 2;', '', 'const c = 3;', 'export { a, b, c };', ''];
    for (const end of ['\r', '\r\n', ' ']) {
      const result = refuctor(lines.join(end), options);
      expect(result.ok && result.code, JSON.stringify(end)).toMatch(
        /= 2;\n\nconst \w+ = 3;\n.*\n$/,
      );
      // The intern level writes its changes into the source, which keeps its own line breaks.
      const edited = refuctor(lines.join(end), { ...options, level: 'intern' });
      expect(edited.ok && edited.code.split(end).length, JSON.stringify(end)).toBe(lines.length);
      expect(edited.ok && edited.code.endsWith(`;${end}`), JSON.stringify(end)).toBe(true);
    }
    // A line break in a string is one too.
    const inString = "const s = 'x y';\nconst t = 2;\n\nconst u = 3;\nexport { s, t, u };\n";
    const result = refuctor(inString, options);
    expect(result.ok && result.code).toMatch(/= 2;\n\nconst \w+ = 3;/);
  });

  it('puts the comments transforms add to an exported declaration above the export', () => {
    const between = /^\s*export (?:default )?(?:\/\/|\/\*)/m;
    for (const [language, examples] of [
      ['javascript', JAVASCRIPT_EXAMPLES],
      ['typescript', TYPESCRIPT_EXAMPLES],
    ] as const)
      for (const example of examples)
        for (const level of LEVELS)
          for (const seed of [1, 2, 3]) {
            const result = refuctor(example.code, { level, seed, locale: 'en' }, language);
            if (!result.ok) throw new Error(result.error.message);
            expect(result.code, `${example.id} at ${level}, seed ${seed}`).not.toMatch(between);
          }
  });
});

describe('made-up names', () => {
  const POOLS = { zh: ZH, en: EN } as const;
  /** The lists a whole name is picked from, as it is or with a number after it. */
  const LISTS = ['meaningless', 'godSelectors', 'godFlags', 'counters', 'marks'] as const;
  const tokens = (code: string) => new Set(code.match(/[\p{L}_$][\p{L}\p{N}_$]*/gu));
  /** Whether the name is one of the list's, or one with a number after it. */
  const from = (list: readonly string[], name: string) =>
    list.some((n) => name.startsWith(n) && /^\d*$/.test(name.slice(n.length)));

  // Every example at every level, three seeds: each list is drawn from somewhere.
  it.each(['zh', 'en'] as const)('come from the pools of the %s page', (locale) => {
    const own = POOLS[locale].names;
    const other = POOLS[locale === 'zh' ? 'en' : 'zh'].names;
    const ownAll = [...LISTS.flatMap((list) => own[list]), ...own.godParams.flat()];
    const seen = new Set<string>();
    const strays = new Set<string>();
    const aliases = new Set<string>();
    for (const [language, examples] of [
      ['javascript', JAVASCRIPT_EXAMPLES],
      ['typescript', TYPESCRIPT_EXAMPLES],
    ] as const)
      for (const example of examples) {
        const source = tokens(example.code);
        for (const level of LEVELS)
          for (const seed of [1, 2, 3]) {
            const result = refuctor(example.code, { level, seed, locale }, language);
            if (!result.ok) throw new Error(result.error.message);
            for (const name of tokens(result.code)) {
              if (source.has(name)) continue;
              for (const list of LISTS)
                if (from(own[list], name) && !from(other[list], name)) seen.add(`${list} ${name}`);
              if (!from(ownAll, name) && LISTS.some((list) => from(other[list], name)))
                strays.add(name);
            }
            // The aliases of lying-types, which other transforms do not name.
            for (const [, name] of result.code.matchAll(/\btype (\w+) =/g))
              if (!source.has(name as string)) aliases.add(name as string);
          }
      }
    expect([...strays]).toEqual([]);
    // Each list has names of its own the page used.
    for (const list of LISTS)
      expect([...seen].filter((s) => s.startsWith(`${list} `)).length, list).toBeGreaterThan(0);
    expect(aliases.size).toBeGreaterThan(0);
    for (const name of aliases)
      expect(
        own.lieNouns.some((noun) => name.startsWith(noun)),
        name,
      ).toBe(true);
  });
});
