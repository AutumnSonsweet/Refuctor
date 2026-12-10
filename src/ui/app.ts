import {
  LEVELS,
  type Level,
  type RefuctorOptions,
  type RefuctorResult,
  type TransformRun,
} from '../engine/types.ts';
import type { Example, ExampleSet, ExampleTitle } from '../examples/types.ts';
import { LANGUAGE_IDS, LANGUAGES, type LanguageId, languageOf, snippetPath } from '../languages.ts';
import type { ScoreReport } from '../score/index.ts';
import type { Identified } from '../snippets.ts';
import type { FixedCall } from '../verify/types.ts';
import { createVerifier, type Refuctored, type Verifier } from '../verify/verifier.ts';
import { PythonUnavailable } from '../workers/python-runtime.ts';
import { TimeoutError } from '../workers/rpc.ts';
import { copyText } from './clipboard.ts';
import { countLines, mountEditor, mountViewer } from './code-box.ts';
import { readCodeFile } from './code-file.ts';
import type { DiffView } from './diff-view.ts';
import { byId, h, isStacked, prefersReducedMotion } from './dom.ts';
import { acceptDrops, loneFile } from './drop.ts';
import { type Job as Claimed, createJobs } from './jobs.ts';
import { keepFile, keptFile } from './kept-file.ts';
import { goShortcut, isGoShortcut, usesCommandKey } from './keys.ts';
import { type LanguageChoice, mountLanguagePicker } from './language-picker.ts';
import { mountLevels } from './levels.ts';
import { mountModes } from './modes.ts';
import { mountPanel } from './panel.ts';
import { mountReport } from './report.ts';
import { mountSash } from './sash.ts';
import { createServices, RUN_BUDGETS } from './services.ts';
import type { Strings } from './strings/types.ts';
import { mountTabs } from './tabs.ts';

/**
 * The longest code the page takes; longer code is for the command line. Measured on a desktop
 * slowed down four times, as a slow phone: at this length pasting stalls the page for about half
 * a second, opening the diff for under a second, and the check is done in about five.
 */
const MAX_SOURCE = 200_000;
const FIRST_EXAMPLE: { language: LanguageId; id: string } = { language: 'javascript', id: 'cart' };
/** Scores kept by code: the source and a few results, enough to flip between levels. */
const KEPT_SCORES = 6;

type RunReason = 'go' | 'again' | 'level' | 'example' | 'language' | 'file';

/**
 * One press of a button (`jobs.ts`), with what it read off the page then, and the language of the
 * code, found first when it has to be.
 */
interface Job extends Claimed {
  language: LanguageId;
  options: RefuctorOptions;
}

/** The result on screen: its code, the source it was made from, and their language. */
interface Shown {
  code: string;
  source: string;
  language: LanguageId;
}

/** An example in the menu. `key` tells it apart from those of other languages. */
interface Listed {
  language: LanguageId;
  key: string;
  entry: ExampleTitle;
}

export interface AppConfig {
  strings: Strings;
  examples: Readonly<Record<LanguageId, ExampleSet>>;
}

/** Neither editor gets narrower than this, unless the window is too narrow for both. */
const MIN_EDITOR = 240;

/** The sash between the two editors moves the split, which is kept as a share of their width. */
function mountEditorSash(mode: HTMLElement, label: string): void {
  const editors = mode.querySelector<HTMLElement>('.editors');
  const first = editors?.firstElementChild;
  if (!editors || !first) throw new Error('Missing editors');
  const setSplit = (percent: number | undefined) => {
    if (percent === undefined) editors.style.removeProperty('--split');
    else editors.style.setProperty('--split', `${percent}%`);
  };
  mountSash(byId('sash-editors', HTMLElement), 'snippet:split', mode, {
    label,
    axis: 'x',
    grows: 1,
    size: () => first.getBoundingClientRect().width,
    bounds: () => {
      const width = editors.clientWidth;
      return [Math.min(MIN_EDITOR, width / 2), Math.max(width - MIN_EDITOR, width / 2)];
    },
    resize: (px) => {
      const percent = (px / editors.clientWidth) * 100;
      setSplit(percent);
      return percent;
    },
    restore: setSplit,
  });
}

