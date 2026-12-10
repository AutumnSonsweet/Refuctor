import { beforeAll, describe, expect, it } from 'vitest';
import type { Analysis } from '../../../src/engine/python/analysis.ts';
import { analyze } from '../../../src/engine/python/analysis.ts';
import { parsePython } from '../../../src/engine/python/parse.ts';
import type { Scope } from '../../../src/engine/python/scopes.ts';
import { fieldOf, positionOf, textOf, walk } from '../../../src/engine/python/tree.ts';
import {
  compileWithPython,
  loadGrammar,
  python,
  type SymbolTable,
  stdlibSources,
  symbolTables,
} from '../../helpers/python.ts';

beforeAll(loadGrammar);

const lines = (...rows: string[]) => `${rows.join('\n')}\n`;

function analysed(source: string) {
  const parsed = parsePython(source);
  if (!parsed.ok) throw new Error(parsed.error.message);
  const analysed = analyze(parsed.source, parsed.root);
  if (!analysed.ok) throw new Error(analysed.error.message);
  return { ...parsed, analysis: analysed.analysis };
}

/**
 * Every identifier in source order, with the scope of the variable it names: `module`, a
 * definition's dotted path, `lambda` or `comp`. `?` reads a builtin, `-` names no variable.
 */
function owners(source: string): string {
  const { root, analysis } = analysed(source);
  const label = (scope: Scope): string => {
    if (scope.kind === 'module') return 'module';
    if (scope.kind === 'lambda') return 'lambda';
    if (scope.kind === 'comprehension') return 'comp';
    const name = fieldOf(scope.node, 'name');
    const own = name ? textOf(source, name) : '';
    const outer = scope.parent && scope.parent.kind !== 'module' ? `${label(scope.parent)}.` : '';
    return outer + own;
  };
  const unbound = new Set(analysis.unbound);
  const out: string[] = [];
  walk(root, (node) => {
    if (node.type !== 'identifier') return;
    const variable = analysis.variableAt.get(node);
    const owner = variable ? label(variable.scope) : unbound.has(node) ? '?' : '-';
    out.push(`${textOf(source, node)}:${owner}`);
  });
  return out.join(' ');
}

