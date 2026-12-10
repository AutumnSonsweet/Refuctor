import { expect, describe as group, it } from 'vitest';
import { LEVELS, refuctor } from '../../src/engine/index.ts';
import { toJavaScript } from '../../src/engine/strip.ts';
import { type RefuctorOptions, TRANSFORM_IDS } from '../../src/engine/types.ts';
import { JAVASCRIPT_EXAMPLES } from '../../src/examples/javascript.ts';
import { TYPESCRIPT_EXAMPLES } from '../../src/examples/typescript.ts';
import { planFor } from '../../src/verify/inputs.ts';
import { runPlan } from '../../src/verify/run.ts';
import { survey } from '../../src/verify/survey.ts';
import type { FixedCall, Plan, RunResult } from '../../src/verify/types.ts';
import { createVerifier, type Refuctored, type Services } from '../../src/verify/verifier.ts';
import { nodeRealm } from '../helpers/realm.ts';

const BUDGET = 3000;
const OPTIONS: RefuctorOptions = { level: 'contractor', seed: 1, locale: 'zh' };

async function nodeRun(code: string, plan: Plan): Promise<RunResult> {
  const started = performance.now();
  const trace = await runPlan(code, plan, nodeRealm(plan.mode));
  return { ok: true, trace, ms: performance.now() - started };
}

function nodeServices(
  overrides: Partial<Services> = {},
): Services & { counts: Record<string, number> } {
  const counts: Record<string, number> = { refuctor: 0, survey: 0, run: 0 };
  return {
    counts,
    refuctor: async (source, options) => {
      counts.refuctor = (counts.refuctor ?? 0) + 1;
      return refuctor(source, options);
    },
    survey: async (source) => {
      counts.survey = (counts.survey ?? 0) + 1;
      return survey(source);
    },
    run: async (code, plan) => {
      counts.run = (counts.run ?? 0) + 1;
      return nodeRun(code, plan);
    },
    ...overrides,
  };
}

function first(source: string, options = OPTIONS): Refuctored {
  const result = refuctor(source, options);
  if (!result.ok) throw new Error(result.error.message);
  return result;
}

const signal = new AbortController().signal;

