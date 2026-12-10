/** What is known about a result: in a few words in the status bar, and in full in the panel. */
import type { TransformRun } from '../engine/types.ts';
import type { LanguageId } from '../languages.ts';
import type { ScoreReport } from '../score/index.ts';
import {
  LEVEL_NAMES,
  MAX_SCORED_KB,
  METRIC_NAMES,
  qualityLevel,
  scoreComment,
} from '../score/labels.ts';
import type { Verdict, Verified } from '../verify/verifier.ts';
import type { RuntimeProblem, RuntimeState } from '../workers/python-runtime.ts';
import { byId, h } from './dom.ts';
import type { Strings, VerdictState } from './strings/types.ts';

/** A score as the command line prints it. */
const formatScore = (score: number) => score.toFixed(2);

/** A row of the verdict: what was compared, and that all of it matched, as a fraction. */
interface VerdictRow {
  name: string;
  value: string;
}

/** A button under the verdict, for what the user can do about it. */
interface VerdictAction {
  label: string;
  /** The one the verdict hopes for, in the page's main colour. */
  primary?: boolean;
  run: () => void;
}

/**
 * The verdict in full: a row for each kind of call compared, then notes; or one sentence. While
 * Python downloads, a bar for how much is in, in percent; buttons when there is something to do.
 */
export interface VerdictDetail {
  rows: VerdictRow[];
  notes: string[];
  progress?: number;
  actions?: VerdictAction[];
}

export function verdictDetail(
  strings: Strings,
  { verdict, blamed }: Verified,
  language?: LanguageId,
): VerdictDetail {
  const words = strings.verdict;
  switch (verdict.kind) {
    case 'same': {
      const detail = sameDetail(words, verdict);
      if (blamed.length)
        detail.notes.push(words.repaired(blamed.map((id) => strings.transforms[id])));
      return detail;
    }
    case 'unverifiable':
      return { rows: [], notes: [unverifiableNote(words, verdict, language)] };
    case 'different':
      return { rows: [], notes: [words.different] };
  }
}

function unverifiableNote(
  words: Strings['verdict'],
  verdict: Extract<Verdict, { kind: 'unverifiable' }>,
  language: LanguageId | undefined,
): string {
  if (verdict.reason === 'untranslatable') return words.untranslatable(verdict.construct);
  // The page's Python has the standard library and nothing else.
  const missing =
    verdict.reason === 'imports' ||
    (verdict.reason === 'load-error' && verdict.error === 'ModuleNotFoundError');
  if (language === 'python' && missing) return words.missingModule;
  if (verdict.reason === 'load-error') return words.loadError(verdict.error);
  return words.unverifiable[verdict.reason];
}

function sameDetail(
  words: Strings['verdict'],
  { calls, cases, loadLogs, complete, masked, refused }: Extract<Verdict, { kind: 'same' }>,
): VerdictDetail {
  const row = (kind: keyof Strings['verdict']['rows'], n: number): VerdictRow => ({
    name: words.rows[kind].name,
    value: words.rows[kind].value(n),
  });
  const rows: VerdictRow[] = [];
  const notes: string[] = [];
  // A script with nothing to call is compared by what it prints as it loads.
  if (calls === 0) rows.push(row('printed', loadLogs));
  if (cases > 0) rows.push(row('tests', cases));
  if (calls > cases) rows.push(row('calls', calls - cases));
  if (calls > 0 && cases === 0) notes.push(words.generated);
  if (!complete) notes.push(words.cut);
  // The calls left out of the comparison, which the rows do not count.
  if (masked) notes.push(words.masked(masked));
  if (refused) notes.push(words.refused(refused));
  return { rows, notes };
}

