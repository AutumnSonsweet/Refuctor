import type { Worker } from '@playwright/test';
import { LOCKED } from '../../src/workers/storage-lock.ts';

/** Which of the names a worker's own globals still hold, of those its code must not reach. */
export function reachableIn(worker: Worker): Promise<string[]> {
  return worker.evaluate((locked) => {
    const at = (target: object, names: readonly string[]) =>
      names.filter((name) => (target as Record<string, unknown>)[name] !== undefined);
    return [...at(self, locked.global), ...at(navigator, locked.navigator)];
  }, LOCKED);
}
