/**
 * What each of the three loops that blame transforms asks for, in order, against a stand-in
 * engine and check: every version it makes, every check it runs and every step it reports. The
 * snapshots pin down the order of the work, as well as the verdicts it ends in.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  FileResult,
  ProjectFile,
  ProjectResult,
  RefuctorOptions,
  RefuctorResult,
  TransformId,
} from '../../src/engine/types.ts';
import type { GoCheck } from '../../src/verify/go/toolchain.ts';
import { type GoServices, verifyGo } from '../../src/verify/go/verify.ts';
import { repairProject, type Step } from '../../src/verify/repair.ts';
import { survey } from '../../src/verify/survey.ts';
import type { CallTrace, RunResult } from '../../src/verify/types.ts';
import { createVerifier, type Refuctored } from '../../src/verify/verifier.ts';

const project = vi.hoisted(() => ({
  refuctor: undefined as undefined | ((files: readonly ProjectFile[], options: unknown) => unknown),
}));
vi.mock('../../src/engine/index.ts', async (original) => ({
  ...(await original<typeof import('../../src/engine/index.ts')>()),
  refuctorProject: (files: readonly ProjectFile[], options: unknown) =>
    project.refuctor?.(files, options),
}));

const PIPELINE: readonly TransformId[] = [
  'rename-style',
  'comments',
  'arrow-code',
  'useless-ops',
  'dead-code',
];
const OPTIONS: RefuctorOptions = { level: 'contractor', seed: 1, locale: 'en' };
const SOURCE = 'the source';
const signal = new AbortController().signal;

/** The transforms a skip list leaves running, in pipeline order. */
const running = (skip: readonly TransformId[] = []) => PIPELINE.filter((id) => !skip.includes(id));

/**
 * The stand-in engine for one file: a version names the transforms that ran in it, and with all
 * of them left out it is the source itself, as the engine's is.
 */
function fileEngine(log: string[]) {
  return (options: RefuctorOptions): RefuctorResult => {
    const active = running(options.skip);
    log.push(`make without [${(options.skip ?? []).join(', ')}]`);
    return {
      ok: true,
      code: active.length === 0 ? SOURCE : `v:${active.join(',')}`,
      mode: 'module',
      runs: PIPELINE.map((id) =>
        active.includes(id) ? { id, changes: 1 } : { id, changes: 0, dropped: true },
      ),
    };
  };
}

/** Whether a version has a transform running in it: the source has none. */
const has = (code: string, id: TransformId) =>
  code !== SOURCE && code.slice(2).split(',').includes(id);

describe('the verifier of one file', () => {
  const CALLS = 8;
  /**
   * `result(code, call, run)`: what a call returns in a version; `run` counts the original's
   * runs from 0, and is -1 for any other version.
   */
  async function verifyWith(
    result: (code: string, call: number, run: number) => string,
    first?: Refuctored,
  ) {
    const log: string[] = [];
    let originals = 0;
    const make = fileEngine(log);
    const verifier = createVerifier(
      {
        refuctor: async (_, options) => make(options),
        survey: async () => survey('export function f(a) {\n  return a;\n}\n'),
        run: async (code): Promise<RunResult> => {
          const run = code === SOURCE ? originals++ : -1;
          log.push(`run ${code === SOURCE ? `the original (${run + 1})` : code}`);
          const calls: CallTrace[] = Array.from({ length: CALLS }, (_, i) => ({
            entry: 'f',
            args: `[${i}]`,
            result: result(code, i, run),
            logs: [],
            after: `[${i}]`,
          }));
          return { ok: true, trace: { loadLogs: [], calls }, ms: 1 };
        },
      },
      1000,
    );
    const start = first ?? (make(OPTIONS) as Refuctored);
    const out = await verifier.verify(SOURCE, OPTIONS, [], start, signal);
    return { log, verdict: out.verdict, blamed: out.blamed };
  }

  /** Calls that go wrong where a transform runs: `{ id: [call, ...] }`. */
  const breaking = (bad: Partial<Record<TransformId, number[]>>) => (code: string, call: number) =>
    Object.entries(bad).some(([id, calls]) => has(code, id as TransformId) && calls?.includes(call))
      ? 'wrong'
      : `ok ${call}`;

  it('blames the one transform that breaks a call', async () => {
    expect(await verifyWith(breaking({ 'useless-ops': [2] }))).toMatchSnapshot();
  });

  it('blames two transforms, one after the other', async () => {
    expect(await verifyWith(breaking({ 'useless-ops': [2], comments: [5] }))).toMatchSnapshot();
  });

  it('blames the last transform of the pipeline', async () => {
    expect(await verifyWith(breaking({ 'dead-code': [0] }))).toMatchSnapshot();
  });

  it('has no suspect when a version that differs ran no transform', async () => {
    const odd: Refuctored = { code: 'v:', mode: 'module', runs: [] };
    const differs = (code: string, call: number) => (code === 'v:' ? 'odd' : `ok ${call}`);
    expect(await verifyWith(differs, odd)).toMatchSnapshot();
  });

  it('calls an original unstable when most of its calls change from run to run', async () => {
    const unstable = (code: string, call: number, run: number) =>
      code === SOURCE && call > 1 ? `ok ${call} ${run}` : `ok ${call}`;
    expect(await verifyWith(unstable)).toMatchSnapshot();
  });

  it('masks a call the original makes differently, and blames the rest', async () => {
    const flaky = (code: string, call: number, run: number) =>
      call === 7 && run >= 0 ? `ok ${call} ${run}` : breaking({ 'arrow-code': [3] })(code, call);
    expect(await verifyWith(flaky)).toMatchSnapshot();
  });
});

