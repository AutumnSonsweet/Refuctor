/**
 * JavaScript's tokens, read with one sticky pattern. Regex literals are guessed from the token
 * before them, as there is no parser to ask. Languages built on JavaScript scan the same way with
 * more keywords.
 */
import type { Kind, Scanner, Token } from './types.ts';

/** Words coloured as keywords, the ones that only are in some places included. */
export const JAVASCRIPT_KEYWORDS: readonly string[] = (
  'await break case catch class const continue debugger default delete do else export extends ' +
  'finally for function if import in instanceof let new of return static super switch this ' +
  'throw try typeof var void while with yield async get set from as'
).split(' ');
const LITERALS = new Set(['true', 'false', 'null', 'undefined', 'NaN', 'Infinity']);

const TOKEN =
  /(\/\/[^\n]*|\/\*[\s\S]*?(?:\*\/|$))|('(?:\\[\s\S]|[^'\\\n])*'?|"(?:\\[\s\S]|[^"\\\n])*"?|`(?:\\[\s\S]|[^`\\])*`?)|(\b0[xob][\da-f_]+n?|(?:\d[\d_]*\.?[\d_]*|\.\d[\d_]*)(?:e[+-]?\d+)?n?)|([\p{ID_Start}$_][\p{ID_Continue}$‌‍]*)|(\s+)|([\s\S])/iuy;
const REGEX = /\/(?:\\.|\[(?:\\.|[^\]\\\n])*\]|[^/\\\n[])+\/[a-z]*/y;

/** What follows a key: `:`, or `?:` for an optional one. */
const KEY_END = /\s*\??:/y;

/** Whether a word can only be a name where it stands: a property after `.`, or a key. */
function isName(code: string, start: number, end: number): boolean {
  KEY_END.lastIndex = end;
  return code[start - 1] === '.' || KEY_END.test(code);
}

/**
 * A scanner for JavaScript, or a language like it with these keywords. `contextual` words are
 * keywords too, except where they can only be names, as `type` is in `event.type`.
 */
export function scannerWith(
  keywords: ReadonlySet<string>,
  contextual: ReadonlySet<string> = new Set(),
): Scanner {
  return (code) => scan(code, keywords, contextual);
}

export const scanJavaScript = scannerWith(new Set(JAVASCRIPT_KEYWORDS));

function scan(
  code: string,
  keywords: ReadonlySet<string>,
  contextual: ReadonlySet<string>,
): Token[] {
  const tokens: Token[] = [];
  const add = (start: number, end: number, kind: Kind) => tokens.push({ start, end, kind });
  // Whether a `/` here would start a regex: true after operators and at the start.
  let regexAllowed = true;
  TOKEN.lastIndex = 0;
  while (TOKEN.lastIndex < code.length) {
    const at = TOKEN.lastIndex;
    if (regexAllowed && code[at] === '/' && code[at + 1] !== '/' && code[at + 1] !== '*') {
      REGEX.lastIndex = at;
      if (REGEX.exec(code)) {
        add(at, REGEX.lastIndex, 're');
        TOKEN.lastIndex = REGEX.lastIndex;
        regexAllowed = false;
        continue;
      }
    }
    const m = TOKEN.exec(code);
    if (!m) break;
    const [text, comment, string, number, word, space] = m;
    const end = TOKEN.lastIndex;
    if (comment !== undefined) add(at, end, 'co');
    else if (string !== undefined || number !== undefined) {
      add(at, end, string !== undefined ? 'st' : 'nu');
      regexAllowed = false;
    } else if (word !== undefined) {
      const keyword = keywords.has(word) || (contextual.has(word) && !isName(code, at, end));
      if (keyword) add(at, end, 'kw');
      else if (LITERALS.has(word)) add(at, end, 'li');
      else if (code[end] === '(') add(at, end, 'fn');
      // After `return x` a slash divides; after `return` it starts a regex.
      regexAllowed = keyword && word !== 'this' && word !== 'super';
    } else if (space === undefined) regexAllowed = !(text === ')' || text === ']' || text === '}');
  }
  return tokens;
}