/** Draws a verdict: each row its name on the left and its fraction on the right, then the notes. */
function drawVerdict(host: HTMLElement, { rows, notes, progress, actions }: VerdictDetail): void {
  const list = rows.length
    ? [
        h(
          'dl',
          { class: 'verdict-rows' },
          ...rows.map(({ name, value }) =>
            h('div', { class: 'verdict-row' }, h('dt', {}, name), h('dd', {}, value)),
          ),
        ),
      ]
    : [];
  const bar =
    progress === undefined
      ? []
      : [
          h(
            'div',
            {
              class: 'verdict-progress',
              role: 'progressbar',
              'aria-valuemin': '0',
              'aria-valuemax': '100',
              'aria-valuenow': String(progress),
              'aria-labelledby': 'verdict-title',
            },
            h('span', { style: `width: ${progress}%` }),
          ),
        ];
  const buttons = actions?.length
    ? [
        h(
          'div',
          { class: 'verdict-actions' },
          ...actions.map(({ label, primary, run }) => {
            const button = h('button', { type: 'button', class: primary ? 'go' : 'quiet' }, label);
            button.addEventListener('click', run);
            return button;
          }),
        ),
      ]
    : [];
  host.replaceChildren(...list, ...bar, ...notes.map((note) => h('p', {}, note)), ...buttons);
}

/**
 * What the transforms did: a bar for each that changed something, longest first, the way git diff
 * --stat draws them; then the ones taken out or skipped; and a line for those that did nothing.
 */
export function transformList(
  strings: Strings,
  runs: readonly TransformRun[],
  blamed: readonly string[] = [],
): { list: HTMLUListElement; idle: string } {
  const moves = runs.map((run) => ({
    name: strings.transforms[run.id],
    changes: run.changes,
    state: blamed.includes(run.id)
      ? ('blamed' as const)
      : run.dropped
        ? ('skipped' as const)
        : undefined,
  }));
  const shown = moves
    .filter((m) => m.state || m.changes > 0)
    .sort((a, b) => Number(Boolean(a.state)) - Number(Boolean(b.state)) || b.changes - a.changes);
  const idle = moves.filter((m) => !m.state && m.changes === 0).map((m) => m.name);
  const most = Math.max(1, ...shown.map((m) => m.changes));
  const list = h(
    'ul',
    { class: 'move-bars' },
    ...shown.map((m) =>
      h(
        'li',
        { 'data-state': m.state },
        h('span', {}, m.name),
        h(
          'span',
          { class: 'move-count' },
          m.state ? strings[m.state] : strings.changeCount(m.changes),
        ),
        h(
          'span',
          { class: 'move-track', 'aria-hidden': 'true' },
          h('span', { style: `width: ${m.state ? 0 : (m.changes / most) * 100}%` }),
        ),
      ),
    ),
  );
  return { list, idle: idle.length ? strings.idle(idle) : '' };
}

/** One of fuck-u-code's metrics, before and after. */
interface ScoreRow {
  label: string;
  was: number;
  now: number;
}

const percent = (score: number) => `${Math.min(100, Math.max(0, score))}%`;

/** A score that moved: a line on a 0–100 track from where it was (a ring) to where it is (a dot). */
function dumbbell({ label, was, now }: ScoreRow): HTMLLIElement {
  return h(
    'li',
    {},
    h('span', {}, label),
    h(
      'span',
      {
        class: 'dumbbell',
        style: `--from: ${percent(Math.min(was, now))}; --to: ${percent(Math.max(was, now))}; --was: ${percent(was)}; --now: ${percent(now)}`,
        'aria-hidden': 'true',
      },
      h('span', { class: 'dumbbell-line' }),
      h('span', { class: 'dumbbell-was' }),
      h('span', { class: 'dumbbell-now' }),
    ),
    h('span', { class: 'dumbbell-value' }, `${was.toFixed(1)} → ${now.toFixed(1)}`),
  );
}

/** The scores that moved, as far as one decimal shows, in a chart with its key; the rest in a line. */
function scoreChart(strings: Strings, rows: ScoreRow[]): { chart: HTMLElement[]; same: string } {
  const moved = rows.filter((r) => r.was.toFixed(1) !== r.now.toFixed(1));
  const same = rows.filter((r) => !moved.includes(r)).map((r) => r.label);
  const { was, now } = strings.scoreLegend;
  const chart = moved.length
    ? [
        h(
          'p',
          { class: 'score-legend' },
          h('span', { class: 'score-was' }, was),
          h('span', { class: 'score-now' }, now),
        ),
        h('ul', { class: 'dumbbells' }, ...moved.map(dumbbell)),
      ]
    : [];
  return { chart, same: same.length ? strings.sameScores(same, moved.length === 0) : '' };
}

