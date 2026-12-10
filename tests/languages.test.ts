import { expect, it } from 'vitest';
import { PAGE_LIMITS, tally } from '../src/files/project.ts';
import {
  LANGUAGE_IDS,
  LANGUAGES,
  languageOf,
  projectLanguageOf,
  snippetPath,
} from '../src/languages.ts';

it('knows a file by its extension, in any case', () => {
  expect(languageOf('a.js')).toBe('javascript');
  expect(languageOf('src/lib/b.MJS')).toBe('javascript');
  expect(languageOf('c.cjs')).toBe('javascript');
  expect(languageOf('App.jsx')).toBe('javascript');
  expect(languageOf('.js')).toBe('javascript');
  expect(languageOf('a.ts')).toBe('typescript');
  expect(languageOf('lib/b.MTS')).toBe('typescript');
  expect(languageOf('c.cts')).toBe('typescript');
  expect(languageOf('App.tsx')).toBe('typescript');
  expect(languageOf('main.py')).toBe('python');
  expect(languageOf('gui.PYW')).toBe('python');
});

it('knows nothing else', () => {
  for (const path of [
    'README.md',
    'Makefile',
    'a.js/readme',
    'a.json',
    'a.js.map',
    'js',
    'a.',
    'a.d.ts.map',
  ]) {
    expect(languageOf(path), path).toBeUndefined();
  }
});

it('gives every language its own extensions, and snippets the first of them', () => {
  const all = LANGUAGE_IDS.flatMap((id) => LANGUAGES[id].extensions);
  expect(new Set(all).size).toBe(all.length);
  for (const id of LANGUAGE_IDS) {
    for (const extension of LANGUAGES[id].extensions) expect(extension).toMatch(/^\.[a-z]+$/);
    expect(languageOf(snippetPath(id))).toBe(id);
  }
});

it("counts a project's Python as code, under a limit of its own as well", () => {
  expect(projectLanguageOf('a.py')).toBe('python');
  expect(projectLanguageOf('a.mjs')).toBe('javascript');
  expect(projectLanguageOf('a.tsx')).toBe('typescript');
  expect(projectLanguageOf('a.pyi')).toBeUndefined();
  const count = tally({ ...PAGE_LIMITS, codeBytes: 300, pythonBytes: 150 });
  expect(count('README.md', 1000)).toBeUndefined();
  expect(count('tools/build.py', 100)).toBeUndefined();
  expect(count('src/index.js', 150)).toBeUndefined();
  expect(count('tools/run.py', 60)).toBe('too-much-code');
  const python = tally({ ...PAGE_LIMITS, pythonBytes: 150 });
  expect(python('tools/build.py', 100)).toBeUndefined();
  expect(python('tools/run.py', 60)).toBe('too-much-python');
});