describe('the repair of a project', () => {
  const files = (count: number): ProjectFile[] =>
    Array.from({ length: count }, (_, i) => ({ path: `src/m${i}.js`, code: `// m${i}\n` }));

  /** The stand-in project engine: each file names the transforms that ran in it. */
  function projectEngine(log: string[], { runsDropped = false } = {}) {
    return (input: readonly ProjectFile[], options: unknown): ProjectResult => {
      const skipIn = (options as { skipIn?: Record<string, TransformId[]> }).skipIn ?? {};
      const out = Object.entries(skipIn).flatMap(([path, ids]) => ids.map((id) => `${path}:${id}`));
      log.push(`make without [${out.join(', ')}]`);
      return {
        files: input.map(({ path, code }): FileResult => {
          const active = running(skipIn[path]);
          return active.length === 0
            ? { status: 'unchanged', path, code }
            : { status: 'modified', path, code: `${path}:${active.join(',')}` };
        }),
        runs: PIPELINE.map((id) =>
          runsDropped ? { id, changes: 0, dropped: true } : { id, changes: 1 },
        ),
        droppedIn: [],
        skipped: [],
      };
    };
  }

  /** Whether a transform runs in a file of the version. */
  const runsIn = (version: readonly FileResult[], path: string, id: TransformId) =>
    version.some(
      (f) =>
        f.path === path && f.status === 'modified' && f.code.split(':')[1]?.split(',').includes(id),
    );

  /**
   * `fails(version, again, checks)`: why a check of a version fails, if it does; `again` marks
   * the original's second check, and `checks` counts the checks before this one.
   */
  async function repairWith(
    count: number,
    fails: (version: readonly FileResult[], again: boolean, checks: number) => string | undefined,
    engine: { runsDropped?: boolean } = {},
  ) {
    const log: string[] = [];
    project.refuctor = projectEngine(log, engine) as typeof project.refuctor;
    let checks = 0;
    const out = await repairProject(
      files(count),
      OPTIONS,
      async (version, again) => {
        const original = version.every((f) => f.status === 'unchanged');
        const failure = fails(version, again === true, checks++);
        log.push(
          `check ${original ? 'the original' : 'a version'}${again ? ' again' : ''}: ${failure ?? 'passes'}`,
        );
        return failure;
      },
      (step: Step) => log.push(`step ${JSON.stringify(step)}`),
    );
    const { kind } = out;
    const blamed = 'blamed' in out ? out.blamed.map(({ path, id }) => `${path}:${id}`) : [];
    return { log, kind, blamed };
  }

  beforeEach(() => {
    project.refuctor = undefined;
  });

  const breaking =
    (...pairs: [string, TransformId][]) =>
    (version: readonly FileResult[]) =>
      pairs.some(([path, id]) => runsIn(version, path, id)) ? 'failed' : undefined;

  it('blames the one transform in the one file that fails the check', async () => {
    expect(await repairWith(3, breaking(['src/m1.js', 'useless-ops']))).toMatchSnapshot();
  });

  it('blames two pairs, one after the other', async () => {
    expect(
      await repairWith(3, breaking(['src/m0.js', 'comments'], ['src/m2.js', 'arrow-code'])),
    ).toMatchSnapshot();
  });

  it('blames the last transform of the last file', async () => {
    expect(await repairWith(3, breaking(['src/m2.js', 'dead-code']))).toMatchSnapshot();
  });

  it('calls a failing version with no suspect unstable', async () => {
    const always = (version: readonly FileResult[]) =>
      version.some((f) => f.status !== 'unchanged') ? 'failed' : undefined;
    expect(await repairWith(2, always, { runsDropped: true })).toMatchSnapshot();
  });

  it('calls a project whose original stops passing unstable', async () => {
    const second = (_: readonly FileResult[], again: boolean, checks: number) =>
      again || checks === 1 ? 'failed' : undefined;
    expect(await repairWith(2, second)).toMatchSnapshot();
  });

  it('passes a version that fails once and passes when checked again', async () => {
    const once = (_: readonly FileResult[], __: boolean, checks: number) =>
      checks === 1 ? 'failed' : undefined;
    expect(await repairWith(2, once)).toMatchSnapshot();
  });

  it('stops after sixteen blames when every change fails', async () => {
    const always = (version: readonly FileResult[]) =>
      version.some((f) => f.status !== 'unchanged') ? 'failed' : undefined;
    expect(await repairWith(6, always)).toMatchSnapshot();
  });
});

