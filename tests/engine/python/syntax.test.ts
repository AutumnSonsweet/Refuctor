import { beforeAll, describe, expect, it } from 'vitest';
import { analyze } from '../../../src/engine/python/analysis.ts';
import { parsePython } from '../../../src/engine/python/parse.ts';
import { compileWithPython, loadGrammar, python, stdlibSources } from '../../helpers/python.ts';

beforeAll(loadGrammar);

const lines = (...rows: string[]) => `${rows.join('\n')}\n`;

/** Valid Python 3 that the engine must read. */
const ACCEPTED = [
  '',
  '# only a comment',
  'x = 1  # no line break at the end',
  lines(
    '"""Module docstring."""',
    'from __future__ import annotations',
    'from __future__ import division as d',
    'import os.path as p, sys',
    'from . import sibling',
    'from .. import (a, b,)',
  ),
  lines(
    'class Cart:',
    '    """A cart."""',
    '    items: list[int] = []',
    '    total = [x * 2 for x in items]',
    '',
    '    @property',
    '    def size(self, /, scale=1, *args, key: str = "", **rest) -> int:',
    '        return len(self.items) * scale',
  ),
  lines(
    'async def fetch(urls):',
    '    async with session() as s, other() as o:',
    '        async for url in urls:',
    '            await s.get(url)',
    '    return [await u async for u in urls]',
  ),
  lines('async def gen():', '    yield 1', '    return'),
  lines('def gen(xs):', '    yield from xs', '    return [x for x in (yield)]'),
  lines('def lazy():', '    return (x async for x in y)'),
  lines(
    'match command.split():',
    '    case [action]:',
    '        pass',
    '    case ["go", direction] | ["move", direction] if direction:',
    '        pass',
    '    case {"x": x, **rest}:',
    '        pass',
    '    case Point(x=0, y=yy) as point:',
    '        pass',
    '    case -1 | 1+2j | "s" | None | Color.RED:',
    '        pass',
    '    case _:',
    '        pass',
  ),
  lines('match = 1', 'case = match', 'type = case', '_ = type'),
  lines(
    'try:',
    '    pass',
    'except* ValueError as group:',
    '    pass',
    'except* (TypeError, KeyError):',
    '    pass',
  ),
  lines(
    'try:',
    '    pass',
    'except (A, B) as e:',
    '    pass',
    'except C:',
    '    pass',
    'else:',
    '    pass',
    'finally:',
    '    pass',
  ),
  lines('with (open(a) as f, open(b) as g):', '    pass'),
  lines('if (n := len(a)) > 10:', '    print(f"{n=} {n!r:>{width}} {f"{n}"}")'),
  lines('x = 0 + 00 + 0_0 + 0o17 + 0x1F + 0b1 + 1_000 + 07.5 + 012j + 1e-3 + .5j'),
  lines('x = rb"a" + Rb"b" + BR"c" + b"d" + br"e"', 'y = f"a" rf"b" u"c" R"d" "e"'),
  lines('x = 1 + \\', '    2  # a backslash at the end of a comment is a comment \\', 'y = 3'),
  lines('if x: pass', 'elif y: pass', 'else: pass', 'def f(): return 1; x = 2'),
  lines('if x:', '    pass', '  # a comment at its own indent', 'else:', '    pass'),
  lines('if x:', '\tif y:', '\t\tpass', '\telse:', '\t\tpass'),
  lines('x = (1,', '  2,', '        3)', 'y = [', ']'),
  lines(
    'def outer():',
    '    count = 0',
    '    def inner():',
    '        nonlocal count',
    '        global total',
    '        count += 1',
    '    return inner',
  ),
  lines('while True:', '    try:', '        continue', '    finally:', '        break'),
  lines('for x in y:', '    pass', 'else:', '    pass'),
  lines('f = lambda: (yield)', 'g = lambda x=1, *a, k, **kw: x'),
  lines('def f[T](x: T) -> T:', '    return x', 'class A[T]: pass', 'type Pair = tuple[int, int]'),
  lines('x = a[1:2, ::3, ...]', 'y = not a in b is not c', 'z = a if b else c if d else e'),
  lines('del a, b[0], c.d', 'assert x, "message"', 'global g', 'raise E from None'),
];

