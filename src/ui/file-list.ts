/**
 * The files of a refuctored project, as rows: what became of each one, in git's words, and its
 * text before and after. Shown as a tree of folders, the way editors show a project.
 */
import type { FileResult, SyntaxProblem } from '../engine/types.ts';
import { type Entry, readText, sourceOf } from '../files/project.ts';
import type { ProjectRun } from '../files/web-project.ts';
import { h } from './dom.ts';
import type { FileStatus, Strings } from './strings/types.ts';

export interface FileRow {
  path: string;
  status: FileStatus;
  /** The path a renamed file had. */
  from?: string;
  /** Stays the same from run to run: the path of the input file, or of the new file. */
  key: string;
  /** What a new file is for, or why a file was left alone. */
  note: string;
  /** Lines added and removed; none for a file that is not shown as text. */
  lines?: { added: number; removed: number };
  /** The texts to compare: none before for a new file. */
  before?: string;
  after?: string;
  /** Why there are no texts to compare. */
  hidden?: 'binary' | 'too-big';
}

/** Texts larger than this are not shown: the page would stall drawing them. */
const SHOWN_LIMIT = 2 * 1024 * 1024;
const NO_LINES = { added: 0, removed: 0 };
const CHANGED: ReadonlySet<FileStatus> = new Set(['modified', 'renamed', 'added']);

/** Modified, renamed or added: a file the run changed. */
export const isChanged = (row: FileRow) => CHANGED.has(row.status);
const byPath = (a: FileRow, b: FileRow) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0);

export function fileRows(strings: Strings, run: ProjectRun, entries: readonly Entry[]): FileRow[] {
  const bytes = new Map(entries.map((e) => [e.path, e.bytes]));
  const unparsed = new Map(run.result.skipped.map((s) => [s.path, s.error]));
  const rows = run.result.files.flatMap((file): FileRow[] => {
    if (file.status === 'deleted') return [];
    const error = unparsed.get(file.path);
    const before =
      file.status === 'added'
        ? undefined
        : file.status === 'unchanged'
          ? file.code
          : readText(bytes.get(sourceOf(file)) ?? new Uint8Array())?.code;
    const row: FileRow = {
      path: file.path,
      status: error ? 'error' : statusOf(file),
      key: file.status === 'added' ? `new:${file.path}` : sourceOf(file),
      note: noteOf(strings, file, error),
      lines: run.lines[file.path] ?? NO_LINES,
      ...(file.status === 'moved' ? { from: file.from } : {}),
    };
    const tooBig = file.code.length > SHOWN_LIMIT || (before?.length ?? 0) > SHOWN_LIMIT;
    return [tooBig ? { ...row, hidden: 'too-big' } : { ...row, before, after: file.code }];
  });
  for (const path of run.others) {
    const row: FileRow = { path, status: 'unchanged', key: path, note: '' };
    const data = bytes.get(path);
    const text = data && data.length <= SHOWN_LIMIT ? readText(data)?.code : undefined;
    if (text !== undefined) rows.push({ ...row, lines: NO_LINES, before: text, after: text });
    else rows.push({ ...row, hidden: data && data.length > SHOWN_LIMIT ? 'too-big' : 'binary' });
  }
  return rows.sort(byPath);
}

function statusOf(file: Exclude<FileResult, { status: 'deleted' }>): FileStatus {
  return file.status === 'moved' ? 'renamed' : file.status;
}

function noteOf(strings: Strings, file: FileResult, error: SyntaxProblem | undefined): string {
  const words = strings.project;
  if (error) return words.syntaxError(error);
  if (file.status !== 'added') return '';
  if (file.by === 'dead-files') return words.copyOf(file.from);
  return file.by === 'move-files' ? words.packageFor(file.from) : words.relayFor(file.from);
}

/** Files changed, and lines added and removed in them all. */
export function totalsOf(rows: readonly FileRow[]): {
  files: number;
  added: number;
  removed: number;
} {
  let added = 0;
  let removed = 0;
  for (const row of rows) {
    added += row.lines?.added ?? 0;
    removed += row.lines?.removed ?? 0;
  }
  return { files: rows.filter(isChanged).length, added, removed };
}

