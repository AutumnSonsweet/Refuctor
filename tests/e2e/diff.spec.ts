import { expect, type Page, test } from '@playwright/test';
import { strToU8, zipSync } from 'fflate';
import { ZH_STRINGS } from '../../src/ui/strings/zh.ts';
import { asCopied, copied, selectRows } from './copy.ts';
import { openFiles } from './files.ts';

const words = ZH_STRINGS.project;

/**
 * Holds back the diff worker's script until the test lets it go, so that a big file's diff waits,
 * as on a slow phone, for as long as the test looks at what the view shows meanwhile.
 */
async function heldWorker(page: Page): Promise<() => void> {
  let release = () => {};
  const released = new Promise<void>((done) => {
    release = done;
  });
  await page.route(/diff\.worker-.*\.js$/, async (route) => {
    await released;
    await route.continue();
  });
  return release;
}

/** A long file whose every function is named after it. */
function long(name: string, functions: number): string {
  return Array.from(
    { length: functions },
    (_, i) => `export function ${name}${i}(items, rate) {
  let sum = 0;
  for (const item of items) sum += item.price * item.qty * rate + ${i};
  return sum;
}
`,
  ).join('\n');
}

test('a file picked while the diff of another is worked out shows the one picked last', async ({
  page,
}) => {
  // Three big files refuctored and diffed take half a minute in Firefox on a quiet machine.
  test.slow();
  await page.goto('./#project');
  const panel = page.locator('#panel-project');
  await expect(panel.locator('.row[aria-current]')).toBeAttached({ timeout: 30_000 });
  const zip = zipSync({
    'shop/package.json': strToU8('{ "name": "shop", "type": "module", "main": "a.js" }\n'),
    'shop/a.js': strToU8(long('alpha', 200)),
    'shop/b.js': strToU8(long('bravo', 600)),
    'shop/c.js': strToU8(long('charlie', 600)),
  });
  await panel
    .locator('input[accept*="zip"]')
    .setInputFiles({ name: 'shop.zip', mimeType: 'application/zip', buffer: Buffer.from(zip) });
  await expect(panel.locator('.project-name')).toHaveText('shop', { timeout: 60_000 });
  await expect(panel).not.toHaveAttribute('data-state', /.+/, { timeout: 60_000 });
  const view = panel.locator('.diff-view');
  const body = view.locator('.diff-body');
  // The first file, worked out away from the page. Big diffs take seconds on a busy machine.
  const worked = { timeout: 30_000 };
  await (await openFiles(panel)).locator('.row', { hasText: 'a.js' }).click();
  await expect(view.locator('.diff')).toContainText('alpha0', worked);
  await expect(body).not.toHaveAttribute('aria-busy', 'true', worked);

  // The next picked while the one before is still being worked out: the diffs asked for are held
  // back until both are, so that neither can be back before the second pick on any machine. Until
  // the last is ready, the name over the diff is still of the file whose diff it is.
  const named = await panel.locator('.file-list').evaluate(async (list) => {
    const send = Worker.prototype.postMessage;
    const held: [Worker, unknown][] = [];
    Worker.prototype.postMessage = function (this: Worker, message: unknown) {
      held.push([this, message]);
    } as typeof send;
    const row = (name: string) =>
      [...list.querySelectorAll<HTMLElement>('.row')].find((r) => r.textContent?.includes(name));
    row('b.js')?.click();
    await new Promise((done) => setTimeout(done, 10));
    row('c.js')?.click();
    await new Promise((done) => setTimeout(done, 10));
    const name = document.querySelector('#panel-project .diff-name')?.textContent;
    Worker.prototype.postMessage = send;
    for (const [worker, message] of held) worker.postMessage(message);
    return { name, held: held.length };
  });
  expect(named).toEqual({ name: 'a.js', held: 2 });
  await expect(body).not.toHaveAttribute('data-waiting', worked);
  await expect(body).not.toHaveAttribute('aria-busy', 'true', worked);
  await expect(view.locator('.diff')).toContainText('charlie0');
  await expect(view.locator('.diff')).not.toContainText('bravo0');
  await expect(view).toHaveAttribute('aria-label', 'c.js');
});

