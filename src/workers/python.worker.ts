/**
 * Python worker: runs Python code on the page in Pyodide, for the verifier. Unlike the JavaScript
 * sandbox it serves run after run, since starting Python takes seconds; the runner puts back what
 * each run changed. The page ends it when a run outlasts its budget.
 *
 * Pyodide's two large files come from Cache Storage when an earlier visit kept them, and from the
 * network otherwise, counted for the page's progress bar as they arrive and kept for next time.
 */
import type { loadPyodide } from 'pyodide';
import { callsOf } from '../verify/inputs.ts';
import runnerSource from '../verify/python/runner.py?raw';
import { PY_VALUES } from '../verify/python/values.ts';
import { callBatches } from '../verify/run.ts';
import type { RunMessage } from '../verify/types.ts';
import {
  keptWhole,
  NO_PACKAGES,
  PYODIDE_BOOT,
  PYODIDE_CACHE,
  PYODIDE_CACHE_PREFIX,
  PYODIDE_DOWNLOADS,
  type PythonMessage,
  type PythonRequest,
  pyodideUrl,
  type RuntimeProblem,
} from './pyodide.ts';
import { lockStorage } from './storage-lock.ts';

const url = (file: string) => pyodideUrl(import.meta.env.BASE_URL, self.location.origin, file);
const post = (message: PythonMessage) => self.postMessage(message);

const total = Object.values(PYODIDE_DOWNLOADS).reduce((sum, { size }) => sum + size, 0);
let loaded = 0;
let lastReport = 0;
/** Whether the network let a download down, which tells a failed download from a failed start. */
let networkFailed = false;

/** Says at once that the network let a download down: Pyodide may wait on the file for good. */
function downloadFailed(): void {
  if (networkFailed) return;
  networkFailed = true;
  post({ type: 'failed', problem: 'download' });
}

function report(force: boolean): void {
  const now = performance.now();
  if (!force && now - lastReport < 100) return;
  lastReport = now;
  post({ type: 'progress', loaded, total });
}

/** This release's cache, after dropping those of older ones; undefined where there is none. */
const cache: Promise<Cache | undefined> = (async () => {
  try {
    if (typeof caches === 'undefined') return undefined;
    for (const name of await caches.keys())
      if (name.startsWith(PYODIDE_CACHE_PREFIX) && name !== PYODIDE_CACHE)
        await caches.delete(name);
    return await caches.open(PYODIDE_CACHE);
  } catch {
    // Some private windows refuse Cache Storage: the HTTP cache is all there is then.
    return undefined;
  }
})();

/** The body as it arrives, counted, with a failure noted as the network's. */
function counted(body: ReadableStream<Uint8Array>): ReadableStream<Uint8Array> {
  const reader = body.getReader();
  return new ReadableStream({
    async pull(controller) {
      let chunk: ReadableStreamReadResult<Uint8Array>;
      try {
        chunk = await reader.read();
      } catch (error) {
        downloadFailed();
        controller.error(error);
        return;
      }
      if (chunk.done) {
        controller.close();
        return;
      }
      loaded += chunk.value.byteLength;
      report(loaded >= total);
      controller.enqueue(chunk.value);
    },
    cancel: (reason) => reader.cancel(reason),
  });
}

const networkFetch = self.fetch.bind(self);

/**
 * The whole kept copies `announce` found, for `fetchKept` to hand out once each, so that a start
 * reads each file from the cache once: Firefox takes tens of milliseconds over the two.
 */
const foundWhole = new Map<string, Response>();

