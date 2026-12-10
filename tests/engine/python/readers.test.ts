import { beforeAll, describe, expect, it } from 'vitest';
import { parsePython } from '../../../src/engine/python/parse.ts';
import { readsOf } from '../../../src/engine/python/readers.ts';
import { loadGrammar } from '../../helpers/python.ts';

beforeAll(loadGrammar);

/** What a module reads, as `docs`, `hints` and `outside`, the ones that hold. */
function reads(source: string): string {
  const parsed = parsePython(source);
  if (!parsed.ok) throw new Error(parsed.error.message);
  const found = readsOf(parsed.source, parsed.root);
  return (['docs', 'hints', 'outside'] as const).filter((key) => found[key]).join(' ');
}

describe('readers', () => {
  it('tell docstrings from annotations by the names a module uses', () => {
    expect(reads('print(f.__doc__)\n')).toBe('docs');
    expect(reads('import inspect\nprint(inspect.getdoc(f))\n')).toBe('docs');
    expect(reads('print(f.__annotations__)\n')).toBe('hints');
    expect(reads('from typing import get_type_hints\n')).toBe('hints');
    expect(reads('import inspect\nx = inspect.getfullargspec(f)\n')).toBe('hints');
    expect(reads('import functools\n@functools.singledispatch\ndef f(x): pass\n')).toBe('hints');
    expect(reads('import inspect\nx = inspect.signature(f)\n')).toBe('hints');
    expect(reads('from inspect import signature, stack\n')).toBe('hints');
    expect(reads('help(f)\n')).toBe('docs hints');
  });

  it('count a module imported for its reading, of the standard library or not', () => {
    expect(reads('import doctest\n')).toBe('docs');
    expect(reads('import unittest\n')).toBe('docs');
    expect(reads('from dataclasses import field\n')).toBe('hints');
    expect(reads('import pydoc\n')).toBe('docs hints');
    // Libraries also come from outside the standard library, which may read anything.
    expect(reads('import click\n')).toBe('docs hints outside');
    expect(reads('from pydantic import BaseModel\n')).toBe('docs hints outside');
    expect(reads('import requests\n')).toBe('outside');
    expect(reads('from . import tools\n')).toBe('outside');
    expect(reads('import json, os.path\nfrom collections import abc\n')).toBe('');
    // Unless the program has the module.
    const parsed = parsePython('import shop\nfrom . import tools\nimport requests\n');
    if (!parsed.ok) throw new Error(parsed.error.message);
    const own = (names: string[]) => (module: string) => names.includes(module);
    expect(readsOf(parsed.source, parsed.root, own(['shop', '.'])).outside).toBe(true);
    expect(readsOf(parsed.source, parsed.root, own(['shop', '.', 'requests'])).outside).toBe(false);
  });

  it('pass over names that only look like readers', () => {
    const argparse =
      'import argparse\np = argparse.ArgumentParser()\np.add_argument("-x", help="x")\n';
    expect(reads(argparse)).toBe('');
    expect(reads('signature = 1\nprint(signature)\n')).toBe('');
    expect(reads('text = "__doc__ help get_type_hints"\n')).toBe('');
  });
});
