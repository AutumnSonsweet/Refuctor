import { beforeAll, describe, expect, it } from 'vitest';
import { analyze } from '../../../src/engine/python/analysis.ts';
import { pythonLayout } from '../../../src/engine/python/entries.ts';
import { moduleGraph } from '../../../src/engine/python/modules.ts';
import { ALONE, type ModuleFacts, observeProject } from '../../../src/engine/python/observe.ts';
import { parsePython } from '../../../src/engine/python/parse.ts';
import { textOf, walk } from '../../../src/engine/python/tree.ts';
import { loadGrammar } from '../../helpers/python.ts';

beforeAll(loadGrammar);

const lines = (...rows: string[]) => `${rows.join('\n')}\n`;

/**
 * The names of the definitions that may recurse, lambdas as `lambda@line`, in source order.
 * `merged`: the functions god-function made.
 */
function recursive(source: string, facts: ModuleFacts = ALONE, merged: string[] = []): string[] {
  const parsed = parsePython(source);
  if (!parsed.ok) throw new Error(parsed.error.message);
  const earlier =
    merged.length > 0 ? { interface: new Set<string>(), merged: new Set(merged) } : undefined;
  const result = analyze(parsed.source, parsed.root, facts, true, earlier);
  if (!result.ok) throw new Error(result.error.message);
  const found: string[] = [];
  walk(parsed.root, (node) => {
    const definition =
      node.type === 'function_definition' ||
      node.type === 'class_definition' ||
      node.type === 'lambda';
    if (!definition || !result.analysis.mayRecurse(node)) return;
    const name = node.children.find((child) => child.field === 'name');
    const line = parsed.source.slice(0, node.start).split('\n').length;
    found.push(name ? textOf(parsed.source, name) : `lambda@${line}`);
  });
  return found;
}

/** What may recurse in each module of a project, as `recursive` gives it, by path. */
function recursiveIn(project: Record<string, string>): Record<string, string[]> {
  const files = Object.entries(project).map(([path, code]) => ({ path, code }));
  const graph = moduleGraph(files);
  const facts = observeProject(files, [], graph, pythonLayout(files, graph));
  return Object.fromEntries(files.map(({ path, code }) => [path, recursive(code, facts(path))]));
}

