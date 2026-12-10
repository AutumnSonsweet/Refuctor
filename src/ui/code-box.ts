/** The two code boxes: a textarea with line numbers for input, and a read-only view. Both are coloured. */
import type { LanguageId } from '../languages.ts';
import { h } from './dom.ts';
import { highlightLines, linesHtml, tokensOf } from './highlight/index.ts';
import type { Token } from './highlight/types.ts';
import { hush, hushable, wake } from './hush.ts';
import { isGoShortcut } from './keys.ts';

export function countLines(text: string): number {
  if (text === '') return 0;
  let lines = 1;
  for (let i = text.indexOf('\n'); i !== -1; i = text.indexOf('\n', i + 1)) lines++;
  return text.endsWith('\n') ? lines - 1 : lines;
}

/** The line numbers from `first` to `last`, one to a line. */
function numbers(first: number, last: number): string {
  if (first > last) return '';
  let out = String(first);
  for (let i = first + 1; i <= last; i++) out += `\n${i}`;
  return out;
}

/**
 * Where code differs from what it was: the same before `start`, and from `end` on, which was
 * `shift` characters earlier before.
 */
interface Edit {
  start: number;
  end: number;
  shift: number;
}

/** Characters compared at once while looking for an edit, a stretch at a time, then one by one. */
const STRIDE = 1024;

export function editOf(before: string, after: string): Edit {
  const most = Math.min(before.length, after.length);
  let start = 0;
  while (
    start + STRIDE <= most &&
    before.slice(start, start + STRIDE) === after.slice(start, start + STRIDE)
  )
    start += STRIDE;
  while (start < most && before.charCodeAt(start) === after.charCodeAt(start)) start++;
  const room = most - start;
  const fromEnd = (text: string, same: number, length: number) =>
    text.slice(text.length - same - length, text.length - same);
  let same = 0;
  while (same + STRIDE <= room && fromEnd(before, same, STRIDE) === fromEnd(after, same, STRIDE))
    same += STRIDE;
  while (
    same < room &&
    before.charCodeAt(before.length - 1 - same) === after.charCodeAt(after.length - 1 - same)
  )
    same++;
  return { start, end: after.length - same, shift: after.length - before.length };
}

/** The first of the tokens that ends after an offset. */
function firstEndingAfter(tokens: readonly Token[], offset: number): number {
  let low = 0;
  let high = tokens.length;
  while (low < high) {
    const middle = (low + high) >>> 1;
    if ((tokens[middle] as Token).end <= offset) low = middle + 1;
    else high = middle;
  }
  return low;
}

/**
 * The tokens read from code before an edit that still hold after it, between two offsets of the
 * code after: those before the edit as they were, and those after it moved with the text.
 */
export function tokensBetween(
  tokens: readonly Token[],
  edit: Edit,
  from: number,
  to: number,
): Token[] {
  const kept: Token[] = [];
  for (let i = firstEndingAfter(tokens, from); i < tokens.length; i++) {
    const token = tokens[i] as Token;
    if (token.end > edit.start || token.start >= to) break;
    kept.push(token);
  }
  const after = edit.end - edit.shift;
  for (
    let i = firstEndingAfter(tokens, Math.max(from - edit.shift, after));
    i < tokens.length;
    i++
  ) {
    const token = tokens[i] as Token;
    if (token.start + edit.shift >= to) break;
    if (token.start < after) continue;
    kept.push({ ...token, start: token.start + edit.shift, end: token.end + edit.shift });
  }
  return kept;
}

/** Where a line, counted from 0, starts in the code; its end when it has fewer lines. */
function offsetOfLine(code: string, line: number): number {
  let at = 0;
  for (let i = 0; i < line; i++) {
    const next = code.indexOf('\n', at);
    if (next === -1) return code.length;
    at = next + 1;
  }
  return at;
}

export interface Editor {
  value(): string;
  set(text: string): void;
  /** Colours the code as this language from now on. */
  setLanguage(language: LanguageId): void;
  focus(): void;
  /** Puts the caret at a position and selects that line, to point at a syntax error. */
  reveal(line: number, column: number): void;
}

export interface EditorParts {
  area: HTMLTextAreaElement;
  gutter: HTMLElement;
  /** A `pre` under the textarea, with a `code` inside, that shows the code in colour. */
  paint: HTMLElement;
}

/**
 * Code up to this length is coloured as it is typed. Longer code is coloured again once typing
 * stops for PAUSE ms, as reading all its tokens on every key would make typing lag on a slow
 * phone; until then what is typed shows plain, and the colours around it move with the text.
 */
const LIVE_LIMIT = 100_000;
const PAUSE = 300;
/** Lines drawn past each edge of the view, so that most scrolling needs no drawing. */
const MARGIN = 40;

/**
 * The textarea's own text is transparent, over a layer with the same code in colour that moves
 * with its scrolling. The browser still does the typing, selecting, undoing and input methods.
 * The layer holds only the lines in view and a margin around them, and the line numbers only
 * theirs, so a long file costs no more to draw than a short one.
 */
