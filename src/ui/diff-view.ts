/**
 * One file's diff, shown the way editors show one: old and new side by side or one under the
 * other, lines aligned, removed lines red and added ones green, the changed words marked inside
 * them, and long runs of unchanged lines folded away. A new file is shown one under the other
 * whatever the layout, and a file that did not change as it is, in one column; a file left with
 * nothing in it says so. Above the diff, a tab with the file's name and what became of it, its
 * line counts and the layout switch, and a row with its path. Rows copied from it give the same
 * text in every browser.
 *
 * A small file's diff is worked out at once. A big one's is worked out in the diff worker while
 * the page goes on, and the diff shown before stays until it is ready, dimmed if that takes a
 * while; a view with nothing in it says, after a moment, that the diff is being worked out. Then
 * the tables in and near the view are filled at once and the others a few at a time, so that no
 * long task holds up the page whatever the file's size.
 */
import '../styles/diff.css';
import type { Block } from '../files/diff.ts';
import { languageOf } from '../languages.ts';
import type { DiffReply, DiffRequest } from '../workers/diff.worker.ts';
import { type DiffData, type DiffInput, diffData } from './diff-data.ts';
import { h, STACKED } from './dom.ts';
import { type FileRow, isChanged } from './file-list.ts';
import { hushable, wake } from './hush.ts';
import type { Strings } from './strings/types.ts';

type Layout = 'split' | 'unified';

/** Unchanged lines kept next to each change. */
const CONTEXT = 3;
/** Fewer unchanged lines than this are shown instead of folded. */
const MIN_FOLD = 4;
/** Rows drawn at first; the rest wait for a click. */
const ROW_LIMIT = 3000;
/**
 * Rows in each table of the diff. The browser lays out only the tables in view
 * (`content-visibility` in diff.css), so a long diff costs the page little more to open than a
 * short one, while all of it stays in the page for selecting, copying, finding and reading aloud.
 * A table coming into view is laid out in one go: fifty rows take about 40 ms at a 4x CPU
 * slowdown, a hundred twice that.
 */
const CHUNK_ROWS = 50;
/** The width of a character of code, in ems, near enough for every monospace font in the stack. */
const CH = 0.6;
/** What the cells of line numbers and of code leave of their width: their padding in diff.css. */
const NUMBER_PADDING = 20;
const CODE_PADDING = 34;
/** The room over the first row (`--top` in diff.css). */
const TOP = 8;
/**
 * Up to this many characters in the two versions together, a diff is worked out on the page, at
 * once: at a 4x CPU slowdown that takes about 50 ms. Bigger ones go to the diff worker.
 */
const INLINE_LIMIT = 30_000;
/**
 * How long the page goes on filling tables once those near the view are filled, in ms, before it
 * lets the browser paint and take input.
 */
const FILL_BUDGET = 10;
/** How long, in ms, an empty view waits for a big diff before it says it is working it out. */
const WORKING_DELAY = 300;
const STORED = 'refuctor-diff-layout';
const MINUS = '−';

/** A row of the diff: a line on both sides, a change on either side, or folded lines. */
type Row =
  | { kind: 'same'; a: number; b: number }
  | { kind: 'change'; a?: number; b?: number }
  | { kind: 'fold'; id: number; length: number };

export interface DiffView {
  root: HTMLElement;
  /**
   * Shows the row's diff, and the file's name and the rest above it with it. While a big one is
   * worked out, the diff shown before stays, dimmed after a moment; with `keep` false, as when it
   * is of a result the page has since replaced, the view is empty instead, under the new name,
   * and says after a moment that the diff is being worked out.
   */
  show(row: FileRow, options?: { keep?: boolean }): void;
  /** Takes the diff away, as when the result it was of is gone: the next one has none to keep. */
  clear(): void;
}

export interface DiffViewOptions {
  /** Only the diff, one under the other, for a pane that has a name of its own. */
  bare?: boolean;
  /** Controls of the one using the view, first among those beside the tab. */
  actions?: readonly Node[];
}

/** A table of the diff, with what it is to hold until it holds it. */
interface Chunk {
  el: HTMLElement;
  html?: () => string;
  /** Laid out by the diff itself, above the view (`layOutAbove`). */
  laid?: boolean;
}

