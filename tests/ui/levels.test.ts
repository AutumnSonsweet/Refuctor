/** What the page says each level does, for code in each language. */
import { describe, expect, it } from 'vitest';
import { LEVELS } from '../../src/engine/types.ts';
import { LANGUAGE_IDS } from '../../src/languages.ts';
import { levelNoteIn, notedLanguage } from '../../src/ui/levels.ts';
import { EN_STRINGS } from '../../src/ui/strings/en.ts';
import { ZH_STRINGS } from '../../src/ui/strings/zh.ts';

const BOTH = [ZH_STRINGS, EN_STRINGS];

describe('what a level does', () => {
  it('says what TypeScript adds to the levels that add types that lie', () => {
    expect(levelNoteIn(ZH_STRINGS, 'contractor', 'typescript')).toBe(
      '再加层层嵌套、绕远的判断、没用的运算和复制粘贴，类型别名也开始说谎。',
    );
    expect(levelNoteIn(EN_STRINGS, 'legacy', 'typescript')).toBe(
      'Adds a do-everything function, globals and wrappers around wrappers; parameters turn to any and types nest like dolls.',
    );
    for (const strings of BOTH)
      for (const level of ['intern', 'summit'] as const)
        expect(levelNoteIn(strings, level, 'typescript')).toBe(strings.levels[level].note);
  });

  it('says what Go has of the levels, which has no pointless arithmetic', () => {
    expect(levelNoteIn(ZH_STRINGS, 'contractor', 'go')).toBe(
      '再加层层嵌套、绕远的判断和复制粘贴，还换上老派写法。',
    );
    expect(levelNoteIn(EN_STRINGS, 'legacy', 'go')).toBe(
      'Adds a do-everything function, globals and wrappers around wrappers; counters nobody reads, each error checked twice, and _ = x after variables.',
    );
    for (const strings of BOTH)
      for (const level of ['intern', 'summit'] as const)
        expect(levelNoteIn(strings, level, 'go')).toBe(strings.levels[level].note);
    const files = (...paths: string[]) => paths.map((path) => ({ path }));
    expect(notedLanguage(ZH_STRINGS, files('go.mod', 'main.go', 'cart/cart.go'))).toBe('go');
  });

  it('keeps the note of every level for JavaScript, and for code of no language yet', () => {
    for (const strings of BOTH)
      for (const level of LEVELS) {
        expect(levelNoteIn(strings, level, 'javascript')).toBe(strings.levels[level].note);
        expect(levelNoteIn(strings, level, undefined)).toBe(strings.levels[level].note);
      }
  });

  it('has notes for the same languages and levels in both languages of the page', () => {
    const keys = (strings: typeof ZH_STRINGS) =>
      LANGUAGE_IDS.map((id) => [id, Object.keys(strings.levelNotes[id] ?? {}).sort()]);
    expect(keys(EN_STRINGS)).toEqual(keys(ZH_STRINGS));
  });

  it('describes the levels of a project for TypeScript when it has any', () => {
    const files = (...paths: string[]) => paths.map((path) => ({ path }));
    expect(notedLanguage(ZH_STRINGS, files('src/a.js', 'src/b.ts', 'README.md'))).toBe(
      'typescript',
    );
    expect(notedLanguage(ZH_STRINGS, files('src/a.js', 'src/b.mjs'))).toBeUndefined();
    expect(notedLanguage(EN_STRINGS, files('src/App.TSX'))).toBe('typescript');
  });
});