describe('the call graph', () => {
  it('finds recursion by name, through nested functions and through each other', () => {
    expect(recursive(lines('def fact(n):', '    return 1 if n < 2 else n * fact(n - 1)'))).toEqual([
      'fact',
    ]);
    const nested = lines(
      'def count_down(n):',
      '    def helper(k):',
      '        return count_down(k - 1)',
      '    return 0 if n == 0 else 1 + helper(n)',
    );
    expect(recursive(nested)).toEqual(['count_down', 'helper']);
    const mutual = lines(
      'def is_even(n):',
      '    return is_odd(n - 1) if n else True',
      'def is_odd(n):',
      '    return is_even(n - 1) if n else False',
      'def plain(n):',
      '    return is_even(n)',
    );
    expect(recursive(mutual)).toEqual(['is_even', 'is_odd']);
  });

  it('follows methods by the attributes code reads, and classes to their methods', () => {
    const method = lines(
      'def depth(n):',
      '    return 0 if n == 0 else 1 + Walker().step(n)',
      'class Walker:',
      '    def step(self, n):',
      '        return depth(n - 1)',
    );
    expect(recursive(method)).toEqual(['depth', 'Walker', 'step']);
    // A class builds its instances with what its bases have, and what they hand it.
    const inherited = lines(
      'class Base:',
      '    def __init__(self, n):',
      '        self.child = grow(n - 1) if n > 0 else None',
      'class Leaf(Base):',
      '    pass',
      'def grow(n):',
      '    return Leaf(n)',
    );
    const facts = { ...ALONE, callers: new Set<string>() };
    expect(recursive(inherited, facts)).toEqual(['Base', '__init__', 'Leaf', 'grow']);
    const imported = (base: string) =>
      lines('import lib', `class Item(${base}):`, '    pass', 'def make(n):', '    return Item(n)');
    expect(recursive(imported('lib.Base'), facts)).toEqual(['Item']);
    expect(recursive(imported('object, metaclass=lib.Meta'), facts)).toEqual(['Item']);
    expect(recursive(imported('Exception, flag=lib.FLAG'), facts)).toEqual([]);
    const another = lines(
      'class Node:',
      '    def __init__(self, n):',
      '        self.kids = [] if n == 0 else [make_child(self, n - 1)]',
      'def make_child(parent, n):',
      '    return parent.__class__(n)',
    );
    expect(recursive(another, facts)).toEqual(['Node', '__init__', 'make_child']);
    const defined = lines(
      'import lib',
      'def make(n):',
      '    class Item(lib.Base):',
      '        pass',
    );
    expect(recursive(defined, { ...facts, elsewhere: new Set(['make']) })).toEqual([
      'make',
      'Item',
    ]);
  });

  it('sends calls it cannot follow to every function that escapes', () => {
    const lambda = lines(
      'def visit(n):',
      '    return 0 if n == 0 else 1 + STEP["next"](n - 1)',
      'STEP = {"next": lambda n: visit(n)}',
    );
    expect(recursive(lambda)).toEqual(['visit', 'lambda@3']);
    // A lambda bound to several names at once is held by each.
    const chained = lines(
      'def step(n):',
      '    return count_down(n)',
      'count_down = alias = lambda n: 0 if n == 0 else 1 + step(n - 1)',
    );
    const known = { ...ALONE, callers: new Set<string>() };
    expect(recursive(chained, known)).toEqual(['step', 'lambda@3']);
    expect(recursive(chained.replace('step(n - 1)', 'n'), known)).toEqual([]);
    const callback = lines(
      'HANDLERS = []',
      'def fire(n):',
      '    for handler in HANDLERS:',
      '        handler(n)',
      'def on(n):',
      '    if n:',
      '        fire(n - 1)',
      'HANDLERS.append(on)',
    );
    expect(recursive(callback)).toEqual(['fire', 'on']);
    // A function some string names may be found by getattr.
    const named = lines(
      'import sys',
      'def step(n):',
      '    return getattr(sys.modules[__name__], "step")(n - 1) if n else 0',
    );
    expect(recursive(named)).toEqual(['step']);
    // So may one another module's words name, and it may call back when it is the program's own.
    const exported = lines('import lib', 'def handler(n):', '    return lib.run(2)');
    const facts = { ...ALONE, callers: new Set<string>() };
    const elsewhere = new Set(['handler']);
    expect(recursive(exported, facts)).toEqual([]);
    expect(recursive(exported, { ...facts, elsewhere, ownModules: new Set(['lib']) })).toEqual([
      'handler',
    ]);
    // A library may only call back what it was handed earlier, which is not followed...
    expect(recursive(exported, { ...facts, elsewhere })).toEqual([]);
    // ...or what it is handed now, which may be a function: a parameter, an import, an attribute,
    // a subscript or what a call gives. Of the builtins, only what map, sorted and the like call.
    const handing = (call: string) =>
      lines('import lib', 'def handler(n, fn):', `    return ${call}`, 'print("handler")');
    for (const call of ['lib.run(n)', 'lib.run(key=fn)', 'lib.run([fn])', 'lib.run(lib.f)'])
      expect(recursive(handing(call), facts)).toEqual(['handler']);
    for (const call of ['map(fn, [n])', 'sorted([n], key=fn)', 'iter(fn, None)'])
      expect(recursive(handing(call), facts)).toEqual(['handler']);
    for (const call of ['lib.run(1, "a", lambda: 2, n > 1)', 'print(n, fn)', 'sorted([n, fn])'])
      expect(recursive(handing(call), facts)).toEqual([]);
    const mapped = lines(
      'def apply_all(fn, items):',
      '    return list(map(fn, items))',
      'def walk(node):',
      '    return 1 + sum(apply_all(walk, node["kids"]))',
    );
    expect(recursive(mapped, facts)).toEqual(['apply_all', 'walk']);
    // Any module may import a file read alone, a test among them, and hand it a callback that
    // calls back in; in a project, only the modules that import it and name the function.
    const walker = lines(
      'def run(n, callback):',
      '    return step(n, callback)',
      'def step(n, callback):',
      '    return callback(n)',
      'def label(text):',
      '    return "<" + text + ">"',
    );
    expect(recursive(walker)).toEqual(['run', 'step']);
    const driver = lines('import walker', 'def count(n):', '    return walker.run(n, count)');
    expect(recursiveIn({ 'walker.py': walker, 'driver.py': driver })).toEqual({
      'walker.py': ['run', 'step'],
      'driver.py': ['count'],
    });
    expect(recursiveIn({ 'walker.py': walker, 'driver.py': 'import walker' })).toEqual({
      'walker.py': [],
      'driver.py': [],
    });
    // A package that takes all the names of its module calls on its importers' behalf.
    const reexported = (names: string) =>
      recursiveIn({
        'pkg/__init__.py': `from .walker import ${names}`,
        'pkg/walker.py': walker,
        'driver.py': lines('import pkg', 'def count(n):', '    return pkg.run(n, count)'),
      })['pkg/walker.py'];
    expect(reexported('*')).toEqual(['run', 'step']);
    expect(reexported('label')).toEqual([]);
    // Calling what a decorator returns is calling what nobody can see.
    const decorated = (decorator: string) =>
      lines(
        decorator,
        'def walk(n):',
        '    return n',
        'def go(n):',
        '    return walk(n)',
        'ALL = [go]',
      );
    expect(recursive(decorated(''))).toEqual([]);
    expect(recursive(decorated('@functools.cache'))).toEqual(['go']);
  });

  it('counts what Python calls on its own: special methods, properties and generator bodies', () => {
    const special = lines(
      'def show(x):',
      '    return str(x)',
      'class P:',
      '    def __repr__(self):',
      '        return show(self.v)',
    );
    expect(recursive(special)).toEqual(['show', '__repr__']);
    const property = lines(
      'def measure(o):',
      '    return o.n',
      'class Box:',
      '    @property',
      '    def size(self):',
      '        return measure(self)',
    );
    expect(recursive(property)).toEqual(['measure', 'size']);
    const generator = lines(
      'def drain(items):',
      '    total = 0',
      '    for item in items:',
      '        total += item',
      '    return total',
      'def numbers(n):',
      '    yield n',
      '    if n:',
      '        yield drain(numbers(n - 1))',
    );
    expect(recursive(generator)).toEqual(['drain', 'numbers']);
    // A class body may name a function for an attribute, and wrap it in a property.
    const facts = { ...ALONE, callers: new Set<string>() };
    const assigned = lines(
      'class Node:',
      '    def _get_depth(self):',
      '        return depth_of(self)',
      '    depth = property(_get_depth)',
      'def depth_of(node):',
      '    return 0 if node.parent is None else 1 + node.parent.depth',
    );
    expect(recursive(assigned, facts)).toEqual(['_get_depth', 'depth_of']);
    const alias = lines(
      'def measure(node):',
      '    return 0 if node.parent is None else 1 + node.parent.depth()',
      'def depth_of(node):',
      '    return measure(node)',
      'class Node:',
      '    depth = size = depth_of',
    );
    expect(recursive(alias, facts)).toEqual(['measure', 'depth_of']);
    const wrapped = lines(
      'def size(o):',
      '    return show(o)',
      'def show(o):',
      '    return str(o)',
    );
    expect(recursive(lines(wrapped, 'class P:', '    n = property(size)'), facts)).toEqual([
      'size',
      'show',
    ]);
    const nested = lines(wrapped, 'class P:', '    if True:', '        n = property(size)');
    expect(recursive(nested, facts)).toEqual(['size', 'show']);
    // Unpacking a mapping calls its keys(), and __getitem__ for each of them.
    const unpacked = (unpack: string) =>
      lines(
        'class Node:',
        '    def keys(self):',
        '        return [depth(self.child)]',
        '    def __getitem__(self, key):',
        '        return key',
        'def build(**named):',
        '    return named',
        'def flatten(node):',
        `    return ${unpack}`,
        'def depth(node):',
        '    return len(flatten(node))',
      );
    for (const unpack of ['{**node}', 'build(**node)'])
      expect(recursive(unpacked(unpack), facts), unpack).toEqual([
        'keys',
        '__getitem__',
        'flatten',
        'depth',
      ]);
    // A special method may be a function the class body names.
    const named = lines(
      'def text_of(node):',
      '    return render(node)',
      'def render(node):',
      '    return "(" + str(node.child) + ")"',
      'class Node:',
      '    __str__ = text_of',
    );
    expect(recursive(named, facts)).toEqual(['text_of', 'render']);
    const built = lines(
      'def setup(node, n):',
      '    node.child = build(n - 1)',
      'def build(n):',
      '    return Node(n) if n else None',
      'class Node:',
      '    __init__ = setup',
    );
    expect(recursive(built, facts)).toEqual(['setup', 'build', 'Node']);
  });

  it('hands a function to no library that calls nothing it is handed', () => {
    // A file alone: any module may call its functions, and hand them anything.
    const exempt = lines(
      'import math, os.path, re',
      'import json as j',
      'from math import sqrt',
      'def area(r):',
      '    return math.pow(r, 2) + sqrt(r) + len(str(r))',
      'def label(parts, sep):',
      '    words = ["a"]',
      '    words.append(parts)',
      '    return "-".join(parts) + os.path.join(*parts) + ", ".join(words) + "{}".format(sep)',
      'def clean(text, n):',
      '    return re.sub(r"\\s+", " ", text), j.dumps(n, indent=2), print(n), (1, "a").index(n)',
    );
    expect(recursive(exempt)).toEqual([]);
    // What they are documented to call still may call back, and so may anything else.
    const calling = (call: string) =>
      lines('import json, re, os.path', 'def handler(n, fn):', `    return ${call}`);
    for (const call of [
      'map(fn, [n])',
      'sorted([n], key=fn)',
      're.sub("a", fn, n)',
      're.subn("a", repl=fn, string=n)',
      'json.dumps(n, default=fn)',
      'print(n, file=fn)',
      'os.walk(n)',
      'os.path.join(n).format(fn)',
    ])
      expect(recursive(calling(call)), call).toEqual(['handler']);
    const sorting = lines(
      'def order(items, fn):',
      '    seen = list(items)',
      '    seen.sort(key=fn)',
    );
    expect(recursive(sorting)).toEqual(['order']);
    const updating = lines(
      'def merge(other):',
      '    d = {}',
      '    d.update(other)',
      '    return d',
    );
    expect(recursive(updating)).toEqual(['merge']);
    // A module's name may be bound to something else from outside: `shop.words = Custom()`.
    const shared = lines('words = []', 'def label(parts):', '    words.append(parts)');
    expect(recursive(shared)).toEqual(['label']);
    // A module of the program's own by the name is not the standard library's.
    const own = lines('import math', 'def area(r):', '    return math.pow(r, 2)');
    expect(recursive(own, { ...ALONE, ownModules: new Set(['math']) })).toEqual(['area']);
    // Recursion through a special method the library calls is still seen.
    const shown = lines(
      'class Node:',
      '    def __init__(self, child):',
      '        self.child = child',
      '    def __str__(self):',
      '        return show(self.child)',
      'def show(n):',
      '    return str(n) + "-".join([n])',
    );
    expect(recursive(shown)).toEqual(['__str__', 'show']);
  });

  it('leaves what nothing can call back', () => {
    const plain = lines(
      'import json',
      'def add(a, b):',
      '    return a + b',
      'def twice(x):',
      '    return add(x, x)',
      'def dump(x):',
      '    return json.dumps([1, 2]), sorted(x, key=lambda v: -v)',
      'def now(n):',
      '    return (lambda: n)()',
      'def square(x):',
      '    return x * x',
      'class V:',
      '    def __init__(self, side):',
      '        self.side = side',
      '    def area(self):',
      '        return square(self.side)',
      'print(twice(2), dump([1, 2]), now(3), V(2).area())',
    );
    expect(recursive(plain)).toEqual([]);
  });

  it('follows a call of an attribute to the methods of its name, and into modules of the program', () => {
    const between = (a: string, b: string) => ({
      a: lines(a, 'def f(n):', '    return b.g(n - 1) if n else 0'),
      b: lines(b, 'def g(n):', '    return a.f(n)'),
    });
    const plain = between('import b', 'import a');
    expect(recursiveIn({ 'a.py': plain.a, 'b.py': plain.b })).toEqual({
      'a.py': ['f'],
      'b.py': ['g'],
    });
    const packaged = between('from shop import b', 'from . import a');
    expect(
      recursiveIn({ 'shop/__init__.py': '', 'shop/a.py': packaged.a, 'shop/b.py': packaged.b }),
    ).toEqual({ 'shop/__init__.py': [], 'shop/a.py': ['f'], 'shop/b.py': ['g'] });
    const methods = lines(
      'class Tree:',
      '    def walk(self, n):',
      '        return self.visitor.visit(n)',
      'class Visitor:',
      '    def visit(self, n):',
      '        return self.tree.walk(n - 1) if n else 0',
    );
    expect(recursive(methods)).toEqual(['Tree', 'walk', 'Visitor', 'visit']);
    // A method of another module of the program may call back, handed nothing.
    const visited = recursiveIn({
      'main.py': lines('import b', 'from c import Counter', 'print(b.start(Counter(5)))'),
      'b.py': lines(
        'def walk(visitor):',
        '    return visitor.visit()',
        'def start(visitor):',
        '    return walk(visitor)',
      ),
      'c.py': lines(
        'import b',
        'class Counter:',
        '    def __init__(self, n):',
        '        self.n = n',
        '    def visit(self):',
        '        return 0 if self.n == 0 else 1 + b.start(Counter(self.n - 1))',
      ),
    });
    expect(visited).toEqual({
      'main.py': [],
      'b.py': ['walk', 'start'],
      'c.py': ['Counter', 'visit'],
    });
    // A class body may make a function a method by assigning it.
    const assigned = recursiveIn({
      'main.py': lines('import b', 'from c import Counter', 'print(b.start(Counter(5)))'),
      'b.py': lines(
        'def walk(visitor):',
        '    return visitor.visit()',
        'def start(visitor):',
        '    return walk(visitor)',
      ),
      'c.py': lines(
        'import b',
        'def _count(self):',
        '    return 0 if self.n == 0 else 1 + b.start(Counter(self.n - 1))',
        'class Counter:',
        '    def __init__(self, n):',
        '        self.n = n',
        '    if True:',
        '        visit = _count',
      ),
    });
    expect(assigned['b.py']).toEqual(['walk', 'start']);
    const handedOn = lines('import json', 'def f(obj):', '    return json.dumps(obj, default=f)');
    expect(recursive(handedOn)).toEqual(['f']);
    // A method of the standard library's handed nothing that may be a function leads nowhere,
    // though the function escapes.
    const library = lines(
      'import json',
      'def dump():',
      '    return json.dumps([1, None])',
      'class Store:',
      '    def save(self):',
      '        return self.out.write("saved")',
      'print("dump")',
    );
    expect(recursive(library)).toEqual([]);
  });

  it('sees no recursion through the function god-function made, only around it', () => {
    const merged = lines(
      'import json',
      'def do_all(mode, a, b):',
      '    if mode == 1:',
      '        return a * 2',
      '    elif mode == 2:',
      '        return json.dumps(double(a))',
      'def double(x):',
      '    return do_all(1, x, None)',
      'def dump(x):',
      '    return do_all(2, x, None)',
      'def walk(n):',
      '    return n if n < 1 else walk(dump(n - 1))',
      'print(dump(2), walk(3), "double")',
    );
    expect(recursive(merged)).toEqual(['do_all', 'double', 'walk']);
    expect(recursive(merged, ALONE, ['do_all'])).toEqual(['walk']);
  });
});
