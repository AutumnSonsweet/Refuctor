/**
 * Runs in a child process: runs one plan once, telling the parent about the calls as they
 * finish, a few at a time. The code is either an entry module of a project copy, imported from
 * its file so its own imports load too, or the code of a single file, handed over as text and
 * loaded as the code of a file in the folder the process runs in. Every run gets a fresh
 * process, so modules load anew and globals never leak between versions.
 *
 * The parent starts it with file writes, processes and threads denied. What that leaves open is
 * cut here, before the code loads: the network, signals to any process but its own, and
 * node:sqlite, which writes database files whatever the permission model says.
 */
import dgram from 'node:dgram';
import dns from 'node:dns';
import module, { createRequire } from 'node:module';
import net from 'node:net';
import { dirname, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import vm from 'node:vm';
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
import type { Loading, Plan, RunMessage } from '../verify/types.ts';

export type RunnerRequest =
  /** `file`: absolute path of an entry module; `commonjs`, loaded with require. */
  | { file: string; plan: Plan; commonjs?: boolean }
  /**
   * `code`: the code of a single file; `path`, the file's, which a stack trace names, else one
   * in the folder the process runs in.
   */
  | { code: string; plan: Plan; path?: string };

/** How many times the code was refused what is cut here, which the code may catch. */
let refusals = 0;

/** An error like the one the permission model throws, saying what Refuctor `does`. */
function denied(does: string): Error {
  refusals++;
  return refusal(does);
}

/**
 * Every way to another machine goes through these: http, https, tls, http2, fetch and UDP; and
 * asking a name server, which the dns module does on its own sockets, tells it what the code
 * looks up.
 */
function cutNetwork(): void {
  const refuse = (): never => {
    throw denied('turns the network off');
  };
  net.Socket.prototype.connect = refuse;
  net.Server.prototype.listen = refuse;
  dgram.Socket.prototype.bind = refuse;
  dgram.Socket.prototype.send = refuse;
  const lookups = [dns, dns.promises, dns.Resolver.prototype, dns.promises.Resolver.prototype];
  for (const api of lookups) {
    for (const name of Object.getOwnPropertyNames(api)) {
      if (/^(lookup|lookupService|reverse|resolve)/.test(name))
        Object.defineProperty(api, name, { value: refuse, writable: true, configurable: true });
    }
  }
  // An import of node:dns by name sees the functions put in place, as require does.
  module.syncBuiltinESMExports();
}

/**
 * The code may signal its own process, but no other: Node's permission model leaves signals be,
 * and a made-up pid of 0 or -1 reaches every process of the group, or every one the account may
 * signal.
 */
function cutSignals(): void {
  const kill = process.kill.bind(process);
  process.kill = (pid: number, signal?: string | number) => {
    if (Number(pid) === process.pid) return kill(pid, signal);
    throw denied('lets the code signal no process but its own');
  };
  module.syncBuiltinESMExports();
}

/** Every database node:sqlite opens starts with DatabaseSync, which opens none here. */
function cutDatabases(): void {
  let sqlite: { DatabaseSync: unknown };
  try {
    sqlite = createRequire(import.meta.url)('node:sqlite');
  } catch {
    // A Node without it, or with it behind a flag.
    return;
  }
  sqlite.DatabaseSync = function DatabaseSync() {
    throw denied('opens no databases');
  };
  module.syncBuiltinESMExports();
}

// Taken before the code runs, which may replace process.send or eval. The run itself stops
// performance.now.
const send = process.send?.bind(process) as ((message: RunMessage) => boolean) | undefined;
if (!send) throw new Error('plan-runner needs an IPC channel to its parent');
const now = performance.now.bind(performance);
// biome-ignore lint/security/noGlobalEval: running the user's own script is this process's job.
const evaluate = globalThis.eval;
cutNetwork();
cutSignals();
cutDatabases();

// Errors the code throws from timers or floating promises are not part of any call.
process.on('uncaughtException', () => {});
process.on('unhandledRejection', () => {});

/**
 * Where a module is served from: the URL of the file it came from, where Node can serve it, so
 * a stack trace names the file as it would a file's, and the code reads `import.meta.url`
 * as its own. Older Node takes it from a data: URL, which a stack trace spells the code out in.
 */
function serve(path: string, source: string): string {
  if (typeof module.registerHooks !== 'function')
    return `data:text/javascript;charset=utf-8,${encodeURIComponent(source)}`;
  const url = pathToFileURL(resolve(path)).href;
  module.registerHooks({
    resolve: (specifier, context, next) =>
      specifier === url ? { url, format: 'module', shortCircuit: true } : next(specifier, context),
    load: (at, context, next) =>
      at === url ? { source, format: 'module', shortCircuit: true } : next(at, context),
  });
  return url;
}

/**
 * Runs the code as Node runs a CommonJS module at the path, with a `require` of its own, and an
 * `import()` that loads what it would there (a Node too old for that has the code's `import()`
 * throw).
 */
function runCommonJs(path: string, code: string, names: readonly string[]) {
  const filename = resolve(path);
  const commonjs = { exports: {} };
  const importModuleDynamically = vm.constants?.USE_MAIN_CONTEXT_DEFAULT_LOADER;
  const run = vm.compileFunction(commonJsBody(code, names), COMMONJS_PARAMETERS, {
    filename,
    ...(importModuleDynamically ? { importModuleDynamically } : {}),
  });
  const args = [commonjs.exports, createRequire(filename), commonjs, filename, dirname(filename)];
  const initial = commonjs.exports;
  const topLevel = run.apply(initial, args) as Record<string, unknown>;
  return commonJsEntries(commonjs.exports, initial, topLevel);
}

/**
 * Loads the code of a single file: a module at the file's URL, CommonJS as a module at its path,
 * a script at global scope.
 */
async function loadText(
  path: string | undefined,
  code: string,
  mode: Loading,
  names: readonly string[],
): Promise<Record<string, unknown>> {
  if (mode === 'module')
    return (await import(serve(path ?? 'input.mjs', code))) as Record<string, unknown>;
  if (mode === 'commonjs') return runCommonJs(path ?? 'input.cjs', code, names);
  // A call through a variable is an indirect eval, which runs at global scope.
  return evaluate(scriptWithEntries(code, names)) as Record<string, unknown>;
}

/** Loads an entry module from its file. */
async function loadFile(file: string, commonjs: boolean | undefined) {
  if (commonjs) return commonJsEntries(createRequire(file)(file));
  return (await import(pathToFileURL(file).href)) as Record<string, unknown>;
}

process.once('message', async (request: RunnerRequest) => {
  const realm: Realm = {
    global: globalThis,
    refusals: () => refusals,
    load:
      'file' in request
        ? () => loadFile(request.file, request.commonjs)
        : (code, mode, names) => loadText(request.path, code, mode, names),
  };
  const calls = callBatches((batch) => send({ type: 'called', calls: batch }), now);
  await runPlan('code' in request ? request.code : '', request.plan, realm, {
    loaded: (loadLogs, loadError) => send({ type: 'loaded', loadLogs, loadError }),
    called: calls.add,
  });
  calls.flush();
  send({ type: 'done' });
});

send({ type: 'ready' });
