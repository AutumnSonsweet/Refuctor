import type { Level, SyntaxProblem, TransformId } from '../../engine/types.ts';
import type { LanguageId } from '../../languages.ts';
import type { Verdict } from '../../verify/verifier.ts';
import type { RuntimeProblem } from '../../workers/pyodide.ts';

export type UnverifiableReason = Extract<Verdict, { kind: 'unverifiable' }>['reason'];

/** Every piece of text the page writes from script. The static text lives in the HTML. */
export interface Strings {
  lang: 'zh' | 'en';
  levels: Record<Level, { name: string; note: string }>;
  /**
   * What a level does to code in a language whose own transforms add to it, in place of its
   * `note`: by language, then by level. A level a language leaves out keeps its note.
   */
  levelNotes: Partial<Record<LanguageId, Partial<Record<Level, string>>>>;
  /** What the level picked does, under the heading of the transforms. */
  levelNote: (name: string, note: string) => string;
  transforms: Record<TransformId, string>;

  /** One line under the result while the engine works. */
  working: string;
  /**
   * In the empty editor: the languages it takes; and where there is a mouse, that a file can be
   * dropped in, and on a line of its own `keys`, the shortcut that refuctors. The editor does not
   * wrap lines, nor its placeholder.
   */
  pasteHere: (languages: readonly string[], keys: string | undefined) => string;
  /** The language of the code in the file mode, picked or detected. */
  language: {
    /** The first choice: detect the language from the code, here as `name`. */
    auto: (name: string) => string;
    /** A button, when the code does not parse in the language picked but does in another. */
    accept: (name: string) => string;
    /** After a syntax error, when no language parses the code. */
    supported: (names: readonly string[]) => string;
    /** Code no language parses, that looks like a language Refuctor does not do, or JSON. */
    other: (name: string, names: readonly string[]) => string;
    /** A dropped file whose name and text match no language. */
    unknownFile: (file: string, names: readonly string[]) => string;
    /** A dropped file that is not UTF-8 text. */
    notText: string;
    /** A dropped file the browser could not read: moved, or taken away, since. */
    unreadable: (file: string) => string;
  };
  empty: string;
  tooLong: (max: number) => string;
  syntax: (problem: SyntaxProblem) => string;
  /** A worker failed. */
  broken: string;
  /** The engine ran out of time on the code: it is too long for the page. */
  tooSlow: string;

  copied: string;
  copyFailed: string;

  scoring: string;
  scoreFailed: string;
  tooLarge: (kilobytes: number, limit: number) => string;
  lines: (before: number, after: number) => string;
  /** fuck-u-code's one-line comment on the new score. */
  quip: (comment: string) => string;

  /** The verdict in a word or two, over the result, where it has to say what it is about. */
  verdictShort: Record<VerdictState, string>;
  /** The same as the title of the block in the panel, under the column's name. */
  verdictTitle: Record<VerdictState, string>;
  /** The verdict in full: a row for each kind of call compared, then notes; or one sentence. */
  verdict: {
    rows: Record<'tests' | 'calls' | 'printed', VerdictRowWords>;
    /** Under the rows when no test gave the inputs. */
    generated: string;
    /** Under the rows when time ran out before every call was made. */
    cut: string;
    /**
     * Under the rows when calls the original made differently in two runs of its own were left
     * out of the comparison, at most half of them.
     */
    masked: (count: number) => string;
    /**
     * Under the rows when calls the check refused something it does not allow, as writing files
     * or the network, were left out of the comparison: with the masked ones, at most half.
     */
    refused: (count: number) => string;
    /** In place of a verdict, for code that says a tool generated it: it comes back as it was. */
    keptGenerated: string;
    /** Under the rows when verification took transforms out. */
    repaired: (transforms: string[]) => string;
    unverifiable: Record<Exclude<UnverifiableReason, 'load-error' | 'untranslatable'>, string>;
    loadError: (error: string | undefined) => string;
    /**
     * TypeScript the page cannot turn into JavaScript to run, by the construct the engine names:
     * `namespace`, `decorator`, `export =` or `import =`, each said as a sentence.
     */
    untranslatable: (construct: string) => string;
    /** Python whose import the page's Python, which has the standard library only, lacks. */
    missingModule: string;
    different: string;
  };
  /** The Python the page downloads to run the tests, the first time Python is tested. */
  runtime: {
    /** Its row in the verdict while it downloads or starts. */
    name: string;
    downloading: (percent: number) => string;
    starting: string;
    /** Under the row while it downloads. */
    firstTime: string;
    /** In the status bar while it downloads. */
    busyShort: (percent: number) => string;
    /** Why the tests did not run; `declined`: the user said not now. */
    problems: Record<RuntimeProblem | 'declined', string>;
    /** The button that tries again, after a failed download or start. */
    retry: Record<Exclude<RuntimeProblem, 'unsupported'>, string>;
    /** Asked first where the browser saves data: the question, and its two answers. */
    ask: string;
    download: string;
    notNow: string;
    /** The verdict while the question waits for its answer. */
    notRun: { title: string; short: string };
  };
  /** How many places a transform changed, on its tag. */
  changeCount: (count: number) => string;
  /** On the tag of a transform verification took out, instead of a count. */
  blamed: string;
  /** On the tag of a transform that failed and was skipped. */
  skipped: string;
  /** The transforms that found nothing to change, in one line under the tags. */
  idle: (transforms: string[]) => string;
  /** The scores that did not move, in one line under the ones that did; `all` when none did. */
  sameScores: (metrics: string[], all: boolean) => string;
  /** The key to the score chart: a ring where a score was, a dot where it is. */
  scoreLegend: { was: string; now: string };

