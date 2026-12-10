import { runInNewContext } from 'node:vm';
import { afterEach, describe, expect, it } from 'vitest';
import { canonical, errorName } from '../../src/verify/canonical.ts';
import { compareRuns, compareTraces } from '../../src/verify/compare.ts';
import type { CallTrace, Trace } from '../../src/verify/types.ts';

const same = (a: unknown, b: unknown) => expect(canonical(a)).toBe(canonical(b));
const differ = (a: unknown, b: unknown) => expect(canonical(a)).not.toBe(canonical(b));

describe('canonical', () => {
  it('tells apart the values JSON confuses', () => {
    const values = [undefined, null, Number.NaN, 0, -0, Infinity, -Infinity, 1n, '1', 1, true];
    expect(new Set(values.map(canonical)).size).toBe(values.length);
    differ([undefined], [null]);
    differ({ a: undefined }, {});
    differ(new Map([[1, 2]]), new Set([1, 2]));
    differ(new Date(0), new Date(1));
    differ(/a/g, /a/i);
    differ(new Uint8Array([1, 2]), new Int8Array([1, 2]));
    differ(new Uint8Array([1, 2]), new Uint8Array([1, 3]));
    differ(
      new DataView(new Uint8Array([1, 2]).buffer),
      new DataView(new Uint8Array([1, 3]).buffer),
    );
    differ(
      new DataView(new Uint8Array([1, 2]).buffer, 1),
      new DataView(new Uint8Array([1, 2]).buffer),
    );
    differ(Symbol('a'), Symbol('b'));
  });

  it('ignores what a rename may change and keeps what code can see', () => {
    same(
      function total() {},
      () => 0,
    );
    same(new TypeError('x is not a function'), new TypeError('yy is not a function'));
    differ(new TypeError('x'), new RangeError('x'));
    differ({ a: 1, b: 2 }, { b: 2, a: 1 });
    same(Promise.resolve(1), Promise.resolve(2));
  });

  it('writes down shared and circular references by position', () => {
    const shared = { n: 1 };
    differ([shared, shared], [shared, { n: 1 }]);
    const loop: Record<string, unknown> = { n: 1 };
    loop.self = loop;
    const other: Record<string, unknown> = { n: 1 };
    other.self = { n: 1, self: other };
    differ(loop, other);
    expect(canonical(loop)).toBe(canonical(loop));
  });

  it('stops at a depth and a length that still tell results apart', () => {
    let deep: unknown = 'bottom';
    for (let i = 0; i < 100; i++) deep = [deep];
    expect(canonical(deep)).toContain('deep');
    const long = Array.from({ length: 5000 }, (_, i) => i);
    differ(long, [...long, 1]);
    expect(canonical(long).length).toBeLessThan(canonical(long.slice(0, 2000)).length + 50);
    // Past the items written down, a map, a set or an object is told apart by its size.
    const entries = long.map((i) => [`k${i}`, i] as const);
    differ(new Map(entries), new Map([...entries, ['more', 1]]));
    differ(new Set(long), new Set([...long, -1]));
    differ(Object.fromEntries(entries), Object.fromEntries([...entries, ['more', 1]]));
    same(new Map(entries.slice(0, 3)), new Map(entries.slice(0, 3)));
  });

  it('records a getter that throws instead of throwing', () => {
    const value = {
      get broken(): never {
        throw new SyntaxError('nope');
      },
    };
    expect(canonical(value)).toContain('SyntaxError');
  });

  it('writes values from another realm the same way', () => {
    const foreign = runInNewContext(
      '[new Date(5), new Map([[1, [2]]]), new Set(["a"]), /x/m, new RangeError("m"), new Uint8Array([3])]',
    );
    same(foreign, [
      new Date(5),
      new Map([[1, [2]]]),
      new Set(['a']),
      /x/m,
      new RangeError('m'),
      new Uint8Array([3]),
    ]);
  });

  describe('when code under test replaces built-ins', () => {
    const saved = { stringify: JSON.stringify, toString: Object.prototype.toString };
    afterEach(() => {
      JSON.stringify = saved.stringify;
      Object.prototype.toString = saved.toString;
    });

    it('still writes the same string', () => {
      const value = { when: new Date(3), list: [1, Number.NaN] };
      const before = canonical(value);
      JSON.stringify = () => 'replaced';
      Object.prototype.toString = () => '[object Date]';
      expect(canonical(value)).toBe(before);
    });
  });

  it('names thrown values by constructor, and non-errors by value', () => {
    expect(errorName(new TypeError('anything'))).toBe('TypeError');
    expect(errorName('boom')).toBe(`non-error:${canonical('boom')}`);
    expect(errorName({ code: 1 })).not.toBe(errorName({ code: 2 }));
  });
});

describe('compareTraces', () => {
  const call = (result: string, extra: Partial<CallTrace> = {}): CallTrace => ({
    entry: 'f',
    args: '[1]',
    result,
    logs: [],
    after: '[1]',
    ...extra,
  });
  const trace = (calls: CallTrace[], extra: Partial<Trace> = {}): Trace => ({
    loadLogs: [],
    calls,
    ...extra,
  });

  it('finds nothing in equal runs', () => {
    expect(compareTraces(trace([call('1'), call('2')]), trace([call('1'), call('2')]))).toBe(
      undefined,
    );
  });

  it('reports what differed while loading', () => {
    expect(compareTraces(trace([]), trace([], { loadError: 'TypeError' }))).toMatchObject({
      where: 'load-error',
      expected: 'ok',
      actual: 'TypeError',
    });
    expect(compareTraces(trace([], { loadLogs: ['a'] }), trace([]))).toMatchObject({
      where: 'load',
    });
    const original = { ok: true, trace: trace([]), ms: 5 } as const;
    expect(compareRuns(original, { ok: false, reason: 'stuck' }, 1000)).toMatchObject({
      where: 'load-time',
    });
  });

  it('counts a new version whose process died as different, however far both got', () => {
    const original = { ok: true, trace: trace([]), ms: 5 } as const;
    expect(compareRuns(original, { ok: false, reason: 'died' }, 1000)).toMatchObject({
      where: 'died',
    });
  });

  it('reports the first call that differs, and in what', () => {
    const a = trace([call('1'), call('2', { logs: ['x'] }), call('3')]);
    expect(
      compareTraces(a, trace([call('1'), call('2', { logs: ['y'] }), call('4')])),
    ).toMatchObject({ where: 'logs', entry: 'f', args: '[1]', expected: 'x', actual: 'y' });
    expect(compareTraces(trace([call('1')]), trace([call('1', { after: '[2]' })]))).toMatchObject({
      where: 'mutation',
    });
    expect(compareTraces(trace([call('1')]), trace([call('2')]))).toMatchObject({
      where: 'result',
      expected: '1',
      actual: '2',
    });
  });

  it('compares only the calls both finished when one was cut short', () => {
    const full = trace([call('1'), call('2'), call('3')]);
    expect(compareTraces(full, trace([call('1')], { cut: true }))).toBe(undefined);
    expect(compareTraces(trace([call('1')], { cut: true }), full)).toBe(undefined);
    expect(compareTraces(full, trace([call('9')], { cut: true }))).toMatchObject({
      where: 'result',
    });
  });

  it('counts a missing call as a difference when both finished', () => {
    expect(compareTraces(trace([call('1'), call('2')]), trace([call('1')]))).toMatchObject({
      where: 'result',
      expected: '2',
      actual: '1',
    });
  });
});
