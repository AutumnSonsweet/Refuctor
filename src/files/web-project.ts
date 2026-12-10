/**
 * The page's project mode, run in the engine worker: from the files of a folder or a zip to a
 * run, and from a run back to the files of a zip. What git leaves out is gone by then (see
 * `untrackedIgnored`); as in the command line, new files keep off the paths git would ignore.
 */
import { isGoTest } from '../engine/go/layout.ts';
import { refuctorProject } from '../engine/index.ts';
import { testFramework } from '../engine/python/layout.ts';
import type {
  FileResult,
  LanguageEngines,
  ProjectFile,
  ProjectResult,
  RefuctorOptions,
} from '../engine/types.ts';
import { languageOf } from '../languages.ts';
import type { LineChanges } from './diff.ts';
import { gitignored } from './gitignore.ts';
import {
  changedLines,
  type Entry,
  engineReads,
  isLink,
  readText,
  sourceOf,
  type TextFormat,
  textToWrite,
} from './project.ts';
import { declaringUtf8, latin1, readDeclared } from './python-coding.ts';

export interface ProjectRun {
  result: ProjectResult;
  /** Copied as they are: not UTF-8 text, too large for the engine to read, or links. */
  others: string[];
  /** Lines removed and added in each file the run changed, by its path after the run. */
  lines: Record<string, LineChanges>;
  /** How the project's tests run that the command line finds by itself, when it has any. */
  tests: ReturnType<typeof testFramework> | 'go';
}

interface Read {
  files: ProjectFile[];
  formats: Map<string, TextFormat>;
  /** Python in an encoding other than UTF-8 that it declares, which goes back as UTF-8. */
  declared: Set<string>;
  others: Entry[];
  /** Python in an encoding the page cannot read (`LanguageOptions`). */
  unreadable: ProjectFile[];
}

function readEntries(entries: readonly Entry[]): Read {
  const files: ProjectFile[] = [];
  const formats = new Map<string, TextFormat>();
  const declared = new Set<string>();
  const others: Entry[] = [];
  const unreadable: ProjectFile[] = [];
  for (const entry of entries) {
    const read = !isLink(entry.mode) && engineReads(entry.path, entry.bytes.length);
    const python = read && languageOf(entry.path) === 'python';
    // As Python reads it: in the encoding it declares, even where its bytes are UTF-8 too.
    const inDeclared = python ? readDeclared(entry.bytes) : undefined;
    const text = inDeclared ?? (read ? readText(entry.bytes) : undefined);
    if (!text) {
      others.push(entry);
      if (python) unreadable.push({ path: entry.path, code: latin1(entry.bytes) });
    } else {
      files.push({ path: entry.path, code: text.code });
      formats.set(entry.path, text.format);
      if (inDeclared) declared.add(entry.path);
    }
  }
  return { files, formats, declared, others, unreadable };
}

/**
 * Refuctors the project, the files of a language whose engine loads on its own with that engine
 * (`engines`), when it has any. Runs again while any file it
 * adds or moves lands where git would ignore it, keeping new files off those paths; every round
 * takes paths away, so it ends.
 */
export function refuctorEntries(
  entries: readonly Entry[],
  options: RefuctorOptions,
  engines: LanguageEngines = {},
): ProjectRun {
  const { files, others, unreadable } = readEntries(entries);
  const isIgnored = gitignored(entries);
  const otherPaths = others.map((e) => e.path);
  const avoid: string[] = [];
  for (;;) {
    const result = refuctorProject(
      files,
      { ...options, others: otherPaths, languages: { python: { unreadable } }, avoid },
      engines,
    );
    const fresh = result.files.flatMap((f) =>
      (f.status === 'moved' || f.status === 'added') && isIgnored(f.path) ? [f.path] : [],
    );
    if (fresh.length === 0) {
      const lines = changedLines(files, result);
      const go = files.some((f) => isGoTest(f.path)) ? 'go' : undefined;
      return { result, others: otherPaths, lines, tests: testFramework(files) ?? go };
    }
    avoid.push(...fresh);
  }
}

/**
 * The files of the refuctored project: what the run printed, stored like the files it came from,
 * with their modes.
 */
export function filesToZip(entries: readonly Entry[], files: readonly FileResult[]): Entry[] {
  const { files: sources, formats, declared, others } = readEntries(entries);
  const original = new Map(entries.map((e) => [e.path, e]));
  const codeOf = new Map(sources.map((f) => [f.path, f.code]));
  const encoder = new TextEncoder();
  const out: Entry[] = [...others];
  for (const file of files) {
    if (file.status === 'deleted') continue;
    const from = sourceOf(file);
    const source = original.get(from);
    // Python read in the encoding it declares goes back in UTF-8, and says so.
    const code = declared.has(from) ? declaringUtf8(codeOf.get(from) ?? '', file.code) : file.code;
    const bytes =
      file.status === 'unchanged'
        ? source?.bytes
        : encoder.encode(textToWrite({ ...file, code }, formats.get(from)));
    // A new file is no copy of its source's mode: a relay for an executable is not one.
    const mode = file.status === 'added' ? undefined : source?.mode;
    if (bytes) out.push({ path: file.path, bytes, ...(mode === undefined ? {} : { mode }) });
  }
  return out.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
}
