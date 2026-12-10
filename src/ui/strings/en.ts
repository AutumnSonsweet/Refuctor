import type { Untranslatable } from '../../engine/strip.ts';
import type { TransformId } from '../../engine/types.ts';
import { sentenceFor } from './known.ts';
import type { Strings } from './types.ts';

const TRANSFORMS: Record<TransformId, string> = {
  'rename-lying': 'Lying names',
  'rename-meaningless': 'Meaningless names',
  'rename-style': 'Typos and mixed styles',
  comments: 'Misleading comments',
  'arrow-code': 'Arrow code',
  'boolean-detour': 'Roundabout booleans',
  'useless-ops': 'Pointless arithmetic',
  'clone-functions': 'Copy-paste clones',
  'god-function': 'One function for everything',
  lasagna: 'Pass-through layers',
  'reuse-variables': 'Recycled variables',
  'global-bag': 'Global grab bag',
  'write-only': 'Write-only globals',
  'discarded-calls': 'Results thrown away',
  'dead-code': 'Dead code that looks alive',
  'move-files': 'Files in odd places',
  'relay-files': 'Re-export relays',
  'dead-files': 'Forgotten backup files',
  'any-types': 'Any everywhere',
  'lying-types': 'Lying type aliases',
  'type-dolls': 'Nesting-doll types',
  'old-idioms': 'Old-school habits',
  'lying-hints': 'Lying type hints',
  'just-in-case': 'Just in case',
};

/** TypeScript that has no JavaScript form, by what it uses, in the command line's words too. */
const UNTRANSLATABLE: Record<Untranslatable, string> = {
  namespace:
    'It has a namespace that holds code, which cannot run with its types stripped. Tests skipped.',
  decorator: 'It has decorators, which cannot run with its types stripped. Tests skipped.',
  'export =': 'It uses export =, which cannot run with its types stripped. Tests skipped.',
  'import =': 'It uses import x =, which cannot run with its types stripped. Tests skipped.',
};

const count = (n: number, one: string, many: string) =>
  `${n.toLocaleString('en-US')} ${n === 1 ? one : many}`;

/** All `n` of something, as a fraction: 400/400. */
const fraction = (n: number) => `${n.toLocaleString('en-US')}/${n.toLocaleString('en-US')}`;

function list(items: readonly string[], last = 'and'): string {
  if (items.length < 2) return items.join('');
  return `${items.slice(0, -1).join(', ')} ${last} ${items[items.length - 1]}`;
}

