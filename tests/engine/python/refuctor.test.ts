import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { EN } from '../../../src/engine/pools/en.ts';
import { ZH } from '../../../src/engine/pools/zh.ts';
import { refuctorPython } from '../../../src/engine/python/index.ts';
import { PY_POOLS } from '../../../src/engine/python/pools.ts';
import { renameLying } from '../../../src/engine/python/transforms/renames.ts';
import type { RefuctorOptions } from '../../../src/engine/types.ts';
import { compareRuns } from '../../../src/verify/compare.ts';
import { planFor } from '../../../src/verify/inputs.ts';
import { localPython } from '../../../src/verify/python/local.ts';
import { surveyPython } from '../../../src/verify/python/survey.ts';
import { compileWithPython, loadGrammar, printedBy, python } from '../../helpers/python.ts';
import { ABOVE_CONTRACTOR, alone, CONTRACTOR, INTERN, LEGACY, lines, mess } from './mess.ts';
import { copies, expectSameNames } from './names-read.ts';
import { SAMPLES } from './samples.ts';

beforeAll(loadGrammar);

/** Every way a test runs a sample: the whole level with a few seeds, and each transform alone. */
const VARIANTS: [string, Partial<RefuctorOptions>][] = [
  ...[1, 2, 3].map((seed): [string, Partial<RefuctorOptions>] => [`seed ${seed}`, { seed }]),
  ['english', { seed: 4, locale: 'en' }],
  ...[6, 7, 8].map((seed): [string, Partial<RefuctorOptions>] => [
    `contractor, seed ${seed}`,
    { level: 'contractor', seed },
  ]),
  ['contractor, english', { level: 'contractor', seed: 9, locale: 'en' }],
  ...[10, 11].map((seed): [string, Partial<RefuctorOptions>] => [
    `legacy, seed ${seed}`,
    { level: 'legacy', seed },
  ]),
  ['summit, english', { level: 'summit', seed: 12, locale: 'en' }],
  ...CONTRACTOR.map((id): [string, Partial<RefuctorOptions>] => [id, { seed: 5, ...alone(id) }]),
  ...ABOVE_CONTRACTOR.map((id): [string, Partial<RefuctorOptions>] => [
    id,
    { seed: 5, ...alone(id, LEGACY.includes(id) ? 'legacy' : 'summit') },
  ]),
];

