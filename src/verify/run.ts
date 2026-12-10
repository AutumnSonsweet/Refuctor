import { Rng } from '../engine/random.ts';
import { canonical, errorName } from './canonical.ts';
import { callsOf, type ValueKit } from './inputs.ts';
import type { CallTrace, Loading, Plan, Trace } from './types.ts';

/** Where the code runs: the global object to stub, and how to load the code into it. */
export interface Realm {
  global: typeof globalThis;
  /** Loads the code and returns its callable entries by name. */
  load(code: string, mode: Loading, names: readonly string[]): Promise<Record<string, unknown>>;
  /**
   * How many times so far the host refused the code something it may not do while it is
   * called, such as reaching the network, where it does that itself.
   */
  refusals?: () => number;
}

/**
 * A script for an indirect eval that runs `code` at global scope and ends in an object of the
 * named functions. Its last expression also reaches top-level let and const, which a later eval
 * could not see.
 */
export function scriptWithEntries(code: string, names: readonly string[]): string {
  const picks = names.map(
    (n) => `${JSON.stringify(n)}: typeof ${n} === "function" ? ${n} : void 0`,
  );
  return `${code}\n;({${picks.join(', ')}});`;
}

// Taken before any code under test runs, which may replace it.
const objectTag = Object.prototype.toString;

const tagOf = (value: unknown) => Reflect.apply(objectTag, value, []) as string;

/** Whether the value is a promise, from this realm or another, such as a vm context's. */
const isPromise = (value: unknown) => tagOf(value) === '[object Promise]';

/** Whether the value is a generator, plain or async, from this realm or another. */
const isGenerator = (value: unknown) =>
  tagOf(value) === '[object Generator]' || tagOf(value) === '[object AsyncGenerator]';

/**
 * What a CommonJS module is handed, in the order the function `commonJsBody` makes takes them. A
 * script that uses one of them is written for CommonJS.
 */
export const COMMONJS_PARAMETERS = ['exports', 'require', 'module', '__filename', '__dirname'];

/** Words no variable can be named, which `typeof` cannot ask about. */
const RESERVED = new Set(
  (
    'await break case catch class const continue debugger default delete do else enum export ' +
    'extends false finally for function if import in instanceof let new null package private ' +
    'protected public return static super switch this throw true try typeof var void while ' +
    'with yield implements interface'
  ).split(' '),
);

const isVariableName = (name: string) =>
  /^[\p{ID_Start}$_][\p{ID_Continue}$\u200C\u200D]*$/u.test(name) && !RESERVED.has(name);

/**
 * The body of a function that runs `code` as a CommonJS module, given COMMONJS_PARAMETERS, and
 * ends in an object of its top-level functions of the names, for a module called through them.
 * A function body has no `#!` line, so that line becomes a comment, as Node's loader reads it.
 */
export function commonJsBody(code: string, names: readonly string[]): string {
  const picks = names
    .filter(isVariableName)
    .map((n) => `${JSON.stringify(n)}: typeof ${n} === "function" ? ${n} : void 0`);
  return `${code.replace(/^#!/, '//')}\n;return {${picks.join(', ')}};`;
}

/**
 * The entries of a CommonJS module that ran, by name: what its `module.exports` holds, and a
 * function there as `default` too, as an import of the module names it. While `module.exports`
 * is still the object the module was handed, `initial`, the top-level functions it ended in
 * (`topLevel`) are entries as well.
 */
export function commonJsEntries(
  exported: unknown,
  initial?: object,
  topLevel: Record<string, unknown> = {},
): Record<string, unknown> {
  const own = exported === initial ? topLevel : {};
  if (typeof exported === 'function') return { ...own, ...exported, default: exported };
  return typeof exported === 'object' && exported !== null
    ? { ...own, ...(exported as Record<string, unknown>) }
    : own;
}

/** Arguments as JavaScript values. */
const JS_VALUES: ValueKit<unknown> = {
  strays: [null, undefined, 0, '', false, Number.NaN, true, [], {}],
  fresh: (stray) => {
    if (Array.isArray(stray)) return [];
    return stray !== null && typeof stray === 'object' ? {} : stray;
  },
  number: (value) => value,
  string: (value) => value,
  boolean: (value) => value,
  none: null,
  undefined: undefined,
  identity: () => (x: unknown) => x,
  array: (items) => items,
  object: (fields) => {
    const out: Record<string, unknown> = {};
    for (const [key, value] of fields) out[key] = value;
    return out;
  },
  fixed: (args) => structuredClone(args) as unknown[],
};

/** 2017-03-15 09:00 UTC. Every run sees the same clock. */
const FIXED_TIME = Date.UTC(2017, 2, 15, 9);
/** What performance.now() says in every run. */
const FIXED_UPTIME = 1000;
const CONSOLE_METHODS = ['log', 'info', 'warn', 'error', 'debug', 'trace'] as const;

