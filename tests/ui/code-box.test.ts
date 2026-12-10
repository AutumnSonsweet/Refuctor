/**
 * The colours of long code while it is typed: the tokens read before an edit that still hold
 * after it, until the code is read again.
 */
import { describe, expect, it } from 'vitest';
import { editOf, tokensBetween } from '../../src/ui/code-box.ts';
import { tokensOf } from '../../src/ui/highlight/index.ts';

/** The tokens' text in the code, with their kinds. */
const shown = (code: string, tokens: ReturnType<typeof tokensOf>) =>
  tokens.map(({ start, end, kind }) => `${kind}:${code.slice(start, end)}`);

describe('an edit', () => {
  it('is where two texts part, and how far it moves what comes after', () => {
    expect(editOf('let a = 1;', 'let ab = 1;')).toEqual({ start: 5, end: 6, shift: 1 });
    expect(editOf('let ab = 1;', 'let a = 1;')).toEqual({ start: 5, end: 5, shift: -1 });
    expect(editOf('same', 'same')).toEqual({ start: 4, end: 4, shift: 0 });
    // Typed again where the text repeats: the edit is the one character, not more.
    expect(editOf('aa', 'aaa')).toEqual({ start: 2, end: 3, shift: 1 });
    expect(editOf('', 'new')).toEqual({ start: 0, end: 3, shift: 3 });
    expect(editOf('old', 'xold')).toEqual({ start: 0, end: 1, shift: 1 });
  });

  it('is found the same in long code, wherever it is', () => {
    const code = Array.from({ length: 3000 }, (_, i) => `let v${i} = ${i};`).join('\n');
    for (const at of [
      0,
      1023,
      1024,
      1025,
      5000,
      code.length - 1025,
      code.length - 1,
      code.length,
    ]) {
      const typed = `${code.slice(0, at)}xy${code.slice(at)}`;
      expect(editOf(code, typed), String(at)).toEqual({ start: at, end: at + 2, shift: 2 });
      expect(editOf(typed, code), String(at)).toEqual({ start: at, end: at, shift: -2 });
    }
    const replaced = `${code.slice(0, 4000)}${'z'.repeat(3000)}${code.slice(7000)}`;
    expect(editOf(code, replaced)).toEqual({ start: 4000, end: 7000, shift: 0 });
    // Where the text repeats, what is the same at the end is not counted twice.
    expect(editOf('a'.repeat(3000), 'a'.repeat(3001))).toEqual({
      start: 3000,
      end: 3001,
      shift: 1,
    });
  });
});

describe('the tokens kept through an edit', () => {
  const before = "const a = 'one'; // first\nreturn 2;\nlet b = true;";

  it('keeps those before it as they were, and moves those after it with the text', () => {
    const after = before.replace("'one'", "'one, two' + x");
    const kept = tokensBetween(
      tokensOf(before, 'javascript'),
      editOf(before, after),
      0,
      after.length,
    );
    expect(shown(after, kept)).toEqual([
      'kw:const',
      // The string the edit is in is left plain until the code is read again.
      'co:// first',
      'kw:return',
      'nu:2',
      'kw:let',
      'li:true',
    ]);
  });

  it('gives only those between the offsets, on either side of the edit', () => {
    const after = `${before.slice(0, 6)}XYZ${before.slice(6)}`;
    const tokens = tokensOf(before, 'javascript');
    const edit = editOf(before, after);
    const second = after.indexOf('return');
    expect(shown(after, tokensBetween(tokens, edit, second, after.length))).toEqual([
      'kw:return',
      'nu:2',
      'kw:let',
      'li:true',
    ]);
    expect(shown(after, tokensBetween(tokens, edit, 0, second))).toEqual([
      'kw:const',
      "st:'one'",
      'co:// first',
    ]);
    expect(tokensBetween(tokens, edit, second, second + 'return'.length)).toHaveLength(1);
    // A token the end offset cuts into is still given; one it does not reach is not.
    expect(shown(after, tokensBetween(tokens, edit, 0, 2))).toEqual(['kw:const']);
    const typedAtEnd = `${before} x`;
    expect(shown(typedAtEnd, tokensBetween(tokens, editOf(before, typedAtEnd), 0, 2))).toEqual([
      'kw:const',
    ]);
  });

  it('keeps those that end where it starts, and those that start where it ends', () => {
    const code = 'return 1;';
    const tokens = tokensOf(code, 'javascript');
    const typedAfter = 'return 12;';
    expect(shown(typedAfter, tokensBetween(tokens, editOf(code, typedAfter), 0, 99))).toEqual([
      'kw:return',
      'nu:1',
    ]);
    const typedBefore = 'return x1;';
    expect(shown(typedBefore, tokensBetween(tokens, editOf(code, typedBefore), 0, 99))).toEqual([
      'kw:return',
      'nu:1',
    ]);
  });

  it('keeps them all when nothing changed', () => {
    const tokens = tokensOf(before, 'javascript');
    expect(tokensBetween(tokens, editOf(before, before), 0, before.length)).toEqual(tokens);
  });
});
