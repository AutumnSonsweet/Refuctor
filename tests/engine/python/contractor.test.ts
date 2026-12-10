/** The contractor's transforms on Python, one at a time: what each writes and where it holds back. */
import { beforeAll, describe, expect, it } from 'vitest';
import {
  SCRIPT_TRANSFORM_IDS,
  snippetPipelineFor,
  TRANSFORM_IDS,
  TYPESCRIPT_TRANSFORM_IDS,
} from '../../../src/engine/index.ts';
import { loadGrammar, printedBy, python } from '../../helpers/python.ts';
import { alone, CONTRACTOR, lines, mess } from './mess.ts';

beforeAll(loadGrammar);

/** The outputs of one transform alone over many seeds. */
const seeds = (source: string, id: Parameters<typeof alone>[0], count = 20) =>
  Array.from({ length: count }, (_, i) => mess(source, { ...alone(id), seed: i + 1 }));

describe('the contractor pipeline', () => {
  it('runs the JavaScript contractor transforms in their order, and two only Python has', () => {
    const shared: readonly string[] = snippetPipelineFor('contractor');
    const scripts: readonly string[] = [...SCRIPT_TRANSFORM_IDS, ...TYPESCRIPT_TRANSFORM_IDS];
    expect(CONTRACTOR.filter((id) => shared.includes(id))).toEqual(shared);
    const own = CONTRACTOR.filter((id) => !shared.includes(id));
    expect(own.sort()).toEqual(['lying-hints', 'old-idioms']);
    expect(own.every((id) => TRANSFORM_IDS.includes(id) && !scripts.includes(id))).toBe(true);
  });
});

describe('arrow code', () => {
  const source = lines(
    'def f(a, b):',
    '    if a and b:',
    '        return 1',
    '    if a and not b:',
    '        x = 2',
    '    s = """x',
    '    y"""',
    '    return s if a else x',
  );

  it('nests what follows an early return in an else, splits `and`, and unfolds ternaries', () => {
    expect(mess(source, { ...alone('arrow-code'), seed: 4 })).toBe(
      lines(
        'def f(a, b):',
        '    if a and b:',
        '        return 1',
        '    else:',
        '        if a:',
        '            if not b:',
        '                x = 2',
        '        s = """x',
        '    y"""',
        '        if a:',
        '            return s',
        '        else:',
        '            return x',
      ),
    );
  });

  it('keeps the test of an early return whole, since its else belongs to all of it', () => {
    for (const output of seeds(source, 'arrow-code')) {
      expect(output).toContain('    if a and b:\n        return 1\n    else:\n');
    }
  });

  it('deepens a file indented with tabs with tabs', () => {
    const tabbed = lines('def f(x):', '\tif x:', '\t\treturn 1', '\ty = x', '\treturn y');
    expect(mess(tabbed, { ...alone('arrow-code'), seed: 1 })).toBe(
      lines('def f(x):', '\tif x:', '\t\treturn 1', '\telse:', '\t\ty = x', '\t\treturn y'),
    );
  });

  it('leaves code outside functions, if/else chains and statements sharing a line alone', () => {
    const plain = lines(
      'if flag:',
      '    raise SystemExit',
      'value = 1 if flag else 2',
      'def f(a):',
      '    if a:',
      '        return 1',
      '    else:',
      '        pass',
      '    y = a if a else 0; z = 1',
      '    return y',
    );
    for (const output of seeds(plain, 'arrow-code')) expect(output).toBe(plain);
  });
});

