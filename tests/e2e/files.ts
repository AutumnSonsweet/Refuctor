import type { Locator } from '@playwright/test';

/**
 * The project's file list, opened first where one column folds it into its head. Opening a file
 * from it there folds it again.
 */
export async function openFiles(panel: Locator): Promise<Locator> {
  const toggle = panel.locator('.files-toggle');
  if ((await toggle.isVisible()) && (await toggle.getAttribute('aria-expanded')) === 'false')
    await toggle.click();
  return panel.locator('.file-list');
}
