import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, type Page, test } from '@playwright/test';
import { PYTHON_EXAMPLES } from '../../src/examples/python.ts';
import { ZH_STRINGS } from '../../src/ui/strings/zh.ts';
import { PYODIDE_CACHE, PYODIDE_FOLDER } from '../../src/workers/pyodide.ts';
import { removeFolder } from '../helpers/temp.ts';
import { reachableIn } from './locked.ts';

const zh = ZH_STRINGS;
const words = zh.runtime;

const verdict = (page: Page) => page.locator('#verdict');
const verdictBox = (page: Page) => page.locator('#verdict-box');
const button = (page: Page, label: string) =>
  page.locator('#verdict .verdict-actions button', { hasText: label });

/** Python's big files, which a failed or refused download never fetches. */
const PYODIDE_WASM = `**/${PYODIDE_FOLDER}pyodide.asm.wasm`;
/** The script with the Python examples' code, which the page fetches when one is picked. */
const EXAMPLES_SCRIPT = /\/assets\/python-[\w-]{8}\.js$/;

async function settled(page: Page): Promise<void> {
  await expect(verdictBox(page)).not.toHaveAttribute('data-state', /busy|idle/, {
    timeout: 60_000,
  });
}

/** Picks a Python example, and waits for its code: the page fetches it the first time. */
async function pickPython(page: Page, id: string): Promise<void> {
  await page.locator('#example').selectOption(`python/${id}`);
  const code = PYTHON_EXAMPLES.find((example) => example.id === id)?.code;
  await expect(page.locator('#source')).toHaveValue(code ?? 'no such example');
}

/** Opens the page, lets its JavaScript example finish, and runs the first Python example. */
async function runPythonExample(page: Page): Promise<void> {
  await page.goto('./');
  await settled(page);
  await pickPython(page, 'report-card');
}

/** Every URL the page and its workers ask for. */
function watchRequests(page: Page): string[] {
  const urls: string[] = [];
  page.context().on('request', (request) => urls.push(request.url()));
  return urls;
}

test('JavaScript alone never fetches anything of Python', async ({ page }) => {
  const urls = watchRequests(page);
  await page.goto('./');
  await settled(page);
  await page.locator('#example').selectOption('typescript/orders');
  await settled(page);
  await expect(verdictBox(page)).toHaveAttribute('data-state', 'pass');
  expect(urls.filter((url) => /pyodide|python|snippet-/i.test(url))).toEqual([]);
});

test('the Python examples come the first time one is picked, and once', async ({ page }) => {
  const urls = watchRequests(page);
  await page.goto('./');
  await settled(page);
  expect(urls.filter((url) => EXAMPLES_SCRIPT.test(url))).toEqual([]);
  await pickPython(page, 'report-card');
  await page.locator('#example').selectOption('javascript/cart');
  await pickPython(page, 'cart');
  expect(urls.filter((url) => EXAMPLES_SCRIPT.test(url))).toHaveLength(1);
});

test('when the Python examples fail to come, the editor keeps its code', async ({ page }) => {
  await page.context().route(EXAMPLES_SCRIPT, (route) => route.abort('internetdisconnected'));
  await page.goto('./');
  await settled(page);
  const before = await page.locator('#source').inputValue();
  await page.locator('#example').selectOption('python/report-card');
  await expect(page.locator('#hint')).toHaveText(zh.broken);
  await expect(page.locator('#example')).toHaveValue('javascript/cart');
  await expect(page.locator('#source')).toHaveValue(before);

  await page.context().unroute(EXAMPLES_SCRIPT);
  await pickPython(page, 'report-card');
  await expect(page.locator('#hint')).toHaveText('');
});

test('a Python example downloads Python, shows how far it got, and passes', async ({ page }) => {
  const urls = watchRequests(page);
  await runPythonExample(page);
  await expect(verdict(page)).toContainText(words.name);
  await settled(page);
  await expect(verdictBox(page)).toHaveAttribute('data-state', 'pass');
  await expect(verdict(page)).toContainText(zh.verdict.rows.tests.name);
  expect(urls.filter((url) => url.includes('pyodide.asm.wasm'))).toHaveLength(1);
});

