import { describe, expect, it } from 'vitest';
import { goShortcut, isGoShortcut, usesCommandKey } from '../../src/ui/keys.ts';

const MAC =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15';
const IPAD =
  'Mozilla/5.0 (iPad; CPU OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1';
const WINDOWS =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const LINUX = 'Mozilla/5.0 (X11; Linux x86_64; rv:133.0) Gecko/20100101 Firefox/133.0';

describe('the shortcut that refuctors', () => {
  it('takes ⌘ on Apple machines and Ctrl on the others', () => {
    expect([MAC, IPAD, WINDOWS, LINUX].map(usesCommandKey)).toEqual([true, true, false, false]);
    expect(goShortcut(true)).toEqual({ shown: '⌘Enter', aria: 'Meta+Enter' });
    expect(goShortcut(false)).toEqual({ shown: 'Ctrl+Enter', aria: 'Control+Enter' });
  });

  it('is Enter with Ctrl or ⌘ and nothing else, and not while a word is being composed', () => {
    const press = (keys: Partial<KeyboardEvent>) =>
      isGoShortcut({
        key: 'Enter',
        ctrlKey: false,
        metaKey: false,
        altKey: false,
        shiftKey: false,
        isComposing: false,
        ...keys,
      } as KeyboardEvent);
    expect(press({ ctrlKey: true })).toBe(true);
    expect(press({ metaKey: true })).toBe(true);
    expect(press({})).toBe(false);
    expect(press({ ctrlKey: true, shiftKey: true })).toBe(false);
    expect(press({ ctrlKey: true, altKey: true })).toBe(false);
    expect(press({ ctrlKey: true, isComposing: true })).toBe(false);
    expect(press({ ctrlKey: true, key: 'a' })).toBe(false);
  });
});
