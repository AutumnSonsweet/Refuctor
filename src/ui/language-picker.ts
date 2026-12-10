/**
 * The menu in the toolbar that shows and sets the language of the code in the file mode,
 * worded as editors word it: "Auto Detect" first, naming the language it found, then each
 * language. The page has the menu with its first choice; the languages come from the table.
 */
import { LANGUAGE_IDS, LANGUAGES, type LanguageId } from '../languages.ts';
import { byId } from './dom.ts';
import type { Strings } from './strings/types.ts';

/** What the user picked: one language, or to have it detected from the code. */
export type LanguageChoice = 'auto' | LanguageId;

export interface LanguagePicker {
  /** Shows the choice, and the language the code is in: the detected one when it is auto. */
  show(choice: LanguageChoice, language: LanguageId): void;
  focus(): void;
}

export function mountLanguagePicker(
  strings: Strings,
  onPick: (choice: LanguageChoice) => void,
): LanguagePicker {
  const menu = byId('language', HTMLSelectElement);
  const auto = menu.options[0] as HTMLOptionElement;
  menu.append(...LANGUAGE_IDS.map((id) => new Option(LANGUAGES[id].name, id)));
  menu.addEventListener('change', () => onPick(menu.value as LanguageChoice));
  return {
    show(choice, language) {
      auto.text = strings.language.auto(LANGUAGES[language].name);
      menu.value = choice;
    },
    focus() {
      menu.focus();
    },
  };
}
