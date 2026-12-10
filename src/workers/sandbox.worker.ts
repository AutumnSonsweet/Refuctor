/**
 * Sandbox worker: runs one version of the user's code against a plan, once. The page starts a
 * fresh worker for every run, so globals never leak between versions, and terminates it when
 * time runs out. Finished calls are sent as they come, in batches (`callBatches`), so a run that
 * is stopped early still counts what it did.
 *
 * The sandbox is there for determinism and to keep the page responsive, not as a security
 * boundary: the code is the user's own and runs with the page's origin.
 */

import {
  COMMONJS_PARAMETERS,
  callBatches,
  commonJsBody,
  commonJsEntries,
  type Realm,
  refusal,
  runPlan,
  scriptWithEntries,
} from '../verify/run.ts';
import type { Loading, RunMessage } from '../verify/types.ts';
import type { SandboxRequest } from './sandbox.ts';
import { lockStorage } from './storage-lock.ts';

// Taken before the user's code runs, which may redefine globals with these names. The run itself
// stops performance.now.
const send = self.postMessage.bind(self) as (message: RunMessage) => void;
const now = performance.now.bind(performance);
const createObjectURL = URL.createObjectURL.bind(URL);
const revokeObjectURL = URL.revokeObjectURL.bind(URL);
// biome-ignore lint/security/noGlobalEval: running the user's own script is this worker's job.
const evaluate = globalThis.eval;
const makeFunction = Function;

// The code must not fill or poison the page's caches and databases, which keep the Python it
// downloads, nor reach anything that would (`storage-lock.ts`). Nothing here needs them.
lockStorage();

/** How many times the code was refused the network, which it may catch (`Realm.refusals`). */
let refusals = 0;

// Every way to another machine a worker has but fetch, which the run turns off itself, and
// scripts loaded by URL, which a module worker never loads anyway. Each throws as Node's
// permission model does on the command line (`refusal`), which the check counts as a call
// refused, not as what the call comes to.
const NETWORK = [
  'XMLHttpRequest',
  'WebSocket',
  'WebSocketStream',
  'EventSource',
  'WebTransport',
  'importScripts',
];
for (const name of NETWORK) {
  if (!(name in self)) continue;
  Object.defineProperty(self, name, {
    value: function refused() {
      refusals++;
      throw refusal('turns the network off');
    },
    writable: true,
    configurable: true,
  });
}

// The code may close this worker itself, as a Node process may exit: the run then died.
const closeWorker = self.close.bind(self);
self.close = () => {
  send({ type: 'died' });
  closeWorker();
};

// Errors the user's code throws from timers or floating promises are not part of any call.
self.addEventListener('error', (event) => event.preventDefault());
self.addEventListener('unhandledrejection', (event) => event.preventDefault());

/** The page has no modules to require: CommonJS that requires one is not run here. */
const requireNothing = () => {
  throw new Error('The page has no modules to require');
};

/** Runs the code as a CommonJS module, in a function, as Node does. */
function runCommonJs(code: string, names: readonly string[]): Record<string, unknown> {
  const commonjs = { exports: {} };
  const initial = commonjs.exports;
  const run = makeFunction(...COMMONJS_PARAMETERS, commonJsBody(code, names));
  const topLevel = run.call(initial, initial, requireNothing, commonjs, '/input.js', '/');
  return commonJsEntries(commonjs.exports, initial, topLevel);
}

const realm: Realm = {
  global: self as unknown as typeof globalThis,
  refusals: () => refusals,
  async load(code: string, mode: Loading, names: readonly string[]) {
    if (mode === 'module') {
      const url = createObjectURL(new Blob([code], { type: 'text/javascript' }));
      try {
        return (await import(/* @vite-ignore */ url)) as Record<string, unknown>;
      } finally {
        revokeObjectURL(url);
      }
    }
    if (mode === 'commonjs') return runCommonJs(code, names);
    // A call through a variable is an indirect eval, which runs at global scope.
    return evaluate(scriptWithEntries(code, names)) as Record<string, unknown>;
  },
};

self.onmessage = async (event: MessageEvent<SandboxRequest>) => {
  const { code, plan } = event.data;
  const calls = callBatches((batch) => send({ type: 'called', calls: batch }), now);
  await runPlan(code, plan, realm, {
    loaded: (loadLogs, loadError) => send({ type: 'loaded', loadLogs, loadError }),
    called: calls.add,
  });
  calls.flush();
  send({ type: 'done' });
};

send({ type: 'ready' });