export function startApp({ strings, examples }: AppConfig): void {
  const services = createServices();
  const verifiers = new Map<LanguageId, Verifier>();
  const verifierFor = (language: LanguageId): Verifier => {
    let verifier = verifiers.get(language);
    if (!verifier) {
      verifier = createVerifier(services.snippet(language), RUN_BUDGETS[language]);
      verifiers.set(language, verifier);
    }
    return verifier;
  };
  const report = mountReport(strings);
  const modes = mountModes(strings, services);
  const mode = byId('panel-snippet', HTMLElement);
  mountPanel(mode, strings);
  mountEditorSash(mode, strings.resize.editors);

  const exampleSelect = byId('example', HTMLSelectElement);
  const levelBox = byId('levels', HTMLElement);
  const levelNote = byId('level-note', HTMLElement);
  const goButton = byId('go', HTMLButtonElement);
  const againButton = byId('again', HTMLButtonElement);
  const copyButton = byId('copy', HTMLButtonElement);
  const hint = byId('hint', HTMLElement);
  const status = byId('status', HTMLElement);
  const resultPane = byId('result-pane', HTMLElement);
  const viewerBox = byId('viewer', HTMLElement);
  const diffHost = byId('diff', HTMLElement);
  const placeholder = byId('placeholder', HTMLElement);

  const listed: Listed[] = LANGUAGE_IDS.flatMap((language) =>
    examples[language].menu.map((entry) => ({ language, key: `${language}/${entry.id}`, entry })),
  );
  /** Each language's examples with their code, once the page has them. */
  const loaded = new Map<LanguageId, readonly Example[]>();
  const loading = new Map<LanguageId, Promise<readonly Example[]>>();
  for (const language of LANGUAGE_IDS) {
    const set = examples[language].examples;
    if (typeof set !== 'function') loaded.set(language, set);
  }
  /** Fetches a language's examples, once; a fetch that failed is tried again on the next pick. */
  function loadExamples(language: LanguageId): Promise<readonly Example[]> {
    const set = examples[language].examples;
    if (typeof set !== 'function') return Promise.resolve(set);
    let pending = loading.get(language);
    if (!pending) {
      pending = set().then(
        (all) => {
          loaded.set(language, all);
          return all;
        },
        (error: unknown) => {
          loading.delete(language);
          throw error;
        },
      );
      loading.set(language, pending);
    }
    return pending;
  }
  const exampleIn = (all: readonly Example[] | undefined, picked: Listed) =>
    all?.find((example) => example.id === picked.entry.id);
  /** The example in the menu whose code the editor holds, of those the page has. */
  const listedFor = (code: string) =>
    listed.find(
      (e) => e.language === editorLanguage && exampleIn(loaded.get(e.language), e)?.code === code,
    );
  /**
   * Counts what the editor was told to show, so that an example whose code comes late shows only
   * if nothing was opened or typed after it was picked.
   */
  let opening = 0;
  /** The language of the code in the editor. */
  let editorLanguage = FIRST_EXAMPLE.language;
  /** What the language menu says: one language, or to detect it from the code. */
  let languageChoice: LanguageChoice = 'auto';
  /**
   * Whether editorLanguage is known to fit the code: an example, a file, a pick or a detection
   * says so. Editing the code while the choice is auto makes it a question again.
   */
  let languageKnown = true;
  const languageNames = LANGUAGE_IDS.map((id) => LANGUAGES[id].name);

  const source = byId('source', HTMLTextAreaElement);
  const editor = mountEditor(
    {
      area: source,
      gutter: byId('source-gutter', HTMLElement),
      paint: byId('source-paint', HTMLElement),
    },
    editorLanguage,
    {
      input: (inputType) => {
        opening++;
        const code = editor.value();
        const match = listedFor(code);
        exampleSelect.value = match?.key ?? '';
        if (languageChoice !== 'auto' || match) return;
        languageKnown = false;
        // Code that came in whole, pasted or dropped, shows its language at once.
        if (inputType.startsWith('insertFrom')) void identify(code);
      },
      submit: () => run('go'),
    },
  );
  const picker = mountLanguagePicker(strings, pickLanguage);
  // Touch screens cannot drag files in and seldom have a keyboard, so only the others are told
  // of either. The button says its shortcut beside it, where CSS shows it.
  const shortcut = goShortcut(usesCommandKey(navigator.userAgent));
  const hovers = !matchMedia('(hover: none)').matches;
  source.placeholder = strings.pasteHere(languageNames, hovers ? shortcut.shown : undefined);
  byId('go-keys', HTMLElement).textContent = shortcut.shown;
  goButton.setAttribute('aria-keyshortcuts', shortcut.aria);

  const viewer = mountViewer(
    viewerBox,
    byId('result-gutter', HTMLElement),
    byId('result', HTMLElement),
  );

  // Once there are examples in more than one language, each language has its group.
  const grouped = new Set(listed.map((e) => e.language)).size > 1;
  for (const id of LANGUAGE_IDS) {
    const options = listed
      .filter((e) => e.language === id)
      .map((e) => new Option(e.entry.title[strings.lang], e.key));
    if (!grouped) exampleSelect.append(...options);
    else if (options.length) {
      const group = document.createElement('optgroup');
      group.label = LANGUAGES[id].name;
      group.append(...options);
      exampleSelect.append(group);
    }
  }

  /** The code the tab had in the editor before the page was reloaded, or opened in en or zh. */
  const kept = keptFile(MAX_SOURCE);
  let level: Level = kept?.level ?? (LEVELS[0] as Level);
  let seed = kept?.seed ?? 1;
  const jobs = createJobs();
  let shown: Shown | undefined;
  /** The code run last, whether it came to a result or not; the kept code is, once it shows. */
  let ran = kept?.ran ? kept.code : undefined;

  const levels = mountLevels(levelBox, levelNote, strings, {
    name: 'level',
    first: level,
    // A level picked while the first result is on its way applies to it too.
    pick: (picked) => {
      level = picked;
      if (shown || jobs.working()) run('level');
    },
  });
  levels.describe(editorLanguage);

  const scores = new Map<string, Promise<ScoreReport>>();
  const scoreOf = (language: LanguageId, code: string): Promise<ScoreReport> => {
    const key = `${language}\n${code}`;
    let pending = scores.get(key);
    if (!pending) {
      pending = services.score(language, code);
      pending.catch(() => scores.delete(key));
      scores.set(key, pending);
      if (scores.size > KEPT_SCORES) scores.delete(scores.keys().next().value as string);
    }
    return pending;
  };

  // The result as code, or as a diff against the source. The diff loads the first time it is
  // picked, and is drawn again for a new result only while it is shown.
  let diffView: Promise<DiffView> | undefined;
  let diffDrawn: Shown | undefined;
  let diffShown = false;
  const loadDiffView = () => {
    diffView ??= import('./diff-view.ts').then(({ mountDiffView }) => {
      const mounted = mountDiffView(strings, { bare: true });
      diffHost.replaceChildren(mounted.root);
      return mounted;
    });
    return diffView;
  };
  /**
   * Draws the diff of the result shown, if the diff tab is open and has not drawn it. `keep`: the
   * diff drawn before may stay while a big one is worked out. Not when the tab is opened on a
   * result that came while it was closed: that diff is of an earlier one.
   */
  const drawDiff = async (keep: boolean) => {
    const drawing = shown;
    if (!diffShown || !drawing || drawing === diffDrawn) return;
    diffDrawn = drawing;
    let view: DiffView;
    try {
      view = await loadDiffView();
    } catch {
      // Offline, or a new version replaced the files: try again next time.
      diffView = undefined;
      diffDrawn = undefined;
      diffHost.textContent = strings.broken;
      return;
    }
    // A newer result is on its way to be drawn instead.
    if (drawing !== diffDrawn) return;
    view.show(
      {
        path: snippetPath(drawing.language),
        key: 'snippet',
        status: 'modified',
        note: '',
        before: drawing.source,
        after: drawing.code,
      },
      { keep },
    );
  };
  mountTabs([byId('tab-result', HTMLElement), byId('tab-diff', HTMLElement)], (index) => {
    diffShown = index === 1;
    void drawDiff(false);
  });

  const fixedCalls = (language: LanguageId, source: string): FixedCall[] =>
    loaded
      .get(language)
      ?.find((e) => e.code === source)
      ?.cases.map(({ call, args }) => ({ call, args })) ?? [];

  function setStatus(text: string): void {
    status.textContent = text;
  }

  /**
   * `working`: first result on its way. `refreshing`: a new one replaces what is shown.
   * `done`: a result is shown. `idle`: nothing to show, with the reason in the code box.
   */
  function setPane(state: 'working' | 'refreshing' | 'done' | 'idle', message = ''): void {
    resultPane.dataset.state = state;
    if (state === 'working') placeholder.textContent = strings.working;
    if (state === 'idle') placeholder.textContent = message;
    if (state === 'working' || state === 'refreshing') resultPane.setAttribute('aria-busy', 'true');
    else resultPane.removeAttribute('aria-busy');
  }

  function showResult(next: Shown, runs: TransformRun[], blamed: readonly string[]): void {
    shown = next;
    viewer.show(next.code, next.language);
    void drawDiff(true);
    setPane('done');
    report.lines(countLines(next.source), countLines(next.code));
    report.transforms(runs, blamed);
    againButton.disabled = false;
    copyButton.disabled = false;
  }

  async function showScores(job: Job, source: string, code: string): Promise<void> {
    report.scoring();
    const [before, after] = await Promise.allSettled([
      scoreOf(job.language, source),
      scoreOf(job.language, code),
    ]);
    // A repaired version may have replaced this code while it was being scored.
    if (!job.current() || code !== shown?.code) return;
    report.scores(
      before.status === 'fulfilled' ? before.value : undefined,
      after.status === 'fulfilled' ? after.value : undefined,
    );
  }

  /** Says why the source cannot be refuctored, if it cannot. */
  function refuse(source: string): boolean {
    const refusal = !source.trim()
      ? strings.empty
      : source.length > MAX_SOURCE
        ? strings.tooLong(MAX_SOURCE)
        : '';
    if (refusal) showRefusal(refusal);
    return Boolean(refusal);
  }

  function showRefusal(refusal: string): void {
    hint.textContent = refusal;
    // A result already on screen stays; an empty pane says why it is empty.
    if (!shown) setPane('idle', refusal);
    editor.focus();
  }

  function setEditorLanguage(language: LanguageId): void {
    editorLanguage = language;
    editor.setLanguage(language);
    levels.describe(language);
    picker.show(languageChoice, language);
  }

  /** A choice in the language menu, or the detected language accepted: the code runs again. */
  function pickLanguage(choice: LanguageChoice): void {
    languageChoice = choice;
    languageKnown = choice !== 'auto';
    if (choice === 'auto') picker.show(choice, editorLanguage);
    else setEditorLanguage(choice);
    if (editor.value().trim()) run('language');
  }

  /**
   * What the code is (`identifyCode`), and, while the choice is auto, the language that reads it
   * or that it looks like, shown. Undefined when the code is too long to read through or the
   * engine fails; the language then stays as it was.
   */
  async function identify(code: string, signal?: AbortSignal): Promise<Identified | undefined> {
    // Code too long to refuctor is not worth reading through: every parser would have a go.
    if (code.length > MAX_SOURCE) return undefined;
    let found: Identified;
    try {
      found = await services.detect(code, signal);
    } catch {
      return undefined;
    }
    // The code or the choice changed while the engine read it.
    const still = languageChoice === 'auto' && editor.value() === code;
    if (still && (found.kind === 'reads' || found.kind === 'looks')) {
      setEditorLanguage(found.language);
      // Code that only looks like it is read again the next time, once it may have been fixed.
      languageKnown = found.kind === 'reads';
    }
    return found;
  }

  /**
   * After a syntax error, what else there is to know: the languages there are, when the code
   * looks like none of them, or the one it looks like when that is not among them; or a button
   * for the one it is in, when it was read as another: picked by hand, or named by a file
   * (TypeScript in a .js file). `identified`: what auto detection found it to be.
   */
  async function explainSyntaxError(
    job: Job,
    source: string,
    identified: Identified | undefined,
  ): Promise<void> {
    let found = identified;
    if (!found) {
      try {
        found = await services.detect(source, job.signal);
      } catch {
        return;
      }
    }
    if (!job.current()) return;
    if (found.kind === 'unknown') {
      hint.append(` ${strings.language.supported(languageNames)}`);
      return;
    }
    if (found.kind === 'other') {
      hint.append(` ${strings.language.other(found.name, languageNames)}`);
      return;
    }
    if (found.language === job.language) return;
    const detected = found.language;
    const accept = h(
      'button',
      { type: 'button', class: 'quiet accept-language' },
      strings.language.accept(LANGUAGES[detected].name),
    );
    accept.addEventListener('click', () => {
      pickLanguage(detected);
      // The button goes with the hint; the menu shows the language now picked.
      picker.focus();
    });
    hint.append(' ', accept);
  }

  /**
   * A file dropped on the mode: its text goes in the editor, in the language its name says, and
   * runs. Like an example, it opens only if nothing was opened or typed while it was read.
   */
  async function openFile(file: File): Promise<void> {
    const ticket = ++opening;
    const opened = await readCodeFile(file, MAX_SOURCE);
    if (ticket !== opening) return;
    if (!opened.ok) {
      const refusals = {
        'too-long': strings.tooLong(MAX_SOURCE),
        'not-text': strings.language.notText,
        unreadable: strings.language.unreadable(file.name),
      };
      showRefusal(refusals[opened.problem]);
      return;
    }
    editor.set(opened.code);
    exampleSelect.value = '';
    const named = languageOf(file.name);
    if (named) {
      if (languageChoice !== 'auto') languageChoice = named;
      setEditorLanguage(named);
      languageKnown = true;
    } else {
      languageKnown = false;
      if (languageChoice === 'auto') {
        const found = await identify(opened.code);
        if (ticket !== opening) return;
        if (found?.kind === 'other') {
          showRefusal(strings.language.other(found.name, languageNames));
          return;
        }
        if (!found || found.kind === 'unknown') {
          showRefusal(strings.language.unknownFile(file.name, languageNames));
          return;
        }
      }
    }
    run('file');
  }

  /** Claims a job, which stops the one before, and clears everything that belonged to its result. */
  function startJob(reason: RunReason): Claimed {
    hint.textContent = '';
    setStatus('');
    const job = jobs.claim();
    report.announce(strings.working);
    // Nothing from the previous result may stand next to the code being made.
    report.checking();
    report.scoring();
    setPane(shown ? 'refreshing' : 'working');
    if (!shown) viewer.clear();
    if (reason === 'go' && isStacked()) {
      resultPane.scrollIntoView({
        behavior: prefersReducedMotion() ? 'auto' : 'smooth',
        block: 'start',
      });
    }
    return job;
  }

  /** The first result, or nothing when the job was replaced or the source does not parse. */
  async function refuctorStep(
    job: Job,
    source: string,
    identified: Identified | undefined,
  ): Promise<Extract<RefuctorResult, { ok: true }> | undefined> {
    let result: RefuctorResult;
    try {
      result = await services.snippet(job.language).refuctor(source, job.options, job.signal);
    } catch (error) {
      if (job.current())
        fail(job, error instanceof TimeoutError ? strings.tooSlow : strings.broken);
      return undefined;
    }
    if (!job.current()) return undefined;
    if (!result.ok) {
      const { line, column } = result.error;
      fail(job, strings.syntax(result.error));
      if (line !== undefined) editor.reveal(line, column ?? 1);
      void explainSyntaxError(job, source, identified);
      return undefined;
    }
    return result;
  }

  /**
   * Checks the result against the original and shows the repaired version if it had to change.
   * Python's tests wait for Python to start, which the verdict shows the first time.
   */
  async function verifyStep(job: Job, source: string, first: Refuctored): Promise<void> {
    const unwatch =
      job.language === 'python'
        ? services.python.watch((state) => {
            if (job.current()) report.runtime(state);
          })
        : undefined;
    try {
      const verified = await verifierFor(job.language).verify(
        source,
        job.options,
        fixedCalls(job.language, source),
        first,
        job.signal,
      );
      if (!job.current()) return;
      const { code, runs } = verified.result;
      if (code !== first.code || verified.blamed.length) {
        showResult({ code, source, language: job.language }, runs, verified.blamed);
        void showScores(job, source, code);
      }
      report.verdict(verified, job.language);
      if (verified.verdict.kind === 'different') {
        // Everything needed to reproduce it, for a bug report.
        console.warn('Refuctor changed behaviour', {
          ...verified.verdict.mismatch,
          blamed: verified.blamed,
          options: job.options,
        });
      }
    } catch (error) {
      if (!job.current()) return;
      if (error instanceof PythonUnavailable) showUnavailable(job, source, first, error.problem);
      else report.verdictFailed();
    } finally {
      unwatch?.();
    }
  }

  /** Why Python's tests did not run, with buttons to run them after all. */
  function showUnavailable(
    job: Job,
    source: string,
    first: Refuctored,
    problem: PythonUnavailable['problem'] | 'declined',
  ): void {
    const again = () => {
      if (!job.current()) return;
      services.python.retry();
      report.checking();
      void verifyStep(job, source, first);
    };
    report.runtimeMissing(problem, {
      retry: again,
      download: () => {
        services.python.allow();
        again();
      },
      decline: () => showUnavailable(job, source, first, 'declined'),
    });
  }

  /**
   * Starts a job on the code in the editor, with the language, level and seed of the moment. On
   * auto, code edited since its language was known is read again first, within the job.
   */
  function run(reason: RunReason): void {
    const source = editor.value();
    if (refuse(source)) return;
    if (reason === 'again') seed++;
    ran = source;
    const options = { level, seed, locale: strings.lang };
    const known = languageChoice === 'auto' && !languageKnown ? undefined : editorLanguage;
    void work(startJob(reason), source, options, known);
  }

  async function work(
    claimed: Claimed,
    source: string,
    options: RefuctorOptions,
    known: LanguageId | undefined,
  ): Promise<void> {
    const found = known ? undefined : await identify(source, claimed.signal);
    if (!claimed.current()) return;
    // The language found, though the editor may have moved on to other code meanwhile.
    const language = known ?? (found && 'language' in found ? found.language : editorLanguage);
    const job: Job = { ...claimed, language, options };
    if (found?.kind === 'other') {
      fail(job, strings.language.other(found.name, languageNames));
      return;
    }
    const first = await refuctorStep(job, source, found);
    if (!first) return;
    showResult({ code: first.code, source, language: job.language }, first.runs, []);
    job.settle();
    void showScores(job, source, first.code);
    // Code a tool generated comes back as it was, with nothing to check.
    if (first.kept === 'generated') {
      report.keptGenerated();
      return;
    }
    // The code is there; what is left is the check, which can take a while.
    report.announce(strings.verdictShort.busy);
    await verifyStep(job, source, first);
  }

  /** Says why the job has no result, and gives up on it. */
  function fail(job: Job, message: string): void {
    job.settle();
    shown = undefined;
    viewer.clear();
    diffDrawn = undefined;
    // The diff of the result before goes too: the next result's must not stand in for it.
    diffView?.then((view) => view.clear()).catch(() => {});
    report.clear();
    setPane('idle', message);
    againButton.disabled = true;
    copyButton.disabled = true;
    hint.textContent = message;
  }

  goButton.addEventListener('click', () => run('go'));
  // The shortcut works anywhere in the mode, as the button it stands for; the editor takes it
  // first.
  mode.addEventListener('keydown', (event) => {
    if (event.defaultPrevented || !isGoShortcut(event)) return;
    event.preventDefault();
    run('go');
  });
  againButton.addEventListener('click', () => run('again'));
  copyButton.addEventListener('click', async () => {
    if (!shown) return;
    if (await copyText(shown.code)) setStatus(strings.copied);
    else {
      viewer.selectAll();
      setStatus(strings.copyFailed);
    }
  });
  /**
   * An example in the menu, with its language. One whose code the page has yet to fetch opens when
   * it comes, unless something else was opened or typed meanwhile; until then the editor keeps
   * what it had.
   */
  function openExample(picked: Listed): void {
    const ticket = ++opening;
    const show = (example: Example | undefined) => {
      if (ticket !== opening || !example) return;
      // A language picked by hand follows the example's; auto stays auto.
      if (languageChoice !== 'auto') languageChoice = picked.language;
      setEditorLanguage(picked.language);
      languageKnown = true;
      editor.set(example.code);
      exampleSelect.value = picked.key;
      run('example');
    };
    const all = loaded.get(picked.language);
    if (all) {
      show(exampleIn(all, picked));
      return;
    }
    loadExamples(picked.language).then(
      (fetched) => show(exampleIn(fetched, picked)),
      () => {
        if (ticket !== opening) return;
        exampleSelect.value = listedFor(editor.value())?.key ?? '';
        showRefusal(strings.broken);
      },
    );
  }
  // One file opens in the editor; folders, zips and several files open in the project mode.
  acceptDrops(mode, (drop) => {
    const file = loneFile(drop);
    if (file) void openFile(file);
    else modes.openProject(drop);
  });
  exampleSelect.addEventListener('change', () => {
    const picked = listed.find((e) => e.key === exampleSelect.value);
    if (picked) openExample(picked);
  });

  const first =
    listed.find((e) => e.language === FIRST_EXAMPLE.language && e.entry.id === FIRST_EXAMPLE.id) ??
    listed[0];
  /** Keeps the code in the editor for when the tab comes back to the page: code of its own. */
  const keepEditor = () => {
    const code = editor.value();
    const own = code.trim() !== '' && code.length <= MAX_SOURCE && !listedFor(code);
    keepFile(
      own
        ? { code, choice: languageChoice, language: editorLanguage, level, seed, ran: ran === code }
        : undefined,
    );
  };
  addEventListener('pagehide', keepEditor);
  // Phones may close a page in the background without a pagehide.
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') keepEditor();
  });

  // The code kept, with its result made again if it had one; or else the first example. Opened
  // on the project mode, the page runs nothing nobody sees, until the file mode shows.
  if (kept) {
    languageChoice = kept.choice;
    // On auto its language is found again when it runs.
    languageKnown = kept.choice !== 'auto';
    setEditorLanguage(kept.language);
    editor.set(kept.code);
    exampleSelect.value = '';
    if (kept.ran) modes.whenFileShows(() => run('file'));
  } else if (first) modes.whenFileShows(() => openExample(first));
}
