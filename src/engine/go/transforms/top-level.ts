/**
 * The package's top level, for the transforms that declare something new there or take a
 * declaration away from it: the global bag, the counts nobody reads, layers of functions, the
 * function that does every job. A name there is seen by every file of the package, so what they
 * do needs to know every name the package's other files spell (`PackageContext.words`), and stays
 * out of a file that reads values by their layout (reflect, unsafe), or whose top level code the
 * go command does not check may reach by its names (`reachedByName`).
 *
 * The lines such a transform takes away go as gofmt would leave the rest: no two blank lines in a
 * row, and none at the end of the file.
 */
import { importsReflection, reachedByName } from '../hazards.ts';
import type { Words } from '../index.ts';
import { lineStart } from '../lines.ts';
import type { GoContext } from './types.ts';

/**
 * The names the package's other files spell, when the file's top level may change; undefined
 * when it stays as it is.
 */
export function topLevelWords(ctx: GoContext): Words | undefined {
  const words = ctx.packageWords;
  if (!words) return undefined;
  const { source, root } = ctx;
  if (reachedByName(source, root) || importsReflection(source, root)) return undefined;
  return words;
}

/**
 * A new name at the top level: the first of the candidates that no file of the package spells,
 * taken from the file's name book.
 */
export function bindTopLevel(
  ctx: GoContext,
  words: Words,
  candidates: Iterable<string>,
): string | undefined {
  for (const name of candidates) {
    if (!words.has(name) && ctx.book.take(ctx.analysis.package, name)) return name;
  }
  return undefined;
}

/** Whole lines of the source: from the start of one to just past the line break of another. */
export interface LineSpan {
  start: number;
  end: number;
}

/** The lines from the one `from` is on to the one `to` is on, the last one's line break included. */
export function linesOf(source: string, from: number, to: number): LineSpan {
  const lineEnd = source.indexOf('\n', to);
  return { start: lineStart(source, from), end: lineEnd === -1 ? source.length : lineEnd + 1 };
}

/** Whether the line that starts at an offset is blank. */
function isBlankAt(source: string, start: number): boolean {
  const lineEnd = source.indexOf('\n', start);
  return /^[ \t]*$/.test(source.slice(start, lineEnd === -1 ? source.length : lineEnd));
}

/**
 * Takes whole lines away. Where they stood between two blank lines, the one after goes too, and
 * where they ended the file after a blank line, that one: gofmt keeps no two blank lines in a
 * row, and none at the end. Spans that touch count as one.
 */
export function removeLines(ctx: GoContext, spans: readonly LineSpan[]): void {
  const { source, edits } = ctx;
  const merged: LineSpan[] = [];
  for (const span of [...spans].sort((a, b) => a.start - b.start)) {
    const last = merged.at(-1);
    if (last && last.end >= span.start) last.end = Math.max(last.end, span.end);
    else merged.push({ ...span });
  }
  for (let { start, end } of merged) {
    const before = start === 0 ? undefined : lineStart(source, start - 1);
    const blankBefore = before !== undefined && isBlankAt(source, before);
    if (end === source.length) {
      if (blankBefore) start = before;
    } else if (blankBefore && isBlankAt(source, end)) {
      const lineEnd = source.indexOf('\n', end);
      end = lineEnd === -1 ? source.length : lineEnd + 1;
    }
    edits.replace(start, end, '');
  }
}

/** The number of characters in a text, as text/tabwriter counts them: runes. */
function runes(text: string): number {
  let count = 0;
  for (const _ of text) count++;
  return count;
}

/**
 * Rows of cells laid out as gofmt lays them out with text/tabwriter: each cell but the last of
 * its row is padded with spaces to the widest cell of its column in the rows next to it that
 * have one there, and one space more. A row with one cell, a comment say, or none, ends every
 * column. Widths count runes, as tabwriter does.
 */
export function tabulate(rows: readonly (readonly string[])[]): string[] {
  const widths = rows.map((row) => row.map(() => 0));
  const lay = (column: number, from: number, to: number): void => {
    let line = from;
    while (line < to) {
      if ((rows[line] as readonly string[]).length - 1 <= column) {
        line++;
        continue;
      }
      const start = line;
      let width = 0;
      for (; line < to && (rows[line] as readonly string[]).length - 1 > column; line++) {
        width = Math.max(width, runes((rows[line] as readonly string[])[column] as string) + 1);
      }
      for (let i = start; i < line; i++) (widths[i] as number[])[column] = width;
      lay(column + 1, start, line);
    }
  };
  lay(0, 0, rows.length);
  return rows.map((row, i) =>
    row
      .map((cell, column) => {
        if (column === row.length - 1) return cell;
        return cell + ' '.repeat(((widths[i] as number[])[column] as number) - runes(cell));
      })
      .join(''),
  );
}
