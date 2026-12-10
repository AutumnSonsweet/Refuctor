import { beforeAll, describe, expect, it } from 'vitest';
import { analyze } from '../../../src/engine/python/analysis.ts';
import { parsePython } from '../../../src/engine/python/parse.ts';
import { loadGrammar, printedBy, python } from '../../helpers/python.ts';
import { lines, mess } from './mess.ts';

beforeAll(loadGrammar);

/** A program that reads the names of its functions every way Python offers. */
const READER = lines(
  'import io, logging, sys, traceback',
  '',
  'def get_total(prices, rate=1):',
  '    def apply(p):',
  '        return p * rate',
  '    return sum(apply(p) for p in prices), apply.__qualname__',
  '',
  'def fail(x):',
  '    raise ValueError(x)',
  '',
  'def nested():',
  '    def helper(k):',
  '        return k + 1',
  '    return helper',
  '',
  'def show(fn):',
  '    print(fn.__name__, fn.__qualname__, repr(fn).split(" at ")[0])',
  '',
  'stream = io.StringIO()',
  'handler = logging.StreamHandler(stream)',
  'handler.setFormatter(logging.Formatter("%(funcName)s %(message)s"))',
  'log = logging.getLogger("reader")',
  'log.addHandler(handler)',
  'log.setLevel(logging.INFO)',
  '',
  'def noisy(n):',
  '    log.info("n=%s", n)',
  '    return n',
  '',
  'for fn in (get_total, fail, nested(), noisy):',
  '    show(fn)',
  'print(get_total([1, 2], 2), noisy(3))',
  'try:',
  '    fail("x")',
  'except ValueError:',
  '    print([frame.name for frame in traceback.extract_tb(sys.exc_info()[2])])',
  'try:',
  '    get_total()',
  'except TypeError as error:',
  '    print(error)',
  'print(stream.getvalue())',
);

const SEEDS = Array.from({ length: 12 }, (_, i) => i + 1);

