/**
 * Colours code for the page. A scanner per language reads the tokens; the functions here turn
 * them into HTML, whole or line by line.
 */
import type { LanguageId } from '../../languages.ts';
import { scanGo } from './go.ts';
import { scanJavaScript } from './javascript.ts';
import { scanPython } from './python.ts';
import type { Kind, Scanner, Token } from './types.ts';
import { scanTypeScript } from './typescript.ts';

const SCANNERS: Record<LanguageId, Scanner> = {
  javascript: scanJavaScript,
  typescript: scanTypeScript,
  python: scanPython,
  go: scanGo,
};

/** Above this size the code is shown plain: building the spans would cost more than it gives. */
export const HIGHLIGHT_LIMIT = 400_000;

/** Ranges of a line, from and to as offsets in the line. */
export type Ranges = readonly (readonly [number, number])[];

const ESCAPES: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;' };
function escapeHtml(text: string): string {
  return text.replace(/[&<>]/g, (c) => ESCAPES[c] as string);
}

/** The tokens to colour: none for text in no language, or too large to be worth it. */
export function tokensOf(code: string, language: LanguageId | undefined): readonly Token[] {
  return language === undefined || code.length > HIGHLIGHT_LIMIT ? [] : SCANNERS[language](code);
}

/** Returns HTML for the code, with every token kind in its own class. */
export function highlight(code: string, language: LanguageId): string {
  let out = '';
  let at = 0;
  for (const { start, end, kind } of tokensOf(code, language)) {
    out += `${escapeHtml(code.slice(at, start))}<span class="tk-${kind}">${escapeHtml(code.slice(start, end))}</span>`;
    at = end;
  }
  return out + escapeHtml(code.slice(at));
}

/**
 * The code's lines as HTML, coloured as `highlight` colours them, split as `linesOf` splits
 * text. The ranges given for a line are marked with the class `dw`, for the words a diff found
 * changed. Text in no language Refuctor reads is shown without colours.
 */
export function highlightLines(
  code: string,
  language: LanguageId | undefined,
  marks?: ReadonlyMap<number, Ranges>,
): string[] {
  return linesHtml(code, tokensOf(code, language), { marks });
}

interface LinesWanted {
  marks?: ReadonlyMap<number, Ranges> | undefined;
  /** The first line wanted, counted from 0, and the one after the last. */
  from?: number;
  to?: number;
}

/**
 * Some of the lines as `highlightLines` gives them, from tokens `tokensOf` read: lines before
 * `from` cost a search for their end, and lines from `to` on nothing.
 */
export function linesHtml(
  code: string,
  tokens: readonly Token[],
  { marks, from = 0, to = Number.POSITIVE_INFINITY }: LinesWanted,
): string[] {
  const lines: string[] = [];
  let next = 0;
  let out = '';
  let lineMarks: Ranges = [];
  let lineStart = 0;

  const piece = (start: number, end: number, kind: Kind | undefined, marked: boolean) => {
    if (start >= end) return;
    const text = escapeHtml(code.slice(start, end));
    const names = [kind && `tk-${kind}`, marked && 'dw'].filter(Boolean).join(' ');
    out += names ? `<span class="${names}">${text}</span>` : text;
  };
  /** A stretch of one line in one colour, cut where the marks start and end. */
  const stretch = (start: number, end: number, kind?: Kind) => {
    let at = start;
    for (const [from, to] of lineMarks) {
      const markStart = lineStart + from;
      const markEnd = lineStart + to;
      if (markEnd <= at) continue;
      if (markStart >= end) break;
      piece(at, Math.max(at, markStart), kind, false);
      at = Math.max(at, markStart);
      piece(at, Math.min(end, markEnd), kind, true);
      at = Math.min(end, markEnd);
    }
    piece(at, end, kind, false);
  };

  for (let index = 0; lineStart < code.length && index < to; index++) {
    const breakAt = code.indexOf('\n', lineStart);
    const after = breakAt === -1 ? code.length : breakAt;
    if (index < from) {
      lineStart = after + 1;
      continue;
    }
    const lineEnd = after > lineStart && code[after - 1] === '\r' ? after - 1 : after;
    lineMarks = marks?.get(index) ?? [];
    out = '';
    while (next < tokens.length && (tokens[next] as Token).end <= lineStart) next++;
    let at = lineStart;
    for (let t = next; t < tokens.length; t++) {
      const token = tokens[t] as Token;
      if (token.start >= lineEnd) break;
      stretch(at, Math.max(at, token.start));
      at = Math.max(at, token.start);
      stretch(at, Math.min(token.end, lineEnd), token.kind);
      at = Math.min(token.end, lineEnd);
    }
    stretch(at, lineEnd);
    lines.push(out);
    lineStart = after + 1;
  }
  return lines;
}
