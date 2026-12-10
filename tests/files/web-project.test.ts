import { beforeAll, describe, expect, it } from 'vitest';
import { refuctorGoProject } from '../../src/engine/go/project.ts';
import { refuctorPythonProject } from '../../src/engine/python/project.ts';
import { gitignored } from '../../src/files/gitignore.ts';
import { type Entry, sourceOf } from '../../src/files/project.ts';
import { filesToZip, refuctorEntries } from '../../src/files/web-project.ts';
import { loadGoGrammar } from '../helpers/go.ts';
import { GOSHOP } from '../helpers/goshop.ts';
import { loadGrammar } from '../helpers/python.ts';
import { SHOP } from '../helpers/shop.ts';

const encoder = new TextEncoder();
const entriesOf = (files: Record<string, string | Uint8Array>): Entry[] =>
  Object.entries(files).map(([path, data]) => ({
    path,
    bytes: typeof data === 'string' ? encoder.encode(data) : data,
  }));
const SHOP_FILES = Object.fromEntries(SHOP.map((f) => [f.path, f.code]));
const BOM = String.fromCharCode(0xfeff);
const EXECUTABLE = 0o100755;
const LINK = 0o120777;
const PNG = Uint8Array.of(0x89, 0x50, 0x4e, 0x47, 0, 0, 0, 0);
const fresh = (files: readonly { status: string; path: string }[]) =>
  files.filter((f) => f.status === 'moved' || f.status === 'added').map((f) => f.path);

describe('the page project mode', () => {
  it('copies what is not text, and links, as they are, and keeps the modes of files', () => {
    const entries: Entry[] = [
      ...entriesOf({ ...SHOP_FILES, 'logo.png': PNG }).map((entry) =>
        entry.path === 'src/math.js' ? { ...entry, mode: EXECUTABLE } : entry,
      ),
      { path: 'latest', bytes: encoder.encode('README.md'), mode: LINK },
    ];
    // At this seed src/math.js moves, and a copy of it is added.
    const run = refuctorEntries(entries, { level: 'summit', locale: 'en', seed: 8 });
    expect(run.others.sort()).toEqual(['latest', 'logo.png']);
    const zipped = new Map(filesToZip(entries, run.result.files).map((e) => [e.path, e]));
    expect(zipped.get('logo.png')?.bytes).toEqual(PNG);
    expect(zipped.get('latest')).toEqual(entries.at(-1));
    expect(new TextDecoder().decode(zipped.get('README.md')?.bytes)).toBe(SHOP_FILES['README.md']);
    const fromMath = run.result.files.filter((f) => sourceOf(f) === 'src/math.js');
    expect(fromMath.map((f) => [f.status, zipped.get(f.path)?.mode])).toEqual([
      ['added', undefined],
      ['moved', EXECUTABLE],
    ]);
  });

  it('writes a changed file back with the line endings and byte order mark it had', () => {
    const math = `${BOM}${(SHOP_FILES['src/math.js'] ?? '').replace(/\n/g, '\r\n')}`;
    const entries = entriesOf({ ...SHOP_FILES, 'src/math.js': math });
    const run = refuctorEntries(entries, { level: 'contractor', locale: 'en', seed: 1 });
    const changed = run.result.files.find(
      (f) => f.status === 'modified' && f.path === 'src/math.js',
    );
    expect(changed).toBeDefined();
    const bytes = filesToZip(entries, run.result.files).find(
      (e) => e.path === 'src/math.js',
    )?.bytes;
    const written = new TextDecoder('utf-8', { ignoreBOM: true }).decode(bytes);
    expect(written.startsWith(BOM)).toBe(true);
    expect(
      written
        .split('\n')
        .slice(0, -1)
        .every((line) => line.endsWith('\r')),
    ).toBe(true);
  });

  it('keeps moved and added files off the paths git ignores', () => {
    // Folder and name patterns, so the .gitignore names no file the engine might make.
    const rules = 'New folder/\nbackup/\n*_bak*\n*.old.js\n* copy*\n* - Copy*\nutils/\nhelpers/\n';
    const entries = entriesOf({ ...SHOP_FILES, '.gitignore': rules });
    const isIgnored = gitignored(entriesOf({ '.gitignore': rules }));
    let made = 0;
    for (let seed = 1; seed <= 12; seed++) {
      const run = refuctorEntries(entries, { level: 'summit', locale: 'en', seed });
      const paths = fresh(run.result.files);
      made += paths.length;
      expect(paths.filter(isIgnored), `seed ${seed}`).toEqual([]);
    }
    expect(made).toBeGreaterThan(0);
  });
});