/** Code CPython refuses, with what the engine says about it. */
const REFUSED: [source: string, message: string][] = [
  [lines('print "hello"'), 'Python 2 print statement'],
  [lines('exec "x = 1" in ns'), 'Python 2 exec statement'],
  [lines('x = `1`'), 'Python 2 backquotes'],
  [lines("x = ur'x'"), 'invalid string prefix'],
  [lines("x = u'x' b'y'"), 'cannot mix bytes and nonbytes literals'],
  [lines('x = 0777'), 'leading zeros'],
  [lines('x = 01'), 'leading zeros'],
  [lines('x = 123L'), 'Python 2 long integer'],
  [lines('x = 0xffL'), 'Python 2 long integer'],
  [lines('x = 1 <> 2'), 'Python 2 operator <>'],
  [lines("raise E, 'message'"), 'Python 2 raise'],
  [lines('def f((a, b), c):', '    pass'), 'Python 2 tuple parameter'],
  [lines('f = lambda (a, b): a'), 'Python 2 tuple parameter'],
  [lines('from __future__ import braces'), 'not a chance'],
  [lines('from __future__ import nope'), 'future feature nope'],
  [lines('import os', 'from __future__ import annotations'), 'beginning of the file'],
  [lines('"""doc"""', 'x = 1', 'from __future__ import annotations'), 'beginning of the file'],
  [lines('f"""doc"""', 'from __future__ import annotations'), 'beginning of the file'],
  [lines('def f():', '    from __future__ import annotations'), 'beginning of the file'],
  [lines('return 1'), "'return' outside function"],
  [lines('class A:', '    return 1'), "'return' outside function"],
  [lines('x = yield'), "'yield' outside function"],
  [lines('def f():', '    return [(yield) for y in z]'), "'yield' inside comprehension"],
  [lines('def f():', '    return [[(yield) for a in b] for c in d]'), 'inside comprehension'],
  [lines('async def f():', '    yield from x'), "'yield from' inside async function"],
  [lines('async def f():', '    yield 1', '    return 2'), 'with value in async generator'],
  [lines('def f():', '    await x'), "'await' outside async function"],
  [lines('async def f():', '    return lambda: await x'), "'await' outside async function"],
  [lines('async def f():', '    class A:', '        await x'), "'await' outside async function"],
  [lines('def f():', '    async for x in y:', '        pass'), "'async for' outside"],
  [lines('def f():', '    async with x:', '        pass'), "'async with' outside"],
  [lines('def f():', '    return [x async for x in y]'), 'asynchronous comprehension'],
  [lines('break'), "'break' outside loop"],
  [lines('for x in y:', '    pass', 'else:', '    break'), "'break' outside loop"],
  [lines('while 1:', '    def f():', '        break'), "'break' outside loop"],
  [lines('while 1:', '    class A:', '        continue'), "'continue' not properly in loop"],
  [lines('nonlocal x'), 'nonlocal declaration not allowed at module level'],
  [lines('if x:', 'pass'), 'expected an indented block'],
  [lines('  x = 1'), 'unexpected indent'],
  [lines('if x:', '    a = 1', '        b = 2'), 'unexpected indent'],
  [lines('if x:', '    a = 1', '  b = 2'), 'unindent does not match'],
  [lines('if x:', '    pass', '  else:', '    pass'), 'unindent does not match'],
  [lines('if x:', '\ta = 1', '        b = 2'), 'unindent does not match'],
  [lines('def f():', '    x = (1,', '  2)', '   y = 3'), 'unindent does not match'],
  [lines('try:', '    pass'), 'invalid syntax'],
  [lines('x = (1,'), 'invalid syntax'],
  [lines("x = 'abc"), 'invalid syntax'],
  [lines('x = 1 if 2'), 'invalid syntax'],
  [lines('x = $'), 'invalid syntax'],
];

/**
 * Syntax that some CPython reads and the grammar does not, or reads differently, refused with a
 * message that says so. CPython 3.14 reads all of these.
 */
const NEWER: [source: string, message: string][] = [
  [lines('x = t"hello {name}"'), 'template strings (Python 3.14)'],
  [lines('x = rt"raw {name}"'), 'template strings (Python 3.14)'],
  [
    lines('try:', '    pass', 'except A, B:', '    pass'),
    'except A, B: without parentheses (Python 3.14)',
  ],
];