interface Folder {
  folders: Map<string, Folder>;
  files: FileRow[];
}

function folders(rows: readonly FileRow[]): Folder {
  const root: Folder = { folders: new Map(), files: [] };
  for (const row of rows) {
    const parts = row.path.split('/');
    parts.pop();
    let at = root;
    for (const part of parts) {
      let next = at.folders.get(part);
      if (!next) {
        next = { folders: new Map(), files: [] };
        at.folders.set(part, next);
      }
      at = next;
    }
    at.files.push(row);
  }
  return root;
}

/**
 * A chevron, right when what it opens is closed and down when open, drawn as a picture of both:
 * the stylesheet shows the one that fits. A folder's, and on one column the file list's own.
 * Turning one around would give each folder a layer of its own, and with thousands of rows every
 * pointer move over the list would go through them.
 */
let chevron: HTMLTemplateElement | undefined;
export function chevronIcon(): Node {
  if (!chevron) {
    chevron = document.createElement('template');
    chevron.innerHTML =
      '<svg viewBox="0 0 16 16" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.5">' +
      '<path class="shut" d="M6 3.75 10.25 8 6 12.25"/><path class="open" d="M3.75 6 8 10.25 12.25 6"/></svg>';
  }
  return chevron.content.cloneNode(true);
}

/** The one folder in a folder that holds nothing else: the tree shows the two on one row. */
const soleFolder = (folder: Folder) =>
  folder.files.length === 0 && folder.folders.size === 1 ? [...folder.folders][0] : undefined;

export interface FileList {
  /** Lists the files and returns them in the order the tree shows them. */
  show(rows: readonly FileRow[]): FileRow[];
  /** Marks a file as the one shown, opening the folders it is in, and returns its button. */
  mark(key: string): HTMLButtonElement | undefined;
}