group('verifier', () => {
  it('passes every example with its own test cases', async () => {
    const verifier = createVerifier(nodeServices(), BUDGET);
    for (const example of JAVASCRIPT_EXAMPLES) {
      const fixed: FixedCall[] = example.cases.map((c) => ({ call: c.call, args: c.args }));
      const out = await verifier.verify(example.code, OPTIONS, fixed, first(example.code), signal);
      expect(out.verdict, example.id).toMatchObject({
        kind: 'same',
        complete: true,
        cases: fixed.length,
      });
      expect(out.blamed).toEqual([]);
    }
  });

  it('blames the transform that changed behaviour and leaves it out', async () => {
    const source = 'export function add(a, b) {\n  const sum = a + b;\n  return sum;\n}';
    // A stand-in bug: whenever useless-ops runs, addition turns into subtraction.
    const broken = (options: RefuctorOptions) => {
      const result = refuctor(source, options);
      if (!result.ok || options.skip?.includes('useless-ops')) return result;
      return { ...result, code: result.code.replace(/ \+ /g, ' - ') };
    };
    const services = nodeServices({ refuctor: async (_, options) => broken(options) });
    const verifier = createVerifier(services, BUDGET);
    const start = broken(OPTIONS);
    if (!start.ok) throw new Error('parse');
    const out = await verifier.verify(source, OPTIONS, [], start, signal);
    expect(out.blamed).toEqual(['useless-ops']);
    expect(out.verdict.kind).toBe('same');
    expect(out.result.code).toContain('+');
    expect(out.result.runs.find((r) => r.id === 'useless-ops')?.dropped).toBe(true);
  });

  it('blames a transform that makes the code hang', async () => {
    const source = 'export function inc(n) {\n  const next = n + 1;\n  return next;\n}';
    // A stand-in bug: whenever useless-ops runs, the code never finishes a call.
    const broken = (options: RefuctorOptions) => {
      const result = refuctor(source, options);
      if (!result.ok || options.skip?.includes('useless-ops')) return result;
      return { ...result, code: `${result.code}\n/* hangs */` };
    };
    const services = nodeServices({
      refuctor: async (_, options) => broken(options),
      run: async (code, plan) => {
        const run = await nodeRun(code, plan);
        if (!code.includes('/* hangs */') || !run.ok) return run;
        return { ok: true, trace: { ...run.trace, calls: [], cut: true }, ms: BUDGET };
      },
    });
    const verifier = createVerifier(services, BUDGET);
    const start = broken(OPTIONS);
    if (!start.ok) throw new Error('parse');
    const out = await verifier.verify(source, OPTIONS, [], start, signal);
    expect(out.blamed).toEqual(['useless-ops']);
    expect(out.verdict).toMatchObject({ kind: 'same', complete: true });
  });

  it('reuses the original run for another seed of the same code', async () => {
    const source = JAVASCRIPT_EXAMPLES.find((e) => e.id === 'cart')?.code as string;
    const services = nodeServices();
    const verifier = createVerifier(services, BUDGET);
    await verifier.verify(source, OPTIONS, [], first(source), signal);
    await verifier.verify(
      source,
      { ...OPTIONS, seed: 2 },
      [],
      first(source, { ...OPTIONS, seed: 2 }),
      signal,
    );
    expect(services.counts.survey).toBe(1);
    expect(services.counts.run).toBe(3);
  });

  it('says why it could not check', async () => {
    const verifier = createVerifier(nodeServices(), BUDGET);
    const cases: [string, string][] = [
      ["import x from 'y';\nexport function f() { return x; }", 'imports'],
      ['const node = document.body;\nfunction f() { return node; }', 'load-error'],
      ['var a = 1;\nvar b = a + 1;', 'no-entries'],
      ['export class Shape {\n  area() {\n    return 0;\n  }\n}', 'no-entries'],
    ];
    for (const [source, reason] of cases) {
      const out = await verifier.verify(source, OPTIONS, [], first(source), signal);
      expect(out.verdict, source).toMatchObject({ kind: 'unverifiable', reason });
    }
  });

  it('checks CommonJS and an anonymous default export by calling them', async () => {
    const verifier = createVerifier(nodeServices(), BUDGET);
    const sources = [
      'export default function (a, b) {\n  const sum = a + b;\n  return sum * 2;\n}',
      'export default (xs) => xs.filter((x) => x > 1).length;',
      'module.exports = function (xs) {\n  return xs.length + 1;\n};',
      'function total(xs) {\n  let s = 0;\n  for (const x of xs) s += x;\n  return s;\n}\nmodule.exports = { total };',
      "function twice(n) {\n  return n * 2;\n}\nif (typeof module !== 'undefined') module.exports = twice;",
    ];
    for (const source of sources) {
      const out = await verifier.verify(source, OPTIONS, [], first(source), signal);
      expect(out.verdict, source).toMatchObject({ kind: 'same', complete: true });
      expect(out.verdict.kind === 'same' && out.verdict.calls, source).toBeGreaterThan(0);
    }
  });

  it('compares what a script prints while loading', async () => {
    const source = "console.log('Hello, World!');";
    const verifier = createVerifier(nodeServices(), BUDGET);
    const out = await verifier.verify(
      source,
      { ...OPTIONS, level: 'intern' },
      [],
      first(source),
      signal,
    );
    expect(out.verdict).toMatchObject({ kind: 'same', calls: 0, loadLogs: 1 });
  });

  it('checks code that draws on crypto and the clock', async () => {
    const source = `export function stamp(prefix) {
  const bytes = crypto.getRandomValues(new Uint8Array(2));
  return [prefix, crypto.randomUUID(), bytes[0], performance.now(), Date.now()];
}`;
    const verifier = createVerifier(nodeServices(), BUDGET);
    const out = await verifier.verify(source, OPTIONS, [], first(source), signal);
    expect(out.verdict).toMatchObject({ kind: 'same', complete: true });
  });

  it('calls code that does not repeat itself unverifiable instead of blaming transforms', async () => {
    const source = `export function tick(n) {
  globalThis.refuctorTicks = (globalThis.refuctorTicks ?? 0) + 1;
  return n + globalThis.refuctorTicks;
}`;
    try {
      const verifier = createVerifier(nodeServices(), BUDGET);
      const out = await verifier.verify(source, OPTIONS, [], first(source), signal);
      expect(out.verdict).toMatchObject({ kind: 'unverifiable', reason: 'unstable' });
      expect(out.blamed).toEqual([]);
    } finally {
      Reflect.deleteProperty(globalThis, 'refuctorTicks');
    }
  });

  it('leaves out the calls the original makes differently, and says how many', async () => {
    // tick counts every call to it in this process, so no two runs agree on what it returns.
    const source = `export function tick(n) {
  globalThis.refuctorTicks = (globalThis.refuctorTicks ?? 0) - -1;
  return [n, globalThis.refuctorTicks];
}
export function add(a, b) {
  const sum = a + b;
  return sum;
}
export function twice(n) {
  return n * 2;
}`;
    // A stand-in bug: whenever useless-ops runs, addition turns into subtraction.
    const broken = (options: RefuctorOptions) => {
      const result = refuctor(source, options);
      if (!result.ok || options.skip?.includes('useless-ops')) return result;
      return { ...result, code: result.code.replace(/ \+ /g, ' - ') };
    };
    try {
      for (const bug of [false, true]) {
        const services = nodeServices(bug ? { refuctor: async (_, o) => broken(o) } : {});
        const verifier = createVerifier(services, BUDGET);
        const start = bug ? broken(OPTIONS) : refuctor(source, OPTIONS);
        if (!start.ok) throw new Error('parse');
        const out = await verifier.verify(source, OPTIONS, [], start, signal);
        expect(out.blamed).toEqual(bug ? ['useless-ops'] : []);
        if (out.verdict.kind !== 'same') throw new Error(JSON.stringify(out.verdict));
        const surveyed = survey(source);
        const ticks = surveyed.ok ? planFor(surveyed).callsPerEntry : 0;
        expect(out.verdict.masked).toBe(ticks);
        expect(out.verdict.calls).toBe(ticks * 2);
      }
    } finally {
      Reflect.deleteProperty(globalThis, 'refuctorTicks');
    }
  });

  /**
   * Services whose runs give jitter's calls what `flip` says for the run, counted from 1 in the
   * order the runs start, and that take the budget's whole time, so a cut run is no hang.
   */
  function flipping(
    source: string,
    flip: (run: number, code: string) => boolean,
    extra: Partial<Services> = {},
    cutAfter?: number,
  ): Services {
    let runs = 0;
    return nodeServices({
      run: async (code, plan) => {
        const n = ++runs;
        const done = await nodeRun(code, plan);
        if (!done.ok) return done;
        const value = flip(n, code);
        const calls = done.trace.calls.map((call) =>
          call.entry === 'jitter'
            ? { ...call, result: JSON.stringify({ o: [['ok', value]] }) }
            : call,
        );
        const cut = cutAfter !== undefined && code !== source;
        const trace = cut
          ? { ...done.trace, calls: calls.slice(0, cutAfter), cut: true as const }
          : { ...done.trace, calls };
        return { ok: true, trace, ms: BUDGET };
      },
      ...extra,
    });
  }

  const JITTER = `export function jitter(n) {
  return n > 0;
}
export function add(a, b) {
  const sum = a + b;
  return sum;
}`;

  it('masks a call that agreed with itself twice by chance once it differs, and still blames', async () => {
    // A stand-in bug: whenever useless-ops runs, addition turns into subtraction.
    const broken = (options: RefuctorOptions) => {
      const result = refuctor(JITTER, options);
      if (!result.ok || options.skip?.includes('useless-ops')) return result;
      return { ...result, code: result.code.replace(/ \+ /g, ' - ') };
    };
    // The original's first three runs agree on jitter; from the fourth run on it says otherwise.
    const services = flipping(JITTER, (n) => n >= 4, { refuctor: async (_, o) => broken(o) });
    const start = broken(OPTIONS);
    if (!start.ok) throw new Error('parse');
    const out = await createVerifier(services, BUDGET).verify(JITTER, OPTIONS, [], start, signal);
    expect(out.blamed).toEqual(['useless-ops']);
    const surveyed = survey(JITTER);
    const jitters = surveyed.ok ? planFor(surveyed).callsPerEntry : 0;
    expect(out.verdict).toMatchObject({ kind: 'same', masked: jitters });
  });

  it('calls the code unstable, not different, when no version without transforms matches', async () => {
    // Runs in order: the original, the new version, the original again to mask, then (with a
    // transform to blame) the version with none in, then the original once more. jitter says
    // otherwise only in the runs `odd` names, which the original's own runs agree around.
    for (const [kept, odd] of [
      [[], [2]],
      [['useless-ops'], [2, 4]],
    ] as const) {
      const options = {
        ...OPTIONS,
        skip: TRANSFORM_IDS.filter((id) => !(kept as readonly string[]).includes(id)),
      };
      const services = flipping(JITTER, (n) => (odd as readonly number[]).includes(n));
      const verifier = createVerifier(services, BUDGET);
      const out = await verifier.verify(JITTER, options, [], first(JITTER, options), signal);
      expect(out.verdict, kept.join()).toEqual({ kind: 'unverifiable', reason: 'unstable' });
      expect(out.blamed).toEqual([]);
    }
  });

  it('counts masked calls against the calls compared, not all the original made', async () => {
    // jitter, half of the calls, differs from the first run in every later one; the new version
    // is cut after three calls, two of them jitter's.
    const services = flipping(JITTER, (n) => n > 1, {}, 3);
    const out = await createVerifier(services, BUDGET).verify(
      JITTER,
      OPTIONS,
      [],
      first(JITTER),
      signal,
    );
    expect(out.verdict).toEqual({ kind: 'unverifiable', reason: 'unstable' });
  });

  it('compares no call the host refused something, and says how many there were', async () => {
    // save is refused the file it would write: what it printed first is not compared, nor is
    // what the refusal makes of it.
    const save = [
      'export function save(rows) {',
      "  console.log(String(rows).split('').join(','));",
      "  throw Object.assign(new Error('denied'), { code: 'ERR_ACCESS_DENIED' });",
      '}',
    ].join('\n');
    const others = 'export function add(a, b) {\n  return a + b;\n}\n';
    const semicolons = (source: string) => async (_: string, options: RefuctorOptions) => {
      const result = refuctor(source, options);
      return result.ok
        ? { ...result, code: result.code.replace("join(',')", "join(';')") }
        : result;
    };
    const mixed = `${save}\n${others}`;
    const services = nodeServices({ refuctor: semicolons(mixed) });
    const start = await services.refuctor(mixed, OPTIONS, signal);
    if (!start.ok) throw new Error('parse');
    const out = await createVerifier(services, BUDGET).verify(mixed, OPTIONS, [], start, signal);
    expect(out.blamed).toEqual([]);
    expect(out.verdict).toMatchObject({ kind: 'same', refused: expect.any(Number) });
    if (out.verdict.kind === 'same') expect(out.verdict.masked).toBeUndefined();

    const alone = createVerifier(nodeServices({ refuctor: semicolons(save) }), BUDGET);
    const begun = await semicolons(save)(save, OPTIONS);
    if (!begun.ok) throw new Error('parse');
    const refused = await alone.verify(save, OPTIONS, [], begun, signal);
    expect(refused.verdict).toEqual({ kind: 'unverifiable', reason: 'refused' });
  });

  it('leaves the global object as it found it, even with runs at once', async () => {
    const source = 'export function f(a) { console.log(a); return Math.random() + Date.now(); }';
    const saved = [console.log, Math.random, Date, crypto.randomUUID, performance.now];
    const surveyed = survey(source);
    if (!surveyed.ok) throw new Error(surveyed.reason);
    const plan = planFor(surveyed);
    await Promise.all([nodeRun(source, plan), nodeRun(source, plan), nodeRun(source, plan)]);
    expect([console.log, Math.random, Date, crypto.randomUUID, performance.now]).toEqual(saved);
    expect(Object.hasOwn(crypto, 'randomUUID')).toBe(false);
  });

  it('reports a stuck original', async () => {
    const services = nodeServices({ run: async () => ({ ok: false, reason: 'stuck' }) });
    const verifier = createVerifier(services, BUDGET);
    const source = 'export function f() { return 1; }';
    const out = await verifier.verify(source, OPTIONS, [], first(source), signal);
    expect(out.verdict).toMatchObject({ kind: 'unverifiable', reason: 'stuck' });
  });

  it('cannot check against an original whose process died', async () => {
    const services = nodeServices({ run: async () => ({ ok: false, reason: 'died' }) });
    const verifier = createVerifier(services, BUDGET);
    const source = 'export function f() { return 1; }';
    const out = await verifier.verify(source, OPTIONS, [], first(source), signal);
    expect(out.verdict).toMatchObject({ kind: 'unverifiable', reason: 'died' });
  });
});