test('the diff tab opened on a big result that came while it was closed shows nothing older', async ({
  page,
}) => {
  const release = await heldWorker(page);
  const settled = async () => {
    await expect(page.locator('#verdict-box')).not.toHaveAttribute('data-state', /busy|idle/, {
      timeout: 60_000,
    });
    await expect(page.locator('#score')).toContainText('→', { timeout: 60_000 });
  };
  await page.goto('./');
  await settled();
  // The example's diff, drawn while the tab was open.
  await page.locator('#tab-diff').click();
  await expect(page.locator('#diff td.c').first()).toBeVisible();
  await page.locator('#tab-result').click();
  await page.locator('#source').evaluate(
    (area: HTMLTextAreaElement, code) => {
      area.value = code;
      area.dispatchEvent(new InputEvent('input', { inputType: 'insertFromPaste', bubbles: true }));
    },
    long('invoice', 300),
  );
  await page.locator('#go').click();
  await expect(page.locator('#result')).toContainText('invoice0', { timeout: 60_000 });
  await settled();
  // What the tab shows when it is first painted open.
  const painted = await page.evaluate(async () => {
    document.getElementById('tab-diff')?.click();
    await new Promise((done) => requestAnimationFrame(done));
    return document.querySelectorAll('#diff tr').length;
  });
  expect(painted).toBe(0);
  // After a moment the empty view says what it waits for, undimmed; then the diff takes its place.
  const working = page.locator('#diff .diff-working');
  await expect(working).toHaveText(words.diffWorking);
  await expect(working).toBeVisible();
  expect(
    await page.locator('#diff .diff-body').evaluate((body) => getComputedStyle(body).opacity),
  ).toBe('1');
  release();
  await expect(page.locator('#diff .diff')).toContainText('invoice0');
  await expect(working).toBeEmpty();
  await expect(working).toBeHidden();
});

test('a project opened before anything is shown names its big first file and says it is worked out', async ({
  page,
}) => {
  const release = await heldWorker(page);
  // The example project, opened with the page, comes after the one opened here, and is dropped.
  await page.route(/engine\.worker-.*\.js$/, async (route) => {
    await new Promise((done) => setTimeout(done, 2000));
    await route.continue();
  });
  await page.goto('./#project');
  const panel = page.locator('#panel-project');
  const zip = zipSync({
    'shop/package.json': strToU8('{ "name": "shop", "type": "module", "main": "a.js" }\n'),
    'shop/a.js': strToU8(long('alpha', 300)),
  });
  await panel
    .locator('input[accept*="zip"]')
    .setInputFiles({ name: 'shop.zip', mimeType: 'application/zip', buffer: Buffer.from(zip) });
  const view = panel.locator('.diff-view');
  await expect(view.locator('.diff-working')).toHaveText(words.diffWorking, { timeout: 60_000 });
  await expect(view.locator('.diff-name')).toHaveText('a.js');
  await expect(view.locator('.diff-body')).not.toHaveAttribute('data-waiting');
  await expect(view.locator('.diff tr')).toHaveCount(0);
  release();
  await expect(view.locator('.diff')).toContainText('alpha0');
  await expect(view.locator('.diff-working')).toBeEmpty();
});

