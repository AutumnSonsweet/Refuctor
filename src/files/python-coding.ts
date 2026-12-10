/**
 * Python files that say on one of their first two lines which encoding they are in, as PEP 263
 * lets them: `# -*- coding: gbk -*-`. Such a file is read in the encoding it names. The result is
 * written as UTF-8, since what the mess adds, Chinese comments say, may not fit the old encoding,
 * and its declaration is changed to say so. The page and the command line read it alike, with
 * the TextDecoder both have.
 */
import type { TextFormat } from './project.ts';

/** A declaration, as Python's tokenizer finds it: in a comment, after `coding:` or `coding=`. */
const DECLARATION = /^([ \t\f]*#.*?coding[:=][ \t]*)([-\w.]+)/;
/** A line that may come before the declaration: blank, or a comment. */
const QUIET = /^[ \t\f]*(?:#.*)?$/;

/** Python's names for encodings, where the browser's and Node's names for them differ. */
const NAMES: Readonly<Record<string, string>> = {
  cp936: 'gbk',
  ms936: 'gbk',
  cp950: 'big5',
  ms950: 'big5',
  cp932: 'shift_jis',
  ms932: 'shift_jis',
  sjis: 'shift_jis',
  'shift-jis': 'shift_jis',
  cp949: 'euc-kr',
  cp1252: 'windows-1252',
  cp1251: 'windows-1251',
};

/**
 * Python's names for Latin-1. TextDecoder reads Latin-1 as windows-1252, which differs from it in
 * 0x80 to 0x9f, so it is read byte for byte instead.
 */
const LATIN_1 = new Set([
  'latin-1',
  'latin1',
  'latin',
  'l1',
  'iso-8859-1',
  'iso8859-1',
  'iso-latin-1',
  '8859',
  'cp819',
]);

/** The bytes as Latin-1 reads them, one character each, which any bytes are. */
export function latin1(bytes: Uint8Array): string {
  let text = '';
  for (let at = 0; at < bytes.length; at += 8192) {
    text += String.fromCharCode(...bytes.subarray(at, at + 8192));
  }
  return text;
}

/** UTF-8, and ASCII, of which UTF-8 reads every file the same. */
const UTF_8 = /^(?:utf-?8(?:-sig)?|(?:us-?)?ascii|646)$/;

interface Declaration {
  /** The line it is on, all of it. */
  line: string;
  /** The encoding as the file names it. */
  name: string;
}

/** The declaration on the first two lines of the text, if there is one. */
function declarationOf(text: string): Declaration | undefined {
  const [first = '', second = ''] = text.split(/\r\n?|\n/, 2);
  for (const line of QUIET.test(first) ? [first, second] : [first]) {
    const match = DECLARATION.exec(line);
    if (match) return { line, name: match[2] as string };
  }
  return undefined;
}

/** The name, as Python compares names: in lower case, with hyphens for underscores. */
const normal = (name: string) => name.toLowerCase().replace(/_/g, '-');

/**
 * The text of a file that declares an encoding other than UTF-8, read in that encoding, as Python
 * reads it; undefined when it declares none, or one this Node cannot read or Python cannot read
 * source in, or the bytes are not in it.
 */
export function readDeclared(bytes: Uint8Array): { code: string; format: TextFormat } | undefined {
  // A declaration is ASCII, which every encoding it can name writes the same way.
  const declared = declarationOf(latin1(bytes.subarray(0, 1024)));
  if (!declared) return undefined;
  const name = normal(declared.name);
  // UTF-8 reads what these do. Python reads no source in UTF-16 or UTF-32.
  if (UTF_8.test(name) || /^utf-?(?:16|32)/.test(name)) return undefined;
  let code: string;
  try {
    code = LATIN_1.has(name)
      ? latin1(bytes)
      : new TextDecoder(NAMES[name] ?? name, { fatal: true }).decode(bytes);
  } catch {
    return undefined;
  }
  if (code.includes('\0')) return undefined;
  return { code, format: { crlf: code.includes('\r\n'), bom: false } };
}

/**
 * The result to write as UTF-8, for a source that declared another encoding: its declaration,
 * wherever the mess has moved it, names UTF-8 instead.
 */
export function declaringUtf8(source: string, result: string): string {
  const declared = declarationOf(source);
  if (!declared || /^utf-?8(?:-sig)?$/.test(normal(declared.name))) return result;
  const at = result.indexOf(declared.line);
  if (at < 0) return result;
  const line = declared.line.replace(DECLARATION, (_, head: string) => `${head}utf-8`);
  return result.slice(0, at) + line + result.slice(at + declared.line.length);
}