  /** The dividers that resize the parts of the page: between the editors, and over the panel. */
  resize: { editors: string; panel: string };

  /** The button that folds the panel under the editors down to its headings, and opens it again. */
  collapsePanel: string;
  expandPanel: string;

  project: ProjectStrings;
}

/** One row of the verdict: the example's tests, the random calls, or what a script printed. */
interface VerdictRowWords {
  name: string;
  /** All `n` went well, as a fraction: a row is only shown when everything matched. */
  value: (n: number) => string;
}

/** How the check of a result went: passed, failed, not done, or under way. */
export type VerdictState = 'pass' | 'fail' | 'skip' | 'busy';

/** What became of a file, in git's words. A file left alone because it did not parse is `error`. */
export type FileStatus = 'modified' | 'renamed' | 'added' | 'unchanged' | 'error';

/** The text of the project mode. */
interface ProjectStrings {
  /** Names the buttons that open a project. */
  open: string;
  openFolder: string;
  openZip: string;
  example: string;
  /** After the buttons that open a project, where a pointer can drag files. */
  dropHint: string;
  levelsLabel: string;
  again: string;
  download: string;
  /** Downloads do not work in WeChat's own browser. */
  noDownloadHere: string;

  reading: string;
  working: string;
  /** Over the result: how many files changed. The line counts follow it. */
  changed: (files: number) => string;
  /** Over the result: what git leaves out. */
  ignored: (files: number) => string;
  /** Files of a zip left out because their names lead out of it, with `..`. */
  outside: (files: number) => string;
  /** The switch that lists the files that did not change too. */
  showUnchanged: (files: number) => string;
  empty: string;
  /** No file in a language it reads, which come in the page's order, by name. */
  noScripts: (languages: readonly string[]) => string;
  /** Code files there are, but none in UTF-8. */
  unreadableScripts: string;
  tooMany: (max: number) => string;
  /** A dropped folder holds more than the page looks through, kept or not. */
  tooManyToWalk: (max: number) => string;
  tooLarge: (megabytes: number) => string;
  /** More code than the engine gets through on a phone in time. */
  tooMuchCode: (megabytes: number) => string;
  /** More Python than the page takes, which has a limit of its own. */
  tooMuchPython: (kilobytes: number) => string;
  /** The engine ran out of time on the project. */
  tooSlow: string;
  /** The zip as a file, node_modules and all. */
  zipTooLarge: (megabytes: number) => string;
  /** A zip that took longer to unpack than a project may take. */
  unzipTooSlow: string;
  notZip: string;
  encrypted: string;
  /** Packed in a way the page cannot unpack, such as 7-Zip's own methods. */
  unsupported: string;
  unreadable: string;
  /**
   * The page does not run the project's tests; `command`, the command line's flag that does, with
   * the command for the project's Python tests when it has some.
   */
  untested: (command: string) => string;
  /** Names the panel under the files, for screen readers. */
  details: string;
  /** The divider between the file list and the diff. */
  resizeFiles: string;
  /** On one column, the buttons beside the diff's tab that show the file before and after. */
  previousFile: string;
  nextFile: string;
  /** The heading over the note on checking. */
  check: string;

  files: string;
  statuses: Record<FileStatus, string>;
  /** One letter for each status, as editors mark files. */
  letters: Record<FileStatus, string>;
  copyOf: (path: string) => string;
  relayFor: (path: string) => string;
  /** An empty `__init__.py` made so a Python module moved under its folder can be imported. */
  packageFor: (path: string) => string;
  syntaxError: (problem: SyntaxProblem) => string;

  /** Names the switch between the two ways to show a diff. */
  diffLayout: string;
  split: string;
  unified: string;
  /** A row standing for unchanged lines that are folded away. */
  unchangedLines: (lines: number) => string;
  /** Shown when the rest of a long diff waits for a click. */
  moreLines: (lines: number) => string;
  /** For screen readers, before each removed and added line. */
  removedLine: string;
  addedLine: string;
  /** In place of the diff of a file that is not text. */
  binary: string;
  /** In place of the diff of a file too large to show. */
  tooBig: string;
  /** In place of the diff of a file with nothing in it, and under that of a file emptied. */
  emptyFile: string;
  /** In an empty diff view, while a big diff takes a while to work out. No ellipsis. */
  diffWorking: string;
  /** In place of a big diff the page could not work out, as its worker stopped. */
  diffFailed: string;
  /** The heading over what each transform did. */
  changes: string;
}
