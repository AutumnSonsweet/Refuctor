import { expect, type Page, test } from '@playwright/test';
import { LANGUAGE_IDS, LANGUAGES } from '../../src/languages.ts';
import { ZH_STRINGS } from '../../src/ui/strings/zh.ts';

const zh = ZH_STRINGS;
const names = LANGUAGE_IDS.map((id) => LANGUAGES[id].name);

const TYPESCRIPT = [
  'interface Item { price: number }',
  'export function total(items: Item[]): number {',
  '  return items.reduce((sum, item) => sum + item.price, 0);',
  '}',
].join('\n');

const verdictBox = (page: Page) => page.locator('#verdict-box');
const menu = (page: Page) => page.locator('#language');
/** The text of the menu's choice, which for auto names the language it detected. */
const choiceText = (page: Page) =>
  menu(page).evaluate((select: HTMLSelectElement) => select.selectedOptions[0]?.text ?? '');

async function settled(page: Page): Promise<void> {
  await expect(verdictBox(page)).not.toHaveAttribute('data-state', /busy|idle/, {
    timeout: 20_000,
  });
}

/**
 * Runs the code in the editor and waits for its result. Until the run starts, after the code is
 * read for its language, the page still shows the result before, settled.
 */
async function ran(page: Page): Promise<void> {
  const before = (await page.locator('#result').textContent()) ?? '';
  await page.locator('#go').click();
  await expect(page.locator('#result')).not.toHaveText(before, { timeout: 20_000 });
  await settled(page);
}

/** Puts code in the editor as a paste does, which a synthetic paste event does not. */
async function paste(page: Page, code: string): Promise<void> {
  await page.locator('#source').evaluate((area: HTMLTextAreaElement, code) => {
    area.value = code;
    area.dispatchEvent(new InputEvent('input', { inputType: 'insertFromPaste', bubbles: true }));
  }, code);
}

/**
 * Drops files on the editor, each a name and its bytes. Files made in the page come with no
 * entries in Chromium, and the page reads them as files. WebKit gives them entries it cannot read
 * ("Path does not exist"), where those of files really dropped it can: there the entries are left
 * out, so that the page reads the files as in Chromium. Firefox reads them as entries.
 */
async function drop(page: Page, files: [string, string | number[]][]): Promise<void> {
  await page.locator('#source').evaluate(async (area, files) => {
    const data = new DataTransfer();
    for (const [name, content] of files)
      data.items.add(
        new File([typeof content === 'string' ? content : new Uint8Array(content)], name),
      );
    const entry = data.items[0]?.webkitGetAsEntry();
    const readable =
      !entry?.isFile ||
      (await new Promise<boolean>((done) =>
        (entry as FileSystemFileEntry).file(
          () => done(true),
          () => done(false),
        ),
      ));
    if (!readable) DataTransferItem.prototype.webkitGetAsEntry = () => null;
    for (const type of ['dragover', 'drop'])
      area.dispatchEvent(
        new DragEvent(type, { dataTransfer: data, bubbles: true, cancelable: true }),
      );
  }, files);
}

test.beforeEach(async ({ page }) => {
  await page.goto('./');
  await settled(page);
});

test('pasted code shows its language at once, and is refuctored in it', async ({ page }) => {
  await expect(menu(page)).toHaveValue('auto');
  expect(await choiceText(page)).toBe(zh.language.auto('JavaScript'));
  await paste(page, TYPESCRIPT);
  await expect.poll(() => choiceText(page)).toBe(zh.language.auto('TypeScript'));
  await ran(page);
  await expect(verdictBox(page)).toHaveAttribute('data-state', 'pass');
});

test('pasted code too long to refuctor is not read for its language', async ({ page }) => {
  await page.addInitScript(() => {
    const post = Worker.prototype.postMessage;
    const seen = window as unknown as { detects: number };
    seen.detects = 0;
    Worker.prototype.postMessage = function (
      this: Worker,
      ...args: Parameters<Worker['postMessage']>
    ) {
      if ((args[0] as { method?: string } | undefined)?.method === 'detect') seen.detects++;
      return post.apply(this, args);
    } as Worker['postMessage'];
  });
  await page.reload();
  await settled(page);
  const detects = () => page.evaluate(() => (window as unknown as { detects: number }).detects);
  await paste(page, 'def total(items):\n    return sum(items)\n'.repeat(6000));
  // Code pasted after it is read; were the long code read too, it would have been read first.
  await paste(page, TYPESCRIPT);
  await expect.poll(() => choiceText(page)).toBe(zh.language.auto('TypeScript'));
  expect(await detects()).toBe(1);
});

test('typed code is read again when it runs', async ({ page }) => {
  await page.locator('#source').fill(TYPESCRIPT);
  await ran(page);
  await expect(verdictBox(page)).toHaveAttribute('data-state', 'pass');
  expect(await choiceText(page)).toBe(zh.language.auto('TypeScript'));
});