describe('the Python engine', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('runs the intern’s transforms in order and counts their changes', () => {
    const result = refuctorPython(SAMPLES.cart as string, {
      level: 'intern',
      seed: 1,
      locale: 'zh',
    });
    expect(result.ok && result.runs.map((run) => run.id)).toEqual(INTERN);
    expect(result.ok && result.runs.every((run) => run.changes > 0 && !run.dropped)).toBe(true);
    expect(result.ok && result.mode).toBe('module');
  });

  it('gives the same output for the same seed, and another for another', () => {
    const source = SAMPLES.cart as string;
    expect(mess(source, { seed: 9 })).toBe(mess(source, { seed: 9 }));
    expect(mess(source, { seed: 9 })).not.toBe(mess(source, { seed: 10 }));
  });

  it('refuses code it cannot read, and says where', () => {
    const result = refuctorPython('def f(:\n    pass\n', {
      level: 'intern',
      seed: 1,
      locale: 'zh',
    });
    expect(result).toMatchObject({ ok: false, error: { line: 1 } });
  });

  it('keeps what callers and Python itself see', () => {
    for (let seed = 1; seed <= 25; seed++) {
      const classes = mess(SAMPLES.classes as string, { seed });
      for (const kept of [
        'class Account:',
        '    rate = 0.05',
        '    def __init__(self, owner, balance=0):',
        '    def deposit(self, amount):',
        '    @property\n    def interest(self):',
        '.deposit(',
      ]) {
        expect(classes, `seed ${seed}`).toContain(kept);
      }
      const keywords = mess(SAMPLES.keywords as string, { seed });
      expect(keywords, `seed ${seed}`).toContain('(width, height, *, scale=1):');
      // A made-up name may be in Chinese characters, which Python allows and \w does not match.
      expect(keywords, `seed ${seed}`).toMatch(/\(height=[\p{L}\p{N}_]+, width=2, scale=3\)/u);
      expect(keywords, `seed ${seed}`).toMatch(/, \/, upper=False\):/);
    }
  });

  it('copies a parameter callers may name into a local, and renames the others outright', () => {
    const source = lines(
      'def f(a, /, b, *rest, c, **options):',
      '    """Doc."""',
      '    return a, b, rest, c, options',
    );
    let copies = 0;
    for (let seed = 1; seed <= 10; seed++) {
      const output = mess(source, { ...alone('rename-meaningless'), seed });
      const [signature, doc, ...body] = output.split('\n');
      expect(signature).toMatch(/^def f\(\w+, \/, b, \*\w+, c, \*\*\w+\):$/);
      expect(doc).toBe('    """Doc."""');
      const returned = body.findIndex((line) => line.startsWith('    return '));
      for (const parameter of ['b', 'c']) {
        const copy = body.findIndex((line) => line.endsWith(` = ${parameter}`));
        // Either the body still uses the parameter, or a copy made first thing stands in for it.
        const used = copy === -1 ? parameter : (body[copy]?.trim().split(' = ')[0] as string);
        expect(body[returned]).toMatch(new RegExp(`[ (]${used},`));
        if (copy === -1) continue;
        expect(copy).toBeLessThan(returned);
        copies++;
      }
    }
    expect(copies).toBeGreaterThan(10);
  });

  it.skipIf(!python)('lets go of what a copied parameter held where the body drops it', () => {
    const program = lines(
      'class Resource:',
      '    def __del__(self):',
      '        print("released")',
      '',
      '',
      'def use(res):',
      '    print("using", type(res).__name__)',
      '    res = None',
      '    print("after drop")',
      '',
      '',
      'def close(res, /, log):',
      '    del log',
      '    print("closing", res)',
      '',
      '',
      'use(Resource())',
      'close(1, Resource())',
    );
    const outputs = Array.from({ length: 6 }, (_, i) =>
      mess(program, { ...alone('rename-meaningless'), seed: i + 1 }),
    );
    expect(outputs.filter((output) => /^ {4}\w+ = res; del res$/m.test(output))).not.toEqual([]);
    expect(outputs.filter((output) => /^ {4}\w+ = log; del log$/m.test(output))).not.toEqual([]);
    const [expected, ...printed] = printedBy([program, ...outputs]);
    expect(expected).toBe('using Resource\nreleased\nafter drop\nreleased\nclosing 1\n');
    for (const output of printed) expect(output).toBe(expected);
  });

  it('keeps a renamed module function reachable under its first name', () => {
    const source = lines('def is_open(door):', '    return door', 'print(is_open(1))');
    const output = mess(source, alone('rename-lying'));
    expect(output).toBe(
      lines(
        'def _is_closed(door):',
        '    return door',
        '# 兼容旧调用，勿删',
        'is_open = _is_closed',
        'print(_is_closed(1))',
      ),
    );
    // A later rename moves the alias along instead of adding another.
    const twice = mess(source, {
      ...alone('rename-lying'),
      skip: ['rename-meaningless', 'comments'],
    });
    expect(twice.match(/is_open = /g)).toHaveLength(1);
  });

  it('makes names from what a renamed function was called before its underscore', () => {
    const source = lines(
      'def total(prices):',
      '    n = 0',
      '    for price in prices:',
      '        n += price',
      '    return n',
      '',
      'def report(prices):',
      '    return total(prices) + total(prices[1:])',
      '',
      'print(report([1, 2, 3]))',
    );
    for (const seed of [1, 2, 3, 4, 5, 6]) {
      const output = mess(source, { level: 'summit', seed });
      // Layers, copies and old copies of `_x` are `_real_x`, `_x_v2` and `x_old`, never `real__x`.
      expect(output, `seed ${seed}`).not.toMatch(/[^\W_]__[^\W_]/u);
    }
  });

  it('leaves the names of a file it cannot follow, but still comments it', () => {
    const source = lines('def f(price):', '    total = price', '    return eval("total")');
    const result = refuctorPython(source, { level: 'intern', seed: 1, locale: 'en' });
    expect(result.ok && result.runs.map((run) => run.changes > 0)).toEqual([
      false,
      false,
      false,
      true,
    ]);
    expect(result.ok && result.code).toContain('    total = price\n');
  });

  it('puts the banner below a shebang and an encoding declaration', () => {
    const output = mess(SAMPLES.cart as string, alone('comments'));
    expect(output.split('\n').slice(0, 3)).toEqual([
      '#!/usr/bin/env python3',
      '# -*- coding: utf-8 -*-',
      `# ${'='.repeat(36)}`,
    ]);
  });

  it('gives a function without a docstring one about some other job, where nothing reads it', () => {
    const source = lines(
      'import json',
      'def pack(data):',
      '    return json.dumps(data)',
      'def unpack(text):',
      '    """Reads it back."""',
      '    return json.loads(text)',
    );
    const lies = [...ZH.comments.misleading, ...PY_POOLS.zh.misleading].map((l) => `${l}。`);
    let added = 0;
    for (let seed = 1; seed <= 20; seed++) {
      const output = mess(source, { ...alone('comments'), seed });
      const doc = /def pack\(data\):\n {4}"""(.*)"""\n/.exec(output)?.[1];
      // The docstring unpack has stays the only one it has.
      expect(output.match(/"""/g)).toHaveLength(doc === undefined ? 2 : 4);
      if (doc === undefined) continue;
      expect(lies).toContain(doc);
      added++;
    }
    expect(added).toBeGreaterThan(2);
  });

  it('adds no docstring where code could read one', () => {
    const body = lines(
      'def pack(data):',
      '    return data',
      'def unpack(text):',
      '    return text',
    );
    for (const head of [
      'print(pack.__doc__)',
      'import unittest',
      'import click',
      'from . import x',
    ]) {
      for (let seed = 1; seed <= 10; seed++) {
        expect(mess(`${head}\n${body}`, { ...alone('comments'), seed }), head).not.toContain('"""');
      }
    }
  });

  it('comments Python in lines of its own as well as the shared ones', () => {
    const outputs = Array.from({ length: 30 }, (_, i) =>
      mess(SAMPLES.cart as string, { ...alone('comments'), seed: i + 1, locale: 'en' }),
    ).join('\n');
    const python = [...PY_POOLS.en.misleading, ...PY_POOLS.en.asides];
    expect(python.some((line) => outputs.includes(`# ${line}`))).toBe(true);
    expect(EN.comments.misleading.some((line) => outputs.includes(`# ${line}`))).toBe(true);
  });

  it('drops a transform that throws or breaks the code, and runs the rest', () => {
    vi.spyOn(renameLying, 'run').mockImplementation(() => {
      throw new Error('a bug');
    });
    const threw = refuctorPython(SAMPLES.cart as string, {
      level: 'intern',
      seed: 1,
      locale: 'zh',
    });
    expect(threw.ok && threw.runs[0]).toEqual({ id: 'rename-lying', changes: 0, dropped: true });
    expect(threw.ok && threw.runs.slice(1).every((run) => run.changes > 0)).toBe(true);

    vi.spyOn(renameLying, 'run').mockImplementation((ctx) => {
      ctx.edits.insert(0, 'def (');
      return 1;
    });
    const broke = refuctorPython(SAMPLES.cart as string, {
      level: 'intern',
      seed: 1,
      locale: 'zh',
    });
    expect(broke.ok && broke.runs[0]).toEqual({ id: 'rename-lying', changes: 0, dropped: true });
    expect(broke.ok && broke.code).not.toContain('def (');
  });

  it('writes the mess the same way in every version', () => {
    expect(mess(SAMPLES.cart as string)).toMatchSnapshot();
    expect(mess(SAMPLES.cart as string, { locale: 'en' })).toMatchSnapshot();
  });
});