test('Python under test cannot keep anything for the page, the Python it starts least of all', async ({
  page,
}) => {
  await runPythonExample(page);
  await settled(page);
  await expect(verdictBox(page)).toHaveAttribute('data-state', 'pass');
  // The worker Python ran in has none of them left, as the sandbox has none.
  const python = page.workers().find((worker) => worker.url().includes('python.worker'));
  if (!python) throw new Error('no Python worker');
  expect(await reachableIn(python)).toEqual([]);
  const kept = () =>
    page.evaluate(async () => ({
      caches: await caches.keys(),
      databases: 'databases' in indexedDB ? (await indexedDB.databases()).map((d) => d.name) : [],
    }));
  const before = await kept();
  expect(before.caches).toEqual([PYODIDE_CACHE]);

  // `import js` is refused, but importlib reaches it: each way it could keep something.
  const probe = [
    'import importlib',
    '',
    "js = importlib.import_module('js')",
    'for keep in (',
    "    lambda: js.caches.open('refuctor-probe'),",
    "    lambda: js.indexedDB.open('refuctor-probe'),",
    '    lambda: js.navigator.storage.getDirectory(),',
    '    lambda: js.Worker.new(js.URL.createObjectURL(js.Blob.new(js.Array.of(',
    "        \"caches.open('refuctor-probe'); indexedDB.open('refuctor-probe')\")))),",
    '):',
    '    try:',
    '        keep()',
    '    except Exception:',
    '        pass',
    '',
    '',
    'def add(a, b):',
    '    return a + b',
    '',
  ].join('\n');
  await page.locator('#source').fill(probe);
  await page.locator('#go').click();
  await settled(page);
  await expect(verdictBox(page)).toHaveAttribute('data-state', 'pass');
  // A worker it started would take a moment more.
  await page.waitForTimeout(1000);
  expect(await kept()).toEqual(before);
});

test('Python calls that write files are left out and said to be; when most do, the check is skipped', async ({
  page,
}) => {
  await runPythonExample(page);
  await settled(page);
  const pure = 'def add(a, b):\n    return a + b\n\n\ndef scale(a):\n    return a * 3\n';
  const writes = (name: string, mode: string) =>
    `def ${name}(text):\n    with open('${name}.txt', '${mode}') as f:\n        f.write(str(text))\n    return len(str(text))\n`;
  // The note, whatever the count.
  const [refused = '', refusedEnd = ''] = zh.verdict.refused(77).split('77');
  await page.locator('#source').fill(`${pure}\n\n${writes('save', 'w')}`);
  await page.locator('#go').click();
  await settled(page);
  await expect(verdictBox(page)).toHaveAttribute('data-state', 'pass');
  await expect(verdict(page)).toContainText(refused);
  await expect(verdict(page)).toContainText(refusedEnd);
  await page
    .locator('#source')
    .fill(`${writes('save', 'w')}\n\n${writes('log', 'a')}\n\ndef add(a, b):\n    return a + b\n`);
  await page.locator('#go').click();
  await settled(page);
  await expect(verdictBox(page)).toHaveAttribute('data-state', 'skip');
  await expect(verdict(page)).toHaveText(zh.verdict.unverifiable.refused);
});

test('a failed download says so, and downloading again passes', async ({ page }) => {
  await page.context().route(PYODIDE_WASM, (route) => route.abort('internetdisconnected'));
  await runPythonExample(page);
  await settled(page);
  await expect(verdictBox(page)).toHaveAttribute('data-state', 'skip');
  await expect(verdict(page)).toContainText(words.problems.download);
  await page.context().unroute(PYODIDE_WASM);
  await button(page, words.retry.download).click();
  await settled(page);
  await expect(verdictBox(page)).toHaveAttribute('data-state', 'pass');
});

test("Python's own scripts not coming is a failed download too", async ({ page }) => {
  const script = `**/${PYODIDE_FOLDER}pyodide.mjs`;
  await page.context().route(script, (route) => route.abort('internetdisconnected'));
  await runPythonExample(page);
  await settled(page);
  await expect(verdict(page)).toContainText(words.problems.download);
  await expect(button(page, words.retry.download)).toBeVisible();
});

