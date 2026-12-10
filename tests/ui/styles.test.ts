import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it } from 'vitest';

const STYLES = join(import.meta.dirname, '../../src/styles');

/** CSS that browsers the build still targets (Chrome 100, Safari 16.0) do not know. */
const NEWER = /\d(?:s|d|l)vh\b|color-mix\(/g;

/**
 * The at-rules and selectors around a place in a stylesheet, outermost first, then the start of
 * the rule or declaration it is in.
 */
function enclosing(css: string, at: number): string[] {
  const stack: string[] = [];
  let start = 0;
  for (let i = 0; i < at; i++) {
    const c = css[i];
    if (c === '{') {
      stack.push(css.slice(start, i).trim());
      start = i + 1;
    } else if (c === '}') {
      stack.pop();
      start = i + 1;
    } else if (c === ';') start = i + 1;
  }
  return [...stack, css.slice(start, at).trim()];
}

it('uses newer CSS only under @supports, after what older browsers fall back on', () => {
  const unguarded: string[] = [];
  for (const name of readdirSync(STYLES).filter((n) => n.endsWith('.css'))) {
    const css = readFileSync(join(STYLES, name), 'utf8').replace(/\/\*[\s\S]*?\*\//g, (c) =>
      ' '.repeat(c.length),
    );
    for (const match of css.matchAll(NEWER)) {
      const around = enclosing(css, match.index);
      if (!around.some((rule) => rule.startsWith('@supports')))
        unguarded.push(`${name}: ${around.join(' > ')} ${match[0]}`);
    }
  }
  expect(unguarded).toEqual([]);
});

/** The colours of the light theme, and of the dark one over them. */
function themes(): Record<'light' | 'dark', Map<string, string>> {
  const css = readFileSync(join(STYLES, 'tokens.css'), 'utf8');
  const colours = (block: string) =>
    new Map(
      [...block.matchAll(/(--[\w-]+):\s*(#[0-9a-f]{6})\b/gi)].map(
        ([, k, v]) => [k as string, v as string] as const,
      ),
    );
  const dark = css.indexOf('@media (prefers-color-scheme: dark)');
  const light = colours(css.slice(0, css.indexOf('@media')));
  return { light, dark: new Map([...light, ...colours(css.slice(dark))]) };
}

/** WCAG's contrast ratio of two colours. */
function contrast(a: string, b: string): number {
  const luminance = (hex: string) => {
    const [r, g, b] = [1, 3, 5].map((i) => {
      const c = Number.parseInt(hex.slice(i, i + 2), 16) / 255;
      return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
    }) as [number, number, number];
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
  return (hi + 0.05) / (lo + 0.05);
}

it('has text that reads and focus rings that show, in both themes', () => {
  // Text, on what it stands on: 4.5:1. Focus rings and the edges of controls: 3:1.
  const pairs: [string, string, number][] = [
    ...['--text', '--text-2', '--text-3'].flatMap((text) =>
      ['--bg', '--surface', '--surface-2', '--fold'].map((on): [string, string, number] => [
        text,
        on,
        4.5,
      ]),
    ),
    ['--on-brand', '--brand', 4.5],
    ['--on-brand', '--brand-hover', 4.5],
    ['--bar-text', '--bar', 4.5],
    ['--bar-muted', '--bar', 4.5],
    ['--focus', '--bg', 3],
    ['--focus', '--surface', 3],
    ['--bar-text', '--bar', 3],
  ];
  for (const [name, colours] of Object.entries(themes())) {
    for (const [fore, back, least] of pairs) {
      const [a, b] = [colours.get(fore), colours.get(back)];
      expect(a && b, `${name} ${fore} ${back}`).toBeTruthy();
      expect(
        contrast(a as string, b as string),
        `${name}: ${fore} on ${back}`,
      ).toBeGreaterThanOrEqual(least);
    }
  }
});
