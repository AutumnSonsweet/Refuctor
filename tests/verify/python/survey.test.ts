import { beforeAll, describe, expect, it } from 'vitest';
import { surveyPython } from '../../../src/verify/python/survey.ts';
import type { Hint, Survey } from '../../../src/verify/types.ts';
import { loadGrammar } from '../../helpers/python.ts';

beforeAll(loadGrammar);

const lines = (...rows: string[]) => `${rows.join('\n')}\n`;

function surveyed(source: string): Extract<Survey, { ok: true }> {
  const survey = surveyPython(source);
  if (!survey.ok) throw new Error(survey.reason);
  return survey;
}

/** The guess for each parameter of each entry, by entry name. */
function hints(source: string): Record<string, Hint[]> {
  return Object.fromEntries(surveyed(source).entries.map((e) => [e.name, e.params]));
}

const ANY: Hint = { t: 'any' };
const NUMBER: Hint = { t: 'number' };
const STRING: Hint = { t: 'string' };

describe('the Python survey', () => {
  it('lists the functions a module defines at its top level', () => {
    const source = lines(
      'def plain(a, b=1, /, c=2, *rest, key=None, **options): pass',
      '@cache',
      'def decorated(x): pass',
      'async def fetch(url): pass',
      'def needs_keyword(a, *, b): pass',
      'def __getattr__(name): pass',
      'def twice(): pass',
      'def twice(again): pass',
      'if True:',
      '    def hidden(): pass',
      'class Cart:',
      '    def total(self): pass',
    );
    expect(surveyed(source).entries.map((e) => [e.name, e.params.length])).toEqual([
      ['plain', 3],
      ['decorated', 1],
      ['fetch', 1],
      ['twice', 1],
    ]);
  });

  it('guesses parameters from how the function uses them', () => {
    const source = lines(
      'import math, re',
      'def f(n, s, items, row, obj, fn, key, word, flag=False, size=-1):',
      '    a = n * 2',
      '    b = s.upper()',
      '    for item in items:',
      '        a += item.price',
      "    c = row['qty'] + row.get('tax')",
      '    d = obj.name.strip()',
      '    fn(a)',
      "    e = key in ('a', 'b')",
      "    return word == 'x'",
    );
    expect(hints(source).f).toEqual([
      NUMBER,
      STRING,
      { t: 'array', of: { t: 'object', fields: { price: ANY }, attributes: true } },
      { t: 'object', fields: { qty: ANY, tax: ANY } },
      { t: 'object', fields: { name: STRING }, attributes: true },
      { t: 'function' },
      ANY,
      STRING,
      { t: 'boolean' },
      NUMBER,
    ]);
  });

  it('follows values into builtins, the standard library and the module’s own functions', () => {
    const source = lines(
      'import math',
      'def helper(x):',
      '    return x * 3',
      'def f(a, b, c, d, e):',
      '    return len(a), sum(b), math.sqrt(c), ", ".join(d), helper(e)',
    );
    expect(hints(source).f).toEqual([
      { t: 'sized' },
      { t: 'array', of: NUMBER },
      NUMBER,
      { t: 'array', of: STRING },
      NUMBER,
    ]);
  });

  it('trusts annotations that name plain types', () => {
    const source = lines(
      'from typing import Optional',
      'def f(a: int, b: list[str], c: Optional[float], d: "Cart", e: int | None, f: dict):',
      '    return b.upper()',
    );
    expect(hints(source).f).toEqual([
      NUMBER,
      { t: 'array', of: STRING },
      NUMBER,
      ANY,
      NUMBER,
      { t: 'object', fields: {} },
    ]);
  });

  it('collects literals the code compares with, but not its docstrings', () => {
    const source = lines(
      '"""A module docstring that is far too long to be a value anyway."""',
      'RATES = {"US": 0.1, "CN": 0.13}',
      'def f(country):',
      '    """Short doc."""',
      '    if country == "JP" and len(country) > 1_000:',
      '        return f"{country}" + b"raw".decode() + "\\n"',
      '    return 2j',
    );
    const { strings, numbers } = surveyed(source);
    expect(strings).toEqual(['US', 'CN', 'JP']);
    expect(numbers).toEqual([0.1, 0.13, 1000]);
  });

  it('refuses code that needs something installed, or a package of its own', () => {
    for (const source of ['import numpy', 'from requests import get', 'from . import sibling']) {
      expect(surveyPython(lines(source)), source).toEqual({ ok: false, reason: 'imports' });
    }
    const stdlib = lines(
      'import os.path, json',
      'from collections import Counter',
      'def f(): pass',
    );
    expect(surveyed(stdlib).entries).toHaveLength(1);
  });
});
