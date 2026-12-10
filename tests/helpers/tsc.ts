/** tsc over refuctored projects: whether the outputs type-check as well as their input. */
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import type { FileResult, ProjectFile } from '../../src/engine/index.ts';
import { readJsonc } from '../../src/engine/project/tsconfig.ts';
import { removeFolder } from './temp.ts';

const TSC = join(
  dirname(createRequire(import.meta.url).resolve('typescript/package.json')),
  'bin',
  'tsc',
);

/** The files a result keeps: every one but those it deletes. */
export const kept = (files: readonly FileResult[]) =>
  files.filter((f): f is Exclude<FileResult, { status: 'deleted' }> => f.status !== 'deleted');

/**
 * The first tsc errors in the outputs, by output, and how many there are; empty when there are
 * none. The outputs and the input are checked as one program, each in a folder of its own, with
 * the compiler options of the input's `config`. Only errors whose code `codes` matches count.
 */
export function typeErrors(
  input: readonly ProjectFile[],
  outputs: readonly { name: string; result: { files: readonly FileResult[] } }[],
  config = 'tsconfig.json',
  codes = /^TS\d+$/,
): string {
  const root = mkdtempSync(join(tmpdir(), 'refuctor-tsc-'));
  try {
    const versions = [
      { name: 'input', files: input },
      ...outputs.map(({ name, result }) => ({ name, files: kept(result.files) })),
    ];
    versions.forEach(({ files }, i) => {
      for (const file of files) {
        if (/(?:^|\/)tsconfig[^/]*\.json$|^package\.json$/.test(file.path)) continue;
        const path = join(root, `v${i}`, file.path);
        mkdirSync(dirname(path), { recursive: true });
        writeFileSync(path, file.code);
      }
    });
    const { compilerOptions } = readJsonc(input.find((f) => f.path === config)?.code ?? '') as {
      compilerOptions: object;
    };
    writeFileSync(
      join(root, 'tsconfig.json'),
      JSON.stringify({ compilerOptions: { ...compilerOptions, noEmit: true } }),
    );
    writeFileSync(join(root, 'package.json'), '{ "type": "module" }');
    let out = '';
    try {
      execFileSync(process.execPath, [TSC, '-p', root, '--pretty', 'false'], { encoding: 'utf8' });
    } catch (error) {
      out = String((error as { stdout?: string }).stdout || error);
    }
    const all = out.split('\n').filter((line) => / error TS/.test(line));
    // tsc stopped for another reason than errors in the code.
    if (all.length === 0 && out !== '') return out;
    const errors = all.filter((line) => codes.test(line.match(/ error (TS\d+)/)?.[1] ?? ''));
    const named = errors.slice(0, 5).map((line) => {
      const version = Number(line.match(/v(\d+)[\\/]/)?.[1]);
      return `${versions[version]?.name}: ${line}`;
    });
    return errors.length ? [`${errors.length} errors`, ...named].join('\n') : '';
  } finally {
    removeFolder(root);
  }
}