const NO_DETAIL: VerdictDetail = { rows: [], notes: [] };

export interface Report {
  clear(): void;
  lines(before: number, after: number): void;
  scoring(): void;
  scores(before: ScoreReport | undefined, after: ScoreReport | undefined): void;
  checking(): void;
  /** `language`: the code's, for what only its runs can say. */
  verdict(verified: Verified, language?: LanguageId): void;
  verdictFailed(): void;
  /** In place of a verdict, for code that says a tool generated it, which comes back as it was. */
  keptGenerated(): void;
  /** How Python's start goes, while the tests wait for it. */
  runtime(state: RuntimeState): void;
  /** Says something to screen readers once, such as that a job started. */
  announce(text: string): void;
  /**
   * Why the tests did not run: Python could not start, or waits for a yes to its download
   * (`ask`), or the user said not now (`declined`). `act` does what the buttons say.
   */
  runtimeMissing(problem: RuntimeProblem | 'ask' | 'declined', act: RuntimeActions): void;
  transforms(runs: TransformRun[], blamed: readonly string[]): void;
}

/** What the buttons under a Python verdict do: try again, download, or not now. */
interface RuntimeActions {
  retry(): void;
  download(): void;
  decline(): void;
}

export function mountReport(strings: Strings): Report {
  const score = byId('score', HTMLElement);
  const grade = byId('grade', HTMLElement);
  const lines = byId('lines', HTMLElement);
  const quip = byId('quip', HTMLElement);
  const verdict = byId('verdict', HTMLElement);
  const verdictBox = byId('verdict-box', HTMLElement);
  const verdictTitle = byId('verdict-title', HTMLElement);
  const verdictShort = byId('verdict-short', HTMLElement);
  const announcer = byId('announce', HTMLElement);
  const moves = byId('moves', HTMLElement);
  const idle = byId('moves-idle', HTMLElement);
  const metrics = byId('metrics', HTMLElement);
  const sameMetrics = byId('metrics-same', HTMLElement);
  const lang = strings.lang;

  /** A fact in the status bar, left out while it has nothing to say. */
  const setFact = (value: HTMLElement, text: string) => {
    value.textContent = text;
    (value.closest('.status-item') ?? value).toggleAttribute('hidden', !text);
  };

  /** The verdict's state when it was last drawn, to say only a change of it. */
  let drawn: VerdictState | 'idle' = 'idle';
  /** Whether screen readers heard that Python is downloading, for this check: once is enough. */
  let saidDownloading = false;
  /**
   * `idle`: no result, so nothing to say. `words`: other words than the state's own. Screen
   * readers hear how the check came out, once: not each step of a download while it runs.
   */
  const setVerdict = (
    detail: VerdictDetail,
    state: VerdictState | 'idle',
    words: { title?: string; short?: string } = {},
  ) => {
    if (state !== drawn && state !== 'busy' && state !== 'idle')
      announcer.textContent = words.short ?? strings.verdictShort[state];
    drawn = state;
    const focused = verdict.contains(document.activeElement);
    drawVerdict(verdict, detail);
    // A button that did its work goes with the verdict it was in: the focus goes on to the next
    // button, or else stays round the verdict, not back to the top of the page.
    if (focused && !verdict.contains(document.activeElement)) {
      const next = verdict.querySelector('button') ?? verdict.closest<HTMLElement>('[tabindex]');
      next?.focus();
    }
    verdictTitle.textContent = state === 'idle' ? '' : (words.title ?? strings.verdictTitle[state]);
    verdictShort.textContent = state === 'idle' ? '' : (words.short ?? strings.verdictShort[state]);
    verdictBox.dataset.state = state;
    verdictShort.dataset.state = state;
  };
  const clearMetrics = () => {
    quip.textContent = '';
    metrics.replaceChildren();
    sameMetrics.textContent = '';
  };

  return {
    clear() {
      for (const el of [score, grade, lines]) setFact(el, '');
      setVerdict(NO_DETAIL, 'idle');
      moves.replaceChildren();
      idle.textContent = '';
      clearMetrics();
    },
    lines(before, after) {
      setFact(lines, strings.lines(before, after));
    },
    scoring() {
      setFact(score, strings.scoring);
      setFact(grade, '');
      clearMetrics();
    },
    scores(before, after) {
      if (before?.kind !== 'scored' || after?.kind !== 'scored') {
        const large = [before, after].find((r) => r?.kind === 'too-large');
        setFact(
          score,
          large?.kind === 'too-large'
            ? strings.tooLarge(large.kilobytes, MAX_SCORED_KB)
            : strings.scoreFailed,
        );
        setFact(grade, '');
        clearMetrics();
        return;
      }
      setFact(score, `${formatScore(before.score)} → ${formatScore(after.score)}`);
      const names = LEVEL_NAMES[lang];
      setFact(
        grade,
        `${names[qualityLevel(100 - before.score)]} → ${names[qualityLevel(100 - after.score)]}`,
      );
      quip.textContent = strings.quip(scoreComment(100 - after.score, lang));
      const afterByName = new Map(after.metrics.map((m) => [m.name, m.score]));
      const { chart, same } = scoreChart(
        strings,
        before.metrics.map(({ name, score: was }) => ({
          label: METRIC_NAMES[lang][name] ?? name,
          was,
          now: afterByName.get(name) ?? was,
        })),
      );
      metrics.replaceChildren(...chart);
      sameMetrics.textContent = same;
    },
    checking() {
      saidDownloading = false;
      setVerdict(NO_DETAIL, 'busy');
    },
    verdict(verified, language) {
      const state =
        verified.verdict.kind === 'same'
          ? 'pass'
          : verified.verdict.kind === 'different'
            ? 'fail'
            : 'skip';
      setVerdict(verdictDetail(strings, verified, language), state);
    },
    verdictFailed() {
      setVerdict({ rows: [], notes: [strings.broken] }, 'skip');
    },
    keptGenerated() {
      setVerdict({ rows: [], notes: [strings.verdict.keptGenerated] }, 'skip');
    },
    runtime(state) {
      const words = strings.runtime;
      if (state.kind === 'downloading') {
        // Full only once Python has started.
        const percent = Math.min(99, Math.floor((state.loaded / state.total) * 100));
        if (!saidDownloading) announcer.textContent = words.busyShort(percent);
        saidDownloading = true;
        setVerdict(
          {
            rows: [{ name: words.name, value: words.downloading(percent) }],
            notes: [words.firstTime],
            progress: percent,
          },
          'busy',
          { short: words.busyShort(percent) },
        );
      } else if (state.kind === 'starting')
        setVerdict({ rows: [{ name: words.name, value: words.starting }], notes: [] }, 'busy');
      else setVerdict(NO_DETAIL, 'busy');
    },
    announce(text) {
      announcer.textContent = text;
    },
    runtimeMissing(problem, act) {
      const words = strings.runtime;
      if (problem === 'ask') {
        const actions = [
          { label: words.download, primary: true, run: act.download },
          { label: words.notNow, run: act.decline },
        ];
        setVerdict({ rows: [], notes: [words.ask], actions }, 'skip', words.notRun);
        return;
      }
      const actions =
        problem === 'declined'
          ? [{ label: words.download, run: act.download }]
          : problem === 'unsupported'
            ? []
            : [{ label: words.retry[problem], run: act.retry }];
      setVerdict({ rows: [], notes: [words.problems[problem]], actions }, 'skip');
    },
    transforms(runs, blamed) {
      const { list, idle: rest } = transformList(strings, runs, blamed);
      moves.replaceChildren(list);
      idle.textContent = rest;
    },
  };
}