describe('the check of one Go file', () => {
  /** A check that builds, vets with `vet` findings, and runs to `stdout`, twice if asked. */
  const checked = (stdout: string, vet: Record<string, number> = {}, again = stdout): GoCheck => ({
    build: { ok: true },
    vet: { ok: true, findings: vet },
    run: { ok: true, exitCode: 0, stdout, stderr: '' },
    again: { ok: true, exitCode: 0, stdout: again, stderr: '' },
  });

  /** `check(code, twice)`: what the toolchain tells of a version. */
  async function verifyWith(check: (code: string, twice: boolean) => GoCheck, first?: Refuctored) {
    const log: string[] = [];
    const make = fileEngine(log);
    const services: GoServices = {
      refuctor: (_, options) => make(options),
      check: async (code, { run, twice = false }) => {
        log.push(
          `check ${code === SOURCE ? 'the original' : code}${run ? ' and run' : ''}${twice ? ' twice' : ''}`,
        );
        const result = check(code, twice);
        return run ? result : { build: result.build, ...(result.vet ? { vet: result.vet } : {}) };
      },
    };
    const start = first ?? (make(OPTIONS) as Refuctored);
    const out = await verifyGo(SOURCE, OPTIONS, start, services, {
      calls: true,
      name: 'main.go',
      onStep: (step) => log.push(`step ${JSON.stringify(step)}`),
    });
    return { log, verdict: out.verdict, blamed: out.blamed };
  }

  const breaking =
    (...ids: TransformId[]) =>
    (code: string) =>
      checked(
        ids
          .filter((id) => has(code, id))
          .map((id) => `${id} broke it`)
          .join(';') || 'ok',
      );

  it('blames the one transform that changes what the program prints', async () => {
    expect(await verifyWith(breaking('useless-ops'))).toMatchSnapshot();
  });

  it('blames two transforms, one after the other', async () => {
    expect(await verifyWith(breaking('comments', 'arrow-code'))).toMatchSnapshot();
  });

  it('blames the last transform of the pipeline', async () => {
    expect(await verifyWith(breaking('dead-code'))).toMatchSnapshot();
  });

  it('calls a version that differs with no transform running different', async () => {
    const odd: Refuctored = { code: 'v:', mode: 'module', runs: [] };
    expect(
      await verifyWith((code) => checked(code === 'v:' ? 'odd' : 'ok'), odd),
    ).toMatchSnapshot();
  });

  it('compares only builds and vet when the original prints differently twice', async () => {
    const unstable = (code: string, twice: boolean) =>
      code === SOURCE && twice
        ? checked('first', {}, 'second')
        : checked('anything', has(code, 'arrow-code') ? { printf: 1 } : {});
    expect(await verifyWith(unstable)).toMatchSnapshot();
  });

  it('stops at once when the original does not build', async () => {
    const broken = (): GoCheck => ({ build: { ok: false, output: 'undefined: x' } });
    expect(await verifyWith(broken)).toMatchSnapshot();
  });
});
