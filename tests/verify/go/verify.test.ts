/**
 * The check of a single Go file, with a made-up engine and toolchain: which runs it compares,
 * and the transform it blames when the new version differs.
 */
import { describe, expect, it } from 'vitest';
import type { RefuctorOptions, TransformId } from '../../../src/engine/types.ts';
import type { SandboxRun } from '../../../src/verify/go/sandbox.ts';
import type { GoCheck, GoCut } from '../../../src/verify/go/toolchain.ts';
import { type GoServices, verifyGo } from '../../../src/verify/go/verify.ts';
import type { Step } from '../../../src/verify/repair.ts';
import type { Refuctored } from '../../../src/verify/verifier.ts';

const OPTIONS: RefuctorOptions = { level: 'legacy', seed: 1, locale: 'en' };

/** Three transforms, each of which adds its letter to the source unless it is skipped. */
const LETTERS: [TransformId, string][] = [
  ['comments', 'a'],
  ['arrow-code', 'b'],
  ['dead-code', 'c'],
];

function refuctor(source: string, options: RefuctorOptions): Refuctored & { ok: true } {
  const skip = options.skip ?? [];
  let code = source;
  const runs = LETTERS.map(([id, letter]) => {
    if (skip.includes(id)) return { id, changes: 0, dropped: true as const };
    code += letter;
    return { id, changes: 1 };
  });
  return { ok: true, code, mode: 'module', runs };
}

const finished = (stdout: string): SandboxRun => ({ ok: true, exitCode: 0, stdout, stderr: '' });

/**
 * A toolchain that reads the code: `!` does not build, each `v` is a go vet finding, and the
 * program prints what `print` makes of the code, or runs for `run` to say how.
 */
function services(
  print: (code: string, time: number) => string = () => 'hi\n',
  run?: (code: string) => GoCheck['run'] | undefined,
) {
  const asked: { code: string; run: boolean; twice?: boolean }[] = [];
  let time = 0;
  const go: GoServices = {
    refuctor: (source, options) => refuctor(source, options),
    check: async (code, how) => {
      asked.push({ code, ...how });
      if (code.includes('!')) return { build: { ok: false, output: '# p\n./a.go:1: oops' } };
      const findings: Record<string, number> = code.includes('v')
        ? { printf: code.split('v').length - 1 }
        : {};
      const check: GoCheck = { build: { ok: true }, vet: { ok: true, findings } };
      if (!how.run) return check;
      const ran = run ? run(code) : finished(print(code, time++));
      if (!ran) return check;
      return how.twice && ran.ok
        ? { ...check, run: ran, again: finished(print(code, time++)) }
        : { ...check, run: ran };
    },
  };
  return { go, asked };
}

const verify = (source: string, go: GoServices, calls = true, onStep?: (step: Step) => void) =>
  verifyGo(source, OPTIONS, refuctor(source, OPTIONS), go, { calls, name: 'main.go', onStep });

