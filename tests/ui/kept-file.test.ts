import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { type KeptFile, keepFile, keptFile } from '../../src/ui/kept-file.ts';

/** sessionStorage as a browser has it, or one that refuses everything, as when it is off. */
function storage(off = false): Storage {
  const items = new Map<string, string>();
  const refuse = () => {
    throw new DOMException('off', 'SecurityError');
  };
  return {
    getItem: (key: string) => (off ? refuse() : (items.get(key) ?? null)),
    setItem: (key: string, value: string) => (off ? refuse() : items.set(key, value)),
    removeItem: (key: string) => (off ? refuse() : items.delete(key)),
  } as unknown as Storage;
}

const FILE: KeptFile = {
  code: 'const x = 1;\n',
  choice: 'auto',
  language: 'javascript',
  level: 'legacy',
  seed: 3,
  ran: true,
};

describe('the code kept for the tab', () => {
  beforeEach(() => vi.stubGlobal('sessionStorage', storage()));
  afterEach(() => vi.unstubAllGlobals());

  it('comes back as it was kept, and goes when there is none to keep', () => {
    expect(keptFile(100)).toBeUndefined();
    keepFile(FILE);
    expect(keptFile(100)).toEqual(FILE);
    keepFile(undefined);
    expect(keptFile(100)).toBeUndefined();
  });

  it('is left alone when it is longer than the page takes, or does not read as kept code', () => {
    keepFile(FILE);
    expect(keptFile(5)).toBeUndefined();
    for (const bad of [
      'not json',
      '[]',
      JSON.stringify({ ...FILE, code: '' }),
      JSON.stringify({ ...FILE, choice: 'cobol' }),
      JSON.stringify({ ...FILE, language: 'auto' }),
      JSON.stringify({ ...FILE, level: 'ceo' }),
      JSON.stringify({ ...FILE, seed: 0 }),
      JSON.stringify({ ...FILE, seed: '2' }),
    ]) {
      sessionStorage.setItem('refuctor-file', bad);
      expect(keptFile(100), bad).toBeUndefined();
    }
  });

  it('is not kept, and nothing fails, when storage is off', () => {
    vi.stubGlobal('sessionStorage', storage(true));
    expect(() => keepFile(FILE)).not.toThrow();
    expect(keptFile(100)).toBeUndefined();
  });
});
