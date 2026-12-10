/**
 * The project mode: open a folder, a zip or the example project, see what became of each file
 * as a diff, and download the result as a zip. Loads the first time the mode is opened.
 */
import '../styles/project.css';
import type { Level } from '../engine/types.ts';
import { EXAMPLE_PROJECT, EXAMPLE_PROJECT_NAME } from '../examples/project.ts';
import { PAGE_LIMITS } from '../files/project.ts';
import type { ProjectRun } from '../files/web-project.ts';
import { LANGUAGES, PROJECT_LANGUAGE_IDS, projectLanguageOf } from '../languages.ts';
import { TimeoutError } from '../workers/rpc.ts';
import { mountDiffView } from './diff-view.ts';
import { h, isStacked, prefersReducedMotion } from './dom.ts';
import { acceptDrops, type Drop } from './drop.ts';
import {
  chevronIcon,
  type FileRow,
  fileRows,
  isChanged,
  mountFileList,
  totalsOf,
} from './file-list.ts';
import { createJobs, type Job } from './jobs.ts';
import { mountLevels, notedLanguage } from './levels.ts';
import { mountPanel } from './panel.ts';
import {
  dropped,
  exampleProject,
  type LoadProblem,
  load,
  type Project,
  picked,
  type Source,
  WALK_LIMIT,
} from './project-input.ts';
import { transformList } from './report.ts';
import { mountSash } from './sash.ts';
import type { ProjectApi } from './services.ts';
import type { Strings } from './strings/types.ts';

/** The level a project starts at: the first one that moves files around. */
const FIRST_LEVEL: Level = 'legacy';
/** The command line's flag for a project's own tests, named in the panel's note on checking. */
const TEST_FLAG = '--test';
/** The flag for a project with Python or Go tests: the command line finds how to run them. */
const AUTO_TESTS = `${TEST_FLAG} auto`;
/** WeChat's own browser cannot save downloads. */
const IN_WECHAT = /MicroMessenger/i.test(navigator.userAgent);

/** What the rest of the page can ask of the project mode. */
export interface ProjectMode {
  /** Opens what was dropped on the file mode: folders, zips, several files. */
  open(drop: Drop): void;
}

