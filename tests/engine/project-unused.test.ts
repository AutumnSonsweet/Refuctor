/**
 * What a project's configs say of names nobody reads: noUnusedLocals and noUnusedParameters,
 * through every config they extend. project-vite.test.ts checks a project that refuses them.
 */
import { describe, expect, it } from 'vitest';
import { unusedChecks } from '../../src/engine/project/unused-checks.ts';

const BOTH = ['noUnusedLocals', 'noUnusedParameters'];

/** What the configs, by path, refuse of names nobody reads, in TypeScript and JavaScript files. */
function checks(configs: Record<string, object | string>) {
  const texts = new Map(
    Object.entries(configs).map(([path, config]) => [
      path,
      typeof config === 'string' ? config : JSON.stringify(config),
    ]),
  );
  const { typescript, javascript } = unusedChecks(texts);
  return { typescript: [...typescript].sort(), javascript: [...javascript].sort() };
}

describe('what a project says of names nobody reads', () => {
  it('reads the two options where a config sets them', () => {
    expect(checks({ 'tsconfig.json': { compilerOptions: { strict: true } } })).toEqual({
      typescript: [],
      javascript: [],
    });
    expect(checks({ 'tsconfig.json': { compilerOptions: { noUnusedLocals: true } } })).toEqual({
      typescript: ['noUnusedLocals'],
      javascript: [],
    });
    const checkJs = { compilerOptions: { noUnusedParameters: true, checkJs: true } };
    expect(checks({ 'jsconfig.json': checkJs })).toEqual({
      typescript: ['noUnusedParameters'],
      javascript: ['noUnusedParameters'],
    });
    const tools = { compilerOptions: { noUnusedLocals: true } };
    expect(
      checks({
        'tsconfig.json': { compilerOptions: { noUnusedLocals: false } },
        'tools/tsconfig.lint.json': tools,
      }).typescript,
    ).toEqual(['noUnusedLocals']);
  });

  it('reads them through every config a config extends, its own options last', () => {
    const strict = { compilerOptions: { noUnusedLocals: true, noUnusedParameters: true } };
    expect(
      checks({
        'app/tsconfig.json': { extends: '../configs/strict' },
        'configs/strict.json': strict,
      }).typescript,
    ).toEqual(BOTH);
    const own = { extends: './configs/strict.json', compilerOptions: { noUnusedLocals: false } };
    expect(checks({ 'tsconfig.json': own, 'configs/strict.json': strict }).typescript).toEqual([
      'noUnusedParameters',
    ]);
    const several = { extends: ['./configs/strict.json', './configs/loose.json'] };
    const loose = { compilerOptions: { noUnusedParameters: false } };
    expect(
      checks({
        'tsconfig.json': several,
        'configs/strict.json': strict,
        'configs/loose.json': loose,
      }).typescript,
    ).toEqual(['noUnusedLocals']);
    const node = { compilerOptions: { strict: true } };
    expect(
      checks({
        'tsconfig.json': { extends: '@tsconfig/node22/tsconfig.json' },
        'node_modules/@tsconfig/node22/tsconfig.json': node,
      }).typescript,
    ).toEqual([]);
  });

  it('counts both as on where it cannot read what a config says', () => {
    // A package's config the project does not hold: @tsconfig/strictest sets both.
    const strictest = { extends: '@tsconfig/strictest/tsconfig.json' };
    expect(checks({ 'tsconfig.json': strictest }).typescript).toEqual(BOTH);
    expect(checks({ 'tsconfig.json': '{ not json' }).typescript).toEqual(BOTH);
    expect(checks({ 'tsconfig.json': { extends: './tsconfig.json' } }).typescript).toEqual(BOTH);
    expect(checks({ 'tsconfig.json': { extends: './missing.json' } }).typescript).toEqual(BOTH);
  });

  it('leaves out configs that check no file of their own, and those of packages', () => {
    const shell = {
      files: [],
      references: [{ path: './tsconfig.app.json' }],
      compilerOptions: { noUnusedLocals: true },
    };
    expect(
      checks({ 'tsconfig.json': shell, 'tsconfig.app.json': { include: ['src'] } }).typescript,
    ).toEqual([]);
    const installed = { compilerOptions: { noUnusedLocals: true } };
    expect(checks({ 'node_modules/a/tsconfig.json': installed }).typescript).toEqual([]);
  });
});