export function mountEditor(
  { area, gutter, paint }: EditorParts,
  language: LanguageId,
  on: { input: (inputType: string) => void; submit: () => void },
): Editor {
  const layer = paint.querySelector('code');
  if (!layer) throw new Error('Missing editor paint');
  // The numbers of the drawn lines, and the last line's number out of sight, which keeps the
  // column as wide as it needs.
  const drawn = h('span', { class: 'lines' });
  const widest = h('span', { class: 'widest' });
  gutter.replaceChildren(drawn, widest);
  let numbered = 0;
  let frame = 0;
  let pause = 0;
  /** The code the layer shows. */
  let text = '';
  /** The code the tokens were read from, the language they were read as, and where it differs. */
  let read = '';
  let readAs: LanguageId | undefined;
  let tokens: readonly Token[] = [];
  let edit = editOf(read, text);
  /** The lines in the layer, from the first to the one after the last. */
  let from = 0;
  let to = 0;

  const lineHeight = () => Number.parseFloat(getComputedStyle(area).lineHeight) || 18;

  /** The tokens of the lines in the layer, from what was read before if the code changed since. */
  const tokensDrawn = () =>
    text === read
      ? tokens
      : tokensBetween(tokens, edit, offsetOfLine(text, from), offsetOfLine(text, to));

  /** Moves the layer and the line numbers with the textarea, drawing lines that come into view. */
  const follow = (redraw = false) => {
    const height = lineHeight();
    const top = Math.floor(area.scrollTop / height);
    const bottom = Math.ceil((area.scrollTop + area.clientHeight) / height);
    if (redraw || top < from || bottom > to) {
      from = Math.max(0, top - MARGIN);
      to = bottom + MARGIN;
      layer.innerHTML = linesHtml(text, tokensDrawn(), { from, to }).join('\n');
      drawn.textContent = numbers(from + 1, Math.min(to, numbered));
    }
    const offset = from * height - area.scrollTop;
    drawn.style.transform = `translateY(${offset}px)`;
    layer.style.transform = `translate(${-area.scrollLeft}px, ${offset}px)`;
  };
  /** Reads the tokens of the code shown, and draws them. */
  const colour = () => {
    clearTimeout(pause);
    read = text;
    readAs = language;
    tokens = tokensOf(read, language);
    follow(true);
  };
  const draw = () => {
    cancelAnimationFrame(frame);
    frame = 0;
    text = area.value;
    const lines = Math.max(1, countLines(text) + (text.endsWith('\n') ? 1 : 0));
    if (lines !== numbered) {
      widest.textContent = String(lines);
      numbered = lines;
    }
    if (text === read && readAs === language) {
      clearTimeout(pause);
      follow(true);
    } else if (text.length <= LIVE_LIMIT) colour();
    else {
      edit = editOf(read, text);
      clearTimeout(pause);
      pause = window.setTimeout(colour, PAUSE);
      follow(true);
    }
  };
  // Keys held down send several inputs a frame: the layer is drawn once, before the frame shows.
  const redraw = () => {
    frame ||= requestAnimationFrame(draw);
  };

  area.addEventListener('input', (event) => {
    redraw();
    on.input((event as InputEvent).inputType ?? '');
  });
  area.addEventListener('scroll', () => follow());
  // A taller box shows lines that were not drawn.
  new ResizeObserver(() => follow()).observe(area);
  // Chrome is slow to select and paste in long code beside views that skip what is out of sight,
  // so they are hushed while the source is worked in (`hush.ts`): as it is focused, and again at
  // a key or a click once something new is shown in them.
  area.addEventListener('focus', hush);
  area.addEventListener('pointerdown', hush);
  area.addEventListener('blur', wake);
  area.addEventListener('keydown', (event) => {
    hush();
    if (isGoShortcut(event)) {
      event.preventDefault();
      on.submit();
    }
  });
  draw();

  return {
    value: () => area.value,
    set(text) {
      area.value = text;
      area.scrollTop = 0;
      area.scrollLeft = 0;
      draw();
    },
    setLanguage(next) {
      if (next === language) return;
      language = next;
      draw();
    },
    focus: () => area.focus(),
    reveal(line, column) {
      const lines = area.value.split('\n');
      let start = 0;
      for (let i = 0; i < line - 1 && i < lines.length; i++)
        start += (lines[i] as string).length + 1;
      const length = lines[line - 1]?.length ?? 0;
      area.focus();
      area.setSelectionRange(start + Math.min(column - 1, length), start + length);
      // Bring the line into view: browsers only scroll to the caret on some platforms.
      const lineHeight = Number.parseFloat(getComputedStyle(area).lineHeight) || 20;
      area.scrollTop = Math.max(0, (line - 3) * lineHeight);
    },
  };
}

export interface Viewer {
  show(code: string, language: LanguageId): void;
  clear(): void;
  selectAll(): void;
}

/**
 * Lines in each block of the result view. The browser lays out only the blocks in view
 * (`content-visibility` in base.css), so a long result costs the page little more to show than
 * a short one, while all of it stays in the page for selecting, copying, finding and reading
 * aloud.
 */
const BLOCK_LINES = 200;

/** The lines' HTML in blocks of BLOCK_LINES, each sized for its lines while out of view. */
function blocks(lines: readonly string[]): string {
  let out = '';
  for (let at = 0; at < lines.length; at += BLOCK_LINES) {
    const block = lines.slice(at, at + BLOCK_LINES);
    out += `<span class="block" style="--lines: ${block.length}">${block.join('\n')}</span>`;
  }
  return out;
}

export function mountViewer(box: HTMLElement, gutter: HTMLElement, output: HTMLElement): Viewer {
  hushable({ scroller: box, lists: [gutter, output] });
  return {
    show(code, language) {
      wake();
      const lines = highlightLines(code, language);
      const count = Math.max(1, lines.length);
      gutter.innerHTML = blocks(Array.from({ length: count }, (_, i) => String(i + 1)));
      output.innerHTML = blocks(lines);
      box.scrollTop = 0;
      box.scrollLeft = 0;
    },
    clear() {
      wake();
      gutter.textContent = '';
      output.textContent = '';
    },
    selectAll() {
      const range = document.createRange();
      range.selectNodeContents(output);
      const selection = getSelection();
      selection?.removeAllRanges();
      selection?.addRange(range);
    },
  };
}
