import { beforeAll, describe, expect, it } from 'vitest';
import { type Analysis, analyze } from '../../../src/engine/python/analysis.ts';
import { parsePython } from '../../../src/engine/python/parse.ts';
import { loadGrammar } from '../../helpers/python.ts';

beforeAll(loadGrammar);

const lines = (...rows: string[]) => `${rows.join('\n')}\n`;

function analysis(source: string): Analysis {
  const parsed = parsePython(source);
  if (!parsed.ok) throw new Error(parsed.error.message);
  const result = analyze(parsed.source, parsed.root);
  if (!result.ok) throw new Error(result.error.message);
  return result.analysis;
}

/**
 * Each variable that must keep its name, or have it put back, as `scope kind.name: reason`.
 */
function frozen(source: string): string[] {
  return analysis(source).all.flatMap((scope) =>
    [...scope.variables.values()].flatMap((variable) => {
      const reason = variable.fixed ?? (variable.nameRead && 'the code reads function names');
      return reason ? [`${scope.kind}.${variable.name}: ${reason}`] : [];
    }),
  );
}

describe('blind files', () => {
  it('are those that reach variables by name while they run', () => {
    const blind: [string, string][] = [
      [lines('x = eval("1")'), 'uses eval'],
      [lines('def f():', '    return locals()'), 'uses locals'],
      [lines('globals()["x"] = 1'), 'uses globals'],
      [lines('exec("y = 2")'), 'uses exec'],
      [lines('code = compile("1", "s", "eval")'), 'uses compile'],
      [lines('m = __import__("os")'), 'uses __import__'],
      [lines('def f():', '    return vars()'), 'calls vars()'],
      [lines('def f():', '    return dir()'), 'calls dir()'],
      [lines('import sys', 'me = sys.modules[__name__]'), 'uses sys.modules'],
      [lines('import sys', 'frame = sys._getframe()'), 'uses sys._getframe'],
      [lines('from sys import _getframe'), 'imports sys._getframe'],
      [lines('import sys', 'me = sys.__dict__["modules"]'), 'uses sys.__dict__'],
      [lines('import sys', 'me = sys.__getattribute__("modules")'), 'uses sys.__getattribute__'],
      [lines('import sys', 'me = getattr(sys, "__dict__")'), 'uses sys.__dict__'],
      [lines('import sys', 'me = getattr(sys, "modules")'), 'uses sys.modules'],
      [lines('import sys', 'me = getattr(sys, name)'), 'reads sys by a name worked out'],
      [lines('import inspect'), 'imports inspect'],
      [lines('from inspect import stack'), 'imports inspect'],
      [lines('import builtins'), 'imports builtins'],
      [lines('def f(tb):', '    return tb.tb_frame.f_locals'), 'reads f_locals'],
      [lines('def f(a, b):', '    return f.__code__.co_varnames'), 'reads __code__'],
      [lines('def f[T](x: T) -> T:', '    return x'), 'uses type parameters (Python 3.12)'],
      [lines('type Pair = tuple[int, int]'), 'uses type parameters (Python 3.12)'],
    ];
    for (const [source, reason] of blind) expect(analysis(source).blind, source).toBe(reason);
  });

  it('are not those that only share a name with such things', () => {
    const clear = [
      lines('import re', 'pattern = re.compile("a+")'),
      lines('def f(obj):', '    return vars(obj), dir(obj)'),
      lines('def eval(x):', '    return x', 'y = eval(1)'),
      lines('import sys', 'print(sys.argv, sys.version, getattr(sys, "ps1", ""))'),
      lines('class Stack:', '    def stack(self):', '        return self.f_locals_count'),
      lines('def f(items: list[str]) -> dict[str, int]:', '    return {}'),
      lines('from typing import List', 'counts: List[int] = []'),
    ];
    for (const source of clear) expect(analysis(source).blind, source).toBeUndefined();
  });
});

