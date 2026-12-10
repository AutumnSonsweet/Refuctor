/**
 * Runs on both sides: the page calls `connect`, the engine and score workers call `serve`.
 *
 * A small request/response layer over postMessage. The worker serves an object of functions;
 * the page gets a proxy whose methods return promises. Types only cross the boundary, so the
 * page never bundles what the worker imports.
 */

// biome-ignore lint/suspicious/noExplicitAny: the API's own signatures are checked through Remote.
type Api = Record<string, (...args: any[]) => unknown>;

interface Request {
  id: number;
  method: string;
  args: unknown[];
}

type Response = { id: number; ok: true; value: unknown } | { id: number; ok: false; error: string };

export type Remote<A extends Api> = {
  [K in keyof A]: (...args: Parameters<A[K]>) => Promise<Awaited<ReturnType<A[K]>>>;
};

/** Results whose buffers go to the page as they are, by `moving`. */
const movers = new WeakMap<object, ArrayBuffer[]>();

/**
 * Worker side: hands a result to the page with its buffers moved rather than copied, as for a
 * project's files, which would otherwise be in memory twice for a moment. The worker must not
 * use them afterwards: they are empty on its side.
 */
export function moving<T extends object>(value: T, buffers: readonly ArrayBufferLike[]): T {
  movers.set(
    value,
    [...new Set(buffers)].filter((b) => b instanceof ArrayBuffer),
  );
  return value;
}

/**
 * Worker side: answers every request with the matching function's result, one request after
 * another, even when a function waits for something, as one that loads code first does.
 */
export function serve(api: Api): void {
  const reply = (response: Response, transfer: Transferable[] = []) =>
    self.postMessage(response, { transfer });
  const answer = async ({ id, method, args }: Request) => {
    try {
      const fn = api[method];
      if (!fn) throw new Error(`No method ${method}`);
      const value = await fn(...args);
      const transfer = value !== null && typeof value === 'object' ? movers.get(value) : undefined;
      reply({ id, ok: true, value }, transfer);
    } catch (error) {
      reply({ id, ok: false, error: error instanceof Error ? error.message : String(error) });
    }
  };
  let queue = Promise.resolve();
  self.onmessage = (event: MessageEvent<Request>) => {
    queue = queue.then(() => answer(event.data));
  };
}

export class WorkerError extends Error {
  override name = 'WorkerError';
}

/** A request that outlasted its time: the work was too big for it, not broken. */
export class TimeoutError extends WorkerError {
  override name = 'TimeoutError';
}

type Call = (method: string, args: unknown[], signal?: AbortSignal) => Promise<unknown>;

/** How to stop the worker behind each proxy, for `retire`, and how to call it, for `signalled`. */
const retirements = new WeakMap<object, () => void>();
const callers = new WeakMap<object, Call>();

/** A request the worker has not answered yet. */
interface Pending {
  method: string;
  args: unknown[];
  resolve: (value: unknown) => void;
  reject: (error: unknown) => void;
  /** Set once the request is sent: the worker is on it. */
  timer?: ReturnType<typeof setTimeout>;
  /** Stops listening to the request's signal. */
  forget?: () => void;
}

/** A proxy whose methods ask the worker through `call`. */
function proxyOf<A extends Api>(call: Call, signal?: AbortSignal): Remote<A> {
  return new Proxy({} as Remote<A>, {
    // Not `then`, so that awaiting the proxy by mistake does not call the worker and hang.
    get: (_, key) =>
      typeof key === 'string' && key !== 'then'
        ? (...args: unknown[]) => call(key, args, signal)
        : undefined,
  });
}

/**
 * Page side: a proxy for the worker's API. The worker starts on the first call. Requests wait on
 * the page and go to the worker one at a time, each when the one before it is answered, so its
 * clock starts when the worker gets to it, and one nobody waits for any more (`signalled`) can
 * still be left out. A request that outlasts its time (a hang) stops the worker and fails; the
 * requests behind it go to a fresh worker. A worker that crashes fails every request waiting.
 * `timeoutMs` is one time for every method, or a time for each.
 */