export function mountDiffView(
  strings: Strings,
  { bare = false, actions = [] }: DiffViewOptions = {},
): DiffView {
  const words = strings.project;
  const name = h('span', { class: 'diff-name' });
  const letter = h('span', { class: 'diff-letter', 'aria-hidden': 'true' });
  const status = h('span', { class: 'visually-hidden' });
  const path = h('span', { class: 'diff-path' });
  const stat = h('span', { class: 'stat' });
  const note = h('span', { class: 'diff-note' });
  /**
   * That a file the run left empty is so, in a tag after its path, which shows at once: under the
   * lines it lost, it could be past the end of the view.
   */
  const emptied = h('span', { class: 'diff-note diff-emptied' });
  const layouts = h('div', {
    class: 'segmented diff-layouts',
    role: 'radiogroup',
    'aria-label': words.diffLayout,
  });
  /** The rows, in tables of CHUNK_ROWS. */
  const sheet = h('div', { class: 'diff' });
  const empty = h('p', { class: 'diff-empty' });
  /** Says a big diff is being worked out, where nothing else is shown meanwhile. */
  const working = h('p', { class: 'diff-empty diff-working' });
  const body = h('div', { class: 'diff-body', tabindex: 0 }, sheet, empty, working);
  hushable({ scroller: body, lists: [sheet] });
  const root = h('section', { class: 'diff-view' });
  if (bare) root.append(body);
  else {
    // An editor group of its own, with one tab.
    root.classList.add('group');
    root.append(
      h(
        'header',
        { class: 'tabs diff-head' },
        h('div', { class: 'tab diff-tab' }, name, status, letter),
        h('div', { class: 'tabs-actions' }, ...actions, stat, layouts),
      ),
      h('div', { class: 'crumbs' }, path, note, emptied),
      body,
    );
  }

  const narrow = matchMedia(STACKED);
  let layout: Layout = bare ? 'unified' : storedLayout();
  for (const value of bare ? [] : (['split', 'unified'] as const)) {
    const input = h('input', {
      type: 'radio',
      name: 'diff-layout',
      value,
      checked: value === layout,
    });
    input.addEventListener('change', () => {
      layout = value;
      storeLayout(value);
      draw();
    });
    layouts.append(h('label', {}, input, h('span', {}, words[value])));
  }

  let shown: Shown | undefined;
  /** Folds opened by a click, by the line they start at. */
  const opened = new Set<number>();
  let limit = ROW_LIMIT;
  let chunks: Chunk[] = [];
  let filling: ReturnType<typeof setTimeout> | undefined;
  /** The diff the worker is working out, the newest asked for. */
  let waitingFor:
    | { id: number; done: (data: DiffData | undefined, problem?: string) => void }
    | undefined;
  let asked = 0;
  let saying: ReturnType<typeof setTimeout> | undefined;
  // A diff too big for the page is not worked out on it when the worker fails, which would hold
  // the page up for seconds: the view says so instead.
  const work = diffWorker(
    (reply) => {
      if (reply.id === waitingFor?.id) waitingFor.done(reply.data);
    },
    () => waitingFor?.done(undefined, words.diffFailed),
  );

  /**
   * Laid out for the first time, or filled, a table is seldom exactly as high as guessed. When one
   * above the view grows or shrinks, the view moves by as much, so that the rows in view stay put.
   * Chromium's scroll anchoring would do that, but Safari's and Firefox's do not for tables laid
   * out as they come into view (content-visibility), so the diff does it itself in every browser
   * (`overflow-anchor: none` in diff.css): mostly before the browser would lay them out
   * (`layOutAbove`), and otherwise once it has, which Safari tells only after it has painted.
   */
  const heights = new WeakMap<Element, number>();
  const resized = new ResizeObserver((entries) => {
    const top = body.getBoundingClientRect().top;
    let by = 0;
    for (const { target, borderBoxSize } of entries) {
      // Taken out while hushed (`hush.ts`), it comes back as high as it was.
      if ((target as HTMLElement).hidden) continue;
      const height = borderBoxSize[0]?.blockSize ?? (target as HTMLElement).offsetHeight;
      const was = heights.get(target);
      heights.set(target, height);
      if (was !== undefined && target.getBoundingClientRect().top < top) by += height - was;
    }
    if (Math.abs(by) >= 0.5) body.scrollTop += by;
  });

  /**
   * Lays out the tables in the two screens above the view, as far as a flick goes, that the
   * browser has not, as the view is scrolled up, and moves the view by as much as they came out
   * taller or shorter than guessed, all before the page is painted. They stay laid out (`.laid`
   * in diff.css).
   */
  function layOutAbove(): void {
    const view = body.getBoundingClientRect();
    const above = chunks.filter((chunk) => {
      if (chunk.laid) return false;
      const box = chunk.el.getBoundingClientRect();
      return box.top < view.top && box.bottom >= view.top - 2 * view.height;
    });
    if (!above.length) return;
    const before = above.map((chunk) => chunk.el.getBoundingClientRect().height);
    for (const chunk of above) {
      fill(chunk);
      chunk.laid = true;
      chunk.el.classList.add('laid');
    }
    let by = 0;
    above.forEach((chunk, i) => {
      const height = chunk.el.getBoundingClientRect().height;
      heights.set(chunk.el, height);
      by += height - (before[i] as number);
    });
    if (by) body.scrollTop += by;
    busy();
  }

  /**
   * Draws the diff from the row `from` on. The tables wholly before it stay as they are, filled
   * or not, and so does where they are: a fold opened takes its row's place.
   */
  function draw(from = 0): void {
    if (!shown) return;
    wake();
    const drawn = shown.fixed ?? (narrow.matches || bare ? 'unified' : layout);
    const rows = rowsOf(shown.blocks, drawn === 'split', opened, drawn === 'single');
    const { html, widths } = shown;
    const digits = String(Math.max(html.a.length, html.b.length)).length;
    const kept = Math.min(Math.floor(from / CHUNK_ROWS), chunks.length);
    // Read while what was drawn before is still laid out, so that nothing is laid out again.
    const sizes = sizesOf(sheet, drawn, digits);
    const top = body.scrollTop;
    const view = body.clientHeight;
    const last = chunks[kept - 1]?.el;
    let at = last ? last.offsetTop + last.offsetHeight - sheet.offsetTop : TOP;
    const columns = drawn === 'split' ? 4 : drawn === 'unified' ? 3 : 2;
    const drawnRows: DrawnRow[] = rows.slice(kept * CHUNK_ROWS, limit).map((row) => ({
      row,
      lines: linesTaken(row, drawn === 'split', widths, sizes.fits),
    }));
    if (rows.length > limit) drawnRows.push({ more: rows.length - limit, lines: 0 });
    const rowHtmlOf = (row: DrawnRow) =>
      'more' in row
        ? foldHtml(columns, 'data-more', words.moreLines(row.more))
        : rowHtml(row.row, drawn, html, columns, words);
    const table = `<table><colgroup>${columnsOf(drawn)}</colgroup><tbody>`;
    const tableOf = (group: readonly DrawnRow[]) =>
      `${table}${group.map(rowHtmlOf).join('')}</tbody></table>`;
    // The tables in view and a screen above and below it, where their guessed heights put them,
    // come filled, so that the browser lays out none of them empty.
    const groups: { rows: DrawnRow[]; near: boolean }[] = [];
    for (let start = 0; start < drawnRows.length; start += CHUNK_ROWS) {
      const group = drawnRows.slice(start, start + CHUNK_ROWS);
      const height = group.reduce(
        (sum, row) => sum + (row.lines ? row.lines * sizes.line : sizes.fold),
        0,
      );
      groups.push({ rows: group, near: at + height >= top - view && at <= top + 2 * view });
      at += height;
    }
    const added = groups
      .map(({ rows, near }) => placeholderHtml(rows, near ? tableOf(rows) : ''))
      .join('');
    for (const chunk of chunks.slice(kept)) resized.unobserve(chunk.el);
    if (last) {
      for (const chunk of chunks.slice(kept)) chunk.el.remove();
      last.insertAdjacentHTML('afterend', added);
    } else {
      sheet.dataset.layout = drawn;
      sheet.style.setProperty('--digits', String(digits));
      sheet.innerHTML = added;
    }
    chunks = [
      ...chunks.slice(0, kept),
      ...[...sheet.children].slice(kept).map((el, i) => {
        const { rows, near } = groups[i] as (typeof groups)[number];
        return { el: el as HTMLElement, ...(near ? {} : { html: () => tableOf(rows) }) };
      }),
    ];
    for (const chunk of chunks.slice(kept)) resized.observe(chunk.el);
    fillLater();
  }

  function fill(chunk: Chunk): void {
    if (!chunk.html) return;
    chunk.el.innerHTML = chunk.html();
    chunk.html = undefined;
  }

  /**
   * Fills the tables in view and a screen above and below it, as the view is scrolled, before
   * the browser lays them out. Until then each is as high as its rows are guessed to be
   * (diff.css), so the view stays put.
   */
  function fillNear(): void {
    const unfilled = chunks.filter((chunk) => chunk.html);
    if (!unfilled.length) return;
    const view = body.getBoundingClientRect();
    const near = unfilled.filter((chunk) => {
      const box = chunk.el.getBoundingClientRect();
      return box.bottom >= view.top - view.height && box.top <= view.bottom + view.height;
    });
    for (const chunk of near) fill(chunk);
    busy();
  }

  /**
   * Fills the other tables, those nearest the view first, a few at a time, so that the page
   * paints and takes input between.
   */
  function fillLater(): void {
    clearTimeout(filling);
    const first = chunks.findIndex((chunk) => !chunk.html);
    const order = chunks
      .map((chunk, i) => ({ chunk, far: Math.abs(i - Math.max(first, 0)) }))
      .filter(({ chunk }) => chunk.html)
      .sort((x, y) => x.far - y.far)
      .map(({ chunk }) => chunk);
    let next = 0;
    const step = () => {
      const until = performance.now() + FILL_BUDGET;
      while (next < order.length && performance.now() < until) fill(order[next++] as Chunk);
      filling = next < order.length ? setTimeout(step) : undefined;
      busy();
    };
    filling = setTimeout(step);
    busy();
  }

  /** Marks the diff busy while it is worked out or has tables still to fill. */
  function busy(): void {
    // What was shown before waits dimmed; an empty view has nothing to dim.
    const before = sheet.firstChild !== null || empty.textContent !== '';
    body.toggleAttribute('data-waiting', waitingFor !== undefined && before);
    if (waitingFor || chunks.some((chunk) => chunk.html)) body.setAttribute('aria-busy', 'true');
    else body.removeAttribute('aria-busy');
  }

  sheet.addEventListener('click', (event) => {
    const button = (event.target as Element).closest('button');
    const chunk = chunks.findIndex((c) => c.el === button?.closest('.chunk'));
    if (!button || chunk === -1) return;
    const rows = [...(chunks[chunk] as Chunk).el.querySelectorAll('tr')];
    const at = chunk * CHUNK_ROWS + rows.indexOf(button.closest('tr') as HTMLTableRowElement);
    if (button.dataset.fold !== undefined) opened.add(Number(button.dataset.fold));
    else limit = Number.POSITIVE_INFINITY;
    // The rows before the button's stay, and the lines it opens take its row's place.
    draw(at);
    // The button is gone; keep the keyboard where it was.
    body.focus({ preventScroll: true });
  });
  body.addEventListener(
    'scroll',
    () => {
      fillNear();
      layOutAbove();
    },
    { passive: true },
  );
  narrow.addEventListener('change', () => draw());
  // A copy from the diff is the same in every browser (`copiedText`).
  document.addEventListener('copy', (event) => {
    const text = copiedText(sheet, getSelection());
    if (text === undefined || !event.clipboardData) return;
    event.clipboardData.setData('text/plain', text);
    event.preventDefault();
  });

  /** The tab and the row above the diff, for the file shown. */
  function head(row: FileRow, fixed: Shown['fixed']): void {
    // A bare diff is named by the pane it is in.
    if (!bare) root.setAttribute('aria-label', row.path);
    name.textContent = row.path.slice(row.path.lastIndexOf('/') + 1);
    name.title = row.path;
    letter.textContent = words.letters[row.status];
    status.textContent = ` ${words.statuses[row.status]}`;
    root.dataset.status = row.status;
    showPath(path, row);
    const lines = isChanged(row) ? row.lines : undefined;
    stat.replaceChildren(
      ...(lines
        ? [
            h('span', { class: 'stat-added' }, `+${lines.added}`),
            h('span', { class: 'stat-removed' }, `${MINUS}${lines.removed}`),
          ]
        : []),
    );
    note.textContent = row.note;
    root.toggleAttribute('data-fixed', row.hidden !== undefined || fixed !== undefined);
  }

  /** Takes the diff away. */
  function clear(): void {
    wake();
    shown = undefined;
    chunks = [];
    clearTimeout(filling);
    resized.disconnect();
    sheet.replaceChildren();
    empty.textContent = '';
    emptied.textContent = '';
    busy();
  }

  return {
    root,
    clear() {
      ++asked;
      waitingFor = undefined;
      clearTimeout(saying);
      saying = undefined;
      working.textContent = '';
      clear();
    },
    show(row, { keep = true } = {}) {
      const id = ++asked;
      waitingFor = undefined;
      const changed = isChanged(row);
      const fixed = !changed ? 'single' : row.status === 'added' ? 'unified' : undefined;
      // The file's name and its diff change together. `problem`: why there is no diff to show.
      const done = (data: DiffData | undefined, problem?: string) => {
        if (id !== asked) return;
        waitingFor = undefined;
        clearTimeout(saying);
        saying = undefined;
        working.textContent = '';
        head(row, fixed);
        body.scrollTop = 0;
        opened.clear();
        limit = ROW_LIMIT;
        if (!data) clear();
        shown = data && { ...data, ...(fixed ? { fixed } : {}) };
        const said = problem ?? emptyNote(row, words);
        // A file that lost every line says so by its path, where the view has one.
        const lost =
          !problem && said !== '' && row.hidden === undefined && Boolean(row.before) && !bare;
        empty.textContent = lost ? '' : said;
        emptied.textContent = lost ? said : '';
        if (shown) draw();
      };
      if (row.hidden) {
        done(undefined);
        return;
      }
      const input: DiffInput = {
        before: row.before ?? '',
        after: row.after ?? '',
        language: languageOf(row.path),
        changed,
      };
      if (input.before.length + input.after.length <= INLINE_LIMIT) {
        done(diffData(input));
        return;
      }
      waitingFor = { id, done };
      if (!keep) clear();
      // With nothing shown to keep, the file is named at once, and after a moment the view says
      // what it waits for.
      if (!sheet.firstChild && !empty.textContent) {
        head(row, fixed);
        saying ??= setTimeout(() => {
          saying = undefined;
          if (waitingFor) working.textContent = words.diffWorking;
        }, WORKING_DELAY);
      }
      busy();
      work({ id, input });
    },
  };
}

