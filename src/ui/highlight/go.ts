/**
 * Go's tokens, read with one sticky pattern: comments, the three kinds of string (interpreted,
 * raw over several lines, and runes), numbers in every base with underscores and an `i` for
 * imaginary ones, and words. Go has no keywords that are names elsewhere, so a keyword is one
 * wherever it stands.
 */
import type { Kind, Scanner, Token } from './types.ts';

const KEYWORDS = new Set(
  (
    'break case chan const continue default defer else fallthrough for func go goto if import ' +
    'interface map package range return select struct switch type var'
  ).split(' '),
);
const LITERALS = new Set(['true', 'false', 'nil', 'iota']);

const TOKEN =
  /(\/\/[^\n]*|\/\*[\s\S]*?(?:\*\/|$))|("(?:\\[\s\S]|[^"\\\n])*"?|`[^`]*`?|'(?:\\[\s\S]|[^'\\\n])*'?)|(0[xX][\da-fA-F_]*(?:\.[\da-fA-F_]*)?(?:[pP][+-]?\d[\d_]*)?i?|0[bBoO][\d_]+i?|(?:\d[\d_]*\.?[\d_]*|\.\d[\d_]*)(?:[eE][+-]?\d[\d_]*)?i?)|([\p{L}_][\p{L}\p{Nd}_]*)|(\s+)|([\s\S])/uy;

export const scanGo: Scanner = (code) => {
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
      else if (LITERALS.has(word)) add(at, end, 'li');
      else if (code[end] === '(') add(at, end, 'fn');
    }
  }
  return tokens;
};