describe('a file that reads the names of its functions', () => {
  it('renames them all the same and puts every name back', () => {
    const outputs = SEEDS.flatMap((seed) =>
      (['legacy', 'summit'] as const).map((level) => mess(READER, { level, seed })),
    );
    // Some runs rename the module's functions, and those name a helper that puts them back.
    const renamed = outputs.filter((output) => !output.includes('def get_total('));
    expect(renamed.length).toBeGreaterThan(0);
    for (const output of renamed) {
      expect(output).toMatch(/^get_total = _[\p{L}\p{N}_]+$/mu);
      expect(output).toMatch(
        /^_\w+\(_[\p{L}\p{N}_]+, \{"[^"]+": "get_total"(, "[^"]+": "[^"]+")*\}\)$/mu,
      );
    }
    if (!python) return;
    const [expected, ...printed] = printedBy([READER, ...outputs]);
    for (const output of printed) expect(output).toBe(expected);
  });

  it('gets a helper indented as the file is, with tabs in a file of tabs', () => {
    const tabbed = READER.replaceAll('    ', '\t');
    const outputs = SEEDS.slice(0, 6)
      .map((seed) => mess(tabbed, { level: 'summit', seed }))
      .filter((output) => !output.includes('def get_total('));
    expect(outputs.length).toBeGreaterThan(0);
    for (const output of outputs) {
      expect(output).toMatch(/^\tfrom builtins import getattr/m);
      expect(output).toMatch(/^\t\tfound = \[/m);
      expect(output).not.toMatch(/^ +\S/m);
    }
    if (!python) return;
    const [expected, ...printed] = printedBy([tabbed, ...outputs]);
    for (const output of printed) expect(output).toBe(expected);
  });
});

describe('a function that defines a class', () => {
  // The class's __qualname__, which its repr and a dataclass print, holds the function's name.
  const program = lines(
    'from dataclasses import dataclass',
    '',
    'def make_point(x, y):',
    '    @dataclass',
    '    class Point:',
    '        x: int',
    '        y: int',
    '    point = Point(x, y)',
    '    return point',
    '',
    'def make_thing():',
    '    class Thing:',
    '        pass',
    '    thing = Thing()',
    '    return thing',
    '',
    'print(make_point(1, 2))',
    'print(type(make_thing()).__qualname__, repr(make_thing()).split(" at ")[0])',
  );

  it('gets its name put back where it is renamed', () => {
    // Though nothing reads a function's name.
    expect(keptBy(program).sort()).toEqual(['make_point', 'make_thing']);
    expect(
      keptBy(lines('def make():', '    class Thing:', '        pass', '    return Thing')),
    ).toEqual(['make']);
  });

  it.skipIf(!python)('prints its classes as they were', () => {
    const outputs = [1, 2, 3].flatMap((seed) =>
      (['intern', 'contractor', 'legacy', 'summit'] as const).map((level) =>
        mess(program, { level, seed }),
      ),
    );
    const [expected, ...printed] = printedBy([program, ...outputs]);
    expect(expected).toBe(
      'make_point.<locals>.Point(x=1, y=2)\n' +
        'make_thing.<locals>.Thing <__main__.make_thing.<locals>.Thing object\n',
    );
    for (const output of printed) expect(output).toBe(expected);
  });
});

/** The outputs of the legacy and summit levels for a dozen seeds. */
const outputsOf = (source: string) =>
  SEEDS.flatMap((seed) =>
    (['legacy', 'summit'] as const).map((level) => mess(source, { level, seed })),
  );

/** The functions the analysis lets renames touch only because their names can be put back. */
function keptBy(source: string): string[] {
  const parsed = parsePython(source);
  if (!parsed.ok) throw new Error(parsed.error.message);
  const analyzed = analyze(parsed.source, parsed.root);
  if (!analyzed.ok) throw new Error(analyzed.error.message);
  return analyzed.analysis.all.flatMap((scope) =>
    [...scope.variables.values()].filter((v) => v.nameRead).map((v) => v.name),
  );
}

describe('which functions get their names put back', () => {
  it('those of the module, of methods and of the functions in them, not what decorators hold', () => {
    const source = lines(
      'import functools',
      'def outer(x):',
      '    def inner(y):',
      '        def deepest():',
      '            return y',
      '        return deepest',
      '    return inner',
      'class Shop:',
      '    def total(self):',
      '        def part():',
      '            return 1',
      '        return part',
      '    @staticmethod',
      '    def make():',
      '        def piece():',
      '            return 2',
      '        return piece',
      '    @property',
      '    def size(self):',
      '        def count():',
      '            return 3',
      '        return count',
      '    @property',
      '    def weight(self):',
      '        def guess():',
      '            return 4',
      '        return guess',
      '    @weight.setter',
      '    def weight(self, value):',
      '        def store():',
      '            return value',
      '        return store',
      '    @functools.cache',
      '    def memo(self):',
      '        def remembered():',
      '            return 5',
      '        return remembered',
      '@functools.cache',
      'def cached(x):',
      '    def wrapped():',
      '        return x',
      '    return wrapped',
      'def __getattr__(name):',
      '    raise AttributeError(name)',
      'print(outer.__name__)',
    );
    // A property with a setter binds its name twice; functools.cache holds its function itself.
    expect(keptBy(source).sort()).toEqual(['count', 'deepest', 'inner', 'outer', 'part', 'piece']);
    // Without a read of a function's name nothing is frozen for it, so nothing needs putting back.
    expect(keptBy(source.replace('print(outer.__name__)\n', ''))).toEqual([]);
  });

  it('none where an audit hook would see it done, or a star import may shadow the helper', () => {
    const reads = 'def outer():\n    return 1\nprint(outer.__name__)\n';
    expect(keptBy(reads)).toEqual(['outer']);
    expect(keptBy(`import sys\nsys.addaudithook(print)\n${reads}`)).toEqual([]);
    expect(keptBy(`from os.path import *\n${reads}`)).toEqual([]);
    for (const output of outputsOf(`import sys\nsys.addaudithook(lambda *a: None)\n${reads}`)) {
      expect(output).toMatch(/^def outer\(/m);
    }
  });

  it('all the same in a module that binds a builtin the helper calls', () => {
    const source = lines(
      'def max(*xs):',
      '    return xs[0]',
      'str = repr',
      'def get_total(prices):',
      '    return sum(prices)',
      'print(get_total.__name__, max.__name__, max(3, 1), str("x"))',
    );
    const outputs = outputsOf(source);
    expect(outputs.some((output) => !/^def get_total\(/m.test(output))).toBe(true);
    if (!python) return;
    const [expected, ...printed] = printedBy([source, ...outputs]);
    for (const output of printed) expect(output).toBe(expected);
  });
});

/** Prints whatever differs when a function's name does: values, qualified names, logs, frames. */
const LOGGED = lines(
  'import io, logging, sys, traceback',
  'stream = io.StringIO()',
  'handler = logging.StreamHandler(stream)',
  'handler.setFormatter(logging.Formatter("%(funcName)s %(message)s"))',
  'log = logging.getLogger("shop")',
  'log.addHandler(handler)',
  'log.setLevel(logging.INFO)',
);

/** The printed outputs of the program and its messes, the first the original's, all the same. */
function printsTheSame(source: string, outputs: readonly string[]): void {
  if (!python) return;
  const [expected, ...printed] = printedBy([source, ...outputs]);
  for (const output of printed) expect(output).toBe(expected);
}

describe('functions in methods', () => {
  it('get their names back from a call in the class body, under the decorators it reaches', () => {
    const source = lines(
      LOGGED,
      'class Shop:',
      '    def __init__(self, prices):',
      '        self.prices = prices',
      '    def total(self, rate=1):',
      '        def apply(p):',
      '            log.info("p=%s", p)',
      '            return p * rate',
      '        return sum(apply(p) for p in self.prices), apply.__qualname__',
      '    @staticmethod',
      '    def make(n):',
      '        def build():',
      '            return Shop(list(range(n)))',
      '        return build(), build.__name__',
      '    @classmethod',
      '    def empty(cls):',
      '        def fail():',
      '            raise ValueError("empty")',
      '        try:',
      '            fail()',
      '        except ValueError:',
      '            return [frame.name for frame in traceback.extract_tb(sys.exc_info()[2])]',
      '    @property',
      '    def size(self):',
      '        def count():',
      '            return len(self.prices)',
      '        return count(), count.__qualname__',
      'shop, built = Shop.make(3)',
      'print(shop.total(2), built, Shop.empty(), shop.size)',
      'print(stream.getvalue())',
    );
    const outputs = outputsOf(source);
    const calls = ['total', 'make.__func__', 'empty.__func__', 'size.fget'];
    for (const call of calls) {
      const written = new RegExp(`^    _\\w+\\(${call.replace('.', '\\.')}, \\{"Shop\\.`, 'm');
      expect(
        outputs.some((output) => written.test(output)),
        call,
      ).toBe(true);
    }
    printsTheSame(source, outputs);
  });

  it('use a helper whose name no class body binds and no attribute is spelled', () => {
    const source = lines(
      'class Shop:',
      '    _baoliu_mingzi = "attribute"',
      '    def total(self):',
      '        def part():',
      '            return self._baoliu_mingzi, self._keep_name',
      '        return part(), part.__qualname__',
      '    @property',
      '    def _keep_name(self):',
      '        return "property"',
      'print(Shop().total())',
    );
    const outputs = [
      ...outputsOf(source),
      ...SEEDS.map((seed) => mess(source, { level: 'summit', seed, locale: 'en' })),
    ];
    const helpers = outputs.flatMap(
      (output) => /^def (\w+)\(fn, names\):$/m.exec(output)?.[1] ?? [],
    );
    expect(helpers.length).toBeGreaterThan(0);
    for (const helper of helpers) expect(['_baoliu_mingzi', '_keep_name']).not.toContain(helper);
    printsTheSame(source, outputs);
  });

  it('leave enums, dataclasses, named tuples, subclass hooks and prepared namespaces as they were', () => {
    const source = lines(
      'import dataclasses, enum, typing',
      'class Color(enum.Enum):',
      '    RED = 1',
      '    BLUE = 2',
      '    def label(self):',
      '        def shout():',
      '            return self.name.upper()',
      '        return shout(), shout.__qualname__',
      '@dataclasses.dataclass',
      'class Point:',
      '    x: int = 0',
      '    def show(self):',
      '        def fmt():',
      '            return f"<{self.x}>"',
      '        return fmt(), fmt.__qualname__',
      '@dataclasses.dataclass(slots=True)',
      'class Slim:',
      '    y: int = 1',
      '    def show(self):',
      '        def fmt():',
      '            return self.y',
      '        return fmt(), fmt.__qualname__',
      'class Pair(typing.NamedTuple):',
      '    a: int',
      '    b: int',
      '    def both(self):',
      '        def add():',
      '            return self.a + self.b',
      '        return add(), add.__qualname__',
      'class Base:',
      '    seen = []',
      '    def __init_subclass__(cls, **kwargs):',
      '        super().__init_subclass__(**kwargs)',
      '        Base.seen.append((cls.__name__, sorted(k for k in vars(cls) if not k.startswith("__"))))',
      'class Child(Base):',
      '    def run(self):',
      '        def step():',
      '            return 1',
      '        return step(), step.__qualname__',
      'class Recording(dict):',
      '    def __init__(self):',
      '        super().__init__()',
      '        self.order = []',
      '    def __setitem__(self, key, value):',
      '        self.order.append(key)',
      '        super().__setitem__(key, value)',
      'class Meta(type):',
      '    @classmethod',
      '    def __prepare__(mcs, name, bases):',
      '        return Recording()',
      '    def __new__(mcs, name, bases, namespace):',
      '        made = super().__new__(mcs, name, bases, dict(namespace))',
      '        made.order = [k for k in namespace.order if not k.startswith("__")]',
      '        return made',
      'class Tracked(metaclass=Meta):',
      '    def go(self):',
      '        def inner():',
      '            return 2',
      '        return inner(), inner.__qualname__',
      'print(Color.RED.label(), list(Color), [m for m in vars(Color) if not m.startswith("_")])',
      'print(Point(3).show(), [f.name for f in dataclasses.fields(Point)], Point(3) == Point(3))',
      'print(Slim().show(), Slim.__slots__, [f.name for f in dataclasses.fields(Slim)])',
      'print(Pair(1, 2).both(), Pair._fields, Pair(1, 2))',
      'print(Child().run(), Base.seen)',
      'print(Tracked().go(), Tracked.order)',
    );
    const outputs = outputsOf(source);
    // Some runs rename functions in methods of every kind of class here.
    for (const owner of [
      'Color.label',
      'Point.show',
      'Slim.show',
      'Pair.both',
      'Child.run',
      'Tracked.go',
    ]) {
      expect(
        outputs.some((output) => output.includes(`{"${owner}.<locals>.`)),
        owner,
      ).toBe(true);
    }
    printsTheSame(source, outputs);
  });
});

describe('copies of a function whose name is read', () => {
  it('are made, and log and raise under the name of the function they copy', () => {
    const source = lines(
      LOGGED,
      'def price(n):',
      '    log.info("n=%s", n)',
      '    if n == 0:',
      '        raise ValueError("zero")',
      '    return n * 2',
      'def report():',
      '    out = [price(1), price(2), price(3)]',
      '    try:',
      '        price(0)',
      '    except ValueError:',
      '        out.append([f.name for f in traceback.extract_tb(sys.exc_info()[2])])',
      '    return out',
      'print(report(), price(4), price(5))',
      'print(stream.getvalue())',
    );
    const outputs = [
      ...outputsOf(source),
      ...SEEDS.map((seed) => mess(source, { level: 'contractor', seed })),
    ];
    // A copy is a second function that gets the name "price" back.
    const copied = outputs.filter((output) => (output.match(/": "price"/g) ?? []).length > 1);
    expect(copied.length).toBeGreaterThan(0);
    printsTheSame(source, outputs);
  });
});
