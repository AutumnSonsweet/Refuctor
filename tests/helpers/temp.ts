/**
 * Removing the folders tests make. Windows may hold a file for a moment after the process that
 * had it open ended, so a removal tries again before it fails.
 */
import { rmSync } from 'node:fs';

/** Removes a folder and everything in it, if it is there. */
export function removeFolder(path: string, retries = 5): void {
  rmSync(path, { recursive: true, force: true, maxRetries: retries, retryDelay: 100 });
}
