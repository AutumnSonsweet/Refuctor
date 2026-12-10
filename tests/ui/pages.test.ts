import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { LANGUAGE_IDS, LANGUAGES } from '../../src/languages.ts';
import { EN_STRINGS } from '../../src/ui/strings/en.ts';
import { ZH_STRINGS } from '../../src/ui/strings/zh.ts';

/** Attributes that make up the page's structure; the rest (text, labels, links) is translated. */
const STRUCTURAL = [
  'id',
  'class',
  'for',
  'type',
  'role',
  'name',
  'rel',
  'tabindex',
  'disabled',
  'scope',
  'data-state',
  'aria-labelledby',
  'aria-live',
  'aria-hidden',
];

/** Every tag in order, with only its structural attributes. */
function skeleton(path: string): string[] {
  const html = readFileSync(path, 'utf8').replace(/<!--[\s\S]*?-->/g, '');
  return [...html.matchAll(/<(\/?[a-z][a-z0-9]*)([^>]*)>/g)].map(([, tag, attributes = '']) => {
    const kept = STRUCTURAL.flatMap((name) => {
      const match = attributes.match(new RegExp(`(?:^|\\s)${name}(?:="([^"]*)")?(?=\\s|/|$)`));
      return match ? [`${name}=${match[1] ?? ''}`] : [];
    });
    return [tag, ...kept].join(' ');
  });
}

it('the Chinese and English pages have the same structure', () => {
  const zh = skeleton('index.html');
  expect(zh.length).toBeGreaterThan(50);
  expect(skeleton('en/index.html')).toEqual(zh);
});

it('names the test flag in the note under a project in both languages', () => {
  // The page sets it as code, so it never breaks across lines; it has to be in the text to be.
  for (const strings of [ZH_STRINGS, EN_STRINGS])
    expect(strings.project.untested('--test')).toContain('--test');
});

it('the editor first says what the script says on a screen files can be dragged to', () => {
  // The page shows it before its script runs; the script leaves the drop and the shortcut out on
  // touch screens, and writes the shortcut with ⌘ on Apple's machines.
  const names = LANGUAGE_IDS.map((id) => LANGUAGES[id].name);
  for (const [path, strings] of [
    ['index.html', ZH_STRINGS],
    ['en/index.html', EN_STRINGS],
  ] as const)
    expect(readFileSync(path, 'utf8')).toContain(
      `placeholder="${strings.pasteHere(names, 'Ctrl+Enter').replace('\n', '&#10;')}"`,
    );
});

it('writes the length limit the way each language counts', () => {
  expect(ZH_STRINGS.tooLong(200_000)).toContain('网页最多 20万个字符');
  expect(ZH_STRINGS.tooLong(5000)).toContain('网页最多 5000 个字符');
  expect(EN_STRINGS.tooLong(200_000)).toContain('up to 200,000 characters');
});

it('names Python and its own limit when a project has too much of it', () => {
  for (const strings of [ZH_STRINGS, EN_STRINGS])
    expect(strings.project.tooMuchPython(512)).toMatch(/Python.*512 KB.*Python/);
});
