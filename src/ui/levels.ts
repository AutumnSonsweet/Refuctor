/**
 * A mode's level picker: a radio button for each level, with what the level does as its tooltip,
 * and the note in the panel on what the picked one does. A language whose own transforms add to a
 * level says so in a note of its own (`Strings.levelNotes`), so the notes follow the code's
 * language.
 */
import { LEVELS, type Level } from '../engine/types.ts';
import { type LanguageId, PROJECT_LANGUAGE_IDS, projectLanguageOf } from '../languages.ts';
import { h } from './dom.ts';
import type { Strings } from './strings/types.ts';

/** What a level does to code in `language`: the language's own note, or the one for any. */
export function levelNoteIn(
  strings: Strings,
  level: Level,
  language: LanguageId | undefined,
): string {
  return (language && strings.levelNotes[language]?.[level]) ?? strings.levels[level].note;
}

/**
 * The language to describe the levels for, of those of a project's files: the first, in the order
 * the page lists languages, with notes of its own, as its transforms run on its files.
 */
export function notedLanguage(
  strings: Strings,
  files: readonly { path: string }[],
): LanguageId | undefined {
  const present = new Set(files.map((file) => projectLanguageOf(file.path)));
  return PROJECT_LANGUAGE_IDS.find((id) => strings.levelNotes[id] && present.has(id));
}

export interface LevelPicker {
  /** Says what each level does to code in `language`, or to any code when undefined. */
  describe(language: LanguageId | undefined): void;
}

/**
 * Puts the radio buttons in `box`, named `name`, with `first` picked. `pick` hears of each level
 * picked after.
 */
export function mountLevels(
  box: HTMLElement,
  note: HTMLElement,
  strings: Strings,
  { name, first, pick }: { name: string; first: Level; pick: (level: Level) => void },
): LevelPicker {
  let level = first;
  let language: LanguageId | undefined;
  const labels = LEVELS.map((id) => {
    const input = h('input', { type: 'radio', name, value: id, checked: id === first });
    input.addEventListener('change', () => {
      level = id;
      show();
      pick(id);
    });
    return h('label', {}, input, h('span', {}, strings.levels[id].name));
  });
  box.append(...labels);

  function show(): void {
    LEVELS.forEach((id, i) => {
      (labels[i] as HTMLLabelElement).title = levelNoteIn(strings, id, language);
    });
    note.textContent = strings.levelNote(
      strings.levels[level].name,
      levelNoteIn(strings, level, language),
    );
  }
  show();

  return {
    describe(next) {
      language = next;
      show();
    },
  };
}
