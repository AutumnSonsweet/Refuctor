/**
 * The programs the command line starts by name (git, go, python), found on the PATH and started by
 * their full path. Started by a bare name on Windows, a program is looked for in the working
 * folder first, where the project being refuctored may hold one of that name.
 */
import { lstatSync, statSync } from 'node:fs';
import { delimiter, extname, isAbsolute, join, resolve } from 'node:path';

const windows = process.platform === 'win32';

/** Whether a file can be started: app execution aliases, such as WindowsApps\python.exe, too. */
function isProgram(path: string): boolean {
  try {
    return statSync(path).isFile();
  } catch {
    try {
      return lstatSync(path).isSymbolicLink();
    } catch {
      return false;
    }
  }
}

/** The folders of an environment's PATH, from first to last; Windows spells the name any way. */
function pathFolders(env: NodeJS.ProcessEnv): string[] {
  const name = windows ? Object.keys(env).find((key) => key.toUpperCase() === 'PATH') : 'PATH';
  const folders = (name && env[name]) || '';
  return folders.split(delimiter).map((folder) => folder.replace(/^"(.*)"$/, '$1'));
}

/**
 * The full path of a program. A path is taken from the working folder; a bare name is looked up
 * in the PATH's folders, skipping folders given relative to the working folder, with the endings
 * Windows starts without a shell. Undefined when no such program is on the PATH.
 */
export function findProgram(
  command: string,
  env: NodeJS.ProcessEnv = process.env,
): string | undefined {
  if (/[\\/]/.test(command)) return resolve(command);
  const endings = windows ? [...(extname(command) ? [''] : []), '.com', '.exe'] : [''];
  for (const folder of pathFolders(env)) {
    if (!isAbsolute(folder)) continue;
    for (const ending of endings) {
      const path = join(folder, command + ending);
      if (isProgram(path)) return path;
    }
  }
  return undefined;
}
