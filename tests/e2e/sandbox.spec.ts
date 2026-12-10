import { expect, type Page, test } from '@playwright/test';
import { ZH_STRINGS } from '../../src/ui/strings/zh.ts';
import { reachableIn } from './locked.ts';

const zh = ZH_STRINGS;
const verdict = (page: Page) => page.locator('#verdict');
const verdictBox = (page: Page) => page.locator('#verdict-box');

async function settled(page: Page): Promise<void> {
  await expect(verdictBox(page)).not.toHaveAttribute('data-state', /busy|idle/, {
    timeout: 20_000,
  });
  await expect(page.locator('#score')).toContainText('→', { timeout: 20_000 });
}

/** Puts the code in the editor and runs it, and waits for its result. */
async function ran(page: Page, code: string): Promise<void> {
  const before = (await page.locator('#result').textContent()) ?? '';
  await page.locator('#source').fill(code);
  await page.locator('#go').click();
  await expect(page.locator('#result')).not.toHaveText(before, { timeout: 20_000 });
  await settled(page);
}

test('runs CommonJS by what it exports, and says why it cannot require', async ({ page }) => {
  await page.goto('./');
  await settled(page);
  await ran(page, 'function add(a, b) {\n  return a + b;\n}\nmodule.exports = { add };');
  await expect(verdictBox(page)).toHaveAttribute('data-state', 'pass');
  await expect(verdict(page)).toContainText(zh.verdict.rows.calls.name);
  await ran(page, "const path = require('path');\nexports.base = (p) => path.basename(p);");
  await expect(verdict(page)).toContainText(zh.verdict.unverifiable.require);
});

test('runs the code without the storage and the workers the page has', async ({ page }) => {
  await page.goto('./');
  await settled(page);
  // The code waits as it loads, so its worker is there to be asked.
  const code = [
    'await new Promise((done) => setTimeout(done, 2000));',
    'export function add(a, b) {',
    '  return a + b;',
    '}',
  ].join('\n');
  const sandbox = page.waitForEvent('worker', (worker) => worker.url().includes('sandbox'));
  await page.locator('#source').fill(code);
  await page.locator('#go').click();
  const worker = await sandbox;
  await expect.poll(() => reachableIn(worker)).toEqual([]);
  await settled(page);
  await expect(verdictBox(page)).toHaveAttribute('data-state', 'pass');
});