export const EN_STRINGS: Strings = {
  lang: 'en',
  levels: {
    intern: {
      name: 'Intern',
      note: 'Names and comments only. The score barely moves; nobody can read it now.',
    },
    contractor: {
      name: 'Contractor',
      note: 'Adds deep nesting, roundabout checks, pointless arithmetic and copy-paste.',
    },
    legacy: {
      name: 'Legacy',
      note: 'Adds a do-everything function, globals and wrappers around wrappers.',
    },
    summit: { name: 'Summit', note: 'Everything at once, twenty times the size.' },
  },
  levelNotes: {
    typescript: {
      contractor:
        'Adds deep nesting, roundabout checks, pointless arithmetic and copy-paste, and type aliases that lie.',
      legacy:
        'Adds a do-everything function, globals and wrappers around wrappers; parameters turn to any and types nest like dolls.',
    },
    python: {
      contractor:
        'Adds deep nesting, roundabout checks, pointless arithmetic, copy-paste and old-school idioms, and type hints that lie.',
      legacy:
        'Adds a do-everything function, globals and wrappers around wrappers; global, import and try written just in case, and loops stepped by hand with next().',
    },
    go: {
      contractor: 'Adds deep nesting, roundabout checks, copy-paste and old-school idioms.',
      legacy:
        'Adds a do-everything function, globals and wrappers around wrappers; counters nobody reads, each error checked twice, and _ = x after variables.',
    },
  },
  levelNote: (name, note) => `${name}: ${note}`,
  transforms: TRANSFORMS,

  working: 'Refactoring…',
  pasteHere: (languages, keys) =>
    `Paste ${list(languages, 'or')} here${keys ? `, or drop a file in\nPress ${keys} to refuctor` : ''}`,
  language: {
    auto: (name) => `Auto Detect (${name})`,
    accept: (name) => `Accept Detected Language: ${name}`,
    supported: (names) => `Supported: ${list(names)}.`,
    other: (name, names) =>
      `This looks like ${name}, which isn't supported. Supported: ${list(names)}.`,
    unknownFile: (file, names) =>
      `Can't tell what language ${file} is in. Supported: ${list(names)}.`,
    notText: "Can't read that file: it has to be UTF-8 text.",
    unreadable: (file) => `Can't read ${file}. Open it again.`,
  },
  empty: 'Paste some code first.',
  tooLong: (max) =>
    `Too long. The page takes up to ${max.toLocaleString('en-US')} characters; use the command line for more.`,
  syntax: ({ line, column }) =>
    line === undefined
      ? 'Syntax error. Make it run first.'
      : `Syntax error at line ${line}, column ${column ?? 1}. Make it run first.`,
  broken: 'Something broke. Try again.',
  tooSlow:
    'Too long to finish in the browser. For code this long, use the command line on your own machine.',

  copied: 'Copied.',
  copyFailed: "Couldn't copy. It's all selected, so copy it by hand.",

  scoring: 'Calculating…',
  scoreFailed: 'No score this time.',
  tooLarge: (kb, limit) => `${kb} KB is over ${limit} KB, so fuck-u-code won't score it.`,
  lines: (before, after) => `${before.toLocaleString('en-US')} → ${count(after, 'line', 'lines')}`,
  quip: (comment) => `fuck-u-code says: ${comment}`,

  verdictShort: {
    pass: 'Tests passed',
    fail: 'Tests failed',
    skip: 'Tests skipped',
    busy: 'Tests running',
  },
  verdictTitle: { pass: 'Passed', fail: 'Failed', skip: 'Skipped', busy: 'Running' },
  verdict: {
    rows: {
      tests: { name: 'Example tests', value: (n) => `${fraction(n)} passed` },
      calls: { name: 'Random calls', value: (n) => `${fraction(n)} matched` },
      printed: { name: 'Printed output', value: (n) => `${fraction(n)} matched` },
    },
    generated: 'The arguments come from how the code uses them, so no tests are needed.',
    cut: 'Later calls timed out and were not compared.',
    masked: (count) =>
      count === 1
        ? 'One more call gave the original different results in two runs, so it was not compared.'
        : `${count} more calls gave the original different results in two runs, so they were not compared.`,
    refused: (count) =>
      count === 1
        ? 'One more call tried to write files, reach the network or start processes, which a check does not allow, so it was not compared.'
        : `${count} more calls tried to write files, reach the network or start processes, which a check does not allow, so they were not compared.`,
    keptGenerated:
      'Its top says a tool generated it (Code generated … DO NOT EDIT. or @generated), so it was left as it is.',
    repaired: (names) =>
      `${list(names)} changed the output, so ${names.length === 1 ? 'it was' : 'they were'} taken out.`,
    unverifiable: {
      imports: "It imports other modules, which can't run alone in the browser. Tests skipped.",
      'no-entries':
        'No function to call, so the tests were skipped. Export functions from a module, or declare them at the top of a script.',
      silent: 'It runs without output, so there is nothing to compare.',
      stuck: 'The original timed out while loading. Tests skipped.',
      slow: "The original's first call timed out. Tests skipped.",
      died: 'The original quit partway through its run. Tests skipped.',
      unstable: 'The original gives different results when run twice. Tests skipped.',
      refused:
        'Most calls of the original write files, reach the network or start processes, which a check does not allow. Tests skipped.',
      compiled:
        "Go has to be compiled to run, which the page doesn't do. Tests skipped; the command line builds it, runs go vet and runs main in a sandbox to compare the output.",
      jsx: "JSX has to be compiled to JavaScript before it runs, which isn't done here. Tests skipped.",
      require:
        "It requires other modules, which the browser doesn't have. Tests skipped; the command line can test it.",
      'node-builtins':
        "It imports Node's own modules, which the browser doesn't have. Tests skipped; the command line can test it.",
    },
    loadError: (error) =>
      `The original throws ${error ?? 'an error'} as soon as it loads. Tests skipped.`,
    untranslatable: (construct) =>
      sentenceFor(UNTRANSLATABLE, construct) ??
      `Its ${construct} cannot run with its types stripped. Tests skipped.`,
    missingModule:
      "It imports a module the page's Python lacks, as it has only the standard library. Tests skipped; the command line can test code that uses other packages.",
    different: 'The two versions give different output. That is a bug in Refuctor.',
  },
  runtime: {
    name: 'Python runtime',
    downloading: (percent) => `Downloading ${percent}%`,
    starting: 'Starting',
    firstTime: 'Downloaded once, about 6 MB.',
    busyShort: (percent) => `Tests running (downloading Python, ${percent}%)`,
    problems: {
      download: 'Could not download the Python runtime, so the tests were skipped.',
      start: 'The Python runtime did not start, so the tests were skipped.',
      unsupported:
        'This browser cannot run the Python tests, so they were skipped. Try a newer browser, or the command line.',
      declined: 'Tests skipped: the Python runtime was not downloaded.',
    },
    retry: { download: 'Download again', start: 'Try again' },
    ask: 'The tests run Python in your browser, which needs a one-time download of about 6 MB.',
    download: 'Download and test',
    notNow: 'Not now',
    notRun: { title: 'Not run', short: 'Tests not run' },
  },
  changeCount: (n) => n.toLocaleString('en-US'),
  blamed: 'changed the output, taken out',
  skipped: 'failed, skipped',
  idle: (names) => `Not used this time: ${list(names)}.`,
  sameScores: (names, all) =>
    `${all ? 'All' : 'The other'} ${names.length} unchanged: ${list(names)}.`,
  scoreLegend: { was: 'Before', now: 'After' },

  resize: { editors: 'Resize the original and the result', panel: 'Resize the details' },

  collapsePanel: 'Collapse details',
  expandPanel: 'Expand details',

  project: {
    open: 'Open',
    openFolder: 'Folder',
    openZip: 'Zip file',
    example: 'Example project',
    dropHint: 'or drop one on the page',
    levelsLabel: 'How bad',
    again: 'Another mess',
    download: 'Download zip',
    noDownloadHere: "WeChat can't download files. Open this page in a browser to download.",

    reading: 'Reading…',
    working: 'Refactoring…',
    changed: (files) => `${count(files, 'file', 'files')} changed`,
    ignored: (files) => `${count(files, 'file', 'files')} skipped by .gitignore`,
    outside: (files) => `${count(files, 'file', 'files')} with paths outside the zip skipped`,
    showUnchanged: (files) => `Show unchanged files (${files.toLocaleString('en-US')})`,
    empty: 'There are no files in it.',
    noScripts: (languages) => `There is no ${list(languages, 'or')} in it, so nothing to do.`,
    unreadableScripts: 'None of its code can be read: it has to be UTF-8.',
    tooMany: (max) =>
      `Too many files. The limit is ${max.toLocaleString('en-US')}, not counting node_modules.`,
    tooManyToWalk: (max) =>
      `This folder is too big: more than ${max.toLocaleString('en-US')} files and folders. Drop the folder that holds just the project.`,
    tooLarge: (mb) => `Too big. The limit is ${mb} MB, not counting node_modules.`,
    tooMuchCode: (mb) =>
      `Too much code. The page takes up to ${mb} MB; use the command line for more.`,
    tooMuchPython: (kb) =>
      `Too much Python. The page takes up to ${kb} KB of Python; use the command line for more.`,
    tooSlow:
      'Too big to finish in the browser. For a project this size, use the command line on your own machine.',
    zipTooLarge: (mb) => `The zip is too big. The limit is ${mb} MB; leave node_modules out of it.`,
    unzipTooSlow:
      'The zip is too big to unpack in the browser. For a project this size, use the command line on your own machine.',
    notZip: "That isn't a zip file, or it's damaged.",
    encrypted: 'The zip has a password, so it cannot be opened.',
    unsupported: "The zip is packed in a way the page can't unpack. Try a plain zip.",
    unreadable: "Some files couldn't be read.",
    untested: (command) =>
      `The page doesn't run the project's own tests. To run them, use the command line with ${command}.`,
    details: 'Details',
    resizeFiles: 'Resize the file list',
    previousFile: 'Previous file',
    nextFile: 'Next file',
    check: 'Comparison test',

    files: 'Files',
    statuses: {
      modified: 'Modified',
      renamed: 'Renamed',
      added: 'Added',
      unchanged: 'Unchanged',
      error: 'Syntax error',
    },
    letters: { modified: 'M', renamed: 'R', added: 'A', unchanged: '', error: '!' },
    copyOf: (path) => `Copy of ${path}, imported nowhere`,
    relayFor: (path) => `Re-exports for ${path}, which now imports from here`,
    packageFor: (path) => `Empty package file, for ${path}, which moved under this folder`,
    syntaxError: ({ line }) =>
      line === undefined
        ? 'Syntax error, left unchanged'
        : `Syntax error on line ${line}, left unchanged`,

    diffLayout: 'Diff layout',
    split: 'Split',
    unified: 'Unified',
    unchangedLines: (lines) => `${count(lines, 'unchanged line', 'unchanged lines')}`,
    moreLines: (lines) => `Show ${count(lines, 'more line', 'more lines')}`,
    removedLine: 'Removed: ',
    addedLine: 'Added: ',
    binary: 'Binary file not shown.',
    tooBig: 'File too large to show.',
    emptyFile: 'Empty file',
    diffWorking: 'Working out the diff',
    diffFailed: 'The diff could not be worked out. Reload the page to try again.',
    changes: 'Changes',
  },
};
