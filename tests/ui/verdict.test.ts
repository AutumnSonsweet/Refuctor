import { expect, it } from 'vitest';
import { verdictDetail } from '../../src/ui/report.ts';
import { EN_STRINGS } from '../../src/ui/strings/en.ts';
import type { UnverifiableReason } from '../../src/ui/strings/types.ts';
import { ZH_STRINGS } from '../../src/ui/strings/zh.ts';
import type { Verdict, Verified } from '../../src/verify/verifier.ts';

const result = { code: '', mode: 'module' as const, runs: [] };
const verified = (verdict: Verdict, blamed: Verified['blamed'] = []): Verified => ({
  result,
  verdict,
  blamed,
});

/** Every reason but the one with a construct to name: a reason left out fails to compile. */
const EVERY_REASON: Record<Exclude<UnverifiableReason, 'untranslatable'>, true> = {
  imports: true,
  'no-entries': true,
  compiled: true,
  jsx: true,
  require: true,
  'node-builtins': true,
  'load-error': true,
  stuck: true,
  slow: true,
  silent: true,
  died: true,
  unstable: true,
  refused: true,
};
const REASONS = Object.keys(EVERY_REASON) as (keyof typeof EVERY_REASON)[];

const VERDICTS: Verdict[] = [
  { kind: 'same', calls: 0, cases: 0, loadLogs: 1, complete: true },
  { kind: 'same', calls: 0, cases: 0, loadLogs: 1, complete: false },
  { kind: 'same', calls: 5, cases: 0, loadLogs: 0, complete: false },
  { kind: 'same', calls: 12, cases: 3, loadLogs: 0, complete: true },
  { kind: 'same', calls: 12, cases: 0, loadLogs: 0, complete: true },
  { kind: 'same', calls: 12, cases: 0, loadLogs: 0, complete: true, masked: 4, refused: 2 },
  ...REASONS.map((reason): Verdict => ({ kind: 'unverifiable', reason, error: 'TypeError' })),
  { kind: 'unverifiable', reason: 'untranslatable', construct: 'namespace' },
  { kind: 'different', mismatch: { where: 'result', expected: '1', actual: '2' } },
];

const [printed, printedThenSlow, partial, tested, called, leftOut] = VERDICTS as [
  Verdict,
  Verdict,
  Verdict,
  Verdict,
  Verdict,
  Verdict,
];

for (const strings of [ZH_STRINGS, EN_STRINGS]) {
  const words = strings.verdict;
  const detail = (verdict: Verdict, blamed: Verified['blamed'] = []) =>
    verdictDetail(strings, verified(verdict, blamed));
  const row = (kind: keyof typeof words.rows, n: number) => ({
    name: words.rows[kind].name,
    value: words.rows[kind].value(n),
  });

  it(`${strings.lang}: every verdict has its own words`, () => {
    const details = VERDICTS.map((v) => detail(v));
    expect(details.every((d) => d.rows.length + d.notes.length > 0)).toBe(true);
    expect(new Set(details.map((d) => JSON.stringify(d))).size).toBe(details.length);
  });

  it(`${strings.lang}: a row for the example's tests and one for the random calls`, () => {
    expect(detail(tested)).toEqual({ rows: [row('tests', 3), row('calls', 9)], notes: [] });
  });

  it(`${strings.lang}: without tests, the random calls and where their arguments come from`, () => {
    expect(detail(called)).toEqual({ rows: [row('calls', 12)], notes: [words.generated] });
  });

  it(`${strings.lang}: says when time ran out`, () => {
    expect(detail(partial).notes).toEqual([words.generated, words.cut]);
    expect(detail(printed)).toEqual({ rows: [row('printed', 1)], notes: [] });
    expect(detail(printedThenSlow)).toEqual({ rows: [row('printed', 1)], notes: [words.cut] });
  });

  it(`${strings.lang}: says how many calls were left out, and why, under the ones that matched`, () => {
    expect(detail(leftOut)).toEqual({
      rows: [row('calls', 12)],
      notes: [words.generated, words.masked(4), words.refused(2)],
    });
    expect(words.masked(4)).toContain('4');
    expect(words.refused(2)).toContain('2');
    expect(words.masked(1)).not.toEqual(words.refused(1));
  });

  it(`${strings.lang}: names what was taken out under what matched`, () => {
    const { rows, notes } = detail(tested, ['lasagna', 'dead-code']);
    expect(rows).toEqual(detail(tested).rows);
    expect(notes).toHaveLength(1);
    expect(notes[0]).toContain(strings.transforms.lasagna);
    expect(notes[0]).toContain(strings.transforms['dead-code']);
  });

  it(`${strings.lang}: names the TypeScript that could not be run`, () => {
    const { notes } = detail({
      kind: 'unverifiable',
      reason: 'untranslatable',
      construct: 'export =',
    });
    expect(notes[0]).toContain('export =');
  });

  it(`${strings.lang}: says what each construct is, and names one it has no words for`, () => {
    const constructs = ['namespace', 'decorator', 'export =', 'import ='];
    const sentences = constructs.map((construct) => words.untranslatable(construct));
    expect(new Set(sentences).size).toBe(constructs.length);
    expect(words.untranslatable('enum')).toContain('enum');
    // The Chinese page names no construct in English but what the code itself writes.
    if (strings.lang === 'zh')
      for (const sentence of sentences) expect(sentence).not.toMatch(/namespace|decorator/);
  });

  it(`${strings.lang}: no rows when nothing was compared`, () => {
    for (const v of VERDICTS.filter((v) => v.kind !== 'same')) {
      const { rows, notes } = detail(v);
      expect(rows).toEqual([]);
      expect(notes).toHaveLength(1);
    }
  });

  it(`${strings.lang}: tells Python that imports what the page lacks from other code`, () => {
    const missing: Verdict[] = [
      { kind: 'unverifiable', reason: 'imports' },
      { kind: 'unverifiable', reason: 'load-error', error: 'ModuleNotFoundError' },
    ];
    for (const v of missing) {
      expect(verdictDetail(strings, verified(v), 'python').notes).toEqual([words.missingModule]);
      expect(detail(v).notes).not.toEqual([words.missingModule]);
    }
    const other: Verdict = { kind: 'unverifiable', reason: 'load-error', error: 'TypeError' };
    expect(verdictDetail(strings, verified(other), 'python')).toEqual(detail(other));
  });
}