/**
 * What the view says in place of the diff, or under the lines a file lost: why the diff is not
 * shown, or that the file is empty.
 */
function emptyNote(row: FileRow, words: Strings['project']): string {
  if (row.hidden) return row.hidden === 'binary' ? words.binary : words.tooBig;
  return row.after === '' ? words.emptyFile : '';
}

/**
 * Sends a diff to the diff worker, started the first time one is sent, which `answer`s it.
 * `failed` is called when the worker cannot start, as when the page is offline after an update,
 * or stops, as when a diff takes more memory than it has; the next diff starts a fresh one.
 */
function diffWorker(
  answer: (reply: DiffReply) => void,
  failed: () => void,
): (request: DiffRequest) => void {
  let worker: Worker | undefined;
  return (request) => {
    let current: Worker;
    try {
      current = worker ??= new Worker(new URL('../workers/diff.worker.ts', import.meta.url), {
        type: 'module',
      });
    } catch {
      failed();
      return;
    }
    current.onmessage = (event: MessageEvent<DiffReply>) => answer(event.data);
    current.onerror = (event) => {
      event.preventDefault();
      current.terminate();
      if (worker === current) worker = undefined;
      failed();
    };
    current.postMessage(request);
  };
}

/** The layout picked last time. Storage may be off, as when a browser blocks site data. */
function storedLayout(): Layout {
  try {
    return localStorage.getItem(STORED) === 'unified' ? 'unified' : 'split';
  } catch {
    return 'split';
  }
}

