/** The legacy level's transforms on Python, one at a time: what each writes and where it holds back. */
import { beforeAll, describe, expect, it } from 'vitest';
import { snippetPipelineFor } from '../../../src/engine/index.ts';
import { refuctorPython } from '../../../src/engine/python/index.ts';
import { PY_PIPELINE } from '../../../src/engine/python/transforms/index.ts';
import type { TransformId } from '../../../src/engine/types.ts';
import { loadGrammar, printedBy, python } from '../../helpers/python.ts';
import { alone, lines, mess } from './mess.ts';

beforeAll(loadGrammar);

/** The outputs of one legacy transform alone over many seeds. */
const seeds = (source: string, id: TransformId, count = 20) =>
  Array.from({ length: count }, (_, i) => mess(source, { ...alone(id, 'legacy'), seed: i + 1 }));

describe('the legacy and summit pipelines', () => {
  it.each(['legacy', 'summit'] as const)(
    'run the JavaScript %s transforms in their order, and three only Python has',
    (level) => {
      const ids: string[] = PY_PIPELINE[level].map((transform) => transform.id);
      const shared: readonly string[] = snippetPipelineFor(level);
      expect(ids.filter((id) => shared.includes(id))).toEqual(shared);
      const own = ids.filter((id) => !shared.includes(id));
      expect(own.sort()).toEqual(['just-in-case', 'lying-hints', 'old-idioms']);
    },
  );
});

