import { describe, expect, it } from 'vitest';
import { refuctorPythonProject } from '../../src/engine/python/project.ts';
import { LEVELS } from '../../src/engine/types.ts';
import { EXAMPLE_PROJECT } from '../../src/examples/project.ts';
import { lineChanges } from '../../src/files/diff.ts';
import type { Entry } from '../../src/files/project.ts';
import { type ProjectRun, refuctorEntries } from '../../src/files/web-project.ts';
import { fileRows, isChanged, totalsOf } from '../../src/ui/file-list.ts';
import { ZH_STRINGS } from '../../src/ui/strings/zh.ts';
import { PYSHOP_APP } from '../helpers/pyshop.ts';
import { loadGrammar } from '../helpers/python.ts';

const encoder = new TextEncoder();
const entriesOf = (files: Readonly<Record<string, string | Uint8Array>>): Entry[] =>
  Object.entries(files).map(([path, data]) => ({
    path,
    bytes: typeof data === 'string' ? encoder.encode(data) : data,
  }));

describe('the rows of a project run', () => {
  it('show every file with its status, texts and lines, under a key that survives another run', () => {
    const entries = entriesOf(EXAMPLE_PROJECT);
    const seen = new Set<string>();
    for (const level of LEVELS) {
      for (const seed of [1, 2, 3]) {
        const run = refuctorEntries(entries, { level, seed, locale: 'zh' });
        const rows = fileRows(ZH_STRINGS, run, entries);
        expect(new Set(rows.map((r) => r.key)).size).toBe(rows.length);
        expect(rows.map((r) => r.path)).toEqual([...rows.map((r) => r.path)].sort());
        let added = 0;
        let removed = 0;
        for (const row of rows) {
          seen.add(row.status);
          const file = run.result.files.find((f) => f.path === row.path);
          if (!file || file.status === 'deleted') throw new Error(`no file for ${row.path}`);
          expect(row.after).toBe(file.code);
          if (file.status === 'moved') {
            expect(row).toMatchObject({ status: 'renamed', key: file.from, from: file.from });
            expect(row.before).toBe(EXAMPLE_PROJECT[file.from]);
            expect(row.note).toBe('');
          } else if (file.status === 'added') {
            expect(row).toMatchObject({ status: 'added', key: `new:${file.path}` });
            expect(row.before).toBeUndefined();
            const note = file.by === 'dead-files' ? 'copyOf' : 'relayFor';
            expect(row.note).toBe(ZH_STRINGS.project[note](file.from));
          } else {
            expect(row).toMatchObject({ status: file.status, key: file.path, note: '' });
            expect(row.before).toBe(EXAMPLE_PROJECT[file.path]);
          }
          expect(row.from === undefined).toBe(file.status !== 'moved');
          expect(isChanged(row)).toBe(file.status !== 'unchanged');
          expect(row.lines).toEqual(lineChanges(row.before ?? '', row.after ?? ''));
          added += row.lines?.added ?? 0;
          removed += row.lines?.removed ?? 0;
        }
        expect(totalsOf(rows)).toEqual({ files: rows.filter(isChanged).length, added, removed });
      }
    }
    // The higher levels move and add files in the example, so every kind was looked at.
    expect([...seen].sort()).toEqual(['added', 'modified', 'renamed', 'unchanged']);
  });

  it('say which moved Python module a new package file is for', async () => {
    await loadGrammar();
    const entries = entriesOf(Object.fromEntries(PYSHOP_APP.map((f) => [f.path, f.code])));
    const options = { level: 'legacy', seed: 4, locale: 'zh' } as const;
    const run = refuctorEntries(entries, options, { python: refuctorPythonProject });
    const byPath = new Map(fileRows(ZH_STRINGS, run, entries).map((r) => [r.path, r]));
    expect(byPath.get('src/pyshop/utils/utils_new.py')).toMatchObject({
      status: 'renamed',
      from: 'src/pyshop/money.py',
      note: '',
    });
    expect(byPath.get('src/pyshop/utils/__init__.py')).toMatchObject({
      status: 'added',
      before: undefined,
      after: '',
      note: '空的包文件，src/pyshop/money.py 挪到了这个文件夹底下',
    });
  });

  it('keep what is not text out of sight, and say which scripts did not parse', () => {
    const entries = entriesOf({
      'index.js': 'export const a = 1;\n',
      'broken.js': 'export const = ;\n',
      'notes.txt': 'plain text\n',
      'logo.png': Uint8Array.of(0x89, 0x50, 0x4e, 0x47, 0, 0, 0, 0),
    });
    const run = refuctorEntries(entries, { level: 'intern', seed: 1, locale: 'zh' });
    const byPath = new Map(fileRows(ZH_STRINGS, run, entries).map((r) => [r.path, r]));
    expect(byPath.get('logo.png')).toEqual({
      path: 'logo.png',
      status: 'unchanged',
      key: 'logo.png',
      note: '',
      hidden: 'binary',
    });
    const broken = byPath.get('broken.js');
    expect(broken).toMatchObject({ status: 'error', lines: { added: 0, removed: 0 } });
    const [skipped] = run.result.skipped;
    expect(skipped?.path).toBe('broken.js');
    expect(broken?.note).toBe(ZH_STRINGS.project.syntaxError(skipped?.error as never));
    expect(broken?.note).toMatch(/^第 1 行/);
    expect(broken?.before).toBe(broken?.after);
    expect(isChanged(broken as never)).toBe(false);
    expect(byPath.get('notes.txt')).toMatchObject({ status: 'unchanged', before: 'plain text\n' });
  });

  it('count the lines of a text too large to show, and say why it is not shown', () => {
    const big = 'x;\n'.repeat(1024 * 1024);
    const run: ProjectRun = {
      result: {
        files: [
          { status: 'modified', path: 'big.js', code: `${big}y;\n` },
          { status: 'added', path: 'new.js', code: 'z;\n', from: 'big.js', by: 'relay-files' },
        ],
        runs: [],
        droppedIn: [],
        skipped: [],
      },
      others: ['logo.png'],
      lines: { 'big.js': { added: 1, removed: 0 }, 'new.js': { added: 1, removed: 0 } },
      tests: undefined,
    };
    const entries = entriesOf({ 'big.js': big, 'logo.png': Uint8Array.of(0x89, 0x50) });
    const [bigRow, logo, added] = fileRows(ZH_STRINGS, run, entries);
    expect(bigRow).toMatchObject({ status: 'modified', hidden: 'too-big', lines: { added: 1 } });
    expect([bigRow?.before, bigRow?.after]).toEqual([undefined, undefined]);
    expect(logo).toMatchObject({ path: 'logo.png', hidden: 'binary' });
    expect(added).toMatchObject({ path: 'new.js', status: 'added', after: 'z;\n' });
    expect(totalsOf([bigRow, logo, added] as never)).toEqual({ files: 2, added: 2, removed: 0 });
  });
});
