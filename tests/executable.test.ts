import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join, resolve } from 'node:path';
import { afterAll, expect, it } from 'vitest';
import { findProgram } from '../src/executable.ts';
import { removeFolder } from './helpers/temp.ts';

const windows = process.platform === 'win32';
const folder = mkdtempSync(join(tmpdir(), 'refuctor-program-'));
const program = (dir: string, name: string) => {
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, name), '');
  return join(dir, name);
};
const tool = program(folder, windows ? 'tool.exe' : 'tool');

afterAll(() => removeFolder(folder));

it('finds a program in the folders of the PATH, by the name Windows starts it by', () => {
  expect(findProgram('tool', { PATH: `${join(folder, 'none')}${delimiter}${folder}` })).toBe(tool);
  expect(findProgram('missing', { PATH: folder })).toBeUndefined();
});

it('never looks in the working folder, nor in a folder of the PATH relative to it', () => {
  program(join(folder, 'bin'), windows ? 'tool.exe' : 'tool');
  const was = process.cwd();
  process.chdir(folder);
  try {
    expect(findProgram('tool', { PATH: ['', '.', 'bin'].join(delimiter) })).toBeUndefined();
  } finally {
    process.chdir(was);
  }
});

it('takes a path from the working folder', () => {
  expect(findProgram('./bin/tool')).toBe(resolve('bin/tool'));
  expect(findProgram(tool)).toBe(tool);
});

it.runIf(windows)('reads the PATH however Windows spells it, and starts no batch file', () => {
  expect(findProgram('tool', { Path: `"${folder}"` })).toBe(tool);
  program(folder, 'script.cmd');
  expect(findProgram('script', { PATH: folder })).toBeUndefined();
});