describe('scopes', () => {
  it('makes a name local to the whole function that binds it', () => {
    expect(owners(lines('x = 1', 'def f():', '    print(x)', '    x = 2'))).toBe(
      'x:module f:module print:? x:f x:f',
    );
  });

  it('follows free names out through functions, past class bodies', () => {
    const source = lines(
      'def outer(a):',
      '    b = 1',
      '    class C:',
      '        b = 2',
      '        def m(self):',
      '            return a, b',
      '    return C',
    );
    expect(owners(source)).toBe(
      'outer:module a:outer b:outer C:outer b:outer.C m:outer.C self:outer.C.m a:outer b:outer C:outer',
    );
  });

  it('sends global and nonlocal names where they are declared', () => {
    const source = lines(
      'def f():',
      '    global g',
      '    g = 1',
      '    n = 0',
      '    def inner():',
      '        nonlocal n',
      '        n += g',
    );
    expect(owners(source)).toBe('f:module g:module g:module n:f inner:f n:f n:f g:module');
  });

  it('evaluates defaults, annotations and decorators outside the function', () => {
    const source = lines('@deco(x)', 'def f(x=x, *args: x, y: x = x, **kw) -> x:', '    return x');
    expect(owners(source)).toBe('deco:? x:? f:module x:f x:? args:f x:? y:f x:? x:? kw:f x:? x:f');
  });

  it('evaluates a comprehension’s first iterable outside it, and binds a walrus around it', () => {
    const source = lines(
      'def f(rows):',
      '    return [last := cell for row in rows for cell in row]',
    );
    expect(owners(source)).toBe(
      'f:module rows:f last:f cell:comp row:comp rows:f cell:comp row:comp',
    );
  });

  it('keeps lambdas, classes and comprehensions apart from the function around them', () => {
    const source = lines(
      'def f(k):',
      '    g = lambda k: k',
      '    class K:',
      '        k = 1',
      '        ks = [k for _ in "ab"]',
      '    return g, K',
    );
    expect(owners(source)).toBe(
      'f:module k:f g:f k:lambda k:lambda K:f k:f.K ks:f.K k:f _:comp g:f K:f',
    );
  });

  it('binds what imports, loops, with, except, del and augmented assignment bind', () => {
    const source = lines(
      'import os.path, json as j',
      'from collections import deque as dq, Counter',
      'def f(items):',
      '    for i, (a, *b) in items:',
      '        pass',
      '    with open(a) as fh, fh as (p, q):',
      '        pass',
      '    try:',
      '        pass',
      '    except OSError as err:',
      '        del p, q[0]',
      '    i += 1',
      '    return os.path.join, j, dq, Counter, err',
    );
    expect(owners(source)).toBe(
      [
        'os:module path:- json:- j:module collections:- deque:- dq:module Counter:module',
        'f:module items:f i:f a:f b:f items:f open:? a:f fh:f fh:f p:f q:f OSError:? err:f',
        'p:f q:f i:f os:module path:- join:- j:module dq:module Counter:module err:f',
      ].join(' '),
    );
  });

  it('binds captures in match patterns and reads dotted names and classes', () => {
    const source = lines(
      'def f(cmd):',
      '    match cmd:',
      '        case [x, *rest] if x:',
      '            pass',
      '        case {"k": v, **others}:',
      '            pass',
      '        case Point(x=0, y=yy) as pt:',
      '            pass',
      '        case Color.RED | _:',
      '            pass',
    );
    expect(owners(source)).toBe(
      [
        'f:module cmd:f cmd:f x:f rest:f x:f v:f others:f',
        'Point:? x:- y:- yy:f pt:f Color:? RED:-',
      ].join(' '),
    );
  });

  it('does not take attributes, keyword arguments or f-string text for variables', () => {
    const source = lines('def f(a, k):', '    return a.k(k=k), f"{k!r:>{a}} k"');
    expect(owners(source)).toBe('f:module a:f k:f a:f k:- k:- k:f k:f a:f');
  });

  it('compares names the way CPython does, after NFKC', () => {
    const fullwidth = String.fromCharCode(0xff58);
    expect(owners(lines('def f():', `    ${fullwidth} = 1`, '    return x'))).toBe(
      `f:module ${fullwidth}:f x:f`,
    );
  });

  it('collects every scope and lists each variable’s bindings', () => {
    const { analysis } = analysed(
      lines('def f(a, /, b, *c, d, **e):', '    return [a for a in b]', 'class C: pass'),
    );
    expect(analysis.all.map((scope) => scope.kind)).toEqual([
      'module',
      'function',
      'comprehension',
      'class',
    ]);
    const fn = analysis.all[1];
    const kinds = [...(fn?.variables.values() ?? [])].map((variable) => [
      variable.name,
      variable.bindings.map((binding) => binding.parameter?.kind ?? binding.kind).join(),
    ]);
    expect(kinds).toEqual([
      ['a', 'positional-only'],
      ['b', 'positional'],
      ['c', 'args'],
      ['d', 'keyword-only'],
      ['e', 'kwargs'],
    ]);
    const module = [...analysis.module.variables.values()].map((variable) => [
      variable.name,
      variable.bindings.map((binding) => binding.kind).join(),
    ]);
    expect(module).toEqual([
      ['f', 'function'],
      ['C', 'class'],
    ]);
  });

  it('keeps outer names that a class body both binds and reads', () => {
    const { analysis } = analysed(
      lines('total = 1', 'def f():', '    total = 2', '    class C:', '        total = total + 1'),
    );
    expect(analysis.module.variables.get('total')?.fixed).toBe(
      'read in a class body that binds it too',
    );
    expect(analysis.all[1]?.variables.get('total')?.fixed).toBe(
      'read in a class body that binds it too',
    );
  });
});

/** What CPython's symbol table refuses, which the scopes refuse too. */
const SYMTABLE: [source: string, message: string][] = [
  [lines('def f():', '    nonlocal x'), "no binding for nonlocal 'x' found"],
  [lines('def f():', '    def g():', '        nonlocal y'), "no binding for nonlocal 'y' found"],
  [
    lines('def f():', '    global x', '    def g():', '        nonlocal x'),
    "no binding for nonlocal 'x' found",
  ],
  [lines('def f():', '    x = 1', '    global x'), "name 'x' is used prior to global declaration"],
  [
    lines('def f():', '    print(x)', '    global x'),
    "name 'x' is used prior to global declaration",
  ],
  [lines('def f(x):', '    global x'), "name 'x' is parameter and global"],
  [
    lines('def f(x):', '    def g():', '        nonlocal x', '        global x'),
    'nonlocal and global',
  ],
  [lines('def f(a, b, a):', '    pass'), "duplicate argument 'a' in function definition"],
  [lines('g = lambda a, a: a'), "duplicate argument 'a' in function definition"],
  [lines('def f():', '    from os import *'), 'import * only allowed at module level'],
  [lines('class A:', '    x = [y := 1 for _ in "a"]'), 'cannot be used in a class body'],
];

describe('symbol table errors', () => {
  it('are reported with where they are', () => {
    for (const [source, message] of SYMTABLE) {
      const parsed = parsePython(source);
      if (!parsed.ok) throw new Error(parsed.error.message);
      const result = analyze(parsed.source, parsed.root);
      expect(result.ok ? undefined : result.error.message, source).toContain(message);
    }
  });

  it.skipIf(!python)('are refused by CPython too', () => {
    const verdicts = compileWithPython(SYMTABLE.map(([source]) => source));
    verdicts.forEach((verdict, i) => {
      expect(verdict, SYMTABLE[i]?.[0]).toBeDefined();
    });
  });
});

