import { describe, expect, it } from 'vitest';
import { readCodeFile } from '../../src/ui/code-file.ts';
import { loneFile } from '../../src/ui/drop.ts';

describe('a file dropped on the file mode', () => {
  it('is read as text with plain line breaks and no byte order mark', async () => {
    const file = new File([new Uint8Array([0xef, 0xbb, 0xbf]), 'a = 1;\r\nb = 2;\r'], 'a.js');
    expect(await readCodeFile(file, 100)).toEqual({ ok: true, code: 'a = 1;\nb = 2;\n' });
  });

  it('is refused when it is not UTF-8 text', async () => {
    const binary = new File([new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0, 0])], 'logo.png');
    const latin1 = new File([new Uint8Array([0x63, 0x61, 0x66, 0xe9])], 'cafe.js');
    expect(await readCodeFile(binary, 100)).toEqual({ ok: false, problem: 'not-text' });
    expect(await readCodeFile(latin1, 100)).toEqual({ ok: false, problem: 'not-text' });
  });

  it('is read in UTF-16 when it starts with its byte order mark, either way round', async () => {
    const code = 'const 名 = 1;\r\n';
    const units = [...code].map((c) => c.charCodeAt(0));
    const le = new Uint8Array([0xff, 0xfe, ...units.flatMap((u) => [u & 0xff, u >> 8])]);
    const be = new Uint8Array([0xfe, 0xff, ...units.flatMap((u) => [u >> 8, u & 0xff])]);
    for (const bytes of [le, be])
      expect(await readCodeFile(new File([bytes], 'a.js'), 100)).toEqual({
        ok: true,
        code: 'const 名 = 1;\n',
      });
    // Without the mark, or broken, it is no text.
    const bare = new File([le.slice(2)], 'a.js');
    expect(await readCodeFile(bare, 100)).toEqual({ ok: false, problem: 'not-text' });
    const odd = new File([le.slice(0, -1)], 'a.js');
    expect(await readCodeFile(odd, 100)).toEqual({ ok: false, problem: 'not-text' });
  });

  it('is refused, not thrown, when the browser cannot read it', async () => {
    const gone = new File(['x = 1;'], 'a.js');
    gone.arrayBuffer = () => Promise.reject(new DOMException('gone', 'NotFoundError'));
    expect(await readCodeFile(gone, 100)).toEqual({ ok: false, problem: 'unreadable' });
  });

  it('is refused when it is longer than the page takes, read or not', async () => {
    expect(await readCodeFile(new File(['x'.repeat(11)], 'a.js'), 10)).toEqual({
      ok: false,
      problem: 'too-long',
    });
    expect(await readCodeFile(new File(['x'.repeat(31)], 'a.js'), 10)).toEqual({
      ok: false,
      problem: 'too-long',
    });
  });
});

describe('what the editor takes from a drop', () => {
  const file = (name: string) => new File(['x'], name);
  const entry = (isDirectory: boolean) =>
    ({ isDirectory, isFile: !isDirectory }) as FileSystemEntry;

  it('takes one plain file', () => {
    const one = file('a.ts');
    expect(loneFile({ entries: [entry(false)], files: [one] })).toBe(one);
    expect(loneFile({ entries: [], files: [one] })).toBe(one);
  });

  it('leaves folders, zips and several files to the project mode', () => {
    expect(loneFile({ entries: [entry(true)], files: [file('src')] })).toBeUndefined();
    expect(loneFile({ entries: [entry(false)], files: [file('p.zip')] })).toBeUndefined();
    expect(loneFile({ entries: [], files: [file('a.js'), file('b.js')] })).toBeUndefined();
  });
});