test('a big file picked after a small one keeps the small one shown, dimmed, and says nothing over it', async ({
  page,
}) => {
  const release = await heldWorker(page);
  await page.goto('./#project');
  const panel = page.locator('#panel-project');
  await expect(panel.locator('.row[aria-current]')).toBeAttached({ timeout: 30_000 });
  const zip = zipSync({
    'shop/package.json': strToU8('{ "name": "shop", "type": "module", "main": "a.js" }\n'),
    'shop/a.js': strToU8(long('alpha', 3)),
    'shop/b.js': strToU8(long('bravo', 300)),
  });
  await panel
    .locator('input[accept*="zip"]')
    .setInputFiles({ name: 'shop.zip', mimeType: 'application/zip', buffer: Buffer.from(zip) });
  await expect(panel.locator('.project-name')).toHaveText('shop', { timeout: 60_000 });
  await expect(panel).not.toHaveAttribute('data-state', /.+/, { timeout: 60_000 });
  const view = panel.locator('.diff-view');
  await (await openFiles(panel)).locator('.row', { hasText: 'a.js' }).click();
  await expect(view.locator('.diff')).toContainText('alpha0');
  await (await openFiles(panel)).locator('.row', { hasText: 'b.js' }).click();
  // Longer than the view waits before it would say anything.
  await page.waitForTimeout(700);
  await expect(view.locator('.diff-body')).toHaveAttribute('data-waiting', '');
  await expect(view.locator('.diff-working')).toBeEmpty();
  await expect(view.locator('.diff-name')).toHaveText('a.js');
  await expect(view.locator('.diff')).toContainText('alpha0');
  release();
  await expect(view.locator('.diff')).toContainText('bravo0');
  await expect(view.locator('.diff-body')).not.toHaveAttribute('data-waiting');
  await expect(view.locator('.diff-name')).toHaveText('b.js');
});

test('rows copied from a diff are their lines of code, old and new a tab apart, in every browser', async ({
  page,
  context,
  browserName,
}) => {
  // Where a test may read the clipboard itself: Chromium once allowed, Firefox by its settings
  // (playwright.config.ts).
  const readable = browserName !== 'webkit';
  if (browserName === 'chromium')
    await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await page.goto('./#project');
  const panel = page.locator('#panel-project');
  await expect(panel.locator('.row[aria-current]')).toBeAttached({ timeout: 30_000 });
  // Changes, with runs of untouched notes between them that are folded.
  const code = Array.from(
    { length: 6 },
    (_, i) =>
      `${long(`subtotal${i}_`, 1)}${Array.from({ length: 12 }, (_, k) => `// note ${i}.${k}: kept as it is`).join('\n')}`,
  ).join('\n');
  const zip = zipSync({
    'shop/package.json': strToU8('{ "name": "shop", "type": "module", "main": "a.js" }\n'),
    'shop/a.js': strToU8(code),
  });
  await panel
    .locator('input[accept*="zip"]')
    .setInputFiles({ name: 'shop.zip', mimeType: 'application/zip', buffer: Buffer.from(zip) });
  await expect(panel.locator('.project-name')).toHaveText('shop', { timeout: 60_000 });
  await (await openFiles(panel)).locator('.row', { hasText: 'a.js' }).click();
  const view = panel.locator('.diff-view');
  const sheet = view.locator('.diff');
  for (const layout of ['split', 'unified'] as const) {
    // Phones show one under the other only.
    const layouts = view.locator('.diff-layouts');
    const switchable = await layouts.isVisible();
    if (switchable) {
      await layouts.getByRole('radio', { name: words[layout] }).check();
      await expect(sheet).toHaveAttribute('data-layout', layout);
    }
    await expect(sheet.locator('.fold').first()).toBeAttached();
    await expect(view.locator('.diff-body')).not.toHaveAttribute('aria-busy', 'true');
    // From two rows before the first change to two after the first fold.
    const [from, to] = await sheet.evaluate((sheet) => {
      const rows = [...sheet.querySelectorAll('tr')];
      const changed = rows.findIndex((row) => row.querySelector('.del, .add'));
      return [Math.max(0, changed - 2), rows.findIndex((row) => row.matches('.fold')) + 2];
    });
    const rows = await selectRows(sheet, from as number, to as number);
    const text = await copied(page);
    expect(text).toBe(asCopied(rows));
    expect(text).not.toMatch(/\r/);
    expect(text).not.toContain(words.removedLine);
    expect(rows.some((row) => 'fold' in row)).toBe(true);
    if (layout === 'split' && switchable) {
      // Rows with both lines, and new lines with no old one, are both in the copy.
      expect(rows.some((row) => 'sides' in row && row.sides[0] !== '' && row.sides[1] !== '')).toBe(
        true,
      );
      expect(rows.some((row) => 'sides' in row && row.sides[0] === '')).toBe(true);
    }
    if (readable) expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(text);
    if (!switchable) break;
  }
});
