import type { Locator, Page } from '@playwright/test';

/**
 * Copies the selection with the keyboard, as a person would, and returns what the page put on the
 * clipboard for it, read as the copy event leaves the page; undefined where the page left the
 * copy to the browser. Every engine lets a test read this, unlike the clipboard itself.
 */
export async function copied(page: Page): Promise<string | undefined> {
  await page.evaluate(() => {
    const seen = window as { handed?: string };
    seen.handed = undefined;
    document.addEventListener(
      'copy',
      (event) => {
        if (event.defaultPrevented) seen.handed = event.clipboardData?.getData('text/plain');
      },
      { once: true },
    );
  });
  await page.keyboard.press('ControlOrMeta+C');
  return page.evaluate(() => (window as { handed?: string }).handed);
}

/** What a row of the diff shows: a fold's label, or the text of its code cells. */
export type ShownRow = { fold: string } | { sides: string[] };

/**
 * Selects rows `from` to `to` of the diff in `sheet`, whole, and returns what they show, the words
 * for screen readers left out.
 */
export function selectRows(sheet: Locator, from: number, to: number): Promise<ShownRow[]> {
  return sheet.evaluate(
    (sheet, { from, to }) => {
      const rows = [...sheet.querySelectorAll('tr')].slice(from, to + 1);
      const range = document.createRange();
      range.setStartBefore(rows[0] as Element);
      range.setEndAfter(rows.at(-1) as Element);
      getSelection()?.removeAllRanges();
      getSelection()?.addRange(range);
      return rows.map((row) => {
        if (row.classList.contains('fold')) return { fold: row.textContent ?? '' };
        const sides = [...row.querySelectorAll('td.c')].map((cell) => {
          const copy = cell.cloneNode(true) as Element;
          for (const hidden of copy.querySelectorAll('.visually-hidden')) hidden.remove();
          return copy.textContent ?? '';
        });
        return { sides };
      });
    },
    { from, to },
  );
}

/**
 * What a copy of whole rows should give, as Chromium copies tables: a line for each row, the old
 * and the new line a tab apart, no tab before a new line with no old one, and a line break after
 * the last row.
 */
export function asCopied(rows: readonly ShownRow[]): string {
  const lines = rows.map((row) => {
    if ('fold' in row) return row.fold;
    const [old, ...rest] = row.sides;
    return old === '' && rest.length ? rest.join('\t') : row.sides.join('\t');
  });
  return `${lines.join('\n')}\n`;
}
