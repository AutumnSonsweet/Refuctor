/**
 * A single file on the command line, refuctored and checked as the page's file mode does it,
 * without the page's limits on length and time: random calls of its functions, each version run
 * in child processes, compare the new version with the original, and a change that alters what
 * they do is left out. Go is checked with the Go toolchain instead (`go-file.ts`). The file is
 * only read; the result goes next to it.
 */
import { readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { isBuiltin } from 'node:module';
import { basename, dirname, extname, join, resolve } from 'node:path';
import type { RefuctorOptions } from '../engine/types.ts';
import { lineChanges } from '../files/diff.ts';
import { readText, textToWrite } from '../files/project.ts';
import { declaringUtf8, readDeclared } from '../files/python-coding.ts';
import { LANGUAGES, type LanguageId, languageOf } from '../languages.ts';
import {
  identifyCode,
  locateEngineWasm,
  SNIPPET_ENGINES,
  type SnippetEngine,
} from '../snippets.ts';
import { createVerifier, type Refuctored, type Services } from '../verify/verifier.ts';
import type { CliOptions } from './args.ts';
import { PLAN_BUDGET_MS } from './child-run.ts';
import { engineWasm } from './engine-wasm.ts';
import { GO_MESSAGES } from './go-messages.ts';
import type { Messages } from './messages.ts';
import { DONE, FAILED, IO_ERROR, isIoError, progress, refuse } from './output.ts';
import { pythonRuns } from './python-project.ts';
import { type CalledLanguage, FILE_RUNNERS, type FileCheck } from './runners.ts';

locateEngineWasm(engineWasm);

/** Where the result goes when --out does not say: next to the file, cart.ts to cart-refuctored.ts. */
function besideFile(path: string): string {
  const extension = extname(path);
  return join(dirname(path), `${basename(path, extension)}-refuctored${extension}`);
}

/**
 * The names beside a Python file where it is read and where its result goes, its own among them:
 * an import the engine adds must not find one of them instead of the standard library's module.
 */
async function siblingsOf(from: string, to: string): Promise<string[]> {
  const listed = await Promise.all(
    [dirname(from), dirname(to)].map((folder) => readdir(folder).catch(() => [])),
  );
  return [...new Set([basename(from), basename(to), ...listed.flat()])];
}

/**
 * What only the file's language reads: the siblings of a Python file (`siblingsOf`), the Go
 * version a Go file is built with. `go`: the go command given, if one was.
 */
async function languageOptions(
  language: string,
  from: string,
  to: string,
  go: string | undefined,
): Promise<Pick<RefuctorOptions, 'languages'>> {
  if (language === 'python')
    return { languages: { python: { siblings: await siblingsOf(from, to) } } };
  if (language !== 'go') return {};
  const version = (await import('./go-file.ts')).goVersionOf(from, go);
  return version ? { languages: { go: { version } } } : {};
}

/**
 * Where the result goes, or, before any work, why it cannot go there and the exit code: it is
 * the file itself or a file that is there, or its folder is not there or cannot be written in,
 * as a file made in it and taken away at once shows.
 */
async function outputOf(from: string, options: CliOptions, m: Messages): Promise<string | number> {
  const to = resolve(options.out ?? besideFile(from));
  if (to === from) return refuse(m.sameFile);
  if (await stat(to).catch(() => undefined)) return refuse(m.outExists(to));
  const folder = dirname(to);
  if (!(await stat(folder).catch(() => undefined))?.isDirectory())
    return refuse(m.noOutFolder(folder));
  const trial = join(folder, `.refuctor-${process.pid}.tmp`);
  try {
    await writeFile(trial, '', { flag: 'wx' });
  } catch (error) {
    if (!isIoError(error)) throw error;
    console.error(m.ioError({ code: error.code, path: folder, message: error.message }));
    return IO_ERROR;
  }
  await rm(trial, { force: true });
  return to;
}

/**
 * The language of a file whose name says none: the one that reads its code, or else the one it
 * shows the signs of, which finds its syntax error. Or, refused, the exit code.
 */
async function languageIn(from: string, source: string, m: Messages): Promise<LanguageId | number> {
  const found = await identifyCode(source);
  if (found.kind === 'reads' || found.kind === 'looks') return found.language;
  return refuse(
    found.kind === 'other' ? m.otherLanguage(from, found.name) : m.unknownLanguage(from),
  );
}

/**
 * What else there is to say after a syntax error: the language that reads the code, when not
 * the one it was read as (TypeScript in a .js file, say), or the one not done here that it looks
 * like; or the languages there are. Nothing, when it looks like the language it was read as.
 */
async function afterSyntaxError(
  source: string,
  language: LanguageId,
  m: Messages,
): Promise<string> {
  const found = await identifyCode(source);
  switch (found.kind) {
    case 'reads':
      return found.language === language ? '' : m.readsAs(found.language);
    case 'looks':
      return found.language === language ? '' : m.supported;
    case 'other':
      return m.looksLike(found.name);
    default:
      return m.supported;
  }
}

/** `from` is an absolute path to a file. */
export async function refuctorFile(
  from: string,
  options: CliOptions,
  m: Messages,
): Promise<number> {
  if (options.folderOnly.length > 0) return refuse(m.folderOnly(options.folderOnly));
  if (options.python !== undefined && !pythonRuns(options.python))
    return refuse(m.pythonFails(options.python));
  if (options.go !== undefined && (await import('./go-file.ts')).goFails(options.go))
    return refuse(GO_MESSAGES[options.locale].goFails(options.go));
  const to = await outputOf(from, options, m);
  if (typeof to === 'number') return to;
  const bytes = await readFile(from);
  // Python can say it is in another encoding than UTF-8, and is read in it even where its bytes
  // happen to be UTF-8 too; the other languages cannot.
  const named = options.language ?? languageOf(from);
  const text =
    (named === undefined || named === 'python' ? readDeclared(bytes) : undefined) ??
    readText(bytes);
  if (!text) return refuse(m.notText(from));
  if (text.code.trim() === '') return refuse(m.emptyFile(from));
  // The engine reads and prints \n; the file's own line endings go back on as it is written. To
  // Go a lone CR is no line break but white space, or a character of a comment or a string, so
  // only its CR LF become \n.
  const breaks = (language: LanguageId | undefined) => (language === 'go' ? /\r\n/g : /\r\n?/g);
  let source = text.code.replace(breaks(named), '\n');
  const language = named ?? (await languageIn(from, source, m));
  if (typeof language === 'number') return language;
  if (language !== named) source = text.code.replace(breaks(language), '\n');
  progress(m.readingFile(from, LANGUAGES[language].name, source.length));

  const engine = await SNIPPET_ENGINES[language]();
  const engineOptions: RefuctorOptions = {
    level: options.level,
    seed: options.seed,
    locale: options.locale,
    ...(await languageOptions(language, from, to, options.go)),
  };
  const first = engine.refuctor(source, engineOptions);
  if (!first.ok) {
    const syntax = m.syntax(from, LANGUAGES[language].name, first.error);
    return refuse(`${syntax}${await afterSyntaxError(source, language, m)}`.trimEnd());
  }

  const check =
    language === 'go'
      ? await (await import('./go-file.ts')).checkGoVersions(
          from,
          to,
          source,
          first,
          engineOptions,
          options,
          engine,
          m,
        )
      : await checkByCalls(language, from, to, source, first, engineOptions, options, engine, m);
  if (check.differs !== undefined) {
    console.error(`\n${check.differs}`);
    return FAILED;
  }
  const { result, blamed } = check;
  // Written as UTF-8 whatever the source was in, and saying so.
  const code = language === 'python' ? declaringUtf8(source, result.code) : result.code;
  const written = textToWrite({ status: 'modified', path: to, code }, text.format);
  // Never over a file that turned up since the check above; the mode follows the input's.
  await writeFile(to, written, { flag: 'wx', mode: (await stat(from)).mode });

  const name = basename(from);
  const failed = result.runs.filter((run) => run.dropped && !blamed.includes(run.id));
  const counts = result.runs.filter((run) => run.changes > 0);
  const summary = [
    m.heading(options.level, options.seed),
    m.fileChanges(LANGUAGES[language].name, lineChanges(source, result.code)),
  ];
  if (counts.length > 0) summary.push(m.changes(counts));
  summary.push(...check.lines);
  if (blamed.length > 0) summary.push(m.blamed(blamed.map((id) => ({ path: name, id }))));
  if (failed.length > 0) summary.push(m.failedIn(failed.map(({ id }) => ({ path: name, id }))));
  summary.push(m.output(to));
  console.log(`\n${summary.join('\n')}`);
  return DONE;
}

/**
 * Calls the functions of the original and the new version at random, each version in a child
 * process of its language, as the page does in its sandbox.
 */
async function checkByCalls(
  language: CalledLanguage,
  from: string,
  to: string,
  source: string,
  first: Refuctored & { kept?: 'generated' },
  engineOptions: RefuctorOptions,
  options: CliOptions,
  engine: SnippetEngine,
  m: Messages,
): Promise<FileCheck> {
  const unchecked = (line: string): FileCheck => ({ result: first, blamed: [], lines: [line] });
  if (first.kept === 'generated') return unchecked(m.fileGenerated);
  if (!options.calls) return unchecked(m.noCalls);
  const runner = FILE_RUNNERS[language](from, options.python);
  if (!runner.ok) {
    if (runner.missing === 'node') return unchecked(m.callsNeedNewerNode);
    const written = { file: to };
    return unchecked(
      runner.old
        ? m.pythonTooOld(runner.old.command, runner.old.version, written)
        : m.noPython(written),
    );
  }
  progress(m.checking);
  const services: Services = {
    refuctor: async (code, opts) => engine.refuctor(code, opts),
    // This machine's Python imports what is installed on it, and its Node the modules it has built in.
    survey: async (code) => engine.survey(code, { packages: true, builtin: isBuiltin }),
    run: runner.run,
  };
  const verifier = createVerifier(services, PLAN_BUDGET_MS);
  let verified: Awaited<ReturnType<typeof verifier.verify>>;
  try {
    verified = await verifier.verify(
      source,
      engineOptions,
      [],
      first,
      new AbortController().signal,
    );
  } finally {
    runner.close();
  }
  const { result, verdict, blamed } = verified;
  switch (verdict.kind) {
    case 'same': {
      const lines = [m.fileSame(verdict.calls, verdict.complete)];
      if (verdict.masked) lines.push(m.fileMasked(verdict.masked));
      if (verdict.refused) lines.push(m.fileRefused(verdict.refused));
      return { result, blamed, lines };
    }
    case 'unverifiable':
      return { result, blamed, lines: [m.fileUnchecked(verdict)] };
    case 'different':
      return { result, blamed, lines: [], differs: m.fileDiffers(verdict.mismatch) };
  }
}