/** Puts own properties on an object and returns a function that puts the old ones back. */
function patch(target: object, values: Record<string, unknown>): () => void {
  const saved = Object.keys(values).map(
    (key) => [key, Object.getOwnPropertyDescriptor(target, key)] as const,
  );
  for (const [key, value] of Object.entries(values)) {
    Object.defineProperty(target, key, { value, configurable: true, writable: true });
  }
  return () => {
    for (const [key, descriptor] of saved) {
      if (descriptor) Object.defineProperty(target, key, descriptor);
      else Reflect.deleteProperty(target, key);
    }
  };
}

/** crypto.getRandomValues and crypto.randomUUID, drawn from the run's seeded generator. */
function seededCrypto(rng: Rng): Record<string, unknown> {
  const fill = <T extends ArrayBufferView>(view: T): T => {
    const bytes = new Uint8Array(view.buffer, view.byteOffset, view.byteLength);
    for (let i = 0; i < bytes.length; i++) bytes[i] = rng.int(256);
    return view;
  };
  const randomUUID = () => {
    const b = fill(new Uint8Array(16));
    b[6] = ((b[6] as number) & 0x0f) | 0x40;
    b[8] = ((b[8] as number) & 0x3f) | 0x80;
    const hex = [...b].map((x) => x.toString(16).padStart(2, '0')).join('');
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
  };
  return { getRandomValues: fill, randomUUID };
}

/**
 * Makes the realm deterministic: seeded Math.random and crypto, a frozen clock, no network, and
 * a console that records instead of printing. Returns the log, how many times fetch was refused,
 * which the code may catch, and a function that undoes it all.
 */
function stub(
  global: typeof globalThis,
  seed: number,
): { logs: string[]; refusals: () => number; restore: () => void } {
  const logs: string[] = [];
  const consoleObject = global.console as unknown as Record<string, unknown>;
  const saved = {
    random: global.Math.random,
    Date: global.Date,
    fetch: global.fetch,
    console: CONSOLE_METHODS.map((m) => consoleObject[m]),
  };
  const rng = new Rng(seed);
  const restores = [
    global.crypto ? patch(global.crypto, seededCrypto(rng.fork('crypto'))) : () => {},
    global.performance ? patch(global.performance, { now: () => FIXED_UPTIME }) : () => {},
  ];
  global.Math.random = () => rng.next();
  const RealDate = saved.Date;
  class FrozenDate extends RealDate {
    constructor(...args: ConstructorParameters<typeof Date> | []) {
      if (args.length === 0) super(FIXED_TIME);
      else super(...(args as ConstructorParameters<typeof Date>));
    }
    static override now(): number {
      return FIXED_TIME;
    }
  }
  global.Date = FrozenDate as DateConstructor;
  let refusals = 0;
  global.fetch = (() => {
    refusals++;
    return Promise.reject(refusal('turns the network off'));
  }) as typeof fetch;
  for (const method of CONSOLE_METHODS) {
    consoleObject[method] = (...args: unknown[]) => {
      logs.push(`${method}:${canonical(args)}`);
    };
  }
  return {
    logs,
    refusals: () => refusals,
    restore() {
      for (const undo of restores) undo();
      global.Math.random = saved.random;
      global.Date = saved.Date;
      global.fetch = saved.fetch;
      CONSOLE_METHODS.forEach((m, i) => {
        consoleObject[m] = saved.console[i];
      });
    },
  };
}

/** How many functions deep a call's result is followed, each called as the call was. */
const RETURNED_CALLS = 2;
/** Items taken from a generator a call returns; one that yields more is not run to its end. */
const MOST_YIELDED = 2000;

/**
 * The error a host throws for what the code may not do while it is checked, as Node's permission
 * model throws its own, which the check counts as a call refused (`isRefusal`). `does`: what
 * Refuctor does, as "turns the network off".
 */
export function refusal(does: string): Error {
  const error = new Error(`Refuctor ${does} while it calls the code's functions`);
  return Object.assign(error, { code: 'ERR_ACCESS_DENIED' });
}

/** Whether the error is the one Node's permission model, or a host like it, refuses with. */
const isRefusal = (error: unknown) =>
  typeof error === 'object' &&
  error !== null &&
  (error as { code?: unknown }).code === 'ERR_ACCESS_DENIED';

/**
 * What a call comes to: its value, awaited, or the error it threw. canonical() writes every
 * function down the same, so a function the call returns, such as a factory's closure, is called
 * in turn with the same arguments, and what that comes to is part of the outcome. `refused`
 * hears of an error that says the host refused the call something.
 */
async function settle(
  run: () => unknown,
  args: readonly unknown[],
  refused: () => void,
  depth = 0,
): Promise<object> {
  try {
    let value = run();
    if (isPromise(value)) value = await value;
    if (isGenerator(value)) return { ok: value, yielded: await drain(value as Generator, refused) };
    if (typeof value !== 'function' || depth === RETURNED_CALLS) return { ok: value };
    const fn = value as (...a: unknown[]) => unknown;
    return { ok: value, called: await settle(() => fn(...args), args, refused, depth + 1) };
  } catch (error) {
    if (isRefusal(error)) refused();
    return { threw: errorName(error) };
  }
}