describe('boolean detours', () => {
  const source = lines(
    'def check(items, key, flag):',
    '    seen = []',
    '    if key is not None and key not in items:',
    '        return False',
    '    for item in items:',
    '        if item and not flag:',
    '            seen.append(item)',
    '    label = "yes" if isinstance(key, str) else "no"',
    '    assert seen or not seen',
    '    while len(seen) > 99:',
    '        seen.pop()',
    '    if seen:',
    '        print(label)',
    '    return key in items',
  );

  it('asks for truthiness the long way, and says comparisons backwards', () => {
    expect(mess(source, { ...alone('boolean-detour'), seed: 2 })).toBe(
      lines(
        'def check(items, key, flag):',
        '    seen = []',
        '    if not key is None and not key in items:',
        '        return False',
        '    for item in items:',
        '        if item and not bool(flag) is not False:',
        '            seen.append(item)',
        '    label = "yes" if (True if isinstance(key, str) else False) else "no"',
        '    assert not len(seen) == 0 or not not not seen',
        '    while bool(len(seen) > 99) is not False:',
        '        seen.pop()',
        '    if seen:',
        '        print(label)',
        '    return key in items',
      ),
    );
  });

  it('compares with True only what is surely a bool, and measures only what is surely a list', () => {
    const outputs = seeds(source, 'boolean-detour', 40).join('\n');
    expect(outputs).not.toMatch(/\b(item|flag|items) (==|is|!=) (True|False)/);
    expect(outputs).not.toMatch(/len\((items|item|flag|key)\)/);
    expect(outputs).toMatch(/len\(seen\) (> 0|!= 0)/);
    expect(outputs).toMatch(/\) (== True|is True|!= False)/);
    expect(outputs).toMatch(/if not bool\(\(?key in items\)?\) is not False|return True\n/);
  });

  it('measures a local added to in place only with what keeps it a collection', () => {
    const added = lines(
      'def f(w, more):',
      '    s = ""',
      '    s += w',
      '    t = []',
      '    t += [more]',
      '    u = []',
      '    u += t',
      '    u *= 2',
      '    if s:',
      '        return "s"',
      '    if t:',
      '        return "t"',
      '    if u:',
      '        return "u"',
      '    return "no"',
    );
    const outputs = seeds(added, 'boolean-detour', 40).join('\n');
    expect(outputs).not.toMatch(/len\(s\)/);
    expect(outputs).toMatch(/len\(t\)/);
    expect(outputs).toMatch(/len\(u\)/);
  });

  it('writes `c and a or b` only when a is truthy and c a bool', () => {
    const ternaries = lines(
      'def f(c, x):',
      '    a = "yes" if isinstance(x, int) else "no"',
      '    b = 0 if isinstance(x, int) else 1',
      '    d = "yes" if c else "no"',
      '    return a, b, d',
    );
    const outputs = seeds(ternaries, 'boolean-detour', 40);
    expect(outputs.some((o) => o.includes('a = isinstance(x, int) and "yes" or "no"'))).toBe(true);
    for (const output of outputs) {
      expect(output).not.toMatch(/b = .* and 0 or/);
      expect(output).not.toMatch(/d = c and/);
    }
  });

  it('keeps a word apart from the keyword before it, and leaves the main guard as it is', () => {
    const tight = lines(
      'def f(n):',
      '    while(n):',
      '        n -= 1',
      '    return n',
      '',
      "if (__name__ == '__main__'):",
      '    f(3)',
    );
    const outputs = seeds(tight, 'boolean-detour', 40);
    expect(outputs.some((o) => /while (bool|not) /.test(o))).toBe(true);
    for (const output of outputs) {
      expect(output).not.toMatch(/while[^\s(]/);
      expect(output).toContain("if (__name__ == '__main__'):");
    }
  });

  it('leaves out builtins the file binds, and every rewrite inside an f-string', () => {
    const shadowed = lines(
      'def bool(x):',
      '    return x',
      'def len(x):',
      '    return 0',
      'def f(a, b):',
      '    seen = []',
      '    if a and b:',
      '        return f"{a if b else seen}"',
      '    return seen',
    );
    for (const output of seeds(shadowed, 'boolean-detour', 40)) {
      expect(output).not.toMatch(/bool\(a|bool\(b|len\(seen/);
      expect(output).toContain('return f"{a if b else seen}"');
    }
  });
});

describe('useless operations', () => {
  it('writes numbers back to themselves, and checks a parameter around statements that read it', () => {
    const source = lines(
      'def mean(values, scale):',
      '    count = 0',
      '    size = 0.0',
      '    for value in values:',
      '        count += 1',
      '        size = size + len(value)',
      '    print(scale)',
      '    return size / count * scale',
    );
    expect(mess(source, { ...alone('useless-ops'), seed: 11 })).toBe(
      lines(
        'def mean(values, scale):',
        '    count = 0',
        '    count = count * 1',
        '    size = 0.0',
        '    for value in values:',
        '        count += 1',
        '        count *= 1',
        '        size = size + len(value)',
        '        size -= 0',
        '    print(scale)',
        '    if not scale is None:',
        '        return size / count * scale',
        '    else:',
        '        return size / count * scale',
      ),
    );
  });

  it('writes back only locals that hold nothing but ints and floats', () => {
    const source = lines(
      'def f(n, items):',
      '    """Not a statement to check."""',
      '    total = 0',
      '    total += n',
      '    flag = True',
      '    z = 1j',
      '    power = 2 ** 3',
      '    size = len(items)',
      '    def peek():',
      '        return size',
      '    kept = abs(-2) + len(items) / 3',
      '    return total, flag, z, power, peek, kept',
    );
    const outputs = seeds(source, 'useless-ops', 40);
    const identity = (names: string) =>
      new RegExp(`^ *(${names}) (= \\1 \\* 1|= \\1 - 0|= \\+\\1|\\*= 1|-= 0)$`, 'm');
    expect(outputs.some((o) => identity('kept').test(o))).toBe(true);
    for (const output of outputs) {
      expect(output).not.toMatch(identity('total|flag|z|power|size|n|items'));
      expect(output).toContain('    """Not a statement to check."""\n    total = 0\n');
    }
  });

  it('checks only parameters that are never unbound, and only with builtins the file leaves alone', () => {
    const source = lines(
      'def type(x):',
      '    return x',
      'def gone(p, q):',
      '    del p',
      '    return q',
      'def caught(e):',
      '    try:',
      '        print(e)',
      '    except ValueError as e:',
      '        pass',
      '    return 0',
      'class Box:',
      '    def get(self, key):',
      '        return key',
      'print(type(1))',
    );
    const outputs = seeds(source, 'useless-ops', 40);
    expect(outputs.some((o) => o.includes('if q is not None:'))).toBe(true);
    expect(outputs.some((o) => /if (not )?key is (not )?None:/.test(o))).toBe(true);
    for (const output of outputs) {
      expect(output).not.toMatch(/\b(p|e) is|type\(\w+\) is/);
      expect(output).toContain('\nprint(type(1))\n');
    }
  });
});

describe('cloned functions', () => {
  const clamp = [
    'def clamp(value, low=0, high=10):',
    '    if value < low:',
    '        return low',
    '    return min(value, high)',
  ];

  it('gives some calls a copy of their own, right after the original', () => {
    const source = lines(
      ...clamp,
      '',
      '',
      'def report(values):',
      '    return [clamp(v) for v in values], clamp(-1), clamp(99, high=50)',
    );
    expect(mess(source, { ...alone('clone-functions'), seed: 5 })).toBe(
      lines(
        ...clamp,
        '',
        '',
        'def _clampTmp(value, low=0, high=10):',
        ...clamp.slice(1),
        '',
        '',
        'def _clamp_v2(value, low=0, high=10):',
        ...clamp.slice(1),
        '',
        '',
        'def report(values):',
        '    return [clamp(v) for v in values], _clampTmp(-1), _clamp_v2(99, high=50)',
      ),
    );
  });

  it('copies only functions a copy cannot be told apart from', () => {
    const body = ['    if x:', '        return 1', '    return 2'];
    const source = lines(
      'import functools',
      '@functools.cache',
      'def decorated(x):',
      ...body,
      'async def coroutine(x):',
      ...body,
      'def generator(x):',
      '    if x:',
      '        yield 1',
      'def stateful(x, seen=[]):',
      ...body,
      'def computed(x, at=len("ab")):',
      ...body,
      'def annotated(x: functools.partial(int)):',
      ...body,
      'def test_thing(x):',
      ...body,
      'def named(x):',
      ...body,
      'def opened(x):',
      ...body,
      'opened.__defaults__ = None',
      'def rebound(x):',
      ...body,
      'def one_liner(x):',
      '    return x',
      'def nested():',
      '    def inner(x):',
      ...body.map((line) => `    ${line}`),
      '    return inner(1), inner(2), inner(3)',
      'def kept(x, step=-1, unit=functools.partial, none=None, pair=("a", 2)):',
      ...body,
      'rebound = print',
      'print(getattr(decorated, "named"))',
      'for f in (decorated, coroutine, generator, stateful, computed, annotated, test_thing):',
      '    f(1); f(2); f(3)',
      'decorated(1); decorated(2); coroutine(1); coroutine(2); generator(1); generator(2)',
      'stateful(1); stateful(2); computed(1); computed(2); annotated(1); annotated(2)',
      'test_thing(1); test_thing(2); named(1); named(2); opened(1); opened(2)',
      'rebound(1); rebound(2); one_liner(1); one_liner(2); kept(1); kept(2); kept(3)',
    );
    const outputs = seeds(source, 'clone-functions', 20);
    expect(outputs.some((o) => /^def _kept\w+\(/m.test(o))).toBe(true);
    for (const output of outputs) {
      const copies = [...output.matchAll(/^(?:async )?def (\w+)\(/gm)].map(([, name]) => name);
      expect(
        copies.filter((name) => !source.includes(`def ${name}(`) && !name?.startsWith('_kept')),
      ).toEqual([]);
    }
  });

  it('stops copying as the file nears the size fuck-u-code reads', () => {
    const source = lines(
      ...clamp,
      'clamp(1); clamp(2); clamp(3); clamp(4)',
      '# filler'.repeat(50_000),
    );
    for (const output of seeds(source, 'clone-functions', 5)) expect(output).toBe(source);
  });

  it('gives copies no aliases when a later rename restyles them', () => {
    const source = lines(
      ...clamp,
      '',
      '',
      'def report(values):',
      '    return clamp(values[0]), clamp(values[1]), clamp(values[2]), clamp(values[3])',
    );
    for (let seed = 1; seed <= 20; seed++) {
      const output = mess(source, { level: 'contractor', seed });
      // At most the two functions the source defines keep their first names as aliases.
      expect(output.match(/^\w+ = \w+$/gm)?.length ?? 0).toBeLessThanOrEqual(2);
    }
  });
});

describe('lying type hints', () => {
  const source = lines(
    'def scale(values, factor=2):',
    '    total = 0',
    '    for value in values:',
    '        total += value * factor',
    '    label = "sum"',
    '    return label, total',
  );

  it('hints at the wrong type for locals, parameters and returns', () => {
    expect(mess(source, { ...alone('lying-hints'), seed: 7 })).toBe(
      lines(
        'def scale(values, factor: dict = 2) -> bytes:',
        '    total = 0',
        '    for value in values:',
        '        total += value * factor',
        '    label: dict = "sum"',
        '    return label, total',
      ),
    );
  });

  it('hints signatures only where nothing reads them, and never with a rebound name', () => {
    const readers = [
      'import dataclasses',
      'from typing import get_type_hints',
      'import functools\nx = functools.singledispatch',
      'import requests',
      'help(len)',
      'print(scale.__annotations__)',
      'import inspect\nx = inspect.signature',
      'from inspect import signature',
    ];
    for (const reader of readers) {
      for (const output of seeds(lines(reader, source), 'lying-hints', 10)) {
        expect(output).toContain('def scale(values, factor=2):');
      }
    }
    const kept = lines(
      'str = repr',
      'def outer(flag):',
      '    count = 0',
      '    def inner():',
      '        nonlocal count',
      '        count = 1',
      '    @staticmethod',
      '    def tagged(x):',
      '        return x',
      '    return inner, tagged',
      'class Box:',
      '    def put(self, item):',
      '        return item',
    );
    for (const output of seeds(kept, 'lying-hints', 30)) {
      expect(output).not.toMatch(
        /: str|-> str|count: \w+ = 1|tagged\(x:|put\(self, item:|\) -> \w+:\n {8}return item/,
      );
    }
  });

  it.skipIf(!python)('changes nothing a program prints, its annotations included', () => {
    const program = lines(
      source,
      'def show(n):',
      '    print(n, scale.__annotations__)',
      'print(scale([1, 2]))',
      'show(3)',
    );
    const [original, ...changed] = printedBy([program, ...seeds(program, 'lying-hints', 10)]);
    expect(original).toContain("('sum', 6)");
    for (const output of changed) expect(output).toBe(original);
  });
});
