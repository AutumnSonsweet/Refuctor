/** What only the summit does to Python: dead code under flags nobody turns on. */
import { beforeAll, describe, expect, it } from 'vitest';
import { loadGrammar, printedBy, python } from '../../helpers/python.ts';
import { alone, lines, mess } from './mess.ts';

beforeAll(loadGrammar);

/** The outputs of dead-code alone over some seeds. */
const seeds = (source: string, count = 10) =>
  Array.from({ length: count }, (_, i) =>
    mess(source, { ...alone('dead-code', 'summit'), seed: i + 1 }),
  );

/** How many definitions of functions whose name has `word` in it the code has. */
const definitions = (code: string, word: string) =>
  code.split('\n').filter((line) => new RegExp(`def \\w*${word}\\w*\\(`).test(line)).length;

describe('dead code', () => {
  const source = lines(
    'def total(prices):',
    '    """Sum the prices."""',
    '    n = 0',
    '    for price in prices:',
    '        n += price',
    '    return n',
    '',
    '',
    'def mean(prices):',
    '    return total(prices) / len(prices)',
  );

  it('defines old copies under a flag set to False first, until the file is twenty times bigger', () => {
    for (const output of seeds(source)) {
      expect(output.length).toBeGreaterThan(source.length * 15);
      expect(output.length).toBeLessThanOrEqual(source.length * 22);
      // The flag comes right after the docstring, with a comment about when it was set.
      expect(output).toMatch(/"""Sum the prices\."""\n {4}# .+\n {4}(\w+) = False\n/);
      expect(output).toMatch(/^def mean\(prices\):\n {4}# .+\n {4}\w+ = False\n/m);
      for (const line of output.split('\n').filter((l) => / if \w+:$/.test(l))) {
        expect(line).toMatch(/^ {4}if [A-Z0-9_]+:$/);
      }
    }
    // A copy's own names are old, and what it reads from around it is not.
    const copies = seeds(source).join('\n');
    expect(copies).toMatch(
      / {8}def total_old\(prices_old\):\n {12}"""Sum the prices\."""\n {12}n_old = 0\n/,
    );
    expect(copies).toMatch(/ {8}def \w+\((\w+)\):\n {12}return total\(\1\) \/ len\(\1\)\n/);
  });

  it('counts what the transforms before it added toward the twenty times', () => {
    // A long string nothing changes, so the other transforms add less than dead code has to.
    const padded = `NOTES = """${'la '.repeat(2000).trim()}"""\n\n\n${source}`;
    for (let seed = 1; seed <= 5; seed++) {
      const output = mess(padded, { level: 'summit', seed });
      expect(output.length, `seed ${seed}`).toBeGreaterThan(padded.length * 15);
      expect(output.length, `seed ${seed}`).toBeLessThanOrEqual(padded.length * 22);
    }
  });

  it('keeps what a copy imports: `import json` becomes `import json as json_old`', () => {
    const importing = lines(
      'def dump(rows):',
      '    import json',
      '    from os import path',
      '    return json.dumps(rows) + path.sep',
      '',
      '',
      'def join(parts):',
      '    import os.path',
      '    return os.path.join(*parts)',
      '',
      '',
      'def mean(prices):',
      '    return sum(prices) / len(prices)',
    );
    const outputs = seeds(importing, 20);
    const copied = outputs.filter((output) => /import json as json_\w+/.test(output));
    expect(copied.length).toBeGreaterThan(0);
    for (const output of outputs) {
      expect(output).not.toMatch(/import json_|import path_|from os import path_/);
      // `import os.path` binds os, which no `as` can make old: that function is not copied.
      expect(definitions(output, 'join')).toBe(1);
    }
    for (const output of copied) expect(output).toMatch(/from os import path as path_\w+/);
  });

  it('copies no function whose header or body needs where it was', () => {
    const risky = lines(
      'import functools',
      'class Base:',
      '    def hello(self):',
      '        return "base"',
      'class Child(Base):',
      '    def hello(self):',
      '        return super().hello()',
      'def outer():',
      '    count = 0',
      '    def bump():',
      '        nonlocal count',
      '        count += 1',
      '    return bump',
      'def gen(x=None):',
      '    yield x',
      'def walrus(x=(y := 1)):',
      '    return x',
      '@functools.cache',
      'def cached(x):',
      '    return x',
      'def inline(x): return x',
      'def host(x):',
      '    return x',
      // A copy of reads, before the global, would read SENTINEL before declaring it global.
      'SENTINEL = {}',
      'def reads(x=SENTINEL):',
      '    return x',
      'def declares():',
      '    count = 1',
      '    if count:',
      '        global SENTINEL',
      '    SENTINEL = {}',
      '    return count',
    );
    for (const output of seeds(risky, 5)) {
      expect(output.length).toBeGreaterThan(risky.length * 10);
      expect(output).toMatch(
        /global SENTINEL\n(\s+\S.*\n)*? {4}if \w+:\n {8}def \w+\(\w+=SENTINEL\)/,
      );
      expect(output.split('super()').length).toBe(2);
      expect(definitions(output, 'bump')).toBe(1);
      expect(definitions(output, 'walrus')).toBe(1);
      expect(definitions(output, 'cached')).toBe(1);
      expect(definitions(output, 'inline')).toBe(1);
      expect(output).toContain('def inline(x): return x\n');
    }
  });

  it.skipIf(!python)('changes nothing a program prints', () => {
    const program = lines(
      source,
      'class Cart:',
      '    def __init__(self, items):',
      '        self.items = items',
      '    def count(self):',
      '        return len(self.items)',
      'def evens(limit):',
      '    for n in range(limit):',
      '        if n % 2 == 0:',
      '            yield n',
      'async def twice(x):',
      '    return x * 2',
      'import asyncio',
      // Headers whose copies would turn a function into a generator, or make y its own local.
      'y = 5',
      'def walrus(x=(y := 1)):',
      '    return x',
      'def maker():',
      '    def inner(x=(yield)):',
      '        return x',
      '    yield inner',
      'def shifted(x):',
      '    return x + y',
      'print(total([1, 2]), mean([2, 4]), Cart([1]).count(), list(evens(5)))',
      'print(asyncio.run(twice(3)), shifted(1), walrus())',
    );
    const outputs = seeds(program, 6);
    const [expected, ...printed] = printedBy([program, ...outputs]);
    expect(expected).toBe('3 3.0 1 [0, 2, 4]\n6 2 1\n');
    for (const output of printed) expect(output).toBe(expected);
  });
});