describe('the page project mode with Python', () => {
  beforeAll(loadGrammar);
  const gbk = (head: string) =>
    Uint8Array.from([
      ...encoder.encode(`# -*- coding: gbk -*-\n${head}def greet(name):\n    return "`),
      0xc4,
      0xe3,
      0xba,
      0xc3,
      ...encoder.encode('" + name\n'),
    ]);

  it('reads Python in the encoding it declares, and writes what it changed in UTF-8', () => {
    const entries = entriesOf({ 'greet.py': gbk(''), 'setup.py': gbk('') });
    const options = { level: 'contractor', locale: 'zh', seed: 1 } as const;
    const run = refuctorEntries(entries, options, { python: refuctorPythonProject });
    const out = new Map(filesToZip(entries, run.result.files).map((e) => [e.path, e.bytes]));
    const written = new TextDecoder().decode(out.get('greet.py'));
    expect(written).toContain('# -*- coding: utf-8 -*-');
    expect(written).toContain('"你好"');
    // setup.py is left as it is, so its bytes are the same.
    expect(out.get('setup.py')).toEqual(gbk(''));
  });

  it('copies Python it cannot read as it is, and keeps every name it may reach', () => {
    const tools =
      'def helper(x):\n    return x + 1\n\ndef run(xs):\n    return [helper(x) for x in xs]\n';
    const odd = Uint8Array.from([
      ...encoder.encode('# coding: klingon\nfrom app import tools\ntools.helper = abs\nx = "'),
      0xff,
      0xfe,
      ...encoder.encode('"\n'),
    ]);
    const helperOf = (entries: Entry[], seed: number) => {
      const options = { level: 'contractor', locale: 'zh', seed } as const;
      const run = refuctorEntries(entries, options, { python: refuctorPythonProject });
      return run.result.files.find((f) => f.path === 'app/tools.py') as { code: string };
    };
    // Alone, the module's helper gets another name at some seed.
    const seeds = [1, 2, 3, 4, 5, 6];
    const alone = entriesOf({ 'app/tools.py': tools });
    expect(seeds.some((seed) => !/^def helper\(/m.test(helperOf(alone, seed).code))).toBe(true);
    const entries = entriesOf({ 'app/tools.py': tools, 'app/odd.py': odd });
    for (const seed of seeds) {
      const options = { level: 'contractor', locale: 'zh', seed } as const;
      const run = refuctorEntries(entries, options, { python: refuctorPythonProject });
      const out = new Map(filesToZip(entries, run.result.files).map((e) => [e.path, e.bytes]));
      expect(out.get('app/odd.py')).toEqual(odd);
      expect(new TextDecoder().decode(out.get('app/tools.py'))).toMatch(/^def helper\(/m);
    }
  });
});

describe('the page project mode with Go', () => {
  beforeAll(loadGoGrammar);
  const GO_FILES = Object.fromEntries(GOSHOP.map((f) => [f.path, f.code]));

  it('messes up the Go, with CR LF kept, and says the command line can run its tests', () => {
    const main = (GO_FILES['main.go'] ?? '').replace(/\n/g, '\r\n');
    const entries = entriesOf({ ...GO_FILES, 'main.go': main });
    const options = { level: 'legacy', locale: 'zh', seed: 1 } as const;
    const run = refuctorEntries(entries, options, { go: refuctorGoProject });
    expect(run.tests).toBe('go');
    expect(run.result.files.find((f) => f.path === 'main.go')?.status).toBe('modified');
    const bytes = filesToZip(entries, run.result.files).find((e) => e.path === 'main.go')?.bytes;
    const lines = new TextDecoder().decode(bytes).split('\n').slice(0, -1);
    expect(lines.every((line) => line.endsWith('\r'))).toBe(true);
    // Without the Go engine, Go stays as it is.
    const plain = refuctorEntries(entries, options).result.files;
    expect(plain.filter((f) => f.path.endsWith('.go') && f.status !== 'unchanged')).toEqual([]);
    const untested = GOSHOP.filter((f) => !f.path.endsWith('_test.go')).concat({
      path: 'testdata/a_test.go',
      code: 'package a\n',
    });
    const without = entriesOf(Object.fromEntries(untested.map((f) => [f.path, f.code])));
    expect(refuctorEntries(without, options, { go: refuctorGoProject }).tests).toBeUndefined();
  });
});