function storeLayout(layout: Layout): void {
  try {
    localStorage.setItem(STORED, layout);
  } catch {
    // Then it lasts until the page closes.
  }
}

interface Shown extends DiffData {
  /** How the file is drawn whatever layout is picked: once when it did not change, and one
   * under the other when it is new, as it has no old side to put beside the new. */
  fixed?: 'single' | 'unified';
}

/** The path as editors show it over a file, folder by folder, after the old one if renamed. */
function showPath(el: HTMLElement, row: FileRow): void {
  const crumbs = (path: string) =>
    path
      .split('/')
      .flatMap((part, i) => [
        ...(i ? [h('span', { class: 'crumb-sep', 'aria-hidden': 'true' }, '/')] : []),
        h('span', {}, part),
      ]);
  el.replaceChildren(
    ...(row.from ? [h('span', { class: 'diff-from' }, ...crumbs(row.from)), ' → '] : []),
    ...crumbs(row.path),
  );
}

function rowsOf(
  blocks: readonly Block[],
  split: boolean,
  opened: ReadonlySet<number>,
  whole: boolean,
): Row[] {
  const rows: Row[] = [];
  const same = (a: number, b: number, count: number) => {
    for (let i = 0; i < count; i++) rows.push({ kind: 'same', a: a + i, b: b + i });
  };
  blocks.forEach((block, index) => {
    const aLength = block.aEnd - block.a;
    const bLength = block.bEnd - block.b;
    if (block.same) {
      // Context is kept after the change before and ahead of the change after.
      const top = index === 0 ? 0 : CONTEXT;
      const bottom = index === blocks.length - 1 ? 0 : CONTEXT;
      const hidden = aLength - top - bottom;
      if (whole || hidden < MIN_FOLD || opened.has(block.a)) same(block.a, block.b, aLength);
      else {
        same(block.a, block.b, top);
        rows.push({ kind: 'fold', id: block.a, length: hidden });
        same(block.a + top + hidden, block.b + top + hidden, bottom);
      }
    } else if (split) {
      for (let i = 0; i < Math.max(aLength, bLength); i++) {
        rows.push({
          kind: 'change',
          ...(i < aLength ? { a: block.a + i } : {}),
          ...(i < bLength ? { b: block.b + i } : {}),
        });
      }
    } else {
      for (let i = 0; i < aLength; i++) rows.push({ kind: 'change', a: block.a + i });
      for (let i = 0; i < bLength; i++) rows.push({ kind: 'change', b: block.b + i });
    }
  });
  return rows;
}