export function mountProject(panel: HTMLElement, strings: Strings, api: ProjectApi): ProjectMode {
  const words = strings.project;

  // The toolbar: ways to open a project, the level, another seed, the download.
  const folderInput = h('input', {
    type: 'file',
    webkitdirectory: true,
    multiple: true,
    hidden: true,
  });
  const zipInput = h('input', { type: 'file', accept: '.zip,application/zip', hidden: true });
  const folderButton = h('button', { type: 'button', class: 'quiet' }, words.openFolder);
  const zipButton = h('button', { type: 'button', class: 'quiet' }, words.openZip);
  const exampleButton = h('button', { type: 'button', class: 'quiet' }, words.example);
  const levelBox = h('div', {
    class: 'segmented levels',
    role: 'radiogroup',
    'aria-labelledby': 'project-levels-label',
  });
  const againButton = h('button', { type: 'button', class: 'quiet', disabled: true }, words.again);
  const downloadButton = h(
    'button',
    { type: 'button', class: 'go', disabled: true },
    words.download,
  );
  const status = h('span', { class: 'toolbar-status', role: 'status', 'aria-live': 'polite' });
  const toolbar = h(
    'div',
    { class: 'toolbar' },
    h(
      'div',
      { class: 'tool' },
      h('span', { class: 'tool-label', id: 'project-open-label' }, words.open),
      h(
        'div',
        { class: 'openers', role: 'group', 'aria-labelledby': 'project-open-label' },
        folderButton,
        zipButton,
        exampleButton,
      ),
      h('span', { class: 'tool-note' }, words.dropHint),
    ),
    h(
      'div',
      { class: 'tool' },
      h('span', { class: 'tool-label', id: 'project-levels-label' }, words.levelsLabel),
      levelBox,
    ),
    h('div', { class: 'toolbar-end' }, status, againButton, downloadButton),
    folderInput,
    zipInput,
  );
  const hint = h('p', { class: 'hint', role: 'status', 'aria-live': 'polite' });

  // The status bar: the tests not run, what changed, what was left out.
  const changedCount = h('span', { class: 'status-item status-value' });
  const changedLines = h('span', { class: 'status-item stat' });
  const ignoredNote = h('span', { class: 'status-item status-label' });
  const outsideNote = h('span', { class: 'status-item status-label' });
  const summary = h(
    'div',
    { class: 'status-items', hidden: true },
    h(
      'span',
      { class: 'status-item verdict-mark', 'data-state': 'skip' },
      strings.verdictShort.skip,
    ),
    changedCount,
    changedLines,
    ignoredNote,
    outsideNote,
  );

  // The files on the left, the diff of the one picked on the right.
  const wait = h('p', { class: 'placeholder project-wait' });
  const projectName = h('h2', { class: 'project-name' });
  const list = h('ul', {
    class: 'file-list',
    id: 'project-files',
    role: 'tree',
    'aria-label': words.files,
  });
  // On one column the list is folded into its head, which says how many files changed, until
  // opened (project.css).
  const filesSaid = h('span', {});
  const filesToggle = h(
    'button',
    { type: 'button', class: 'files-toggle', 'aria-expanded': 'false', 'aria-controls': list.id },
    filesSaid,
    h('span', { class: 'chevron', 'aria-hidden': 'true' }, chevronIcon()),
  );
  const unchangedBox = h('input', { type: 'checkbox' });
  const unchangedLabel = h('span');
  const filesFoot = h(
    'div',
    { class: 'files-foot' },
    h('label', { class: 'check' }, unchangedBox, unchangedLabel),
  );
  // On one column, the files before and after the one shown, in the list's order, beside its tab.
  const step = (label: string, path: string) =>
    h(
      'button',
      { type: 'button', class: 'diff-step', 'aria-label': label, title: label, disabled: true },
      svgIcon(path),
    );
  const previousFile = step(words.previousFile, 'M10 3.75 5.75 8 10 12.25');
  const nextFile = step(words.nextFile, 'M6 3.75 10.25 8 6 12.25');
  const view = mountDiffView(strings, {
    actions: [h('span', { class: 'diff-steps' }, previousFile, nextFile)],
  });
  const sidebar = h(
    'aside',
    { class: 'sidebar', 'aria-label': words.files, 'data-folded': '' },
    h('div', { class: 'sidebar-head' }, projectName, filesToggle),
    list,
    filesFoot,
  );
  const result = h('div', { class: 'project-main' }, wait, sidebar, view.root);

  // The panel: why the page runs no tests here, and what each transform did.
  const untested = h('p', {});
  const sayUntested = (command: string) =>
    untested.replaceChildren(...withCode(words.untested(command), command));
  sayUntested(TEST_FLAG);
  const levelNote = h('p', { class: 'col-note' });
  const changes = h('div', { class: 'moves-host' });
  const idle = h('p', { class: 'col-note' });
  const column = (id: string, title: string, ...children: Node[]) =>
    h(
      'section',
      { class: 'panel-col', 'aria-labelledby': `project-${id}-title` },
      h('h2', { class: 'col-title', id: `project-${id}-title` }, title),
      h('div', { class: 'col-body', tabindex: 0 }, ...children),
    );
  const panelSection = h(
    'section',
    { class: 'panel', 'aria-label': words.details },
    h('button', { type: 'button', class: 'panel-toggle', 'aria-expanded': 'true' }),
    h(
      'div',
      { class: 'panel-body' },
      column(
        'check',
        words.check,
        h(
          'div',
          { class: 'verdict-box', 'data-state': 'skip' },
          h('p', { class: 'verdict-title' }, strings.verdictTitle.skip),
          h('div', { class: 'verdict' }, untested),
        ),
      ),
      column('moves', words.changes, levelNote, changes, idle),
    ),
  );
  const panelSash = h('div', { class: 'sash sash-y' });
  const statusbar = h('footer', { class: 'statusbar' }, summary);
  panel.append(toolbar, hint, result, panelSash, panelSection, statusbar);
  mountPanel(panel, strings);
  mountFilesSash(panel, result, words.resizeFiles);

  const fileList = mountFileList(list, strings, (key, moved) => pick(key, { byUser: true, moved }));

  let level = FIRST_LEVEL;
  let seed = 1;
  const jobs = createJobs();
  let shown: { project: Project; run: ProjectRun; rows: FileRow[] } | undefined;
  /** The project asked for last: the one shown, or one on its way. Levels and seeds rerun it. */
  let project: Project | undefined;
  let pickedKey: string | undefined;
  /** The files in the list, top to bottom, for the steps from one to the next. */
  let listed: FileRow[] = [];
  let zipping = false;

  const levels = mountLevels(levelBox, levelNote, strings, {
    name: 'project-level',
    first: level,
    pick: (picked) => {
      level = picked;
      if (project) void refuctor(project, startJob(words.working));
    },
  });

  /** A job for a press: newer jobs replace older ones, whose results are then dropped. */
  function startJob(message: string): Job {
    hint.textContent = '';
    status.textContent = message;
    wait.textContent = message;
    panel.dataset.state = shown ? 'refreshing' : 'working';
    result.setAttribute('aria-busy', 'true');
    // What is shown is about to be replaced, so it is not the one to download.
    downloadButton.disabled = true;
    return jobs.claim();
  }

  function finishJob(): void {
    status.textContent = '';
    delete panel.dataset.state;
    result.removeAttribute('aria-busy');
    setReading(false);
    downloadButton.disabled = zipping || !shown;
  }

  /** While a project is read there is nothing yet to set a level or a seed for. */
  function setReading(on: boolean): void {
    for (const input of levelBox.querySelectorAll('input')) input.disabled = on;
    againButton.disabled = on || !project;
  }

  /** Says what went wrong. A result already on screen stays. */
  function fail(message: string): void {
    finishJob();
    hint.textContent = message;
    wait.textContent = message;
  }

  const problems: Record<LoadProblem, string> = {
    empty: words.empty,
    unreadable: words.unreadable,
    bad: words.notZip,
    encrypted: words.encrypted,
    unsupported: words.unsupported,
    'too-many': words.tooMany(PAGE_LIMITS.files),
    'too-many-to-walk': words.tooManyToWalk(WALK_LIMIT),
    'too-large': words.tooLarge(PAGE_LIMITS.bytes / 1024 / 1024),
    'too-much-code': words.tooMuchCode(PAGE_LIMITS.codeBytes / 1024 / 1024),
    'too-much-python': words.tooMuchPython(PAGE_LIMITS.pythonBytes / 1024),
    'zip-too-large': words.zipTooLarge(PAGE_LIMITS.zipBytes / 1024 / 1024),
    'unzip-too-slow': words.unzipTooSlow,
  };

  async function open(source: Source | Project): Promise<void> {
    const job = startJob(words.reading);
    let next: Project;
    if ('entries' in source) next = source;
    else {
      setReading(true);
      const loaded = await load(source, (file) => api.unzip(file, job.signal));
      // Only another project can take over while one is read, and it sets the controls itself.
      if (!job.current()) return;
      if (!loaded.ok) return fail(problems[loaded.problem]);
      next = loaded.project;
    }
    if (!next.entries.some((e) => projectLanguageOf(e.path)))
      return fail(words.noScripts(PROJECT_LANGUAGE_IDS.map((id) => LANGUAGES[id].name)));
    project = next;
    seed = 1;
    levels.describe(notedLanguage(strings, next.entries));
    pickedKey = undefined;
    // Read: a level or a seed picked from now on is for this project.
    setReading(false);
    status.textContent = words.working;
    wait.textContent = words.working;
    await refuctor(next, job);
  }

  /**
   * Refuctors the project at the level and seed of the moment. Clicks on levels while the engine
   * works leave only the last one waiting for it: the calls of the jobs before are never sent.
   */
  async function refuctor(next: Project, job: Job): Promise<void> {
    let run: ProjectRun;
    try {
      run = await api.refuctorProject(
        next.entries,
        { level, seed, locale: strings.lang },
        job.signal,
      );
    } catch (error) {
      if (job.current()) fail(error instanceof TimeoutError ? words.tooSlow : strings.broken);
      return;
    }
    if (!job.current()) return;
    // Its scripts are all in an encoding the engine cannot read, or links.
    if (!run.result.files.some((f) => projectLanguageOf(f.path)))
      return fail(words.unreadableScripts);
    show(next, run);
    finishJob();
  }

  function show(next: Project, run: ProjectRun): void {
    const rows = fileRows(strings, run, next.entries);
    const focused = list.contains(document.activeElement);
    shown = { project: next, run, rows };
    const totals = totalsOf(rows);
    projectName.textContent = next.name;
    changedCount.textContent = words.changed(totals.files);
    filesSaid.textContent = words.changed(totals.files);
    changedLines.replaceChildren(
      h('span', { class: 'stat-added' }, `+${totals.added}`),
      h('span', { class: 'stat-removed' }, `\u2212${totals.removed}`),
    );
    const unchanged = rows.filter((r) => r.status === 'unchanged').length;
    unchangedLabel.textContent = words.showUnchanged(unchanged);
    filesFoot.hidden = unchanged === 0;
    ignoredNote.textContent = next.ignored.length ? words.ignored(next.ignored.length) : '';
    ignoredNote.hidden = next.ignored.length === 0;
    const outside = next.outside?.length ?? 0;
    outsideNote.textContent = outside ? words.outside(outside) : '';
    outsideNote.hidden = outside === 0;
    summary.hidden = false;
    sayUntested(run.tests ? AUTO_TESTS : TEST_FLAG);
    const transforms = transformList(strings, run.result.runs);
    changes.replaceChildren(transforms.list);
    idle.textContent = transforms.idle;
    wait.hidden = true;
    listFiles(focused);
  }

  /** The files in the tree: the ones that changed, or all of them when asked for. */
  function listFiles(focused = false): void {
    if (!shown) return;
    const { rows } = shown;
    const changed = rows.filter((r) => r.status !== 'unchanged');
    // When nothing changed there is nothing else to list.
    const all = unchangedBox.checked || changed.length === 0;
    listed = fileList.show(all ? rows : changed);
    const kept =
      listed.find((r) => r.key === pickedKey) ??
      listed.find((r) => isChanged(r)) ??
      listed.find((r) => r.status !== 'error') ??
      listed[0];
    if (kept) pick(kept.key, { focus: focused });
  }

  /**
   * Shows a file. `byUser`: picked from the list, so on one column the list folds away and the
   * diff comes into sight, unless `moved` onto with the arrow keys or a step, which go on from
   * file to file where they are.
   */
  function pick(key: string, { byUser = false, focus = false, moved = false }: Picked = {}): void {
    const row = shown?.rows.find((r) => r.key === key);
    const button = row && fileList.mark(key);
    if (!row || !button) return;
    const again = key === pickedKey && !focus && byUser;
    pickedKey = key;
    if (!again) view.show(row);
    if (focus) button.focus();
    stepsFrom(key);
    if (byUser && !moved && isStacked()) {
      // The list folds away once a file is picked from it, and the diff comes into sight.
      if (list.contains(document.activeElement)) filesToggle.focus({ preventScroll: true });
      foldFiles(true);
      view.root.scrollIntoView({
        behavior: prefersReducedMotion() ? 'auto' : 'smooth',
        block: 'start',
      });
    }
  }

  /** Folds the list into its head on one column, or opens it. */
  function foldFiles(fold: boolean): void {
    sidebar.toggleAttribute('data-folded', fold);
    filesToggle.setAttribute('aria-expanded', String(!fold));
  }

  /** Lets the steps go to the files before and after the one shown, where there are any. */
  function stepsFrom(key: string): void {
    const at = listed.findIndex((r) => r.key === key);
    const focused = document.activeElement;
    previousFile.disabled = at <= 0;
    nextFile.disabled = at < 0 || at >= listed.length - 1;
    // A step that comes to the end hands the keyboard to the other.
    if (focused === previousFile && previousFile.disabled) nextFile.focus();
    if (focused === nextFile && nextFile.disabled) previousFile.focus();
  }

  /** Shows the file `by` places down the list from the one shown. */
  function stepFiles(by: number): void {
    const at = listed.findIndex((r) => r.key === pickedKey);
    const row = listed[at + by];
    // The step is in the diff's head, in sight: the page stays where it is.
    if (at >= 0 && row) pick(row.key, { byUser: true, moved: true });
  }

  async function download(): Promise<void> {
    if (IN_WECHAT) {
      hint.textContent = words.noDownloadHere;
      return;
    }
    if (!shown || zipping) return;
    const folder = `${shown.project.name}-refuctored`;
    zipping = true;
    downloadButton.disabled = true;
    try {
      save(
        await api.zipProject(folder, shown.project.entries, shown.run.result.files),
        `${folder}.zip`,
      );
    } catch {
      hint.textContent = strings.broken;
    } finally {
      zipping = false;
      downloadButton.disabled = !shown || panel.dataset.state !== undefined;
    }
  }

  folderButton.addEventListener('click', () => folderInput.click());
  zipButton.addEventListener('click', () => zipInput.click());
  exampleButton.addEventListener(
    'click',
    () => void open(exampleProject(EXAMPLE_PROJECT_NAME, EXAMPLE_PROJECT)),
  );
  folderInput.addEventListener('change', () => {
    if (folderInput.files?.length) void open(picked(folderInput.files));
    folderInput.value = '';
  });
  zipInput.addEventListener('change', () => {
    const file = zipInput.files?.[0];
    if (file) void open({ kind: 'zip', file });
    zipInput.value = '';
  });
  againButton.addEventListener('click', () => {
    if (!project) return;
    seed++;
    void refuctor(project, startJob(words.working));
  });
  downloadButton.addEventListener('click', () => void download());
  unchangedBox.addEventListener('change', () => listFiles());
  filesToggle.addEventListener('click', () => foldFiles(!sidebar.hasAttribute('data-folded')));
  previousFile.addEventListener('click', () => stepFiles(-1));
  nextFile.addEventListener('click', () => stepFiles(1));
  acceptDrops(panel, (drop) => void open(dropped(drop)));

  void open(exampleProject(EXAMPLE_PROJECT_NAME, EXAMPLE_PROJECT));
  return { open: (drop) => void open(dropped(drop)) };
}