const COMPREHENSION_NAMES: Record<string, string> = {
  list_comprehension: 'listcomp',
  set_comprehension: 'setcomp',
  dictionary_comprehension: 'dictcomp',
  generator_expression: 'genexpr',
};

/** `__x` inside class C as CPython stores it, `_C__x`; the analysis keeps names as written. */
function mangled(source: string, scope: Scope, name: string): string {
  if (!name.startsWith('__') || name.endsWith('__')) return name;
  for (let at: Scope | undefined = scope; at; at = at.parent) {
    if (at.kind !== 'class') continue;
    const own = fieldOf(at.node, 'name');
    const owner = own ? textOf(source, own).replace(/^_+/, '') : '';
    return owner ? `_${owner}${name}` : name;
  }
  return name;
}

/** The scopes found here, listed the way symbolTables() lists CPython's. */
function ourTables(source: string, analysis: Analysis, inlined: boolean): SymbolTable[] {
  const locals = new Map<Scope, Set<string>>();
  const ownerOf = (scope: Scope): Scope => {
    const folded =
      inlined && scope.kind === 'comprehension' && scope.node.type !== 'generator_expression';
    return folded && scope.parent ? ownerOf(scope.parent) : scope;
  };
  for (const scope of analysis.all) {
    const owner = ownerOf(scope);
    if (owner.kind === 'module') continue;
    const names = locals.get(owner) ?? new Set<string>();
    for (const variable of scope.variables.values()) {
      if (variable.bindings.length > 0) names.add(mangled(source, scope, variable.name));
    }
    locals.set(owner, names);
  }
  return [...locals].map(([scope, names]) => {
    const own = fieldOf(scope.node, 'name');
    const name =
      scope.kind === 'lambda'
        ? 'lambda'
        : scope.kind === 'comprehension'
          ? (COMPREHENSION_NAMES[scope.node.type] ?? '')
          : own
            ? textOf(source, own)
            : '';
    const kind = scope.kind === 'class' ? 'class' : 'function';
    return [kind, name, positionOf(source, scope.node.start).line, [...names].sort()];
  });
}

const byKey = (tables: SymbolTable[]) => tables.map((table) => JSON.stringify(table)).sort();

/** Snippets where scopes are easy to get wrong. */
const TRICKY = [
  lines(
    'def f(a, b=lambda q: q, *c, d, **e):',
    '    x = [y for y in a if (z := y)]',
    '    g = (h for h in x)',
    '    return lambda w: w + z',
  ),
  lines(
    'class C:',
    '    k = 1',
    '    ks = [k for _ in range(3)]',
    '    def m(self, /, other):',
    '        global G',
    '        G = self',
    '        return super().m()',
  ),
  lines(
    'def outer():',
    '    n = 0',
    '    def inner():',
    '        nonlocal n',
    '        n += 1',
    '        del n',
    '    class K:',
    '        n = n',
    '    return inner',
  ),
  lines(
    'def f(cmd):',
    '    match cmd:',
    '        case [x, *rest]:',
    '            pass',
    '        case {"k": v, **others} | Point(x=v, y=others):',
    '            pass',
    '        case str() as s:',
    '            pass',
    '    try:',
    '        import os.path as p, json',
    '    except* OSError as err:',
    '        pass',
    '    with open(p) as (fh, gh):',
    '        for i, (j, *k) in fh:',
    '            yield {m: n for m, n in k}',
  ),
];

describe.skipIf(!python)('against CPython’s symbol table', () => {
  function compare(sources: readonly string[]): string[] {
    const { inlined, modules } = symbolTables(sources);
    return sources.flatMap((source, i) => {
      const parsed = parsePython(source);
      if (!parsed.ok) return [`${i}: ${parsed.error.message}`];
      const result = analyze(parsed.source, parsed.root);
      if (!result.ok) return [`${i}: ${result.error.message}`];
      // Type parameters have scopes of their own, which this analysis does not model.
      let typeParameters = false;
      walk(parsed.root, (node) => {
        typeParameters ||= node.field === 'type_parameters' || node.type === 'type_alias_statement';
      });
      if (typeParameters) return [];
      const ours = byKey(ourTables(parsed.source, result.analysis, inlined));
      const theirs = byKey(modules[i] ?? []);
      const missing = theirs.filter((table) => !ours.includes(table));
      const extra = ours.filter((table) => !theirs.includes(table));
      return missing.length || extra.length
        ? [`${i}: CPython ${missing.slice(0, 2).join(' ')} | here ${extra.slice(0, 2).join(' ')}`]
        : [];
    });
  }

  it('finds the same scopes and the same local names in tricky code', () => {
    expect(compare(TRICKY)).toEqual([]);
  });

  it('finds the same scopes and the same local names in the standard library', () => {
    const files = stdlibSources();
    const problems = compare(files.map((f) => f.source)).map((problem) => {
      const [index, rest] = problem.split(/: (.*)/s);
      return `${files[Number(index)]?.file}: ${rest}`;
    });
    expect(problems).toEqual([]);
  });
});
