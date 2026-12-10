/**
 * The page's Go examples: each is a gofmt-formatted program that prints what its `logs` say, and
 * every level keeps it so, as the command line checks Go: it builds, draws nothing new from go
 * vet and prints the same in the sandbox.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { refuctorGo } from '../../../src/engine/go/index.ts';
import { LEVELS } from '../../../src/engine/types.ts';
import { GO_EXAMPLES } from '../../../src/examples/go.ts';
import { checkGoFile, differenceOf, findGo } from '../../../src/verify/go/toolchain.ts';
import { finishedCheck, go, goEnv, gofmt, loadGoGrammar } from '../../helpers/go.ts';

beforeAll(loadGoGrammar);

/** The messes each example is built and run as: every level, in both locales. */
const MESSES = LEVELS.flatMap((level) => [
  { level, seed: 1, locale: 'zh' as const },
  { level, seed: 2, locale: 'en' as const },
]);

describe('the Go examples', () => {
  it('are changed at every level, with no transform failing', () => {
    for (const example of GO_EXAMPLES) {
      for (const options of MESSES) {
        const result = refuctorGo(example.code, options);
        if (!result.ok) throw new Error(`${example.id}: ${result.error.message}`);
        expect(result.code, `${example.id} ${options.level}`).not.toBe(example.code);
        expect(result.runs.filter((run) => run.dropped)).toEqual([]);
      }
    }
  });
});

describe.runIf(go)('the Go examples with Go', () => {
  it.each(GO_EXAMPLES.map((example) => [example.id, example] as const))(
    '%s prints what it says, and does at every level',
    async (id, example) => {
      const found = findGo(go, goEnv());
      if (!found.ok) throw new Error('go does not run');
      const check = async (code: string) =>
        finishedCheck(
          await checkGoFile(
            found.toolchain,
            { name: 'main.go', code },
            { run: true, runTimeoutMs: 30_000, env: goEnv() },
          ),
        );
      expect(gofmt(example.code)).toBe(example.code);
      const original = await check(example.code);
      expect(original.vet).toEqual({ ok: true, findings: {} });
      expect(original.run).toEqual({
        ok: true,
        exitCode: 0,
        stdout: (example.logs ?? []).map((line) => `${line}\n`).join(''),
        stderr: '',
      });
      for (const options of MESSES) {
        const result = refuctorGo(example.code, options);
        if (!result.ok) throw new Error(result.error.message);
        expect(gofmt(result.code), `${id} ${options.level}`).toBe(result.code);
        const changed = await check(result.code);
        expect(differenceOf(original, changed), result.code).toBeUndefined();
      }
    },
    // Nine builds for the host, nine for wasip1 and nine vets, on a machine that may be busy.
    420_000,
  );
});