describe('reading Python', () => {
  it('accepts valid Python 3', () => {
    for (const source of ACCEPTED) {
      const parsed = parsePython(source);
      expect(parsed.ok ? undefined : parsed.error, source).toBeUndefined();
    }
  });

  it('refuses what CPython refuses, saying why', () => {
    for (const [source, message] of REFUSED) {
      const parsed = parsePython(source);
      expect(parsed.ok ? undefined : parsed.error.message, source).toContain(message);
    }
  });

  it('refuses two things CPython reads but nobody means', () => {
    // CPython 3 reads this as shifting the print function, and fails when it runs.
    const chevron = parsePython(lines('print >>sys.stderr, "x"'));
    expect(chevron.ok ? undefined : chevron.error.message).toContain('Python 2 print statement');
    // An easter egg that swaps != for <>, which the grammar cannot follow.
    const flufl = parsePython(lines('from __future__ import barry_as_FLUFL'));
    expect(flufl.ok ? undefined : flufl.error.message).toContain('barry_as_FLUFL is not supported');
  });

  it('refuses newer syntax with a message that names it', () => {
    for (const [source, message] of NEWER) {
      const parsed = parsePython(source);
      expect(parsed.ok ? undefined : parsed.error.message, source).toContain(message);
    }
  });

  it.skipIf(!python)('agrees with the local CPython on all of the above', () => {
    const accepted = compileWithPython(ACCEPTED);
    expect(accepted).toEqual(ACCEPTED.map(() => undefined));
    const refused = compileWithPython(REFUSED.map(([source]) => source));
    refused.forEach((verdict, i) => {
      expect(verdict, REFUSED[i]?.[0]).toBeDefined();
    });
  });

  it('says where the problem is, by line and column', () => {
    const parsed = parsePython(lines('def f():', '    x = 1', '    return x', 'return 2'));
    expect(parsed).toEqual({
      ok: false,
      error: { message: "'return' outside function", line: 4, column: 1 },
    });
    const earliest = parsePython(lines('x = 1', 'if x:', '  y = `2`', 'break'));
    expect(earliest.ok ? undefined : earliest.error).toMatchObject({ line: 3, column: 7 });
  });

  it('reads CR LF, a lone CR and a byte order mark the way CPython does', () => {
    const bom = String.fromCharCode(0xfeff);
    const parsed = parsePython(`${bom}x = 1\r\nif x:\r    y = """a\r\nb"""\r\n`);
    expect(parsed.ok && parsed.source).toBe('x = 1\nif x:\n    y = """a\nb"""\n');
  });

  it('refuses code nested too deep for the walks, without overflowing the stack', () => {
    const deep = `x = ${'('.repeat(1200)}1${')'.repeat(1200)}\n`;
    expect(parsePython(deep)).toMatchObject({ ok: false, error: { message: 'too deeply nested' } });
    const ifs = Array.from({ length: 101 }, (_, i) => `${' '.repeat(i)}if x:`).join('\n');
    const indented = parsePython(`${ifs}\n${' '.repeat(101)}pass\n`);
    expect(indented.ok ? undefined : indented.error.message).toBe('too many levels of indentation');
  });
});

/**
 * One block statement nested in itself `n` times inside a function, as lines to open each level
 * and lines to close it after the levels inside.
 */
function nested(n: number, open: string[], close: string[] = [], def = 'def f():'): string {
  const rows = [def];
  const pad = (level: number) => '    '.repeat(level + 1);
  for (let i = 0; i < n; i++) for (const line of open) rows.push(pad(i) + line);
  rows.push(`${pad(n)}x = 1`);
  for (let i = n - 1; i >= 0; i--) for (const line of close) rows.push(pad(i) + line);
  return lines(...rows);
}

const NESTS: Record<string, (n: number) => string> = {
  for: (n) => nested(n, ['for x in y:']),
  while: (n) => nested(n, ['while x:']),
  'for in a generator': (n) => nested(n, ['for x in y:'], [], 'def f():\n    yield'),
  'async for': (n) => nested(n, ['async for x in y:'], [], 'async def f():'),
  with: (n) => nested(n, ['with a:']),
  'with two items': (n) => nested(n, ['with a, b:']),
  'try body': (n) => nested(n, ['try:'], ['except E:', '    pass']),
  'try body with finally': (n) =>
    nested(n, ['try:'], ['except E:', '    pass', 'finally:', '    pass']),
  handler: (n) => nested(n, ['try:', '    pass', 'except E as e:']),
  'except* handler': (n) => nested(n, ['try:', '    pass', 'except* E:']),
  finally: (n) => nested(n, ['try:', '    pass', 'finally:']),
  'try else': (n) => nested(n, ['try:', '    pass', 'except E:', '    pass', 'else:']),
};

describe('nested blocks', () => {
  /** The most levels the engine accepts, up to 30. */
  const deepest = (make: (n: number) => string) => {
    let n = 0;
    while (n < 30 && parsePython(make(n + 1)).ok) n++;
    return n;
  };

  it('accepts at least nine levels of any block', () => {
    for (const [kind, make] of Object.entries(NESTS)) {
      expect(deepest(make), kind).toBeGreaterThanOrEqual(9);
      const over = parsePython(make(deepest(make) + 1));
      if (deepest(make) < 30) expect(over.ok ? '' : over.error.message, kind).toContain('nested');
    }
  });

  it.skipIf(!python)('never accepts more than CPython does', () => {
    // CPython compiles each finally body twice, so twenty nested ones take it seconds. One block
    // a level, the engine stops at twenty and CPython 3.13 at twenty-one.
    expect(deepest(NESTS.finally as (n: number) => string)).toBe(20);
    const kinds = Object.entries(NESTS).filter(([kind]) => kind !== 'finally');
    const verdicts = compileWithPython(kinds.map(([, make]) => make(deepest(make))));
    verdicts.forEach((verdict, i) => {
      expect(verdict, kinds[i]?.[0]).toBeUndefined();
    });
  });
});

describe.skipIf(!python)('the standard library', () => {
  it('is read and analysed without a false complaint', () => {
    const files = stdlibSources();
    expect(files.length).toBeGreaterThan(100);
    const refused = files.flatMap(({ file, source }) => {
      const parsed = parsePython(source);
      const result = parsed.ok ? analyze(parsed.source, parsed.root) : parsed;
      return result.ok || result.error.message.includes('not supported')
        ? []
        : [`${file}: ${result.error.message} at ${result.error.line}:${result.error.column}`];
    });
    expect(refused).toEqual([]);
  });
});
