/** Old Python idioms: what the rewrites write, that programs print the same, and where they hold back. */
import { beforeAll, describe, expect, it } from 'vitest';
import { loadGrammar, printedBy, python } from '../../helpers/python.ts';
import { alone, lines, mess } from './mess.ts';

beforeAll(loadGrammar);

/** The outputs of old-idioms alone over many seeds. */
const seeds = (source: string, count = 30) =>
  Array.from({ length: count }, (_, i) => mess(source, { ...alone('old-idioms'), seed: i + 1 }));

describe('old idioms', () => {
  it('spells out comprehensions and indexes loops, with parentheses and old classes', () => {
    const source = lines(
      'class Shape:',
      '    def area(self):',
      '        return 0',
      '',
      '',
      'class Square(Shape):',
      '    def area(self):',
      '        return super().area() + 1',
      '',
      '',
      'def report(shapes, title):',
      '    names = [s.name for s in shapes if s.area()]',
      '    for name in names:',
      '        print(f"{title}: {name!r}")',
      '    total = len(names)',
      '    return total',
    );
    const spelled = lines(
      'class Shape(object):',
      '    def area(self):',
      '        return (0)',
      '',
      '',
      'class Square(Shape):',
      '    def area(self):',
      '        return super(Square, self).area() + 1',
      '',
      '',
      'def report(shapes, title):',
      '    linshi = []',
      '    for s2 in shapes:',
      '        if s2.area():',
      '            linshi.append(s2.name)',
      '    names = linshi',
      '    for i in range(len(names)):',
      '        name = names[i]',
      '        print(f"{title}: {name!r}")',
      '    total = len(names)',
      '    return total',
    );
    expect(mess(source, { ...alone('old-idioms'), seed: 2 })).toBe(spelled);
    // The Chinese page names the list in pinyin, the English page in English.
    expect(mess(source, { ...alone('old-idioms'), seed: 2, locale: 'en' })).toBe(
      spelled.replace(/linshi/g, 'tmp'),
    );
  });

  it('names a new loop index in the language of the page when i is taken', () => {
    const source = lines(
      'def show(i):',
      '    items = [1, 2, 3]',
      '    for item in items:',
      '        print(i, item)',
    );
    const indexed = (index: string) =>
      lines(
        'def show(i):',
        '    items = [1, 2, 3]',
        `    for ${index} in range(len(items)):`,
        `        item = items[${index}]`,
        '        print(i, item)',
      );
    expect(mess(source, alone('old-idioms'))).toBe(indexed('xb'));
    expect(mess(source, { ...alone('old-idioms'), locale: 'en' })).toBe(indexed('idx'));
  });

  it.skipIf(!python)('leaves what every program prints as it was', () => {
    const source = lines(
      'class Base:',
      '    def __init__(self, name):',
      '        self.name = name',
      '    def describe(self):',
      '        return "base " + self.name',
      '',
      'class Child(Base):',
      '    def __init__(self, name, size):',
      '        super().__init__(name)',
      '        self.size = size',
      '    def describe(self):',
      '        return super().describe() + f" of size {self.size:>4}"',
      '',
      'class Plain():',
      '    pass',
      '',
      'def tally(words, width):',
      '    counts = {}',
      '    for word in words:',
      '        counts[word] = counts.get(word, 0) + 1',
      '    order = [w.upper() for w in words if len(w) > 1 for _ in range(2)]',
      '    letters = ["a", "b", "c"]',
      '    for i, letter in enumerate(letters):',
      '        print(i, letter)',
      '    for letter in letters:',
      '        print(letter * 2)',
      '    if "x" in counts:',
      '        print("x counted")',
      '    for key in counts:',
      '        print(key, counts[key], f"{key!r:>{width}}|{width}")',
      '    print(f"{width!r:>{width}}", f"{width}{\'!\'}")',
      '    return order',
      '',
      'print(tally(["x", "yy", "x", "zzz"], 6))',
      'print(Child("c", 3).describe(), Plain.__bases__, Plain.__mro__)',
    );
    const outputs = seeds(source);
    const all = outputs.join('\n');
    for (const idiom of [
      /super\(Child, self\)/,
      /class Base\(object\)/,
      /class Plain\(object\)/,
      /range\(len\(letters\)\)/,
      /in counts\.keys\(\)/,
      /\.format\(/,
      /\.append\(w2\.upper\(\)\)/,
      /; /,
      /return \(/,
    ]) {
      expect(all).toMatch(idiom);
    }
    const [original, ...changed] = printedBy([source, ...outputs]);
    expect(original).toContain('base c of size    3');
    for (const output of changed) expect(output).toBe(original);
  });

  it('leaves classes made in ways a named super could not follow', () => {
    const source = lines(
      'import enum',
      'class Color(enum.Enum):',
      '    RED = 1',
      '    def label(self):',
      '        return super().__str__()',
      'def deco(cls):',
      '    return cls',
      '@deco',
      'class Wrapped:',
      '    def show(self):',
      '        return super().__repr__()',
      'class Meta(type):',
      '    pass',
      'class WithMeta(metaclass=Meta):',
      '    def show(self):',
      '        return super().__repr__()',
      'class Hooked:',
      '    def __init_subclass__(cls):',
      '        cls.made = True',
      'class Child(Hooked):',
      '    def show(self):',
      '        return super().__repr__()',
      'class Gone:',
      '    def show(self):',
      '        del self',
      '        return super().__repr__()',
      'object = None',
      'class Bare:',
      '    pass',
    );
    for (const output of seeds(source)) {
      expect(output).not.toMatch(/super\(\w|\(object\)/);
    }
  });

  it('leaves loops over lists that something else could change, and risky comprehensions', () => {
    const source = lines(
      'class Holder:',
      '    items = [x for x in range(3)]',
      '',
      'def leaky(rows, values):',
      '    shared = [1, 2]',
      '    other = shared',
      '    for row in shared:',
      '        rows.append(row)',
      '    grow = [1]',
      '    for g in grow:',
      '        if g < 3:',
      '            grow.append(g + 1)',
      '    found = [v for v in values if (n := v)]',
      '    later = [lambda: v for v in values]',
      '    return other, grow, found, later',
      '',
      'def fields(name, values):',
      '    print(f"{name=}", f"{name}{len(values)}", "a" f"{name}")',
    );
    for (const output of seeds(source)) {
      for (const kept of [
        'items = [x for x in range(3)]',
        'for row in shared:',
        'for g in grow:',
        'found = [v for v in values if (n := v)]',
        'later = [lambda: v for v in values]',
        'print(f"{name=}", f"{name}{len(values)}", "a" f"{name}")',
      ]) {
        expect(output).toContain(kept);
      }
    }
  });

  it.skipIf(!python)('leaves an f-string whose fields a function inside may change', () => {
    const source = lines(
      'def describe(b, c):',
      '    class Fancy:',
      '        def __format__(self, spec):',
      '            nonlocal b',
      '            b = "changed"',
      '            return "fancy"',
      '    return f"{Fancy()} {b}", f"{Fancy()} {c}"',
      '',
      'print(describe("original", "kept"))',
    );
    const outputs = seeds(source);
    for (const output of outputs) expect(output).toContain('f"{Fancy()} {b}"');
    expect(outputs.join('\n')).toContain('"{} {}".format(Fancy(), c)');
    const [original, ...changed] = printedBy([source, ...outputs]);
    expect(original).toBe("('fancy changed', 'fancy kept')\n");
    for (const output of changed) expect(output).toBe(original);
  });
});