/** Pyodide's large files from the cache when it has them; the network's, counted and kept, if not. */
async function fetchKept(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const href = String(input instanceof Request ? input.url : input);
  const file = Object.keys(PYODIDE_DOWNLOADS).find((name) => href === url(name));
  if (!file) return networkFetch(input, init);
  const found = foundWhole.get(file);
  foundWhole.delete(file);
  if (found) return found;
  const kept = await cache;
  const hit = kept && (await keptWhole(kept, href, file));
  if (hit) return hit;
  let response: Response;
  try {
    response = await networkFetch(input, init);
  } catch (error) {
    downloadFailed();
    throw error;
  }
  if (!response.ok || !response.body) {
    downloadFailed();
    throw new Error(`${response.status} ${response.statusText} for ${href}`);
  }
  const body = new Response(counted(response.body), {
    status: response.status,
    statusText: response.statusText,
    headers: response.headers,
  });
  // put() waits for the whole body, so a download cut short is not kept; but Firefox keeps part
  // of one when the worker is stopped meanwhile, which keptWhole then drops.
  kept?.put(href, body.clone()).catch(() => {});
  return body;
}

/** Says how much is in already, so the page shows the download from its first byte. */
async function announce(): Promise<void> {
  const kept = await cache;
  for (const [file, { size }] of Object.entries(PYODIDE_DOWNLOADS)) {
    const whole = kept && (await keptWhole(kept, url(file), file));
    if (!whole) continue;
    foundWhole.set(file, whole);
    loaded += size;
  }
  if (loaded < total) report(true);
}

/** A browser with no WebAssembly at all. */
class NoWebAssembly extends Error {}

/**
 * Pyodide's own scripts come by import(), not through fetchKept: one that does not come is the
 * network letting a download down too. Each browser throws a TypeError that says so in its own
 * words, all of them about importing.
 */
function failedImport(error: unknown): boolean {
  return error instanceof TypeError && /import/i.test(error.message);
}

function problemOf(error: unknown): RuntimeProblem {
  // A browser without the wasm features Pyodide needs, or without the memory for it.
  const unsupported =
    error instanceof NoWebAssembly ||
    error instanceof WebAssembly.CompileError ||
    error instanceof WebAssembly.LinkError ||
    error instanceof RangeError;
  if (unsupported) return 'unsupported';
  return failedImport(error) ? 'download' : 'start';
}

type Serve = (text: string, send: (text: string) => void) => void;

async function start(): Promise<Serve> {
  if (typeof WebAssembly !== 'object') throw new NoWebAssembly();
  await announce();
  self.fetch = fetchKept;
  const loader = (await import(/* @vite-ignore */ url('pyodide.mjs'))) as {
    loadPyodide: typeof loadPyodide;
  };
  const pyodide = await loader.loadPyodide({
    indexURL: url(''),
    lockFileContents: NO_PACKAGES,
    // The same hash order for strings in every run and every worker, as on the command line.
    env: { PYTHONHASHSEED: '0' },
    stdout: () => {},
    stderr: () => {},
  });
  // Pyodide is in; what it fetches later comes by fetch, and goes in the cache taken already.
  await cache;
  // This worker has its cache, and Pyodide has loaded; a worker is started again for Python that
  // is to run again.
  lockStorage();
  pyodide.globals.set('RUNNER_SOURCE', runnerSource);
  return pyodide.runPython(PYODIDE_BOOT) as Serve;
}

function runOne(serve: Serve, { code, plan }: PythonRequest): void {
  const batches = callBatches(
    (calls) => post({ type: 'called', calls }),
    () => performance.now(),
  );
  const send = (text: string) => {
    const message = JSON.parse(text) as Exclude<RunMessage, { type: 'ready' }>;
    if (message.type === 'called') for (const call of message.calls) batches.add(call);
    else {
      batches.flush();
      post(message);
    }
  };
  const calls = [...callsOf(plan, PY_VALUES)];
  try {
    serve(JSON.stringify({ code, seed: plan.seed, calls }), send);
  } catch {
    // The runner reports what the code did; this is the runner itself failing, which leaves the
    // calls it never got to no evidence either way: the run died, as the runner's process does
    // on the command line.
    post({ type: 'died' });
  }
}

const ready = start();
ready.then(
  () => post({ type: 'ready' }),
  (error: unknown) => {
    // A failed download has been said already.
    if (!networkFailed) post({ type: 'failed', problem: problemOf(error) });
  },
);

// The page sends runs only once Python is ready.
self.onmessage = (event: MessageEvent<PythonRequest>) => {
  void ready.then((serve) => runOne(serve, event.data));
};