export function mountFileList(
  list: HTMLUListElement,
  strings: Strings,
  /** `moved`: gone onto with the arrow keys, rather than opened with a click or Enter. */
  onPick: (key: string, moved: boolean) => void,
): FileList {
  const words = strings.project;
  const files = new Map<string, HTMLButtonElement>();
  const keys = new WeakMap<HTMLButtonElement, string>();
  /** The files listed, top to bottom. */
  let order: FileRow[] = [];
  /** Folders closed by the user, by path: they stay closed from run to run. */
  const closed = new Set<string>();
  let marked: HTMLButtonElement | undefined;

  const fileItem = (row: FileRow, depth: number) => {
    const slash = row.path.lastIndexOf('/') + 1;
    const button = h(
      'button',
      {
        type: 'button',
        class: 'row',
        role: 'treeitem',
        'aria-level': depth + 1,
        'data-status': row.status,
        tabindex: -1,
        title: row.path,
        // The tree shows the folder above the name, and the status as a letter: a screen reader
        // gets them in words. A label, not hidden text: hidden text is laid out apart from the
        // rest, which for thousands of rows makes every click and hover on the list slow.
        'aria-label': `${row.path} ${words.statuses[row.status]}`,
      },
      h('span', { class: 'row-name' }, row.path.slice(slash)),
      h('span', { class: 'row-letter', 'aria-hidden': 'true' }, words.letters[row.status]),
    );
    button.style.setProperty('--depth', String(depth));
    button.addEventListener('click', () => onPick(row.key, false));
    files.set(row.key, button);
    keys.set(button, row.key);
    order.push(row);
    return h('li', { role: 'none' }, button);
  };

  const folderItem = (path: string, label: string, depth: number, children: HTMLLIElement[]) => {
    const open = !closed.has(path);
    const button = h(
      'button',
      {
        type: 'button',
        class: 'row folder',
        role: 'treeitem',
        'aria-level': depth + 1,
        'aria-expanded': String(open),
        tabindex: -1,
      },
      h('span', { class: 'chevron', 'aria-hidden': 'true' }, chevronIcon()),
      h('span', { class: 'row-name' }, label),
    );
    button.style.setProperty('--depth', String(depth));
    const group = h('ul', { role: 'group', hidden: !open }, ...children);
    button.addEventListener('click', () =>
      setOpen(button, group, path, button.getAttribute('aria-expanded') !== 'true'),
    );
    button.dataset.path = path;
    return h('li', { role: 'none' }, button, group);
  };

  const setOpen = (button: HTMLElement, group: HTMLElement, path: string, open: boolean) => {
    button.setAttribute('aria-expanded', String(open));
    group.hidden = !open;
    if (open) {
      closed.delete(path);
      return;
    }
    closed.add(path);
    // The list's one tab stop, and the focus, come out of the folder onto it.
    const stop = group.querySelector<HTMLElement>('[tabindex="0"]');
    if (stop) {
      stop.tabIndex = -1;
      button.tabIndex = 0;
    }
    if (group.contains(document.activeElement)) button.focus();
  };

  /** Folders first, then files, each in name order. */
  const items = (at: Folder, prefix: string, depth: number): HTMLLIElement[] => {
    const out: HTMLLIElement[] = [];
    for (const [name, child] of [...at.folders].sort(([a], [b]) => (a < b ? -1 : 1))) {
      let label = name;
      let inner = child;
      for (let only = soleFolder(inner); only; only = soleFolder(inner)) {
        label += `/${only[0]}`;
        inner = only[1];
      }
      const path = `${prefix}${label}`;
      out.push(folderItem(path, label, depth, items(inner, `${path}/`, depth + 1)));
    }
    for (const row of at.files) out.push(fileItem(row, depth));
    return out;
  };

  const visible = () =>
    [...list.querySelectorAll<HTMLButtonElement>('button')].filter((b) => !b.closest('[hidden]'));
  const groupOf = (button: HTMLElement) => button.nextElementSibling as HTMLElement;
  /** The folder a row is in: its list's button, unless the list is the tree itself. */
  const parentFolder = (button: HTMLElement) => {
    const group = button.parentElement?.parentElement;
    return group && group !== list ? (group.previousElementSibling as HTMLButtonElement) : null;
  };

  const focus = (button: HTMLButtonElement) => {
    button.focus();
    // Moving onto a file shows it, as in an editor's file list.
    const key = keys.get(button);
    if (key !== undefined) onPick(key, true);
  };

  list.addEventListener('keydown', (event) => {
    const button = event.target as HTMLButtonElement;
    const all = visible();
    const at = all.indexOf(button);
    if (at === -1) return;
    const isFolder = button.classList.contains('folder');
    const open = button.getAttribute('aria-expanded') === 'true';
    let target: HTMLButtonElement | undefined | null;
    switch (event.key) {
      case 'ArrowDown':
        target = all[at + 1];
        break;
      case 'ArrowUp':
        target = all[at - 1];
        break;
      case 'Home':
        target = all[0];
        break;
      case 'End':
        target = all.at(-1);
        break;
      case 'ArrowRight':
        if (isFolder && !open) button.click();
        else if (isFolder) target = all[at + 1];
        break;
      case 'ArrowLeft':
        if (isFolder && open) button.click();
        else target = parentFolder(button);
        break;
      default:
        return;
    }
    event.preventDefault();
    if (target) {
      button.tabIndex = -1;
      target.tabIndex = 0;
      focus(target);
    }
  });

  return {
    show(rows) {
      files.clear();
      order = [];
      marked = undefined;
      list.replaceChildren(...items(folders(rows), '', 0));
      const first = list.querySelector('button');
      if (first) first.tabIndex = 0;
      return order;
    },
    mark(key) {
      const next = files.get(key);
      if (!next) return undefined;
      for (const button of list.querySelectorAll<HTMLButtonElement>('[tabindex="0"]')) {
        button.tabIndex = -1;
      }
      marked?.removeAttribute('aria-current');
      next.setAttribute('aria-current', 'true');
      next.tabIndex = 0;
      marked = next;
      for (let folder = parentFolder(next); folder; folder = parentFolder(folder)) {
        const group = groupOf(folder);
        if (folder.getAttribute('aria-expanded') !== 'true') {
          setOpen(folder, group, folder.dataset.path ?? '', true);
        }
      }
      return next;
    },
  };
}
