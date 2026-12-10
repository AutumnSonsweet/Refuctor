import { zipSync } from 'fflate';
import { describe, expect, it } from 'vitest';
import { PAGE_LIMITS } from '../../src/files/project.ts';
import { unzip, zip } from '../../src/files/zip.ts';
import { repo } from '../helpers/repo.ts';

const LIMITS = { ...PAGE_LIMITS, files: 100, bytes: 1024 * 1024 };
const text = (s: string) => new TextEncoder().encode(s);
const read = (bytes: Uint8Array) => new TextDecoder().decode(bytes);

function opened(bytes: Uint8Array) {
  const out = unzip(bytes, LIMITS);
  if (!out.ok) throw new Error(out.problem);
  return {
    folder: out.folder,
    files: Object.fromEntries(out.entries.map((e) => [e.path, read(e.bytes)])),
  };
}

/** Where the central directory entry of the named file starts. */
function centralAt(bytes: Uint8Array, name: string): number {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  for (let at = 0; at + 46 <= bytes.length; at++) {
    const length = view.getUint16(at + 28, true);
    if (
      view.getUint32(at, true) === 0x02014b50 &&
      read(bytes.subarray(at + 46, at + 46 + length)) === name
    )
      return at;
  }
  throw new Error(`no ${name} in the zip`);
}

/** Where a byte string first comes in the zip, from a place on. */
function find(bytes: Uint8Array, what: Uint8Array, from: number): number {
  for (let i = from; i + what.length <= bytes.length; i++)
    if (what.every((b, j) => bytes[i + j] === b)) return i;
  throw new Error('not in the zip');
}

/** Replaces every copy of one byte string in the zip with another of the same length. */
function patch(bytes: Uint8Array, from: Uint8Array, to: Uint8Array): Uint8Array {
  const out = bytes.slice();
  for (let i = 0; i + from.length <= out.length; i++)
    if (from.every((b, j) => out[i + j] === b)) out.set(to, i);
  return out;
}

