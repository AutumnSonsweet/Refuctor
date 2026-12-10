import { expect, it } from 'vitest';
import { declaringUtf8, readDeclared } from '../../src/files/python-coding.ts';

/** GBK bytes for 你好. */
const NI_HAO = [0xc4, 0xe3, 0xba, 0xc3];
const ascii = (text: string) => [...text].map((c) => c.charCodeAt(0));
const bytes = (...parts: (string | number[])[]) =>
  new Uint8Array(parts.flatMap((part) => (typeof part === 'string' ? ascii(part) : part)));

it('reads a file in the encoding its first or second line declares', () => {
  const first = bytes('# -*- coding: gbk -*-\nx = "', NI_HAO, '"\n');
  expect(readDeclared(first)).toEqual({
    code: '# -*- coding: gbk -*-\nx = "你好"\n',
    format: { crlf: false, bom: false },
  });
  const second = bytes('#!/usr/bin/env python3\r\n# vim: set fileencoding=cp936 :\r\n# ', NI_HAO);
  expect(readDeclared(second)?.code).toBe(
    '#!/usr/bin/env python3\r\n# vim: set fileencoding=cp936 :\r\n# 你好',
  );
  expect(readDeclared(second)?.format.crlf).toBe(true);
});

it('leaves to the usual reading a file that declares UTF-8, or nothing, or too late', () => {
  expect(readDeclared(bytes('# coding: utf-8\nx = 1\n'))).toBeUndefined();
  expect(readDeclared(bytes('# -*- coding: UTF_8_sig -*-\n'))).toBeUndefined();
  expect(readDeclared(bytes('x = 1\n'))).toBeUndefined();
  // Python looks at the second line only when the first is blank or a comment.
  expect(readDeclared(bytes('x = 1\n# coding: gbk\n# ', NI_HAO))).toBeUndefined();
  expect(readDeclared(bytes('# a\n# b\n# coding: gbk\n# ', NI_HAO))).toBeUndefined();
});

it('reads Latin-1 as Python does, not as windows-1252', () => {
  expect(readDeclared(bytes('# coding: latin-1\n# ', [0x80, 0xe9]))?.code).toBe(
    '# coding: latin-1\n# \u0080é',
  );
  expect(readDeclared(bytes('# coding: ISO_8859_1\n# ', [0x9f]))?.code).toBe(
    '# coding: ISO_8859_1\n# \u009f',
  );
});

it('leaves to UTF-8 a file that declares ASCII, and gives up on what Python cannot read', () => {
  expect(readDeclared(bytes('# coding: ascii\nx = "', [0xff], '"\n'))).toBeUndefined();
  expect(readDeclared(bytes('# coding: utf-16\nx = 1\n'))).toBeUndefined();
  expect(readDeclared(bytes('# coding: klingon\nx = 1\n'))).toBeUndefined();
  expect(readDeclared(bytes('# coding: gbk\nx = "', [0xc4], '"\n'))).toBeUndefined();
  expect(readDeclared(bytes('# coding: latin-1\nx = "\0"\n'))).toBeUndefined();
});

it('changes the declaration to UTF-8 wherever the result has it, and nothing else', () => {
  const source = '#!/usr/bin/env python3\n# -*- coding: gbk -*-\nx = "你好"\n';
  const result = '#!/usr/bin/env python3\n# -*- coding: gbk -*-\n# 屎山\nx = "你好"  # gbk\n';
  expect(declaringUtf8(source, result)).toBe(
    '#!/usr/bin/env python3\n# -*- coding: utf-8 -*-\n# 屎山\nx = "你好"  # gbk\n',
  );
  expect(declaringUtf8('# vim: fileencoding=cp936\n', '# vim: fileencoding=cp936\n')).toBe(
    '# vim: fileencoding=utf-8\n',
  );
  expect(declaringUtf8('# coding: ascii\n', '# coding: ascii\n# 屎山\n')).toBe(
    '# coding: utf-8\n# 屎山\n',
  );
  expect(declaringUtf8('# coding: utf-8\n', '# coding: utf-8\n')).toBe('# coding: utf-8\n');
  expect(declaringUtf8('x = 1\n', '# coding: gbk\n')).toBe('# coding: gbk\n');
});