group('verifier for TypeScript', () => {
  /** The page's TypeScript services, run in Node: types are stripped before each run. */
  const typed = (): Services => ({
    refuctor: async (source, options) => refuctor(source, options, 'typescript'),
    survey: async (source) => survey(source, { language: 'typescript' }),
    run: async (code, plan) => {
      const stripped = toJavaScript(code);
      if (!stripped.ok) throw new Error(stripped.problem);
      return nodeRun(stripped.code, plan);
    },
  });
  const firstTyped = (source: string, options = OPTIONS): Refuctored => {
    const result = refuctor(source, options, 'typescript');
    if (!result.ok) throw new Error(result.error.message);
    return result;
  };

  it('passes every example with its own test cases', async () => {
    const verifier = createVerifier(typed(), BUDGET);
    for (const level of LEVELS)
      for (const example of TYPESCRIPT_EXAMPLES) {
        const options = { ...OPTIONS, level };
        const fixed: FixedCall[] = example.cases.map((c) => ({ call: c.call, args: c.args }));
        const out = await verifier.verify(
          example.code,
          options,
          fixed,
          firstTyped(example.code, options),
          signal,
        );
        expect(out.verdict, `${example.id} at ${level}`).toMatchObject({ kind: 'same' });
        expect(out.blamed).toEqual([]);
      }
  });

  it('says what it could not turn into JavaScript', async () => {
    const source =
      'namespace Units {\n  export const cm = 1;\n}\nexport function f() {\n  return 1;\n}';
    const verifier = createVerifier(typed(), BUDGET);
    const out = await verifier.verify(source, OPTIONS, [], firstTyped(source), signal);
    expect(out.verdict).toEqual({
      kind: 'unverifiable',
      reason: 'untranslatable',
      construct: 'namespace',
    });
  });
});
