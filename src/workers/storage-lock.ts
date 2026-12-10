/**
 * What would let code under test keep anything for the page, taken from the workers that run it:
 * the sandbox and Python's. Cache Storage, which holds the Python the page downloads, IndexedDB,
 * the file systems, cookies and the service worker; workers of its own, which would have them all
 * again; and a channel to the page's other workers. Neither worker needs any of them once the code
 * may run. Python reaches the worker's globals through its `js` module.
 */
export const LOCKED = {
  global: [
    'caches',
    'indexedDB',
    'webkitRequestFileSystem',
    'webkitRequestFileSystemSync',
    'cookieStore',
    'Worker',
    'SharedWorker',
    'BroadcastChannel',
  ],
  navigator: ['storage', 'storageBuckets', 'serviceWorker'],
} as const;

/** Takes `name` off `target` and every prototype it has, so that no getter is left to reach. */
function takeAway(target: object, name: string): void {
  for (let at: object | null = target; at; at = Object.getPrototypeOf(at))
    if (Object.hasOwn(at, name)) Reflect.deleteProperty(at, name);
  // One that would not go is covered over.
  if (name in target)
    Object.defineProperty(target, name, { value: undefined, writable: false, configurable: false });
}

/** Takes them all from this worker, before the code under test runs. */
export function lockStorage(): void {
  for (const name of LOCKED.global) takeAway(self, name);
  for (const name of LOCKED.navigator) takeAway(self.navigator, name);
}