/**
 * What a generator yields, up to MOST_YIELDED, and how it ended: what it returned, that it had
 * more, or what it threw. canonical() writes a generator down as an object with nothing in it.
 */
async function drain(generator: Generator | AsyncGenerator, refused: () => void): Promise<object> {
  const items: unknown[] = [];
  try {
    while (items.length < MOST_YIELDED) {
      const { done, value } = await generator.next();
      if (done) return { items, returned: value };
      items.push(value);
    }
    return { items, more: true };
  } catch (error) {
    if (isRefusal(error)) refused();
    return { items, threw: errorName(error) };
  }
}

/** Hears about a run as it goes, so a host that has to stop it early keeps what it has. */
export interface RunObserver {
  loaded(loadLogs: string[], loadError: string | undefined): void;
  called(call: CallTrace): void;
}

/** Calls a host hears about one at a time, before they start to come in batches. */
const EAGER_CALLS = 100;
/** How long finished calls gather before they go to the host together. */
const BATCH_MS = 20;

/**
 * Hands a run's finished calls to its host in batches. A plan can make a hundred thousand quick
 * calls, and a message for each is a task for each on the host: on the page, on its main thread.
 * The first calls go one at a time; after that, a batch goes when a call finishes BATCH_MS or
 * more after the last batch went, and `flush` sends the rest. A run stopped while a call hangs
 * loses the calls that finished in that span, never one of the first ones; a cut run is only
 * compared as far as both runs got. `now` must be a clock taken before the run, which stops the
 * global ones.
 */
export function callBatches(
  send: (calls: CallTrace[]) => void,
  now: () => number,
): { add(call: CallTrace): void; flush(): void } {
  let waiting: CallTrace[] = [];
  let seen = 0;
  let last = Number.NEGATIVE_INFINITY;
  const flush = () => {
    if (waiting.length === 0) return;
    send(waiting);
    waiting = [];
    last = now();
  };
  return {
    add(call) {
      waiting.push(call);
      seen++;
      if (seen <= EAGER_CALLS || now() - last >= BATCH_MS) flush();
    },
    flush,
  };
}

/** The last run queued on each global object. */
const queues = new WeakMap<object, Promise<unknown>>();

/**
 * Loads the code and calls its entries: first the plan's fixed calls, then generated ones.
 * Run it twice with the same plan, once per version, and compare the traces.
 *
 * Runs that share a global object take turns, since each one stubs it and records its console.
 * A browser gives every run a worker of its own; tests share one global.
 */
export function runPlan(
  code: string,
  plan: Plan,
  realm: Realm,
  observer?: RunObserver,
): Promise<Trace> {
  const ahead = queues.get(realm.global) ?? Promise.resolve();
  const run = ahead.then(() => runAlone(code, plan, realm, observer));
  queues.set(
    realm.global,
    run.catch(() => {}),
  );
  return run;
}

async function runAlone(
  code: string,
  plan: Plan,
  realm: Realm,
  observer?: RunObserver,
): Promise<Trace> {
  const stubbed = stub(realm.global, plan.seed);
  const { logs, restore } = stubbed;
  try {
    let api: Record<string, unknown>;
    try {
      // CommonJS that exports its entries is called through those alone: a version that lost an
      // export is not called through a function it left of that name.
      const topLevel = plan.mode !== 'commonjs' || plan.topLevel;
      api = await realm.load(code, plan.mode, topLevel ? plan.entries.map((e) => e.name) : []);
    } catch (error) {
      const loadError = errorName(error);
      observer?.loaded([...logs], loadError);
      return { loadLogs: [...logs], loadError, calls: [] };
    }
    const loadLogs = logs.splice(0);
    observer?.loaded(loadLogs, undefined);
    const calls: CallTrace[] = [];
    const refusals = () => (realm.refusals?.() ?? 0) + stubbed.refusals();
    const call = async (entry: string, args: unknown[]) => {
      const fn = api[entry];
      const before = canonical(args);
      const earlier = refusals();
      let refused = false;
      const outcome =
        typeof fn === 'function'
          ? await settle(
              () => (fn as (...a: unknown[]) => unknown)(...args),
              args,
              () => {
                refused = true;
              },
            )
          : { missing: entry };
      const result = canonical(outcome);
      const trace: CallTrace = {
        entry,
        args: before,
        result,
        logs: logs.splice(0),
        after: canonical(args),
        ...(refused || refusals() > earlier ? { refused: true as const } : {}),
      };
      calls.push(trace);
      observer?.called(trace);
    };
    for (const { entry, args } of callsOf(plan, JS_VALUES)) await call(entry, args);
    return { loadLogs, calls };
  } finally {
    restore();
  }
}