/** The narrowest the file list may get, and the diff next to it. */
const MIN_FILES = 160;
const MIN_DIFF = 320;

/** A sash between the file list and the diff, which moves the list's width. */
function mountFilesSash(mode: HTMLElement, main: HTMLElement, label: string): void {
  const sidebar = main.querySelector<HTMLElement>(':scope > .sidebar');
  if (!sidebar) throw new Error('Missing file list');
  const sash = h('div', { class: 'sash sash-x' });
  sidebar.after(sash);
  const setWidth = (px: number | undefined) => {
    if (px === undefined) main.style.removeProperty('--files-w');
    else main.style.setProperty('--files-w', `${px}px`);
  };
  mountSash(sash, 'project:files', mode, {
    label,
    axis: 'x',
    grows: 1,
    size: () => sidebar.getBoundingClientRect().width,
    bounds: () => [MIN_FILES, Math.max(MIN_FILES, main.clientWidth - MIN_DIFF)],
    resize: (px) => {
      setWidth(px);
      return px;
    },
    restore: setWidth,
  });
}

/** How a file came to be shown (`pick`). */
interface Picked {
  byUser?: boolean;
  focus?: boolean;
  moved?: boolean;
}

/** A line drawn in the colour of the text, 16px square, as the tree draws its chevrons. */
function svgIcon(path: string): Node {
  const icon = document.createElement('template');
  icon.innerHTML =
    '<svg viewBox="0 0 16 16" width="16" height="16" fill="none" stroke="currentColor" ' +
    `stroke-width="1.5" aria-hidden="true"><path d="${path}"/></svg>`;
  return icon.content.cloneNode(true);
}

/** A text with a command-line word in it set as code, which keeps it on one line. */
function withCode(text: string, code: string): (string | Node)[] {
  const at = text.indexOf(code);
  if (at === -1) return [text];
  return [text.slice(0, at), h('code', {}, code), text.slice(at + code.length)];
}

function save(bytes: Uint8Array, name: string): void {
  const url = URL.createObjectURL(
    new Blob([bytes as Uint8Array<ArrayBuffer>], { type: 'application/zip' }),
  );
  const link = h('a', { href: url, download: name, hidden: true });
  // Some browsers download only from a link in the page.
  document.body.append(link);
  link.click();
  link.remove();
  // Some browsers start the download after the click returns.
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}