export function connect<A extends Api>(
  create: () => Worker,
  timeoutMs: number | ((method: keyof A & string) => number),
): Remote<A> {
  const timeOf = (method: string) =>
    typeof timeoutMs === 'number' ? timeoutMs : timeoutMs(method as keyof A & string);
  let worker: Worker | undefined;
  let nextId = 0;
  /** In the order asked. Only the first is with the worker; the rest wait their turn. */
  const pending = new Map<number, Pending>();

  /** Takes a request out of the line, answered or failed, and sends the next one. */
  const settle = (id: number): Pending | undefined => {
    const entry = pending.get(id);
    if (!entry) return undefined;
    pending.delete(id);
    clearTimeout(entry.timer);
    entry.forget?.();
    sendFirst();
    return entry;
  };

  const stop = () => {
    worker?.terminate();
    worker = undefined;
  };

  const timeOut = (id: number) => {
    stop();
    const entry = settle(id);
    entry?.reject(new TimeoutError(`${entry.method} timed out`));
  };

  const crash = (error: Error) => {
    stop();
    const entries = [...pending.values()];
    pending.clear();
    for (const entry of entries) {
      clearTimeout(entry.timer);
      entry.forget?.();
      entry.reject(error);
    }
  };

  const start = (): Worker => {
    const w = create();
    w.onmessage = (event: MessageEvent<Response>) => {
      if (w !== worker) return;
      const { data } = event;
      const entry = settle(data.id);
      if (!entry) return;
      if (data.ok) entry.resolve(data.value);
      else entry.reject(new WorkerError(data.error));
    };
    w.onerror = (event) => {
      event.preventDefault();
      if (w === worker) crash(new WorkerError(event.message || 'worker failed to start'));
    };
    return w;
  };

  /** Sends the first request in line, unless the worker is on it already. */
  function sendFirst(): void {
    const first = pending.entries().next().value;
    if (!first || first[1].timer !== undefined) return;
    const [id, entry] = first;
    try {
      worker ??= start();
      worker.postMessage({ id, method: entry.method, args: entry.args } satisfies Request);
      entry.timer = setTimeout(() => timeOut(id), timeOf(entry.method));
    } catch (error) {
      // Arguments that cannot be cloned, or a worker that cannot be created.
      settle(id)?.reject(error instanceof Error ? error : new WorkerError(String(error)));
    }
  }

  const call: Call = (method, args, signal) =>
    new Promise((resolve, reject) => {
      if (signal?.aborted) {
        reject(signal.reason);
        return;
      }
      const id = nextId++;
      const entry: Pending = { method, args, resolve, reject };
      if (signal) {
        // One still waiting is left out; one the worker is on runs to its end, unheard.
        const onAbort = () => {
          if (entry.timer === undefined) settle(id);
          reject(signal.reason);
        };
        signal.addEventListener('abort', onAbort, { once: true });
        entry.forget = () => signal.removeEventListener('abort', onAbort);
      }
      pending.set(id, entry);
      sendFirst();
    });

  const remote = proxyOf<A>(call);
  callers.set(remote, call);
  retirements.set(remote, () => {
    if (pending.size === 0) stop();
  });
  return remote;
}

/**
 * Page side: the same proxy for one job. A request of it that is still waiting when `signal`
 * aborts is never sent, and fails with the signal's reason; one the worker is on fails at once,
 * and the worker finishes it before the next.
 */
export function signalled<R extends object>(remote: R, signal: AbortSignal): R {
  const call = callers.get(remote);
  if (!call) throw new Error('Not a proxy from connect');
  return proxyOf(call, signal) as unknown as R;
}

/**
 * Page side: stops the worker behind a proxy when it has nothing to do, and with it what it
 * holds; the next call starts a fresh one. A worker with requests waiting goes on.
 */
export function retire(remote: object): void {
  retirements.get(remote)?.();
}
