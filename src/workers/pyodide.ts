/**
 * What the page's Python host and its worker share: where Pyodide lives, which of its files are
 * downloaded and kept, and what the two say to each other.
 */
import type { Plan, RunMessage } from '../verify/types.ts';

/**
 * The Pyodide release the page runs Python on, as package.json pins it. The build copies its files
 * into a folder named after it, so a new release never mixes with an old one in a cache.
 */
export const PYODIDE_VERSION = '314.0.8';

/** The folder under the site's base that the build copies Pyodide's files to. */
export const PYODIDE_FOLDER = `pyodide/${PYODIDE_VERSION}/`;

/** What the build copies: the loader, the interpreter's glue and wasm, and the standard library. */
export const PYODIDE_FILES = [
  'pyodide.mjs',
  'pyodide.asm.mjs',
  'pyodide.asm.wasm',
  'python_stdlib.zip',
] as const;

/**
 * The two large files: fetched once, kept in Cache Storage, and counted for the progress bar,
 * whose total cannot come from the response when it is gzipped. Each with its size as it
 * arrives, gzip undone, and its SHA-256, which a kept copy must have to be taken.
 */
export const PYODIDE_DOWNLOADS: Readonly<Record<string, { size: number; sha256: string }>> = {
  'pyodide.asm.wasm': {
    size: 9_597_892,
    sha256: 'e14d49ceca9b4a0e274ea918f3a898de2d3880b6e5573a6cfe1a2267ecc70329',
  },
  'python_stdlib.zip': {
    size: 2_545_550,
    sha256: '2bd3394a145bfbbe5bbc9d9d6ab9136abbb986c6fef6c142b3a2962227aa5c28',
  },
};

/** The SHA-256 of a body, in hex; undefined where the browser has no Web Crypto. */
async function sha256Of(body: Blob): Promise<string | undefined> {
  if (!globalThis.crypto?.subtle) return undefined;
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', await body.arrayBuffer()));
  return Array.from(digest, (byte) => byte.toString(16).padStart(2, '0')).join('');
}

/**
 * What `keptWhole` asks of a cache: as much of Cache Storage's as the command line, which shares
 * these types and has no DOM, can name.
 */
interface KeptFiles {
  match(href: string): Promise<Response | undefined>;
  delete(href: string): Promise<boolean>;
}

/**
 * The kept copy of one of the two large files, if it is the file itself; a copy that is not is
 * dropped. Firefox can keep the part of a file that had come when the worker fetching it was
 * stopped, as a failed download stops it, and Python would never start from that copy; and any
 * script of the site can put something else under the file's name.
 */
export async function keptWhole(
  cache: KeptFiles,
  href: string,
  file: string,
): Promise<Response | undefined> {
  const hit = await cache.match(href);
  if (!hit) return undefined;
  const body = await hit.blob();
  const expected = PYODIDE_DOWNLOADS[file];
  if (body.size === expected?.size && (await sha256Of(body)) === expected.sha256) {
    const { status, statusText, headers } = hit;
    return new Response(body, { status, statusText, headers });
  }
  await cache.delete(href);
  return undefined;
}

/** The Cache Storage name of this release's files; any other name with the prefix is an old one. */
export const PYODIDE_CACHE_PREFIX = 'refuctor-python-';
export const PYODIDE_CACHE = `${PYODIDE_CACHE_PREFIX}${PYODIDE_VERSION}`;

/** Pyodide's list of packages, empty: only the standard library is used, so its own is not fetched. */
export const NO_PACKAGES = JSON.stringify({
  info: { abi_version: '2026_0', arch: 'wasm32', platform: 'emscripten_5_0_3', python: '3.14.2' },
  packages: {},
});

/**
 * Loads the runner as a module of its own, readies it for this host, and hands back a function
 * that runs one request, given as JSON, and sends each message as JSON. The runner's own copies of
 * json's functions are used, which the code it checks cannot replace.
 */
export const PYODIDE_BOOT = `
import sys, types
_runner = types.ModuleType('refuctor_runner')
sys.modules['refuctor_runner'] = _runner
exec(compile(RUNNER_SOURCE, 'runner.py', 'exec'), _runner.__dict__)
del RUNNER_SOURCE
_runner.embed()

def _serve(text, send):
    _runner.run(_runner._loads(text), lambda m: send(_runner._dumps(m, ensure_ascii=True)))

_serve
`;

/** The URL of a Pyodide file on this site. */
export function pyodideUrl(base: string, origin: string, file: string): string {
  return new URL(`${base}${PYODIDE_FOLDER}${file}`, origin).href;
}

/**
 * Why Python cannot start: no download, a start that failed or took too long, or a browser that
 * cannot run it at all.
 */
export type RuntimeProblem = 'download' | 'start' | 'unsupported';

/** What the page asks of the worker: one run of a plan. */
export interface PythonRequest {
  type: 'run';
  code: string;
  plan: Plan;
}

/**
 * What the worker says: how much of the download is in (`total` counts the files kept from an
 * earlier visit as in), that Python is ready or why it cannot be, and what each run did.
 */
export type PythonMessage =
  | { type: 'progress'; loaded: number; total: number }
  | { type: 'ready' }
  | { type: 'failed'; problem: RuntimeProblem }
  | Exclude<RunMessage, { type: 'ready' }>;
