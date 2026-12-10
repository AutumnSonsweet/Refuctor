import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { canRunPlans } from '../../src/cli/child-run.ts';
import { FILE_RUNNERS } from '../../src/cli/runners.ts';
import { planOf } from '../helpers/behaviour.ts';

// The code reads no files, so the file need not be there.
const file = join(tmpdir(), 'traced-entry.mjs');

describe.skipIf(!canRunPlans)('the runs of a single file', () => {
  it('load the code at the file, which its stack traces and import.meta.url name', async () => {
    const code = [
      'export function traced(n) {',
      "  const stack = new Error('x').stack;",
      "  const own = import.meta.url.endsWith('/traced-entry.mjs');",
      "  return own && stack.includes('traced-entry.mjs:2') ? 'file' : n;",
      '}',
      '',
    ].join('\n');
    const runner = FILE_RUNNERS.javascript(file);
    if (!runner.ok) throw new Error(runner.missing);
    const result = await runner.run(code, planOf(code), new AbortController().signal);
    runner.close();
    if (!result.ok) throw new Error(result.reason);
    expect(new Set(result.trace.calls.map((call) => call.result))).toEqual(
      new Set(['{"o":[["ok","file"]]}']),
    );
  }, 30_000);
});
