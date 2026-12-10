/**
 * Python's tokens, read with one sticky pattern. Strings with their prefixes, f-strings included,
 * are coloured whole; `match`, `case` and `type` are keywords only where a statement starts with
 * them, as everywhere else they are names.
 */
import type { Kind, Scanner, Token } from './types.ts';

const KEYWORDS = new Set(
  (
    'and as assert async await break class continue def del elif else except finally for from ' +
    'global if import in is lambda nonlocal not or pass raise return try while with yield'
  ).split(' '),
);
const SOFT_KEYWORDS = new Set(['match', 'case', 'type']);
const LITERALS = new Set(['True', 'False', 'None', 'Ellipsis', 'NotImplemented']);

const TOKEN =
  /(#[^\n]*)|((?:[rRbBuUfFtT]{1,2})?(?:'''[\s\S]*?(?:'''|$)|"""[\s\S]*?(?:"""|$)|'(?:\\[\s\S]|[^'\\\n])*'?|"(?:\\[\s\S]|[^"\\\n])*"?))|(\b0[xob][\da-f_]+|(?:\d[\d_]*\.?[\d_]*|\.\d[\d_]*)(?:e[+-]?\d[\d_]*)?j?)|([\p{ID_Start}_][\p{ID_Continue}]*)|(\s+)|([\s\S])/iuy;

/** What starts a statement, before a soft keyword: the start of a line, after its indent. */
const LINE_START = /(?:^|\n)[ \t]*$/;
/** What follows a soft keyword that is one: a name, a literal or an opening bracket. */
const SOFT_NEXT = /[ \t]+[\p{ID_Start}_\d'"([{\-~]/uy;

function isSoftKeyword(code: string, start: number, end: number): boolean {
  SOFT_NEXT.lastIndex = end;
  return LINE_START.test(code.slice(Math.max(0, start - 200), start)) && SOFT_NEXT.test(code);
}

export const scanPython: Scanner = (code) => {
  const tokens: Token[] = [];
  const add = (start: number, end: number, kind: Kind) => tokens.push({ start, end, kind });
  TOKEN.lastIndex = 0;
  while (TOKEN.lastIndex < code.length) {
    const at = TOKEN.lastIndex;
    const m = TOKEN.exec(code);
    if (!m) break;
    const [, comment, string, number, word] = m;
    const end = TOKEN.lastIndex;
    if (comment !== undefined) add(at, end, 'co');
    else if (string !== undefined) add(at, end, 'st');
    else if (number !== undefined) add(at, end, 'nu');
    else if (word !== undefined) {
      if (KEYWORDS.has(word)) add(at, end, 'kw');
      else if (SOFT_KEYWORDS.has(word) && isSoftKeyword(code, at, end)) add(at, end, 'kw');
      else if (LITERALS.has(word)) add(at, end, 'li');
      else if (code[end] === '(') add(at, end, 'fn');
    }
  }
  return tokens;
};