test('on a connection that saves data, it asks before downloading', async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'connection', { value: { saveData: true } });
  });
  const urls = watchRequests(page);
  await runPythonExample(page);
  await settled(page);
  await expect(verdict(page)).toContainText(words.ask);
  // From the keyboard, as Safari leaves a button clicked unfocused.
  await button(page, words.notNow).focus();
  await page.keyboard.press('Enter');
  await expect(verdict(page)).toContainText(words.problems.declined);
  expect(urls.filter((url) => url.includes('pyodide'))).toEqual([]);
  // The button pressed is gone: the focus goes on to the one there is now.
  await expect(button(page, words.download)).toBeFocused();

  await page.keyboard.press('Enter');
  // With no button left, it stays round the verdict.
  await expect(page.locator('.col-body:has(#verdict)')).toBeFocused();
  await settled(page);
  await expect(verdictBox(page)).toHaveAttribute('data-state', 'pass');
  // Said once, it holds for the rest of the visit.
  await pickPython(page, 'cart');
  await settled(page);
  await expect(verdictBox(page)).toHaveAttribute('data-state', 'pass');
});

test('the next visit starts Python from the cache, without downloading it', async ({
  playwright,
  browserName,
  baseURL,
}, testInfo) => {
  // A profile kept on disk, as a browser's own is. Playwright's WebKit forgets the Cache Storage
  // of a context it keeps in memory once the page loads again, which Safari does not.
  const { viewport, userAgent, deviceScaleFactor, isMobile, hasTouch } = testInfo.project.use;
  const profile = mkdtempSync(join(tmpdir(), 'refuctor-profile-'));
  const context = await playwright[browserName].launchPersistentContext(profile, {
    viewport,
    userAgent,
    deviceScaleFactor,
    isMobile,
    hasTouch,
    baseURL,
  });
  try {
    await nextVisit(context.pages()[0] ?? (await context.newPage()));
  } finally {
    await context.close();
    removeFolder(profile);
  }
});

async function nextVisit(page: Page): Promise<void> {
  await runPythonExample(page);
  await settled(page);
  await expect(verdictBox(page)).toHaveAttribute('data-state', 'pass');

  const urls = watchRequests(page);
  const shown: string[] = [];
  await page.exposeFunction('noteVerdict', (text: string) => shown.push(text));
  await page.reload();
  await settled(page);
  await page.evaluate(() => {
    const box = document.getElementById('verdict');
    if (!box) return;
    const note = (window as unknown as { noteVerdict(text: string): void }).noteVerdict;
    new MutationObserver(() => note(box.textContent ?? '')).observe(box, {
      childList: true,
      subtree: true,
      characterData: true,
    });
  });
  await pickPython(page, 'report-card');
  await settled(page);
  await expect(verdictBox(page)).toHaveAttribute('data-state', 'pass');
  expect(urls.filter((url) => /pyodide\.asm\.wasm|python_stdlib\.zip/.test(url))).toEqual([]);
  expect(shown.some((text) => text.includes(words.starting))).toBe(true);
  expect(shown.some((text) => text.includes(words.downloading(0).replace('0%', '')))).toBe(false);
}

test('a kept copy cut short is downloaded again', async ({ page }) => {
  await page.goto('./');
  await settled(page);
  // Part of the standard library, as Firefox keeps it when a failed download stops the worker.
  await page.evaluate(
    async ({ name, file }) => {
      const cache = await caches.open(name);
      await cache.put(new URL(file, location.href).href, new Response(new Uint8Array(131_072)));
    },
    { name: PYODIDE_CACHE, file: `${PYODIDE_FOLDER}python_stdlib.zip` },
  );
  const urls = watchRequests(page);
  await pickPython(page, 'report-card');
  await settled(page);
  await expect(verdictBox(page)).toHaveAttribute('data-state', 'pass');
  expect(urls.filter((url) => url.endsWith('python_stdlib.zip')).length).toBeGreaterThan(0);
});
