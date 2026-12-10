import { beforeAll, describe, expect, it } from 'vitest';
import { fillSnake, snakeCase } from '../../../src/engine/identifiers.ts';
import { EN } from '../../../src/engine/pools/en.ts';
import { ZH } from '../../../src/engine/pools/zh.ts';
import { analyze } from '../../../src/engine/python/analysis.ts';
import { Edits } from '../../../src/engine/python/edits.ts';
import { isUsablePythonName, PyNameBook } from '../../../src/engine/python/names.ts';
import { parsePython } from '../../../src/engine/python/parse.ts';
import type { Scope, Variable } from '../../../src/engine/python/scopes.ts';
import { compileWithPython, loadGrammar, python } from '../../helpers/python.ts';

beforeAll(loadGrammar);

const lines = (...rows: string[]) => `${rows.join('\n')}\n`;

function setUp(source: string) {
  const parsed = parsePython(source);
  if (!parsed.ok) throw new Error(parsed.error.message);
  const result = analyze(parsed.source, parsed.root);
  if (!result.ok) throw new Error(result.error.message);
  const { analysis } = result;
  const book = new PyNameBook(parsed.source, analysis);
  const edits = new Edits(parsed.source, parsed.root);
  /** The scope of kind `kind` that comes `nth` in the file. */
  const scope = (kind: Scope['kind'], nth = 0): Scope => {
    const found = analysis.all.filter((s) => s.kind === kind)[nth];
    if (!found) throw new Error(`no ${kind} scope`);
    return found;
  };
  const variable = (inScope: Scope, name: string): Variable => {
    const found = inScope.variables.get(name);
    if (!found) throw new Error(`no variable ${name}`);
    return found;
  };
  return { analysis, book, edits, scope, variable };
}

describe('names from the pools', () => {
  it('are written in snake_case, as Python names its locals', () => {
    const saved = (pools: typeof EN) => pools.names.saved.map((p) => fillSnake(p, 'total'));
    expect(saved(EN)).toEqual([
      'old_total',
      '_total',
      'bak_total',
      'total_old',
      'saved_total',
      'prev_total',
    ]);
    expect(saved(ZH)).toEqual([
      'old_total',
      'jiu_total',
      'total_jiu',
      'bf_total',
      'total_old',
      'baocun_total',
    ]);
    expect(['%sV1', '%s_2017', '%s2', '__%s'].map((p) => fillSnake(p, 'total'))).toEqual([
      'total_v1',
      'total_2017',
      'total2',
      '__total',
    ]);
    expect(['callCount', 'yiJiazai', 'isOk', 'ok'].map(snakeCase)).toEqual([
      'call_count',
      'yi_jiazai',
      'is_ok',
      'ok',
    ]);
  });
});

describe('names that can be given', () => {
  it('are identifiers that are no keyword, builtin or special name', () => {
    for (const name of ['total', 'tmp2', '_x', 'G', '最终版', 'getYongHuList']) {
      expect(isUsablePythonName(name), name).toBe(true);
    }
    const fullwidth = String.fromCharCode(0xff58);
    for (const name of ['class', 'match', 'case', '_', 'type', 'print', 'len', 'Exception']) {
      expect(isUsablePythonName(name), name).toBe(false);
    }
    for (const name of ['__x', '__init__', '2x', 'a-b', '', fullwidth]) {
      expect(isUsablePythonName(name), name).toBe(false);
    }
  });
});

describe('the Python name book', () => {
  const source = lines(
    'LIMIT = "spare"',
    'def f(price):',
    '    total = price',
    '    def inner():',
    '        nonlocal total',
    '        total += obj.extra',
    '    return inner',
    'def g():',
    '    return "local words do not matter"',
  );

  it('refuses names spelled anywhere inside the scope, attributes included', () => {
    const { book, scope } = setUp(source);
    const f = scope('function');
    expect(book.isFree(f, 'extra')).toBe(false);
    expect(book.isFree(f, 'inner')).toBe(false);
    expect(book.isFree(f, 'spare')).toBe(true);
    expect(book.isFree(scope('function', 2), 'total')).toBe(true);
  });

  it('keeps module names out of the words of strings, and only module names', () => {
    const { book, scope } = setUp(source);
    expect(book.isFree(scope('module'), 'spare')).toBe(false);
    expect(book.isFree(scope('module'), 'words')).toBe(false);
    expect(book.isFree(scope('module'), 'unmentioned')).toBe(true);
    expect(book.isFree(scope('function', 2), 'spare')).toBe(true);
  });

  it('renames a variable wherever it occurs, nonlocal declarations included', () => {
    const { book, edits, scope, variable } = setUp(source);
    expect(book.rename(variable(scope('function'), 'total'), ['subtotal'], edits)).toBe('subtotal');
    const output = edits.apply();
    expect(output).toBe(
      lines(
        'LIMIT = "spare"',
        'def f(price):',
        '    subtotal = price',
        '    def inner():',
        '        nonlocal subtotal',
        '        subtotal += obj.extra',
        '    return inner',
        'def g():',
        '    return "local words do not matter"',
      ),
    );
  });

  it('keeps a parameter’s own name when asked, for a copy to take over', () => {
    const { book, edits, scope, variable } = setUp(source);
    const price = variable(scope('function'), 'price');
    expect(book.rename(price, ['cost'], edits, price.bindings[0]?.node)).toBe('cost');
    expect(edits.apply()).toContain('def f(price):\n    total = cost\n');
  });

  it('refuses a name a rename made, inside every scope it now appears in', () => {
    const { book, edits, scope, variable } = setUp(source);
    const f = scope('function');
    expect(book.rename(variable(f, 'total'), ['tmp'], edits)).toBe('tmp');
    expect(book.isFree(scope('function', 1), 'tmp')).toBe(false);
    expect(book.isFree(scope('module'), 'tmp')).toBe(false);
    expect(book.isFree(scope('function', 2), 'tmp')).toBe(true);
    expect(book.take(scope('function', 2), 'tmp')).toBe(true);
    expect(book.take(scope('function', 2), 'tmp')).toBe(false);
    expect(book.rename(variable(f, 'price'), ['tmp'], edits)).toBeUndefined();
    expect(edits.count).toBe(3);
  });

  it.skipIf(!python)('leaves code that still compiles', () => {
    const { book, edits, scope, variable } = setUp(source);
    book.rename(variable(scope('function'), 'total'), ['x'], edits);
    book.rename(variable(scope('module'), 'f'), ['h'], edits);
    expect(compileWithPython([edits.apply()])).toEqual([undefined]);
  });

  it('spells what the module comes to define with an underscore, and nothing else', () => {
    const { book, edits, scope, variable } = setUp(source);
    expect(book.bind(scope('module'), ['cache'])).toBe('_cache');
    expect(book.bind(scope('module'), ['cache', 'store'])).toBe('_store');
    expect(book.bind(scope('module'), ['_kept'])).toBe('_kept');
    expect(book.bind(scope('function', 2), ['cache'])).toBe('cache');
    expect(book.rename(variable(scope('module'), 'f'), ['f', 'h'], edits)).toBe('_h');
    expect(edits.apply()).toContain('def _h(price):');
  });

  it('builds other names from what a name was before the underscore went in front', () => {
    const { book, scope } = setUp(source);
    expect(book.bind(scope('module'), ['cache'])).toBe('_cache');
    expect(book.bareName('_cache')).toBe('cache');
    expect(book.bind(scope('module'), ['_kept'])).toBe('_kept');
    expect(book.bareName('_kept')).toBe('_kept');
    expect(book.bareName('__init__')).toBe('__init__');
  });
});