test('a language picked by hand that cannot read the code offers the one that can', async ({
  page,
}) => {
  await paste(page, TYPESCRIPT);
  await menu(page).selectOption('javascript');
  const accept = page.locator('#hint .accept-language');
  await expect(accept).toHaveText(zh.language.accept('TypeScript'));
  await accept.click();
  // The button goes; the focus goes to the menu, which shows the language now picked.
  await expect(menu(page)).toBeFocused();
  await settled(page);
  await expect(menu(page)).toHaveValue('typescript');
  await expect(verdictBox(page)).toHaveAttribute('data-state', 'pass');
});

test('code no language reads gets its syntax error and the languages there are', async ({
  page,
}) => {
  await page.locator('#source').fill('function total( {\n  return 1;\n}');
  await page.locator('#go').click();
  await expect(page.locator('#hint')).toContainText(zh.language.supported(names));
});

test('code in a language there is not says so, and is not run', async ({ page }) => {
  for (const [name, code] of [
    ['C/C++', '#include <stdio.h>\nint main() { return 0; }'],
    ['JSON', '{ "name": "shop", "items": [1, 2] }'],
  ] as const) {
    await paste(page, code);
    await page.locator('#go').click();
    await expect(page.locator('#hint')).toHaveText(zh.language.other(name, names));
  }
});

test('a syntax error is found where the language the code looks like has it', async ({ page }) => {
  expect(await choiceText(page)).toBe(zh.language.auto('JavaScript'));
  // JavaScript would stop at the comment, on line 1.
  await paste(page, '# Totals\nimport os\n\n\ndef total(:\n    return 1\n');
  await page.locator('#go').click();
  await expect(page.locator('#hint')).toContainText('第 5 行');
  expect(await choiceText(page)).toBe(zh.language.auto('Python'));
  // Fixed, it is read again, and runs as Python.
  await paste(page, '# Totals\nimport os\n\n\ndef total(x):\n    return x + 1\n');
  await ran(page);
  expect(await choiceText(page)).toBe(zh.language.auto('Python'));
});

test('a dropped file opens in the editor, in the language its name says', async ({ page }) => {
  await drop(page, [['cart.ts', TYPESCRIPT]]);
  await expect(page.locator('#source')).toHaveValue(TYPESCRIPT);
  await settled(page);
  await expect(verdictBox(page)).toHaveAttribute('data-state', 'pass');
  expect(await choiceText(page)).toBe(zh.language.auto('TypeScript'));
});

test('a dropped file no language reads, or that is no text, is refused', async ({ page }) => {
  await drop(page, [['main.cpp', '#include <stdio.h>\nint main() { return 0; }']]);
  await expect(page.locator('#hint')).toHaveText(zh.language.other('C/C++', names));
  await drop(page, [['notes', 'function total( {']]);
  await expect(page.locator('#hint')).toHaveText(zh.language.unknownFile('notes', names));
  await drop(page, [['logo.png', [0x89, 0x50, 0x4e, 0x47, 0, 0, 0, 0x0d]]]);
  await expect(page.locator('#hint')).toHaveText(zh.language.notText);
});

test('a dropped file the browser cannot read is refused in words', async ({ page }) => {
  // As a file moved or deleted after it was dropped.
  await page.evaluate(() => {
    Blob.prototype.arrayBuffer = () => Promise.reject(new DOMException('gone', 'NotFoundError'));
  });
  await drop(page, [['gone.js', 'export const x = 1;']]);
  await expect(page.locator('#hint')).toHaveText(zh.language.unreadable('gone.js'));
});

test('a file whose name says one language and whose code is in another says so', async ({
  page,
}) => {
  await drop(page, [['cart.js', TYPESCRIPT]]);
  const accept = page.locator('#hint .accept-language');
  await expect(accept).toHaveText(zh.language.accept('TypeScript'));
  await accept.click();
  await settled(page);
  await expect(menu(page)).toHaveValue('typescript');
  await expect(verdictBox(page)).toHaveAttribute('data-state', 'pass');

  await drop(page, [['main.ts', '#include <stdio.h>\nint main() { return 0; }']]);
  await expect(page.locator('#hint')).toContainText(zh.language.supported(names));
});

test('several files dropped on the file mode open as a project', async ({ page }) => {
  await drop(page, [
    ['a.js', 'export const a = 1;\n'],
    ['b.js', "import { a } from './a.js';\nexport const b = a + 1;\n"],
  ]);
  await expect(page.locator('#tab-project')).toHaveAttribute('aria-selected', 'true');
  await expect(page.locator('#panel-project')).toContainText('b.js', { timeout: 20_000 });
});
