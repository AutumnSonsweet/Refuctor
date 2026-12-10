import { describe, expect, it } from 'vitest';
import { parseOptions } from '../../src/cli/args.ts';

describe('parseOptions', () => {
  it('fills in the defaults', () => {
    const parsed = parseOptions(['shop', '--locale', 'en']);
    expect(parsed).toEqual({
      kind: 'run',
      options: {
        target: 'shop',
        out: undefined,
        language: undefined,
        level: 'intern',
        seed: 1,
        locale: 'en',
        test: undefined,
        timeoutMs: 600_000,
        entries: [],
        calls: true,
        folderOnly: [],
      },
    });
  });

  it('reads every option', () => {
    const parsed = parseOptions([
      'shop',
      '-o',
      'out',
      '-l',
      'summit',
      '-s',
      '42',
      '--locale',
      'zh',
      '-t',
      'npm test',
      '--timeout',
      '30',
      '--entry',
      'a.js',
      '--entry',
      'b.js',
      '--no-calls',
      '--language',
      'typescript',
    ]);
    expect(parsed).toMatchObject({
      kind: 'run',
      options: {
        out: 'out',
        level: 'summit',
        seed: 42,
        locale: 'zh',
        test: 'npm test',
        timeoutMs: 30_000,
        entries: ['a.js', 'b.js'],
        calls: false,
        language: 'typescript',
        folderOnly: ['--test', '--timeout', '--entry'],
      },
    });
  });

  it.each([
    [[], 'target'],
    [['a', 'b'], 'extra'],
    [['a', '--level', 'boss'], 'level'],
    [['a', '--seed=-1'], 'seed'],
    [['a', '--seed', '1.5'], 'seed'],
    [['a', '-s', ''], 'seed'],
    [['a', '--seed', '1e3'], 'seed'],
    [['a', '--locale', 'fr'], 'locale'],
    [['a', '--timeout', '0'], 'timeout'],
    [['a', '--timeout', 'Infinity'], 'timeout'],
    [['a', '--timeout', '1e400'], 'timeout'],
    [['a', '--language', 'cobol'], 'language'],
    [['a', '--colour'], 'unknown'],
    [['a', '--no-out'], 'unknown'],
    [['a', '--out'], 'missing'],
    [['a', '--out', '--level', 'boss'], 'missing'],
    [['a', '--calls=yes'], 'unwanted'],
    [['a', '--no-calls=1'], 'unwanted'],
  ])('refuses %j', (args, code) => {
    const parsed = parseOptions(args);
    expect(parsed.kind === 'error' && parsed.problem.code).toBe(code);
  });

  it('names the option as it was given, in the locale asked for, whatever else is wrong', () => {
    for (const locale of ['zh', 'en'] as const) {
      expect(parseOptions(['a', '-x', '--locale', locale])).toEqual({
        kind: 'error',
        problem: { code: 'unknown', option: '-x' },
        locale,
      });
      expect(parseOptions(['--locale', locale, 'a', '-o'])).toEqual({
        kind: 'error',
        problem: { code: 'missing', option: '-o' },
        locale,
      });
    }
  });

  it('keeps a long timeout within what a timer can wait', () => {
    const parsed = parseOptions(['a', '--timeout', '1e9']);
    expect(parsed.kind === 'run' && parsed.options.timeoutMs).toBe(2 ** 31 - 1);
  });

  it('answers help and version before anything else', () => {
    expect(parseOptions(['--help', '--level', 'boss']).kind).toBe('help');
    expect(parseOptions(['-v']).kind).toBe('version');
  });
});
