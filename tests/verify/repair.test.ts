import * as t from '@babel/types';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { type FileResult, refuctorProject, TRANSFORM_IDS } from '../../src/engine/index.ts';
import { TRANSFORMS } from '../../src/engine/transforms/index.ts';
import { CheckCut } from '../../src/verify/blame.ts';
import { type Check, repairProject, type Step } from '../../src/verify/repair.ts';
import { SHOP } from '../helpers/shop.ts';

const OPTIONS = { level: 'contractor', seed: 7, locale: 'en' } as const;
const original = new Map(SHOP.map((f) => [f.path, f.code]));

const codeOf = (files: readonly FileResult[], path: string) => {
  const file = files.find((f) => f.path === path);
  return file && file.status !== 'deleted' ? file.code : undefined;
};

/** A check that counts its calls and fails when `fails` says so. */
function counting(fails: (files: readonly FileResult[], call: number) => boolean) {
  let calls = 0;
  const check: Check<string> = async (files) => (fails(files, ++calls) ? 'failed' : undefined);
  return { check, calls: () => calls };
}

describe('repairProject', () => {
  afterEach(() => vi.restoreAllMocks());

  it('checks the original, then the new version, and stops when both pass', async () => {
    const { check, calls } = counting(() => false);
    const steps: Step[] = [];
    const repaired = await repairProject(SHOP, OPTIONS, check, (step) => steps.push(step));
    expect(repaired).toMatchObject({ kind: 'passed', blamed: [] });
    expect(calls()).toBe(2);
    expect(steps).toEqual([{ kind: 'original' }, { kind: 'refuctored', blamed: [] }]);
  });

  it('gives up at once when the original fails', async () => {
    const { check, calls } = counting(() => true);
    expect(await repairProject(SHOP, OPTIONS, check)).toEqual({
      kind: 'baseline',
      failure: 'failed',
    });
    expect(calls()).toBe(1);
  });

  it('blames nothing when the original stops passing', async () => {
    const { check } = counting((_, call) => call > 1);
    expect(await repairProject(SHOP, OPTIONS, check)).toMatchObject({ kind: 'unstable' });
  });

  it('checks the new version once more after the original ran again, and blames nothing', async () => {
    // A check that leaves out what the original does differently in its runs learns from them.
    let runs = 0;
    let learned = false;
    const check: Check<string> = async (_, again) => {
      runs++;
      learned ||= again === true;
      return runs === 1 || learned ? undefined : 'failed';
    };
    expect(await repairProject(SHOP, OPTIONS, check)).toMatchObject({ kind: 'passed', blamed: [] });
    expect(runs).toBe(4);
  });

  it('finds the one transform in the one file that fails the check', async () => {
    const detour = TRANSFORMS['boolean-detour'];
    const run = detour.run.bind(detour);
    vi.spyOn(detour, 'run').mockImplementation((ctx) => {
      const changes = run(ctx);
      if (ctx.path !== 'src/math.js') return changes;
      ctx.file.program.body.push(t.expressionStatement(t.stringLiteral('marker')));
      return changes + 1;
    });
    const marked = (files: readonly FileResult[]) =>
      files.some((f) => f.status !== 'deleted' && /['"]marker['"]/.test(f.code));
    const { check, calls } = counting(marked);
    const steps: Step[] = [];
    const repaired = await repairProject(SHOP, OPTIONS, check, (step) => steps.push(step));

    if (repaired.kind !== 'passed') throw new Error(repaired.kind);
    expect(repaired.blamed).toEqual([{ path: 'src/math.js', id: 'boolean-detour' }]);
    expect(repaired.result.droppedIn).toEqual([
      { path: 'src/math.js', id: 'boolean-detour', reason: 'asked' },
    ]);
    // The other transforms still run in that file.
    expect(codeOf(repaired.result.files, 'src/math.js')).not.toBe(original.get('src/math.js'));
    const suspects = (steps.find((s) => s.kind === 'probe') as { left: number }).left;
    expect(calls()).toBeLessThanOrEqual(5 + Math.ceil(Math.log2(suspects)));
  });

  it('blames a moved file under the path it came from', async () => {
    const legacy = { level: 'legacy', locale: 'en' } as const;
    const seed = [1, 2, 3, 4, 5, 6, 7, 8].find((s) =>
      refuctorProject(SHOP, { ...legacy, seed: s }).files.some(
        (f) => f.status === 'moved' && f.from === 'src/text.js',
      ),
    );
    if (seed === undefined) throw new Error('src/text.js never moves');
    const { check } = counting((files) => !files.some((f) => f.path === 'src/text.js'));
    const repaired = await repairProject(SHOP, { ...legacy, seed }, check);
    if (repaired.kind !== 'passed') throw new Error(repaired.kind);
    expect(repaired.blamed).toEqual([{ path: 'src/text.js', id: 'move-files' }]);
  });

  it('calls a failing version that changes nothing unstable, not a transform', async () => {
    // The new version fails, the original passes once more, and the new version fails again.
    const { check } = counting((_, call) => call === 2 || call === 4);
    const nothing = { ...OPTIONS, skip: TRANSFORM_IDS };
    expect(await repairProject(SHOP, nothing, check)).toMatchObject({ kind: 'unstable' });
  });

  it('stops at a check that did not finish, blames nothing for it, and keeps how the version failed', async () => {
    // The new version fails, the original passes once more, the new version fails again, and the
    // first probe of the halving does not finish.
    const cutAt = (call: number) => {
      let calls = 0;
      const check: Check<string> = async () => {
        calls++;
        if (calls === call) throw new CheckCut('go build ran out of time');
        return calls === 2 || calls === 4 ? `failed ${calls}` : undefined;
      };
      return check;
    };
    const cut = 'go build ran out of time';
    expect(await repairProject(SHOP, OPTIONS, cutAt(5))).toEqual({
      kind: 'cut',
      cut,
      failure: 'failed 4',
    });
    // The original, checked once more after the new version failed.
    expect(await repairProject(SHOP, OPTIONS, cutAt(3))).toEqual({
      kind: 'cut',
      cut,
      failure: 'failed 2',
    });
    // The new version, before anything was known of it.
    expect(await repairProject(SHOP, OPTIONS, cutAt(2))).toEqual({ kind: 'cut', cut });
    // The original, the first time: there is nothing to compare with.
    expect(await repairProject(SHOP, OPTIONS, cutAt(1))).toEqual({
      kind: 'baseline',
      failure: cut,
    });
  });

  it('stops blaming when every change fails, as a snapshot of the source would', async () => {
    const changed = (files: readonly FileResult[]) =>
      files.some((f) => f.status !== 'deleted' && f.code !== original.get(f.path));
    const { check } = counting(changed);
    const repaired = await repairProject(SHOP, OPTIONS, check);
    expect(repaired.kind).toBe('failing');
    if (repaired.kind === 'failing') expect(repaired.blamed).toHaveLength(16);
  });
});
