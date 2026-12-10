/** How the command line ends and talks while it works, for folders and single files alike. */

/**
 * Exit codes: done, a check failed, the command line was wrong, reading or writing failed,
 * Refuctor broke. `--help` lists them.
 */
export const DONE = 0;
export const FAILED = 1;
export const USAGE = 2;
export const IO_ERROR = 3;
export const CRASHED = 4;

/** A line about what is going on, on stderr, so stdout holds only the summary. */
export function progress(line: string): void {
  process.stderr.write(`${line}\n`);
}

/** Says why the command cannot be done as given. */
export function refuse(message: string): number {
  console.error(message);
  return USAGE;
}

/** A file that could not be read or written: an error Node gives with a code and a call. */
export function isIoError(error: unknown): error is NodeJS.ErrnoException {
  return error instanceof Error && 'code' in error && 'syscall' in error;
}
