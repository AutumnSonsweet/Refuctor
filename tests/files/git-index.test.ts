import { describe, expect, it } from 'vitest';
import { trackedBy } from '../../src/files/git-index.ts';
import { repo } from '../helpers/repo.ts';

const FILES = {
  'a.js': '1',
  'src/b.js': '2',
  'src/deep/one-with-a-longer-name.js': '3',
  'src/deep/two.js': '4',
  'untracked.js': '5',
};
const TRACKED = ['a.js', 'src/b.js', 'src/deep/one-with-a-longer-name.js', 'src/deep/two.js'];

function tracked(index: Uint8Array): (path: string) => boolean {
  const isTracked = trackedBy(index);
  if (!isTracked) throw new Error('the index did not read');
  return isTracked;
}

function expectTracked(index: Uint8Array, paths: readonly string[]): void {
  const isTracked = tracked(index);
  expect(Object.keys(FILES).filter(isTracked)).toEqual(paths);
}

describe('trackedBy', () => {
  it('reads the files of a version 2 index', () => {
    const { index } = repo(FILES, [['add', ...TRACKED]]);
    expect(new DataView(index.buffer).getUint32(4)).toBe(2);
    expectTracked(index, TRACKED);
    expect(tracked(index)('src')).toBe(false);
  });

  it('reads a version 3 index, whose entries can carry two more bytes of flags', () => {
    const { index } = repo(FILES, [
      ['add', 'src/b.js', 'src/deep/two.js'],
      ['add', '-N', 'a.js'],
    ]);
    expect(new DataView(index.buffer).getUint32(4)).toBe(3);
    expectTracked(index, ['a.js', 'src/b.js', 'src/deep/two.js']);
  });

  it('reads a version 4 index, whose paths share their start with the one before', () => {
    const { index } = repo(FILES, [
      ['add', ...TRACKED],
      ['update-index', '--index-version', '4'],
    ]);
    expect(new DataView(index.buffer).getUint32(4)).toBe(4);
    expectTracked(index, TRACKED);
  });

  it('reads a version 4 path that drops more than 127 bytes of the one before', () => {
    // Entries are sorted by path, so src/y.js follows the long one and drops all but "src/".
    const long = `src/${'x'.repeat(150)}/a.js`;
    const { index } = repo({ ...FILES, [long]: '6', 'src/y.js': '7' }, [
      ['add', 'src/b.js', long, 'src/y.js'],
      ['update-index', '--index-version', '4'],
    ]);
    const isTracked = tracked(index);
    expect([long, 'src/b.js', 'src/y.js', 'a.js'].map(isTracked)).toEqual([
      true,
      true,
      true,
      false,
    ]);
  });

  it('counts everything in a submodule as tracked', () => {
    const blob = '0123456789abcdef0123456789abcdef01234567';
    const { index } = repo(FILES, [
      ['add', 'a.js'],
      ['update-index', '--add', '--cacheinfo', `160000,${blob},vendor/lib`],
    ]);
    const isTracked = tracked(index);
    expect(isTracked('vendor/lib/index.js')).toBe(true);
    expect(isTracked('vendor/library.js')).toBe(false);
    expect(isTracked('a.js')).toBe(true);
  });

  it('reads nothing from a split index, whose entries are in another file', () => {
    const { index } = repo(FILES, [
      ['add', ...TRACKED],
      ['update-index', '--split-index'],
    ]);
    expect(trackedBy(index)).toBeUndefined();
  });

  it('reads nothing from what is not a whole index', () => {
    const { index } = repo(FILES, [['add', ...TRACKED]]);
    expect(trackedBy(new Uint8Array(0))).toBeUndefined();
    expect(trackedBy(new TextEncoder().encode('not an index at all'))).toBeUndefined();
    expect(trackedBy(index.subarray(0, 40))).toBeUndefined();
    expect(trackedBy(index.subarray(0, index.length - 1))).toBeUndefined();
  });
});
