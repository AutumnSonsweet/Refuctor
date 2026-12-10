import { describe, expect, it } from 'vitest';
import { gitignored, untrackedIgnored } from '../../src/files/gitignore.ts';
import type { Entry } from '../../src/files/project.ts';
import { repo } from '../helpers/repo.ts';

const PATHS = [
  'src/a.js',
  'dist/a.js',
  'src/dist/b.js',
  '.env',
  '.env.example',
  'logs/x.log',
  'logs/keep.log',
  'pkg/build/out.js',
  'pkg/build/keep.js',
  'pkg/src/c.js',
  'notes/todo.txt',
  'notes/inner/keep.txt',
];

const entries = (files: Record<string, string>): Entry[] =>
  Object.entries(files).map(([path, text]) => ({ path, bytes: new TextEncoder().encode(text) }));

function left(gitignores: Record<string, string>, paths = PATHS): string[] {
  const isIgnored = gitignored(entries(gitignores));
  return paths.filter((path) => !isIgnored(path));
}

describe('gitignored', () => {
  it('ignores nothing without a .gitignore', () => {
    expect(left({})).toEqual(PATHS);
  });

  it('follows the rules of the root file, negations and folder rules included', () => {
    const rules = 'dist/\n.env*\n!.env.example\n*.log\n!logs/keep.log\n# notes\n';
    expect(left({ '.gitignore': rules })).toEqual([
      'src/a.js',
      '.env.example',
      'logs/keep.log',
      'pkg/build/out.js',
      'pkg/build/keep.js',
      'pkg/src/c.js',
      'notes/todo.txt',
      'notes/inner/keep.txt',
    ]);
  });

  it('applies a nested file below its own folder, where it overrides the root', () => {
    expect(
      left({ '.gitignore': '*.js\n', 'pkg/.gitignore': '!*.js\nbuild/\n' }).filter((p) =>
        p.endsWith('.js'),
      ),
    ).toEqual(['pkg/src/c.js']);
  });

  it('keeps out a file whose folder is out, whatever a rule further down says', () => {
    const rules = { '.gitignore': 'notes/\n', 'notes/inner/.gitignore': '!keep.txt\n' };
    expect(left(rules)).not.toContain('notes/inner/keep.txt');
  });

  it('anchors a rule with a slash to the folder of its file', () => {
    expect(left({ '.gitignore': '/dist\n' })).toContain('src/dist/b.js');
    expect(left({ '.gitignore': 'dist\n' })).not.toContain('src/dist/b.js');
  });

  // The cases below were checked against git check-ignore.
  it('lets a nested file bring back a folder the root leaves out by name', () => {
    const paths = ['lib/a.js', 'packages/ui/lib/button.js', 'packages/x/lib/c.js'];
    // Listed deepest first, as a zip may hold them.
    const rules = { 'packages/ui/.gitignore': '!lib\n', '.gitignore': 'lib\n' };
    expect(left(rules, paths)).toEqual(['packages/ui/lib/button.js']);
  });

  it('lets a nested file bring back a folder the root leaves out with a star', () => {
    const paths = ['docs/api/index.js', 'docs/b.js', 'docs/.gitignore'];
    const rules = { '.gitignore': 'docs/*\n', 'docs/.gitignore': '!api/\n' };
    expect(left(rules, paths)).toEqual(['docs/api/index.js']);
  });

  it('ties the nested rules with a slash to their folder and lets the rest match below it', () => {
    const paths = [
      'a/x.js',
      'a/q/x.js',
      'a/b/c.js',
      'a/z/b/c.js',
      'a/d/e.js',
      'a/q/d/f.js',
      'x.js',
    ];
    const rules = { 'a/.gitignore': '/x.js\nb/c.js\nd/\n' };
    expect(left(rules, paths)).toEqual(['a/q/x.js', 'a/z/b/c.js', 'x.js']);
  });

  it('reads escapes and character classes in a nested file', () => {
    const paths = ['w/a*.js', 'w/ab.js', 'w/zy.js', 'w/xy.js'];
    expect(left({ 'w/.gitignore': 'a\\*.js\n[!x]y.js\n' }, paths)).toEqual(['w/ab.js', 'w/xy.js']);
  });

  it('tells upper and lower case apart, as git does by default', () => {
    expect(left({ '.gitignore': 'build/\n' }, ['build/a.js', 'Build/b.js'])).toEqual([
      'Build/b.js',
    ]);
  });

  it('reads a .gitignore that is not UTF-8', () => {
    // "#é" in Latin-1, which is not UTF-8, then a rule.
    const bytes = Uint8Array.of(0x23, 0xe9, 0x0a, ...new TextEncoder().encode('out/'));
    expect(gitignored([{ path: '.gitignore', bytes }])('out/a.js')).toBe(true);
  });
});

describe('untrackedIgnored', () => {
  const FILES = {
    '.gitignore': '*.log\nbuild/\n',
    'build/keep.js': '1',
    'build/out.js': '2',
    'x.log': '3',
    'src/a.js': '4',
  };
  const PATHS = Object.keys(FILES);
  const { entries: files, index } = repo(FILES, [
    ['add', '.gitignore', 'src/a.js'],
    ['add', '-f', 'build/keep.js'],
  ]);

  it('leaves out what git ignores and does not track', () => {
    const isLeftOut = untrackedIgnored(files, index);
    expect(PATHS.filter(isLeftOut)).toEqual(['build/out.js', 'x.log']);
  });

  it('leaves out nothing without an index it can read', () => {
    expect(PATHS.filter(untrackedIgnored(files, undefined))).toEqual([]);
    expect(PATHS.filter(untrackedIgnored(files, index.subarray(0, 30)))).toEqual([]);
  });
});
