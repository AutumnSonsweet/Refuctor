/**
 * The code in the file mode, kept while the page goes away and comes back in the same tab:
 * reloaded, or opened in the other language. It is kept in sessionStorage, which the browser
 * holds for this tab alone, drops when the tab closes, and never sends anywhere. Code the page
 * opened itself, an example, is not kept, nor code longer than the page takes.
 */
import { LEVELS, type Level } from '../engine/types.ts';
import { LANGUAGE_IDS, type LanguageId } from '../languages.ts';
import type { LanguageChoice } from './language-picker.ts';

export interface KeptFile {
  code: string;
  /** What the language menu said, and the language of the code then. */
  choice: LanguageChoice;
  language: LanguageId;
  level: Level;
  seed: number;
  /** Whether the code was run as it is: it then runs again when it comes back. */
  ran: boolean;
}

const KEY = 'refuctor-file';

const isLanguage = (value: unknown): value is LanguageId =>
  LANGUAGE_IDS.includes(value as LanguageId);

/** What was kept, if anything was and it reads as such. Storage may be off. */
export function keptFile(maxChars: number): KeptFile | undefined {
  let kept: Partial<Record<keyof KeptFile, unknown>>;
  try {
    kept = JSON.parse(sessionStorage.getItem(KEY) ?? 'null') ?? {};
  } catch {
    return undefined;
  }
  const { code, choice, language, level, seed, ran } = kept;
  if (typeof code !== 'string' || code.length === 0 || code.length > maxChars) return undefined;
  if (!(choice === 'auto' || isLanguage(choice)) || !isLanguage(language)) return undefined;
  if (!LEVELS.includes(level as Level)) return undefined;
  if (!Number.isSafeInteger(seed) || (seed as number) < 1) return undefined;
  return {
    code,
    choice,
    language,
    level: level as Level,
    seed: seed as number,
    ran: ran === true,
  };
}

/** Keeps the file, or forgets the one kept when there is none to keep. */
export function keepFile(file: KeptFile | undefined): void {
  try {
    if (file) sessionStorage.setItem(KEY, JSON.stringify(file));
    else sessionStorage.removeItem(KEY);
  } catch {
    // Storage off or full: the code goes with the page, as it would have anyway.
    try {
      sessionStorage.removeItem(KEY);
    } catch {}
  }
}