describe('the check of a Go file', () => {
  it('runs the original twice, then the new version once, and finds them the same', async () => {
    const { go, asked } = services();
    const verified = await verify('S', go);
    expect(verified.verdict).toEqual({ kind: 'same', vet: true, run: 'same' });
    expect(verified.result.code).toBe('Sabc');
    expect(asked).toEqual([
      { code: 'S', run: true, twice: true },
      { code: 'Sabc', run: true },
    ]);
  });

  it('leaves out the transform that changes what the program prints, and keeps the rest', async () => {
    const steps: Step[] = [];
    const { go } = services((code) => (code.includes('b') ? 'ho\n' : 'hi\n'));
    const verified = await verify('S', go, true, (step) => steps.push(step));
    expect(verified.blamed).toEqual(['arrow-code']);
    expect(verified.result.code).toBe('Sac');
    expect(verified.verdict).toEqual({ kind: 'same', vet: true, run: 'same' });
    expect(steps[0]).toEqual({ kind: 'original' });
    expect(steps.at(-1)).toEqual({
      kind: 'refuctored',
      blamed: [{ path: 'main.go', id: 'arrow-code' }],
    });
    expect(steps.some((step) => step.kind === 'probe')).toBe(true);
  });

  it('blames what breaks the build or draws new findings from go vet, runs or not', async () => {
    const { go } = services();
    const broken = (source: string, options: RefuctorOptions) => {
      const result = refuctor(source, options);
      return { ...result, code: result.code.replace('c', 'cv').replace('a', 'a!') };
    };
    const findings: GoServices = { ...go, refuctor: broken };
    const verified = await verifyGo('S', OPTIONS, broken('S', OPTIONS), findings, {
      calls: false,
      name: 'main.go',
    });
    expect(verified.blamed).toEqual(['comments', 'dead-code']);
    expect(verified.result.code).toBe('Sb');
    expect(verified.verdict).toEqual({ kind: 'same', vet: true, run: 'off' });
  });

  it('blames a version that does not finish where the original finished twice', async () => {
    const { go } = services(undefined, (code) =>
      code.includes('c') ? { ok: false, reason: 'timeout', detail: '10000 ms' } : finished('hi\n'),
    );
    const verified = await verify('S', go);
    expect(verified.blamed).toEqual(['dead-code']);
  });

  it('compares builds and go vet only, when the runs tell nothing', async () => {
    // A program that prints the time, which differs from run to run.
    const unstable = services((_, time) => `${time}\n`);
    expect((await verify('S', unstable.go)).verdict).toEqual({
      kind: 'same',
      vet: true,
      run: 'unstable',
    });
    expect(unstable.asked.slice(1).every((check) => !check.run)).toBe(true);

    const library = services(undefined, () => undefined);
    expect((await verify('S', library.go)).verdict).toMatchObject({ run: 'library' });

    const slow = services(undefined, () => ({ ok: false, reason: 'timeout', detail: '10000 ms' }));
    expect((await verify('S', slow.go)).verdict).toMatchObject({
      run: { failed: 'timeout', detail: '10000 ms' },
    });

    const off = services();
    expect((await verify('S', off.go, false)).verdict).toMatchObject({ run: 'off' });
    expect(off.asked.every((check) => !check.run)).toBe(true);
  });

  it('asks go vet nothing of the new version where it could not look at the original', async () => {
    const { go } = services();
    const vetless: GoServices = {
      ...go,
      check: async (code, how) => {
        const check = await go.check(code, how);
        return code === 'vS' ? { ...check, vet: { ok: false, output: 'vet: crashed' } } : check;
      },
    };
    const verified = await verify('vS', vetless);
    expect(verified.blamed).toEqual([]);
    expect(verified.verdict).toEqual({ kind: 'same', vet: false, run: 'same' });
  });

  describe('when a go command runs out of time', () => {
    const cut: GoCut = { command: 'go build', ms: 120_000 };
    /** The toolchain of `services`, whose go command runs out of time on `stalls`. */
    function stalling(stalls: string, print?: (code: string) => string) {
      const { go, asked } = services(print);
      const stalled: GoServices = {
        ...go,
        check: async (code, how) => (code === stalls ? { cut } : go.check(code, how)),
      };
      return { go: stalled, asked };
    }

    it('compares nothing with the original', async () => {
      const { go, asked } = stalling('S');
      const verified = await verify('S', go);
      expect(verified.verdict).toEqual({ kind: 'cut', cut });
      expect(verified.result.code).toBe('Sabc');
      expect(asked).toEqual([]);
    });

    it('blames nothing for it on the new version, which is left unchecked', async () => {
      const { go, asked } = stalling('Sabc');
      const verified = await verify('S', go);
      expect(verified).toMatchObject({ verdict: { kind: 'cut', cut }, blamed: [] });
      expect(verified.result.code).toBe('Sabc');
      expect(asked).toHaveLength(1);
    });

    it('stops looking for the change to blame, and says how the new version differs', async () => {
      const { go } = stalling('Sa', (code) => (code.includes('c') ? 'bye\n' : 'hi\n'));
      const verified = await verify('S', go);
      expect(verified.blamed).toEqual([]);
      expect(verified.verdict).toMatchObject({
        kind: 'cut',
        cut,
        differs: { kind: 'run', after: { stdout: 'bye\n' } },
      });
    });
  });

  it('compares nothing with an original that does not build', async () => {
    const { go, asked } = services();
    const verified = await verify('S!', go);
    expect(verified.verdict).toEqual({ kind: 'baseline', output: '# p\n./a.go:1: oops' });
    expect(verified.result.code).toBe('S!abc');
    expect(asked).toHaveLength(1);
  });
});