describe('the do-everything function', () => {
  const source = lines(
    'def area(width, height):',
    '    """Width times height."""',
    '    return width * height',
    '',
    '',
    'def label(name):',
    '    text = name.title()',
    '    return text',
    '',
    '',
    'print(area(2, 3), label("box"), area(width=1, height=2))',
  );

  it('moves bodies into branches picked by a number, and some callers call it directly', () => {
    expect(mess(source, { ...alone('god-function', 'legacy'), seed: 1 })).toBe(
      lines(
        'def _chu_li_suo_you(caozuo, canshu1, canshu2, kaiguan, sf):',
        '    if caozuo == 3:',
        '        return canshu1 * canshu2',
        '    elif caozuo == 2:',
        '        text = canshu1.title()',
        '        return text',
        '',
        '',
        'def area(width, height):',
        '    """Width times height."""',
        '    return _chu_li_suo_you(3, width, height, False, False)',
        '',
        '',
        'def label(name):',
        '    return _chu_li_suo_you(2, name, None, True, True)',
        '',
        '',
        'print(_chu_li_suo_you(3, 2, 3, False, False), _chu_li_suo_you(2, "box", None, True, True), area(width=1, height=2))',
      ),
    );
  });

  it('leaves functions whose body or calls would notice the move', () => {
    const held = lines(
      'def fact(n):',
      '    return 1 if n <= 1 else n * fact(n - 1)',
      'async def fetch(x):',
      '    return x',
      'def count(n):',
      '    yield n',
      'def with_default(x=1):',
      '    return x',
      'def spread(*xs):',
      '    return xs',
      'def keyed(*, k):',
      '    return k',
      'def declares(v):',
      '    global G',
      '    G = v',
      'def rebinds(v):',
      '    v = v + 1',
      '    return v',
      'def opened(v):',
      '    return v',
      'print(opened.__defaults__)',
      '@functools.cache',
      'def cached(v):',
      '    return v',
      'def test_thing():',
      '    assert True',
      'def inline(v): return v',
    );
    const program = lines(
      'import functools',
      'def good_a(x):',
      '    return x + 1',
      // Runs before good_b exists, though do_all already does.
      'try:',
      '    print(good_b(1))',
      'except NameError:',
      '    pass',
      'def good_b(y):',
      '    return y * 2',
      held,
    );
    const outputs = seeds(program, 'god-function', 30);
    expect(outputs.some((output) => /def good_a\(x\):\n {4}return \w+\(\d+, x/.test(output))).toBe(
      true,
    );
    for (const output of outputs) {
      expect(output).toContain(held);
      expect(output).toContain('    print(good_b(1))\n');
    }
    // A body that binds a name the other reads from the module would take it over.
    const clash = lines(
      'count = 10',
      'def bump(n):',
      '    count = n + 1',
      '    return count',
      'def show(n):',
      '    return n + count',
    );
    for (const output of seeds(clash, 'god-function', 30)) expect(output).toBe(clash);
  });

  it.skipIf(!python)('changes nothing a program prints', () => {
    const program = lines(
      'def scale(xs, k):',
      '    out = [x * k for x in xs]',
      '    adder = lambda y: y + k',
      '    return out, adder(1)',
      'def safe_div(a, b):',
      '    try:',
      '        return a / b',
      '    except ZeroDivisionError:',
      '        return None',
      '    finally:',
      '        print("div", a, b)',
      'def tally(words):',
      '    seen = {}',
      '    for w in words:',
      '        seen[w] = seen.get(w, 0) + 1',
      '    def top():',
      '        return max(seen, key=seen.get)',
      '    return top()',
      'def nothing():',
      '    pass',
      'def later():',
      '    return safe_div(1, 0)',
      'print(scale([1, 2], 3), safe_div(4, 2), tally(["a", "b", "a"]))',
      'print(nothing(), later(), safe_div(b=1, a=2), scale(*([5], 2)))',
      'try:',
      '    tally()',
      'except TypeError as error:',
      '    print(error)',
    );
    const results = (['legacy', 'summit'] as const).flatMap((level) =>
      Array.from({ length: 15 }, (_, i) =>
        refuctorPython(program, {
          ...alone('god-function', level),
          level,
          seed: i + 1,
          locale: 'zh',
        }),
      ),
    );
    // A call inside a body that moves is left to the original, or the edits would overlap.
    for (const result of results) {
      const run = result.ok ? result.runs.find(({ id }) => id === 'god-function') : undefined;
      expect(run).toBeDefined();
      expect(run?.dropped).toBeFalsy();
    }
    const outputs = results.map((result) => (result.ok ? result.code : ''));
    expect(outputs.some((output) => output.includes(' == '))).toBe(true);
    const [expected, ...printed] = printedBy([program, ...outputs]);
    expect(expected).toBe(
      'div 4 2\n([3, 6], 4) 2.0 a\ndiv 1 0\ndiv 2 1\nNone None 2.0 ([10], 3)\n' +
        "tally() missing 1 required positional argument: 'words'\n",
    );
    for (const output of printed) expect(output).toBe(expected);
  });
});

describe('lasagna', () => {
  const source = lines(
    'def area(width, height=1):',
    '    return width * height',
    '',
    '',
    'def label(*parts):',
    '    return "-".join(parts)',
    '',
    '',
    'print(area(2, 3), area(width=4))',
    'print(label("a", "b"), label(*"cd"))',
  );

  it('passes calls down layers, copying parameters only where every call fits them', () => {
    expect(mess(source, { ...alone('lasagna', 'legacy'), seed: 4 })).toBe(
      lines(
        'def area(width, height=1):',
        '    return width * height',
        '',
        '',
        'def _area(width, height=1):',
        '    return area(width, height)',
        '',
        '',
        'def _zhen_area(width, height=1):',
        '    return _area(width, height)',
        '',
        '',
        'def label(*parts):',
        '    return "-".join(parts)',
        '',
        '',
        'def _label_new(*args, **kwargs):',
        '    return label(*args, **kwargs)',
        '',
        '',
        'def _chuli_label(*args, **kwargs):',
        '    return _label_new(*args, **kwargs)',
        '',
        '',
        'print(_zhen_area(2, 3), _zhen_area(width=4))',
        'print(_chuli_label("a", "b"), _label_new(*"cd"))',
      ),
    );
  });

  it('keeps recursion, early calls, tests and what it cannot see through direct', () => {
    const kept = lines(
      'import functools',
      'try:',
      '    soon()',
      'except NameError:',
      '    pass',
      'def soon():',
      '    return 3',
      'def fact(n):',
      '    return 1 if n <= 1 else n * fact(n - 1)',
      'def is_even(n):',
      '    return is_odd(n - 1) if n else True',
      'def is_odd(n):',
      '    return is_even(n - 1) if n else False',
      '@functools.cache',
      'def cached(x):',
      '    return x',
      'def test_area():',
      '    assert True',
      'def named():',
      '    return "named"',
      'def outer():',
      '    def inner():',
      '        return 1',
      '    return inner()',
      'print(fact(3), is_even(3), soon(), outer())',
      'print(cached(2), test_area(), named())',
    );
    for (const output of seeds(kept, 'lasagna', 30)) {
      expect(output).toContain('try:\n    soon()\n');
      expect(output).toContain('n * fact(n - 1)\n');
      expect(output).toContain('return is_odd(n - 1) if n');
      expect(output).toContain('return is_even(n - 1) if n');
      expect(output).toContain('print(cached(2), test_area(), named())\n');
      // Only the nested function's own definition and call: no layer calls it.
      expect(output.split('inner(').length).toBe(3);
    }
  });

  it.skipIf(!python)('changes nothing a program prints', () => {
    const program = lines(
      'import asyncio',
      'def total(prices, tax=0.1, /, *, rounding=2):',
      '    return round(sum(prices) * (1 + tax), rounding)',
      'def describe(name, *items, **extra):',
      '    return f"{name}: {len(items)} {sorted(extra)}"',
      'def fact(n):',
      '    return 1 if n <= 1 else n * fact(n - 1)',
      'async def fetch(x):',
      '    await asyncio.sleep(0)',
      '    return x * 2',
      'def count(n):',
      '    yield from range(n)',
      'def report():',
      '    print(total([1, 2]), total([3], 0.5), total([4], rounding=1))',
      '    print(describe("a", 1, 2, k=3), describe(name="b"))',
      '    print(fact(5), list(count(3)), asyncio.run(fetch(4)))',
      '    try:',
      '        describe()',
      '    except TypeError as error:',
      '        print(error)',
      'report()',
    );
    const outputs = seeds(program, 'lasagna', 30);
    expect(outputs.some((output) => output.includes('return total(prices, tax'))).toBe(true);
    const [expected, ...printed] = printedBy([program, ...outputs]);
    expect(expected).toBe(
      "3.3 4.5 4.4\na: 2 ['k'] b: 0 []\n120 [0, 1, 2] 8\n" +
        "describe() missing 1 required positional argument: 'name'\n",
    );
    for (const output of printed) expect(output).toBe(expected);
  });

  it.skipIf(!python)('adds no frame to recursion through a method, a lambda or a callback', () => {
    // Two frames a level, 450 levels deep: close enough to Python's limit of 1000 that a layer
    // on the way down would overflow it.
    const programs = [
      lines(
        'def depth(n):',
        '    if n == 0:',
        '        return 0',
        '    return 1 + Walker().step(n)',
        'class Walker:',
        '    def step(self, n):',
        '        return depth(n - 1)',
        'print(depth(450))',
      ),
      lines(
        'def visit(n):',
        '    if n == 0:',
        '        return 0',
        '    return 1 + STEP["next"](n - 1)',
        'STEP = {"next": lambda n: visit(n)}',
        'print(visit(450))',
      ),
      lines(
        'def count_down(n):',
        '    def helper(k):',
        '        return count_down(k - 1)',
        '    if n == 0:',
        '        return 0',
        '    return 1 + helper(n)',
        'print(count_down(450))',
      ),
      lines(
        'HANDLERS = []',
        'def fire(n):',
        '    total = 0',
        '    for handler in HANDLERS:',
        '        total += handler(n)',
        '    return total',
        'def on(n):',
        '    return 1 + fire(n - 1) if n else 0',
        'HANDLERS.append(on)',
        'print(fire(450))',
      ),
    ];
    for (const program of programs) {
      const outputs = (['legacy', 'summit'] as const).flatMap((level) =>
        [1, 2, 3, 4].flatMap((seed) => {
          const result = refuctorPython(program, { level, seed, locale: 'en' });
          return result.ok ? [result.code] : [];
        }),
      );
      expect(outputs).toHaveLength(8);
      const [expected, ...printed] = printedBy([program, ...outputs]);
      expect(expected).toBe('450\n');
      for (const output of printed) expect(output, program).toBe(expected);
    }
  });
});

describe('loops that call next() themselves', () => {
  const source = lines(
    'def count_up(n):',
    '    total = 0',
    '    for i in range(n):',
    '        if i == 3:',
    '            break',
    '        total += i',
    '    else:',
    '        print("all", n)',
    '    return total',
    '',
    '',
    'def letters():',
    '    word = "abc"',
    '    for k, ch in enumerate(word):',
    '        print(k, ch)',
  );

  it('steps an iterator in a while loop, with a flag for else, and lets it go after', () => {
    expect(mess(source, { ...alone('old-idioms', 'legacy'), seed: 23 })).toBe(
      lines(
        'def count_up(n):',
        '    total = 0',
        '    it = iter(range(n))',
        '    wancheng = False',
        '    while True:',
        '        try:',
        '            i = next(it)',
        '        except StopIteration:',
        '            wancheng = True',
        '            break',
        '        if i == 3:',
        '            break',
        '        total += i',
        '    del it',
        '    if wancheng:',
        '        print("all", n)',
        '    return total',
        '',
        '',
        'def letters():',
        '    word = "abc"',
        '    it = iter(enumerate(word))',
        '    while True:',
        '        try:',
        '            k, ch = next(it)',
        '        except StopIteration:',
        '            break',
        '        print(k, ch)',
        '    del it',
      ),
    );
  });

  it('is legacy code: the contractor still loops with for', () => {
    for (let seed = 1; seed <= 20; seed++) {
      expect(mess(source, { ...alone('old-idioms'), seed })).not.toContain('next(');
    }
  });

  it('nests, with the inner del first where loops end together', () => {
    const nested = lines(
      'def grid():',
      '    rows = [1, 2]',
      '    for r in rows:',
      '        for c in range(2):',
      '            print(r, c)',
    );
    const both = seeds(nested, 'old-idioms', 40).find((output) => output.split('del ').length > 2);
    expect(both).toBeDefined();
    const dels = (both as string).split('\n').filter((line) => line.trim().startsWith('del '));
    expect(dels.map((line) => line.indexOf('del'))).toEqual([8, 4]);
  });

  it('leaves loops over what it cannot vouch for, and loops outside functions', () => {
    const risky = lines(
      'import asyncio',
      'for top in range(3):',
      '    print(top)',
      'def given(xs):',
      '    for x in xs:',
      '        print(x)',
      'def unpacked():',
      '    pairs = [(1, 2)]',
      '    for a, b in pairs:',
      '        print(a, b)',
      'def rebound():',
      '    items = [1, 2]',
      '    for x in items:',
      '        items = []',
      'def into_field(box):',
      '    for box.x in range(3):',
      '        pass',
      'def one_line():',
      '    for x in range(3): print(x)',
      'async def later(xs):',
      '    async for x in xs:',
      '        print(x)',
      'class Table:',
      '    for col in range(3):',
      '        pass',
    );
    for (const output of seeds(risky, 'old-idioms', 30)) expect(output).not.toContain('next(');
    const shadowed = lines('def next(it):', '    return 0', '', source);
    for (const output of seeds(shadowed, 'old-idioms', 30)) expect(output).not.toContain('iter(');
  });

  it.skipIf(!python)('changes nothing a program prints', () => {
    const program = lines(
      source,
      'def pairs():',
      '    table = {"a": 1, "b": 2}',
      '    out = []',
      '    for key in table:',
      '        for j in range(2):',
      '            if j:',
      '                continue',
      '            out.append((key, j))',
      '    return out',
      'def leaks():',
      '    for x in range(2):',
      '        next(iter([]))',
      'print(count_up(2), count_up(9))',
      'letters()',
      'print(pairs())',
      'try:',
      '    leaks()',
      'except StopIteration:',
      '    print("stopped")',
    );
    const outputs = seeds(program, 'old-idioms', 30);
    expect(outputs.some((output) => output.includes('next(it'))).toBe(true);
    const [expected, ...printed] = printedBy([program, ...outputs]);
    expect(expected).toBe("all 2\n1 3\n0 a\n1 b\n2 c\n[('a', 0), ('b', 0)]\nstopped\n");
    for (const output of printed) expect(output).toBe(expected);
  });
});

describe('reused variables', () => {
  const source = lines(
    'def receipt(prices):',
    '    count = len(prices)',
    '    print("items", count)',
    '    label = "paid"',
    '    print(label)',
    '    done = True',
    '    return done',
  );

  it('moves each local into the one before it once that one is done with', () => {
    expect(mess(source, { ...alone('reuse-variables', 'legacy'), seed: 1 })).toBe(
      lines(
        'def receipt(prices):',
        '    count = len(prices)',
        '    print("items", count)',
        '    count = "paid"',
        '    print(count)',
        '    count = True',
        '    return count',
      ),
    );
  });

  it('leaves locals that overlap, hold more than plain values, or are seen elsewhere', () => {
    const kept = lines(
      'def overlap(prices):',
      '    count = len(prices)',
      '    label = "paid"',
      '    print(count, label)',
      'def listed():',
      '    a = [1]',
      '    print(a)',
      '    b = 2',
      '    print(b)',
      'def given(n):',
      '    a = n',
      '    print(a)',
      '    b = 2',
      '    print(b)',
      'def printed():',
      '    a = 1',
      '    print(a)',
      '    b = 2',
      '    print(f"{b=}")',
      'def self_read():',
      '    a = 1',
      '    print(a)',
      '    b = b + 1',
      'def seen():',
      '    a = 1',
      '    print(a)',
      '    b = 2',
      '    return lambda: b',
      'def deeper(c):',
      '    a = 1',
      '    print(a)',
      '    if c:',
      '        b = 2',
      '        print(b)',
      'def annotated():',
      '    a = 1',
      '    print(a)',
      '    b: int = 2',
      '    print(b)',
      'def deleted():',
      '    a = 1',
      '    print(a)',
      '    b = 2',
      '    del b',
      'def declared():',
      '    global a',
      '    a = 1',
      '    print(a)',
      '    b = 2',
      '    print(b)',
    );
    for (const output of seeds(kept, 'reuse-variables', 30)) expect(output).toBe(kept);
  });

  it.skipIf(!python)('changes nothing a program prints', () => {
    const program = lines(
      source,
      'def rows(table):',
      '    for row in table:',
      '        width = len(row)',
      '        print(width)',
      '        name = f"row {len(row)}"',
      '        print(name)',
      '        ok = len(row) > 1',
      '        print(ok)',
      'print(receipt([1, 2]))',
      'rows([[1, 2], [3]])',
    );
    const outputs = seeds(program, 'reuse-variables', 20);
    expect(outputs.some((output) => output.includes('width = f"row'))).toBe(true);
    const [expected, ...printed] = printedBy([program, ...outputs]);
    expect(expected).toBe('items 2\npaid\nTrue\n2\nrow 2\nTrue\n1\nrow 1\nFalse\n');
    for (const output of printed) expect(output).toBe(expected);
  });
});

describe('discarded calls', () => {
  const source = lines(
    '"""Totals."""',
    'from __future__ import annotations',
    '',
    '',
    'def total(prices):',
    '    """Sum the prices."""',
    '    n = 0',
    '    for price in prices:',
    '        n += price',
    '    return n',
    '',
    '',
    'def mean(prices):',
    '    count = len(prices)',
    '    return total(prices) / count',
  );

  it('copies a number for nothing, and parses JSON for nothing, importing what they need', () => {
    expect(mess(source, { ...alone('discarded-calls', 'legacy'), seed: 27 })).toBe(
      lines(
        '"""Totals."""',
        'from __future__ import annotations',
        'import copy as _copy',
        'import json as _json',
        '',
        '',
        'def total(prices):',
        '    """Sum the prices."""',
        '    n = 0',
        '    for price in prices:',
        '        n += price',
        '    return n',
        '',
        '',
        'def mean(prices):',
        '    _json.loads("null")',
        '    count = len(prices)',
        '    _copy.deepcopy(count)',
        '    return total(prices) / count',
      ),
    );
  });

  it('uses the imports the head has, and none a name in the file would hide', () => {
    const imported = lines(
      'import json, copy',
      '',
      'def mean(prices):',
      '    count = len(prices)',
      '    return sum(prices) / count',
      '',
      'def parse(json):',
      '    size = len(json)',
      '    return size',
    );
    for (const output of seeds(imported, 'discarded-calls', 30)) {
      expect(output.split('\n').filter((line) => line.startsWith('import'))).toEqual([
        'import json, copy',
      ]);
      expect(output.slice(output.indexOf('def parse'))).not.toContain('json.loads');
    }
    const taken = lines(
      'def mean(prices, _copy=None):',
      '    count = len(prices)',
      '    _json = count',
      '    return _json',
    );
    for (const output of seeds(taken, 'discarded-calls', 30)) expect(output).toBe(taken);
  });

  it.skipIf(!python)('changes nothing a program prints', () => {
    const program = lines(source, 'print(total([1, 2.5]), mean([3, 4]))', 'print(mean([]))');
    const outputs = seeds(program, 'discarded-calls', 30);
    const [expected, ...printed] = printedBy([program, ...outputs]);
    expect(expected).toBe('3.5 3.5\nraised ZeroDivisionError\n');
    for (const output of printed) expect(output).toBe(expected);
  });
});

describe('write-only fields', () => {
  const source = lines(
    '"""Totals."""',
    'import math',
    '',
    '',
    'def total(prices, _G=None):',
    '    """Sum the prices."""',
    '    n = 0',
    '    label = "sum"',
    '    rows = list(prices)',
    '    for price in rows:',
    '        n += price',
    '    return n',
    '',
    '',
    'def twice(x):',
    '    return x * 2',
  );

  it('indents the bag as the file is, with tabs in a file of tabs', () => {
    const tabbed = source.replaceAll('    ', '\t');
    const out = mess(tabbed, { ...alone('write-only', 'legacy'), seed: 2 });
    expect(out).toContain('\n\t__getitem__ = lambda');
    expect(out).not.toMatch(/^ +\S/m);
  });

  it('keeps last values in a bag at the top of the module, under a name the file leaves free', () => {
    expect(mess(source, { ...alone('write-only', 'legacy'), seed: 2 })).toBe(
      lines(
        '"""Totals."""',
        'import math',
        'import threading as _threading',
        'class _Dai(_threading.local):',
        '    __getitem__ = lambda self, key: self.__dict__[key]',
        '    __setitem__ = lambda self, key, value: self.__dict__.__setitem__(key, value)',
        '    get = lambda self, key, default=None: self.__dict__.get(key, default)',
        '_GG = _Dai()',
        '',
        '',
        'def total(prices, _G=None):',
        '    """Sum the prices."""',
        '    n = 0',
        '    _GG["total.last_n"] = n',
        '    label = "sum"',
        '    _GG["total.last_label"] = label',
        '    rows = list(prices)',
        '    for price in rows:',
        '        n += price',
        '    return n',
        '',
        '',
        'def twice(x):',
        '    return x * 2',
      ),
    );
  });

  it('counts calls and marks returns, but keeps nothing that could hold on to a resource', () => {
    const outputs = seeds(source, 'write-only', 30);
    expect(outputs.some((output) => output.includes('_GG["total.'))).toBe(true);
    for (const output of outputs) {
      expect(output).not.toMatch(/last_rows|twice\./);
      expect(output.match(/^_GG = _Dai\(\)$/gm)?.length ?? 0).toBe(output === source ? 0 : 1);
    }
  });

  it('leaves a body on its header line, where tree-sitter would misread a field first', () => {
    const inline = lines('def scale(s) -> int: n = 1; return n * s', '');
    for (const seed of [1, 2, 3, 4, 5, 6, 7, 8]) {
      const options = { ...alone('write-only', 'legacy'), level: 'legacy' as const, seed };
      const result = refuctorPython(inline, { ...options, locale: 'zh' });
      expect(result.ok && result.code).toBe(inline);
      expect(result.ok && result.runs.find((run) => run.id === 'write-only')).toEqual({
        id: 'write-only',
        changes: 0,
      });
    }
  });

  it.skipIf(!python)('changes nothing a program prints', () => {
    const program = lines(source, 'print(total([1, 2.5]), twice(3))', 'print(total(None))');
    const outputs = seeds(program, 'write-only', 30);
    const [expected, ...printed] = printedBy([program, ...outputs]);
    expect(expected).toBe('3.5 6\nraised TypeError\n');
    for (const output of printed) expect(output).toBe(expected);
  });
});

describe('the global bag', () => {
  const source = lines(
    '"""Totals."""',
    '',
    '',
    'def total(prices, rate=1):',
    '    """Sum the prices."""',
    '    n = 0',
    '    label = "sum"',
    '    rows = list(prices)',
    '    for price in rows:',
    '        n += price * rate',
    '',
    '    def show(width):',
    '        text = f"{label}: {n:{width}}"',
    '        size = len(text)',
    '        return text, size',
    '',
    '    return n, show(8)',
    '',
    '',
    'def fact(k):',
    '    if k <= 1:',
    '        return 1',
    '    return k * fact(k - 1)',
  );

  it('moves parameters and plain locals into the bag, saved first and restored last', () => {
    expect(mess(source, { ...alone('global-bag', 'legacy'), seed: 3 })).toBe(
      lines(
        '"""Totals."""',
        'import threading as _threading',
        'class _Dai(_threading.local):',
        '    __getitem__ = lambda self, key: self.__dict__[key]',
        '    __setitem__ = lambda self, key, value: self.__dict__.__setitem__(key, value)',
        '    get = lambda self, key, default=None: self.__dict__.get(key, default)',
        '_G = _Dai()',
        '',
        '',
        'def total(prices, rate=1):',
        '    """Sum the prices."""',
        '    old_prices = _G.get("prices")',
        '    old_rate = _G.get("rate")',
        '    try:',
        '        _G["prices"] = prices',
        '        _G["rate"] = rate',
        '        n = 0',
        '        label = "sum"',
        '        rows = list(_G["prices"])',
        '        for price in rows:',
        '            n += price * _G["rate"]',
        '',
        '        def show(width):',
        '            old_width = _G.get("width")',
        '            old_text = _G.get("text")',
        '            old_size = _G.get("size")',
        '            try:',
        '                _G["width"] = width',
        `                _G["text"] = f"{label}: {n:{_G['width']}}"`,
        '                _G["size"] = len(_G["text"])',
        '                return _G["text"], _G["size"]',
        '            finally:',
        '                _G["width"] = old_width',
        '                _G["text"] = old_text',
        '                _G["size"] = old_size',
        '',
        '        return n, show(8)',
        '    finally:',
        '        _G["prices"] = old_prices',
        '        _G["rate"] = old_rate',
        '',
        '',
        'def fact(k):',
        '    if k <= 1:',
        '        return 1',
        '    return k * fact(k - 1)',
      ),
    );
  });

  const held = lines(
    'import functools',
    '',
    'def gen(xs):',
    '    total = 0',
    '    for x in xs:',
    '        total += x',
    '        yield total',
    '',
    'async def run(x):',
    '    y = 1',
    '    return x + y',
    '',
    '@functools.lru_cache',
    'def cached(n):',
    '    m = n * 2',
    '    return m',
    '',
    'def keeps(path, p):',
    '    p = p.strip()',
    '    rows = []',
    '    late = None',
    '    if path:',
    '        found = 1',
    '    else:',
    '        found = 0',
    '    for item in path:',
    '        rows.append(item)',
    '    del late',
    '    return rows, found, p',
  );

  it('leaves generators, coroutines, decorated functions and locals it cannot vouch for', () => {
    for (const output of seeds(held, 'global-bag', 30)) {
      expect(output).not.toMatch(/"(total|x|xs|y|n|m|p|rows|late|found|item)"/);
    }
    expect(seeds(held, 'global-bag', 30).some((output) => output.includes('G["path"]'))).toBe(true);
  });

  it.skipIf(!python)('changes nothing a program prints, recursion and all', () => {
    const program = lines(
      source,
      'print(total([1, 2.5], 2), fact(6))',
      held,
      'print(list(gen([1, 2])), cached(4), keeps(" ab ", " q "))',
      'print(total(None))',
    );
    const outputs = seeds(program, 'global-bag', 30);
    const [expected, ...printed] = printedBy([program, ...outputs]);
    expect(expected).toBe(
      "(7.0, ('sum:      7.0', 13)) 720\n[1, 3] 8 ([' ', 'a', 'b', ' '], 1, 'q')\nraised TypeError\n",
    );
    for (const output of printed) expect(output).toBe(expected);
  });

  it.skipIf(!python)('gives each thread a bag of its own', () => {
    const program = lines(
      'import threading',
      'import time',
      '',
      'def work(n, step):',
      '    total = 0',
      '    count = n',
      '    while count > 0:',
      '        time.sleep(0)',
      '        total = total + step',
      '        count = count - 1',
      '    return total',
      '',
      'results = {}',
      '',
      'def run(k):',
      '    results[k] = work(100, k)',
      '',
      'threads = [threading.Thread(target=run, args=(k,)) for k in range(1, 9)]',
      'for t in threads:',
      '    t.start()',
      'for t in threads:',
      '    t.join()',
      'print(sorted(results.items()))',
    );
    const outputs = seeds(program, 'global-bag', 10);
    // The module imports threading already: the bag's class uses that import.
    expect(outputs.every((output) => !output.includes('import threading as'))).toBe(true);
    expect(outputs.some((output) => output.includes('G["step"]'))).toBe(true);
    const [expected, ...printed] = printedBy([program, ...outputs]);
    expect(expected).toContain('(8, 800)');
    for (const output of printed) expect(output).toBe(expected);
  });
});

describe('code just in case', () => {
  const source = lines(
    '"""Rates."""',
    'import json',
    '',
    'TAX = 0.1',
    'RATE = 2',
    '',
    '',
    'def total(prices, TAX=TAX):',
    '    n = 0',
    '    for price in prices:',
    '        n += price * RATE',
    '    return json.dumps(n * (1 + TAX))',
    '',
    '',
    'def label(name):',
    '    """Say it."""',
    '    text = "item"',
    '    count = -1',
    '    return f"{text}: {name} {RATE} {count}"',
  );

  it('declares globals it only reads, imports again, and guards what cannot fail', () => {
    expect(mess(source, { ...alone('just-in-case', 'legacy'), seed: 3 })).toBe(
      lines(
        '"""Rates."""',
        'import json',
        '',
        'TAX = 0.1',
        'RATE = 2',
        '',
        '',
        'def total(prices, TAX=TAX):',
        '    import json',
        '    n = 0',
        '    for price in prices:',
        '        n += price * RATE',
        '    return json.dumps(n * (1 + TAX))',
        '',
        '',
        'def label(name):',
        '    """Say it."""',
        '    global RATE',
        '    text = "item"',
        '    try:',
        '        count = -1',
        '    except Exception:',
        '        pass  # 保险起见',
        '    return f"{text}: {name} {RATE} {count}"',
      ),
    );
  });

  it('declares no global a function binds or declares, and imports only plain stdlib heads', () => {
    const held = lines(
      'import json',
      'import os as system',
      'import requests',
      'TAX = 0.1',
      'def scale(TAX=TAX):',
      '    return TAX',
      'def update():',
      '    global TAX',
      '    TAX = 0.2',
      '    return requests, system',
      'def shadow(prices):',
      '    TAX = 1',
      '    json = prices',
      '    return TAX, json',
      'def late():',
      '    return csv.writer, json.dumps',
      'import csv',
    );
    for (const output of seeds(held, 'just-in-case', 30)) {
      expect(output.match(/global/g)).toHaveLength(1);
      expect(output).not.toMatch(/^ +import /m);
    }
    const patched = lines(
      'import json',
      'TARGET = "app.json"',
      'def dump(x):',
      '    return json.dumps(x)',
    );
    for (const output of seeds(patched, 'just-in-case', 30)) {
      expect(output).not.toContain('    import json');
    }
    const unpatched = seeds(patched.replace('app.json', 'app'), 'just-in-case', 30);
    expect(unpatched.some((output) => output.includes('    import json'))).toBe(true);
  });

  it('imports again under the underscore name the transforms import a module by', () => {
    const added = lines('import json as _json', 'def dump(x):', '    return _json.dumps(x)');
    const outputs = seeds(added, 'just-in-case', 30);
    expect(outputs.some((output) => output.includes('    import json as _json'))).toBe(true);
    const chosen = lines('import json as js', 'def dump(x):', '    return js.dumps(x)');
    for (const output of seeds(chosen, 'just-in-case', 30)) {
      expect(output).not.toMatch(/^ +import /m);
    }
  });

  it('leaves alone what could fail, and what is not a local', () => {
    const risky = lines(
      'x = 1',
      'class Shape:',
      '    sides = 0',
      'def f(y):',
      '    a = f"{y}"',
      '    b = y',
      '    c = [y]',
      '    return a, b, c',
    );
    for (const output of seeds(risky, 'just-in-case', 30)) expect(output).not.toContain('try:');
  });

  it.skipIf(!python)('changes nothing a program prints', () => {
    const program = lines(source, 'print(total([1, 2.5]), label("x"))', 'print(total(None))');
    const outputs = seeds(program, 'just-in-case', 30);
    const [expected, ...printed] = printedBy([program, ...outputs]);
    expect(expected).toBe('7.700000000000001 item: x 2 -1\nraised TypeError\n');
    for (const output of printed) expect(output).toBe(expected);
  });
});