const NUMBER = '<col class="col-n">';
const CODE = '<col>';

function columnsOf(layout: Layout | 'single'): string {
  if (layout === 'split') return NUMBER + CODE + NUMBER + CODE;
  return layout === 'unified' ? NUMBER + NUMBER + CODE : NUMBER + CODE;
}

/** A row to draw, or the button for the rows past the limit, and the lines of code it takes up. */
type DrawnRow = { row: Row; lines: number } | { more: number; lines: 0 };

/**
 * A block for a table of rows, sized for them while it waits to be filled, and while it is out
 * of view and not laid out once filled.
 */
function placeholderHtml(rows: readonly DrawnRow[], table: string): string {
  let lines = 0;
  let folds = 0;
  for (const row of rows) {
    lines += row.lines;
    if (!row.lines) folds++;
  }
  return `<div class="chunk" style="--lines: ${lines}; --folds: ${folds}">${table}</div>`;
}

/**
 * How a row's lines are sized: the characters of code that fit on a line of a cell, to count
 * the lines a long line wraps to, a line's height and a fold's. Without a width, as while the
 * diff is out of sight, no line is counted as wrapping.
 */
function sizesOf(
  sheet: HTMLElement,
  layout: Layout | 'single',
  digits: number,
): { fits: number; line: number; fold: number } {
  const style = getComputedStyle(sheet);
  const line = Number.parseFloat(style.lineHeight);
  const fold = Number.parseFloat(style.getPropertyValue('--fold-h')) || line;
  const width = sheet.clientWidth;
  if (!width) return { fits: Number.POSITIVE_INFINITY, line, fold };
  const ch = Number.parseFloat(style.fontSize) * CH;
  const number = digits * ch + NUMBER_PADDING;
  const code =
    layout === 'split' ? (width - 2 * number) / 2 : width - (layout === 'unified' ? 2 : 1) * number;
  return { fits: Math.max(1, Math.floor((code - CODE_PADDING) / ch)), line, fold };
}