describe.skipIf(!python)('Python messes', () => {
  const host = localPython(python as string);
  afterAll(() => host.close());

  it('compile, and read every name the original read, whatever the seed', () => {
    const seeds = Array.from({ length: 20 }, (_, i): [string, Partial<RefuctorOptions>] => [
      `seed ${100 + i}`,
      { seed: 100 + i },
    ]);
    const outputs = Object.entries(SAMPLES).flatMap(([name, source]) =>
      [...VARIANTS, ...seeds].map(([variant, options]) => ({
        label: `${name}, ${variant}`,
        source,
        code: mess(source, options),
        dead: copies(options),
      })),
    );
    compileWithPython(outputs.map((o) => o.code)).forEach((verdict, i) => {
      expect(verdict, outputs[i]?.label).toBeUndefined();
    });
    for (const { label, source, code, dead } of outputs) {
      expectSameNames(source, code, label, dead);
    }
  });

  it('behave like the original under the verification plan', async () => {
    for (const [name, source] of Object.entries(SAMPLES)) {
      const survey = surveyPython(source);
      if (!survey.ok) throw new Error(`${name}: ${survey.reason}`);
      const plan = planFor(survey);
      const original = await host.run(source, plan);
      if (!original.ok) throw new Error(`${name}: the original never loaded`);
      expect(original.trace.calls.length, name).toBeGreaterThan(10);
      for (const [variant, options] of VARIANTS) {
        const changed = await host.run(mess(source, options), plan);
        expect(compareRuns(original, changed, 10_000), `${name}, ${variant}`).toBeUndefined();
      }
    }
  }, 180_000);
});