describe('frozen variables', () => {
  it('include module names that strings mention, but not docstrings', () => {
    const source = lines(
      '"""Mentions documented."""',
      'def documented():',
      '    """Also mentions helper."""',
      'def helper():',
      '    pass',
      'def looked_up():',
      '    pass',
      '__all__ = ["looked_up"]',
      'x = getattr(object, "argv", None)',
    );
    expect(frozen(source)).toEqual([
      'module.looked_up: named in a string',
      'module.__all__: a special or private name',
    ]);
  });

  it('include what an f-string prints by name', () => {
    expect(frozen(lines('def f(total, count):', '    return f"{total=} {count}"'))).toEqual([
      'function.total: printed by name in an f-string',
    ]);
  });

  it('include every function once the code reads function names', () => {
    const source = lines(
      'def f():',
      '    def inner():',
      '        pass',
      '    return inner.__name__',
      'x = 1',
    );
    expect(frozen(source)).toEqual([
      'module.f: the code reads function names',
      'function.inner: the code reads function names',
    ]);
    expect(frozen(lines('import logging', 'FORMAT = "%(funcName)s"', 'def g(): pass'))).toEqual(
      expect.arrayContaining(['module.g: the code reads function names']),
    );
  });

  it('leave functions alone when the code reads only the names of classes', () => {
    const source = lines(
      'class A:',
      '    @classmethod',
      '    def make(cls):',
      '        return cls.__name__',
      '    def describe(self):',
      '        return self.__class__.__name__ + type(self).__qualname__',
      'def f():',
      '    return 1',
    );
    expect(frozen(source)).toEqual([]);
    expect(frozen(lines(source, 'print(type(f()).__name__, f.__call__.__name__)'))).toEqual(
      expect.arrayContaining(['module.f: the code reads function names']),
    );
  });

  it('leave functions alone when the code reads only the names of modules it imports', () => {
    const functions = lines('def f():', '    return 1');
    const reads = (...code: string[]) => frozen(lines(...code, functions));
    expect(reads('import json', 'print(json.__name__)')).toEqual([]);
    expect(reads('import os.path', 'print(os.__name__, os.path.__name__)')).toEqual([]);
    expect(reads('import xml.dom as dom', 'def g():', '    return dom.__qualname__')).toEqual([]);
    const frozenF = expect.arrayContaining(['module.f: the code reads function names']);
    // A name bound some other way too, a from-import, or more of the path than was imported.
    expect(reads('import json', 'json = f', 'print(json.__name__)')).toEqual(frozenF);
    expect(reads('from os import path', 'print(path.__name__)')).toEqual(frozenF);
    expect(reads('import os', 'print(os.path.__name__)')).toEqual(frozenF);
    expect(reads('import json', 'def g(json):', '    return json.__name__')).toEqual(frozenF);
  });

  it('include names in annotations that `from __future__ import annotations` keeps as text', () => {
    const source = lines(
      'def helper(): pass',
      'def f(x: helper, y: int) -> helper:',
      '    size: helper = 1',
      '    return size',
    );
    expect(frozen(source)).toEqual([]);
    expect(frozen(`from __future__ import annotations\n${source}`)).toEqual([
      'module.helper: named in an annotation kept as text',
    ]);
  });

  it('include every module name once a star import may bind any of them', () => {
    expect(frozen(lines('from os.path import *', 'def f(path):', '    x = 1'))).toEqual([
      'module.f: the module imports names with *',
    ]);
  });

  it('include names a class reaches by mangling, and names with two underscores', () => {
    const source = lines(
      '_Cart__secret = 1',
      'class Cart:',
      '    def total(self):',
      '        __hidden = 2',
      '        return __secret + __hidden',
    );
    expect(frozen(source)).toEqual([
      'module._Cart__secret: a class reaches it by a mangled name',
      'function.__hidden: a special or private name',
    ]);
  });
});