/** The lines of code a row takes up, as its longest line wraps; none for a fold. */
function linesTaken(row: Row, split: boolean, widths: Shown['widths'], fits: number): number {
  if (row.kind === 'fold') return 0;
  const lines = (width = 0) => Math.max(1, Math.ceil(width / fits));
  // One under the other, a row shows the old line only where it was taken out.
  const a = split || row.kind === 'change' ? row.a : undefined;
  return Math.max(
    lines(a === undefined ? 0 : widths.a[a]),
    lines(row.b === undefined ? 0 : widths.b[row.b]),
  );
}

type Words = Strings['project'];

function rowHtml(
  row: Row,
  layout: Layout | 'single',
  html: Shown['html'],
  columns: number,
  words: Words,
): string {
  if (row.kind === 'fold') {
    return foldHtml(columns, `data-fold="${row.id}"`, words.unchangedLines(row.length));
  }
  const number = (n: number | undefined, kind = '') =>
    n === undefined
      ? `<td class="n ${kind}"></td>`
      : `<td class="n ${kind}" data-n="${n + 1}"></td>`;
  if (row.kind === 'same') {
    const code = `<td class="c">${html.b[row.b]}</td>`;
    if (layout === 'single') return `<tr>${number(row.b)}${code}</tr>`;
    if (layout === 'unified') return `<tr>${number(row.a)}${number(row.b)}${code}</tr>`;
    return `<tr>${number(row.a)}<td class="c">${html.a[row.a]}</td>${number(row.b)}${code}</tr>`;
  }
  const removed =
    row.a === undefined
      ? '<td class="c none"></td>'
      : `<td class="c del"><span class="visually-hidden">${words.removedLine}</span>${html.a[row.a]}</td>`;
  const added =
    row.b === undefined
      ? '<td class="c none"></td>'
      : `<td class="c add"><span class="visually-hidden">${words.addedLine}</span>${html.b[row.b]}</td>`;
  if (layout === 'split') {
    const left = row.a === undefined ? 'none' : 'del';
    const right = row.b === undefined ? 'none' : 'add';
    return `<tr>${number(row.a, left)}${removed}${number(row.b, right)}${added}</tr>`;
  }
  return row.a === undefined
    ? `<tr>${number(undefined, 'add')}${number(row.b, 'add')}${added}</tr>`
    : `<tr>${number(row.a, 'del')}${number(undefined, 'del')}${removed}</tr>`;
}