describe('zip', () => {
  it('reads back what it writes, in one top folder it takes off again', () => {
    const bytes = zip('shop-refuctored', [
      { path: 'src/index.js', bytes: text('export {};\n') },
      { path: '说明.md', bytes: text('# 购物车\n') },
      // Flagged as UTF-8, and also valid GBK if it were read as Latin-1 bytes.
      { path: 'résumé.md', bytes: text('cv') },
    ]);
    expect(opened(bytes)).toEqual({
      folder: 'shop-refuctored',
      files: { 'src/index.js': 'export {};\n', '说明.md': '# 购物车\n', 'résumé.md': 'cv' },
    });
  });

  it('keeps the paths as they are when the files are not all in one folder', () => {
    const bytes = zipSync({ 'a.js': text('a'), 'lib/b.js': text('b') });
    expect(opened(bytes)).toEqual({ folder: undefined, files: { 'a.js': 'a', 'lib/b.js': 'b' } });
  });

  it('leaves out folders, node_modules, .git, system files and names that leave the zip', () => {
    const bytes = zipSync({
      'p/src/': new Uint8Array(),
      'p/src/a.js': text('a'),
      'p/node_modules/x/index.js': text('x'),
      'p/.git/HEAD': text('ref'),
      '__MACOSX/p/._a.js': text('fork'),
      'p/src/._a.js': text('fork'),
      'p/.DS_Store': text('ds'),
      'p/../../evil.js': text('evil'),
    });
    expect(opened(bytes)).toEqual({ folder: 'p', files: { 'src/a.js': 'a' } });
  });

  it('reads names without the UTF-8 flag as GBK when they are not UTF-8', () => {
    // GBK for 中文, the same length as the ASCII placeholder, which zips without the flag.
    const gbk = Uint8Array.of(0xd6, 0xd0, 0xce, 0xc4);
    const bytes = patch(zipSync({ 'p/abcd.js': text('x') }), text('abcd'), gbk);
    expect(opened(bytes).files).toEqual({ '中文.js': 'x' });
  });

  it('reads names without the flag as UTF-8 when they are', () => {
    const name = text('é.js');
    const placeholder = text('ab.js'.padEnd(name.length, 'x'));
    const bytes = patch(zipSync({ [read(placeholder)]: text('x') }), placeholder, name);
    expect(Object.keys(opened(bytes).files)).toEqual(['é.js']);
  });

  it('says what is wrong with a zip it cannot read', () => {
    expect(unzip(text('not a zip at all, just text'), LIMITS)).toEqual({
      ok: false,
      problem: 'bad',
    });
    const many = zipSync(
      Object.fromEntries(Array.from({ length: 5 }, (_, i) => [`${i}.js`, text('x')])),
    );
    const small = { ...LIMITS, files: 4, bytes: 1024 };
    expect(unzip(many, small)).toEqual({ ok: false, problem: 'too-many' });
    const big = zipSync({ 'a.css': new Uint8Array(2048) });
    expect(unzip(big, small)).toEqual({ ok: false, problem: 'too-large' });
    const code = zipSync({ 'a.js': new Uint8Array(2048) });
    expect(unzip(code, { ...LIMITS, codeBytes: 1024 })).toEqual({
      ok: false,
      problem: 'too-much-code',
    });
  });

  it('counts what comes out of a file, not the size the zip states', () => {
    const bytes = zipSync({ 'a.css': new Uint8Array(2048) }, { level: 0 });
    const understated = bytes.slice();
    new DataView(understated.buffer).setUint32(centralAt(bytes, 'a.css') + 24, 10, true);
    expect(unzip(understated, { ...LIMITS, bytes: 1024 })).toEqual({
      ok: false,
      problem: 'too-large',
    });
  });

  it('refuses a file that comes out other than it went in', () => {
    const bytes = zipSync(
      { 'p/a.js': text('export const a = 1;\n'), 'p/b.js': text('b') },
      { level: 0 },
    );
    // A byte of a.js changed: stored, so its text sits in the zip as it is.
    const changed = patch(bytes, text('= 1;'), text('= 2;'));
    expect(unzip(changed, LIMITS)).toEqual({ ok: false, problem: 'bad' });
  });

  it('refuses a deflated file cut short by a size the zip understates', () => {
    const code = 'export const total = (a, b) => a + b;\n'.repeat(200);
    const bytes = zipSync({ 'p/a.js': text(code) }, { level: 6 });
    const cut = bytes.slice();
    const view = new DataView(cut.buffer);
    const central = centralAt(bytes, 'p/a.js');
    // The original size, in the central directory and in the local header.
    view.setUint32(central + 24, 100, true);
    view.setUint32(view.getUint32(central + 42, true) + 22, 100, true);
    expect(unzip(cut, LIMITS)).toEqual({ ok: false, problem: 'bad' });
  });

  it('refuses a damaged .gitignore, which would say what to leave out', () => {
    const bytes = zipSync({ 'p/.gitignore': text('dist/\n'), 'p/a.js': text('a') }, { level: 0 });
    const changed = patch(bytes, text('dist/'), text('dust/'));
    expect(unzip(changed, LIMITS)).toEqual({ ok: false, problem: 'bad' });
  });

  it('refuses a zip with a password', () => {
    const bytes = zipSync({ 'a.js': text('a') });
    // The general purpose flags of the one central directory entry, 8 bytes into it.
    const central = centralAt(bytes, 'a.js');
    const locked = bytes.slice();
    locked[central + 8] = (locked[central + 8] ?? 0) | 1;
    expect(unzip(locked, LIMITS)).toEqual({ ok: false, problem: 'encrypted' });
  });

  it('refuses a file packed in a way it cannot unpack, a .gitignore too', () => {
    for (const name of ['p/a.js', 'p/.gitignore']) {
      const bytes = zipSync({ 'p/a.js': text('a'), 'p/.gitignore': text('x') });
      const lzma = bytes.slice();
      new DataView(lzma.buffer).setUint16(centralAt(bytes, name) + 10, 14, true);
      expect(unzip(lzma, LIMITS), name).toEqual({ ok: false, problem: 'unsupported' });
    }
  });

  it('takes the first of two names that come to one path', () => {
    const bytes = zipSync({ 'p/a/./b.js': text('first'), 'p/a/b.js': text('second') });
    expect(opened(bytes).files).toEqual({ 'a/b.js': 'first' });
  });

  it('takes the first of two entries of one name, as a zip added to has them', () => {
    const twice = (name: string, other: string) =>
      patch(zipSync({ [name]: text('first'), [other]: text('second') }), text(other), text(name));
    expect(opened(twice('p/a.js', 'p/b.js')).files).toEqual({ 'a.js': 'first' });
    // .gitignore, read before the rest to say what to leave out, too.
    const rules = patch(
      zipSync({
        'p/.gitignore': text('x.js\n'),
        'p/.gitignorf': text('y.js\n'),
        'p/x.js': text('x'),
      }),
      text('p/.gitignorf'),
      text('p/.gitignore'),
    );
    expect(opened(rules).files).toEqual({ '.gitignore': 'x.js\n', 'x.js': 'x' });
  });

  it('says which files it left out because their names lead out of the zip', () => {
    const out = unzip(zipSync({ 'p/a.js': text('a'), 'p/../../evil.js': text('evil') }), LIMITS);
    expect(out.ok && out.outside).toEqual(['p/../../evil.js']);
    expect(out.ok && out.entries.map((e) => e.path)).toEqual(['a.js']);
  });

  it('keeps the Unix modes of files and links, and writes them back', () => {
    const entries = [
      { path: 'a.js', bytes: text('a') },
      { path: 'latest', bytes: text('run.sh'), mode: 0o120777 },
      { path: 'run.sh', bytes: text('echo'), mode: 0o100755 },
    ];
    const out = unzip(zip('p', entries), LIMITS);
    expect(out.ok && out.entries).toEqual(entries);
  });

  it('leaves out what git ignores and does not track, when the zip has the index', () => {
    const files = {
      '.gitignore': '*.log\nbuild/\n',
      'build/keep.js': '1',
      'build/out.js': '2',
      'x.log': '3',
      'a.js': '4',
    };
    const { entries, index } = repo(files, [
      ['add', '.gitignore', 'a.js'],
      ['add', '-f', 'build/keep.js'],
    ]);
    const zipped = Object.fromEntries(entries.map((e) => [`p/${e.path}`, e.bytes]));
    const withIndex = unzip(zipSync({ ...zipped, 'p/.git/index': index }), LIMITS);
    expect(withIndex.ok && withIndex.entries.map((e) => e.path).sort()).toEqual([
      '.gitignore',
      'a.js',
      'build/keep.js',
    ]);
    expect(withIndex.ok && [...withIndex.ignored].sort()).toEqual(['build/out.js', 'x.log']);
    const without = unzip(zipSync(zipped), LIMITS);
    expect(without.ok && [without.entries.length, without.ignored]).toEqual([5, []]);
  });

  it('refuses a damaged index, which would say what git tracks', () => {
    const { entries, index } = repo({ '.gitignore': 'build/\n', 'build/keep.js': '1' }, [
      ['add', '-f', '.gitignore', 'build/keep.js'],
    ]);
    const zipped = Object.fromEntries(entries.map((e) => [`p/${e.path}`, e.bytes]));
    const bytes = zipSync({ ...zipped, 'p/.git/index': index }, { level: 0 });
    // The tracked name, in the index only: read as it is, the file would be left out.
    const at = find(bytes, text('build/keep.js'), find(bytes, text('DIRC'), 0));
    const changed = bytes.slice();
    changed[at + 'build/keep.'.length] = 'k'.charCodeAt(0);
    expect(unzip(changed, LIMITS)).toEqual({ ok: false, problem: 'bad' });
  });
});
