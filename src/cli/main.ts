#!/usr/bin/env node
/**
 * The command line. Refuctors a project folder into a copy, then checks the copy still behaves
 * the same: with the project's own tests, and by calling what its entry modules export. When a
 * check fails, the changes that broke it are found and left out. The project folder is only
 * read; every check runs in the copy. A folder goes to `folder.ts`, a single file to `file.ts`.
 */
import { readFile, stat } from 'node:fs/promises';
import { resolve } from 'node:path';
import { type Parsed, parseOptions } from './args.ts';
import { refuctorFile } from './file.ts';
import { refuctorFolder } from './folder.ts';
import { MESSAGES, type Messages } from './messages.ts';
import { CRASHED, DONE, IO_ERROR, isIoError, refuse, USAGE } from './output.ts';

async function main(args: readonly string[]): Promise<number> {
  const parsed = parseOptions(args);
  const m = MESSAGES[parsed.kind === 'run' ? parsed.options.locale : parsed.locale];
  // Broken out of a callback, a bug ends the run as one thrown here does.
  process.on('uncaughtException', (error) => process.exit(crashed(error, m)));
  try {
    return await run(parsed, m);
  } catch (error) {
    // A file that cannot be read or written; anything else is a bug.
    if (!isIoError(error)) return crashed(error, m);
    console.error(m.ioError(error));
    return IO_ERROR;
  }
}

async function run(parsed: Parsed, m: Messages): Promise<number> {
  switch (parsed.kind) {
    case 'help':
      console.log(m.usage);
      return DONE;
    case 'version':
      console.log(await version());
      return DONE;
    case 'error':
      console.error(`${m.problem(parsed.problem)}\n${m.seeHelp}`);
      return USAGE;
    case 'run': {
      const target = resolve(parsed.options.target);
      const info = await stat(target).catch(() => undefined);
      if (info?.isFile()) return await refuctorFile(target, parsed.options, m);
      if (info?.isDirectory()) return await refuctorFolder(target, parsed.options, m);
      return refuse(m.notFound(target));
    }
  }
}

/** Says Refuctor broke, with the stack of where, and asks for a report. */
function crashed(error: unknown, m: Messages): number {
  console.error(error instanceof Error ? (error.stack ?? error.message) : String(error));
  console.error(`\n${m.bug}`);
  return CRASHED;
}

async function version(): Promise<string> {
  // Two folders up both from src/cli and from the built copy.
  const manifest = await readFile(new URL('../../package.json', import.meta.url), 'utf8');
  return (JSON.parse(manifest) as { version: string }).version;
}

process.exitCode = await main(process.argv.slice(2));