/**
 * What a copy of a selection in the diff gives, as Chromium copies the tables: each row it takes
 * in on a line of its own, the old and the new line a tab apart (no tab before a new line with no
 * old one), a fold as its label, and a line break at the end when the selection goes past the end
 * of its last row. Firefox would end the lines with CRLF on Windows, put a tab before a lone new
 * line, leave out that last line break and every table it has not laid out. The words for screen
 * readers are left out. Undefined for a selection that is not all in the diff.
 */
function copiedText(sheet: HTMLElement, selection: Selection | null): string | undefined {
  if (selection?.rangeCount !== 1 || selection.isCollapsed) return undefined;
  const range = selection.getRangeAt(0);
  if (!sheet.contains(range.commonAncestorContainer)) return undefined;
  const rows = [...sheet.querySelectorAll('tr')].filter((row) => range.intersectsNode(row));
  const last = rows.at(-1);
  if (!last) return undefined;
  const lines = rows.map((row) => {
    if (row.classList.contains('fold')) return row.textContent ?? '';
    const sides = [...row.querySelectorAll('td.c')]
      .filter((cell) => range.intersectsNode(cell))
      .map((cell) => takenFrom(cell, range));
    while (sides.length > 1 && sides[0] === '') sides.shift();
    return sides.join('\t');
  });
  const past = range.comparePoint(last, last.childNodes.length) <= 0;
  return lines.join('\n') + (past ? '\n' : '');
}

/** The text of a cell that a range takes in, without the words for screen readers. */
function takenFrom(cell: Element, range: Range): string {
  let text = '';
  const walker = document.createTreeWalker(cell, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (node.parentElement?.closest('.visually-hidden') || !range.intersectsNode(node)) continue;
    const data = (node as Text).data;
    const start = node === range.startContainer ? range.startOffset : 0;
    const end = node === range.endContainer ? range.endOffset : data.length;
    text += data.slice(start, end);
  }
  return text;
}

function foldHtml(columns: number, data: string, label: string): string {
  return `<tr class="fold"><td colspan="${columns}"><button type="button" class="fold-button" ${data}>${label}</button></td></tr>`;
}
