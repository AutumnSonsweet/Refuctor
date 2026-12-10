/**
 * The runner under Pyodide, loaded in Node the way the page's worker loads it in the browser: the
 * same files, the same empty list of packages, the same boot code. It must call code the way
 * this machine's CPython does, and keep out of the host's own modules.
 */
import { createHash } from 'node:crypto';
import { readFileSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadPyodide } from 'pyodide';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PYTHON_EXAMPLES } from '../../../src/examples/python.ts';
import { compareRuns } from '../../../src/verify/compare.ts';
import { callsOf, planFor } from '../../../src/verify/inputs.ts';
import { takeTrace } from '../../../src/verify/python/heard.ts';
import { localPython } from '../../../src/verify/python/local.ts';
import { surveyPython } from '../../../src/verify/python/survey.ts';
import { PY_VALUES } from '../../../src/verify/python/values.ts';
import type { FixedCall, Plan, RunMessage, RunResult } from '../../../src/verify/types.ts';
import {
  keptWhole,
  NO_PACKAGES,
  PYODIDE_BOOT,
  PYODIDE_DOWNLOADS,
  PYODIDE_FILES,
  PYODIDE_VERSION,
} from '../../../src/workers/pyodide.ts';
import { SAMPLES } from '../../engine/python/samples.ts';
import { loadGrammar, python } from '../../helpers/python.ts';

const require = createRequire(import.meta.url);
const PYODIDE = dirname(require.resolve('pyodide/package.json'));
const RUNNER = fileURLToPath(new URL('../../../src/verify/python/runner.py', import.meta.url));

const lines = (...rows: string[]) => `${rows.join('\n')}\n`;

it('names the Pyodide that is installed, with the sizes and digests of the files it downloads', () => {
  const pkg = JSON.parse(readFileSync(join(PYODIDE, 'package.json'), 'utf8')) as {
    version: string;
  };
  expect(pkg.version).toBe(PYODIDE_VERSION);
  for (const file of PYODIDE_FILES) expect(statSync(join(PYODIDE, file)).isFile(), file).toBe(true);
  for (const [file, { size, sha256 }] of Object.entries(PYODIDE_DOWNLOADS)) {
    expect(statSync(join(PYODIDE, file)).size, file).toBe(size);
    expect(
      createHash('sha256')
        .update(readFileSync(join(PYODIDE, file)))
        .digest('hex'),
    ).toBe(sha256);
  }
  const lock = JSON.parse(readFileSync(join(PYODIDE, 'pyodide-lock.json'), 'utf8')) as {
    info: unknown;
  };
  expect(JSON.parse(NO_PACKAGES)).toEqual({ info: lock.info, packages: {} });
});

it('takes a kept file only when it is the file itself, and drops one cut short or put in its place', async () => {
  const kept = new Map<string, Response>();
  const cache = {
    match: async (href: string) => kept.get(href)?.clone(),
    delete: async (href: string) => kept.delete(href),
  };
  const stdlib = readFileSync(join(PYODIDE, 'python_stdlib.zip'));
  const headers = { 'content-type': 'application/zip' };
  kept.set('whole', new Response(stdlib, { headers }));
  // As Firefox keeps it when the worker fetching it is stopped.
  kept.set('cut', new Response(stdlib.subarray(0, 131_072), { headers }));
  // As code on the page could put it: as long, and not the same.
  kept.set('other', new Response(new Uint8Array(stdlib.length), { headers }));
  const whole = await keptWhole(cache, 'whole', 'python_stdlib.zip');
  expect(whole?.headers.get('content-type')).toBe('application/zip');
  expect(new Uint8Array((await whole?.arrayBuffer()) ?? [])).toEqual(new Uint8Array(stdlib));
  expect(await keptWhole(cache, 'cut', 'python_stdlib.zip')).toBeUndefined();
  expect(await keptWhole(cache, 'other', 'python_stdlib.zip')).toBeUndefined();
  expect([...kept.keys()]).toEqual(['whole']);
  expect(await keptWhole(cache, 'none', 'python_stdlib.zip')).toBeUndefined();
});

type Serve = (text: string, send: (text: string) => void) => void;

describe('the runner under Pyodide', () => {
  let serve: Serve;
  beforeAll(async () => {
    const pyodide = await loadPyodide({
      lockFileContents: NO_PACKAGES,
      env: { PYTHONHASHSEED: '0' },
      stdout: () => {},
      stderr: () => {},
    });
    pyodide.globals.set('RUNNER_SOURCE', readFileSync(RUNNER, 'utf8'));
    serve = pyodide.runPython(PYODIDE_BOOT) as Serve;
    await loadGrammar();
  }, 120_000);

  /** One run, its messages taken as every Python host takes them. */
  function run(code: string, plan: Plan): RunResult {
    const taker = takeTrace();
    const calls = [...callsOf(plan, PY_VALUES)];
    serve(JSON.stringify({ code, seed: plan.seed, calls }), (text) => {
      taker.take(JSON.parse(text) as RunMessage);
    });
    return taker.result(false, 0);
  }

  /** A plan that makes only the given calls. */
  function fixedPlan(...calls: [string, ...unknown[]][]): Plan {
    const fixed: FixedCall[] = calls.map(([call, ...args]) => ({ call, args }));
    return planFor({ ok: true, mode: 'module', entries: [], strings: [], numbers: [] }, fixed);
  }

  const results = (result: RunResult) => {
    if (!result.ok) throw new Error('the run never loaded');
    return result.trace.calls.map((call) => JSON.parse(call.result) as unknown);
  };

  it('runs coroutines though the host has a loop of its own', () => {
    const code = lines(
      'import asyncio',
      'async def double(x):',
      '    await asyncio.sleep(1)',
      '    return x * 2',
      'def main(x):',
      '    return asyncio.run(double(x))',
    );
    expect(results(run(code, fixedPlan(['main', 21])))).toEqual([{ ok: 42 }]);
  });

  it("keeps the code out of the host's modules, and out of files", () => {
    const code = lines(
      'def host(name):',
      '    __import__(name)',
      'def write():',
      "    open('refuctor-pyodide-test.txt', 'w')",
    );
    const names = ['js', 'pyodide', 'pyodide_js', '_pyodide', 'micropip'];
    const plan = fixedPlan(...names.map((name): [string, string] => ['host', name]), ['write']);
    expect(results(run(code, plan))).toEqual([
      ...names.map(() => ({ threw: 'ModuleNotFoundError' })),
      { threw: 'PermissionError' },
    ]);
  });

  describe.skipIf(!python)('next to CPython', () => {
    const host = localPython(python as string);
    afterAll(() => host.close());

    it('calls the examples and samples the same way', async () => {
      const programs = [
        ...PYTHON_EXAMPLES.map((e) => ({ name: e.id, code: e.code, cases: e.cases })),
        ...Object.entries(SAMPLES).map(([name, code]) => ({ name, code, cases: [] })),
      ];
      for (const { name, code, cases } of programs) {
        const survey = surveyPython(code);
        if (!survey.ok) throw new Error(`${name}: ${survey.reason}`);
        const plan = planFor(
          survey,
          cases.map(({ call, args }) => ({ call, args })),
        );
        const local = await host.run(code, plan);
        if (!local.ok) throw new Error(`${name}: it never loaded`);
        expect(compareRuns(local, run(code, plan), 10_000), name).toBeUndefined();
      }
    }, 120_000);
  });
});
