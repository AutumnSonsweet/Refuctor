import { expect, type Locator, type Page, test } from '@playwright/test';
import { snippetPipelineFor } from '../../src/engine/index.ts';
import type { Level } from '../../src/engine/types.ts';
import { EXAMPLES } from '../../src/examples/index.ts';
import { LANGUAGE_IDS } from '../../src/languages.ts';
import { EN_STRINGS } from '../../src/ui/strings/en.ts';
import { ZH_STRINGS } from '../../src/ui/strings/zh.ts';
import { asCopied, copied, selectRows } from './copy.ts';

const zh = ZH_STRINGS;

/** A text from a string table as a pattern, where the stand-in count 77 matches any number. */
function anyCount(text: string): RegExp {
  return new RegExp(text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/77/g, '[\\d,]+'));
}

/** Drags a sash from its middle by dx, dy. */
async function drag(page: Page, sash: Locator, dx: number, dy: number): Promise<void> {
  const box = await sash.boundingBox();
  if (!box) throw new Error('No sash');
  const x = box.x + box.width / 2;
  const y = box.y + box.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + dx, y + dy, { steps: 6 });
  await page.mouse.up();
}

/** Fails the test on any console error or uncaught exception. */
function watchErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on('console', (message) => {
    if (message.type() === 'error') errors.push(message.text());
  });
  page.on('pageerror', (error) => errors.push(String(error)));
  return errors;
}

const verdict = (page: Page) => page.locator('#verdict');
/** The block round the verdict, which carries how the check went. */
const verdictBox = (page: Page) => page.locator('#verdict-box');

/** The check ran the example's tests and random calls on both versions, and says so. */
async function expectTested(page: Page, words = zh.verdict): Promise<void> {
  await expect(verdict(page)).toContainText(words.rows.tests.name);
  await expect(verdict(page)).toContainText(words.rows.calls.name);
}

/** Each transform of the level is listed: a tag when it changed something, else under the tags. */
async function expectTransforms(page: Page, level: Level): Promise<void> {
  const pipeline = snippetPipelineFor(level);
  const tags = await page.locator('#moves li').count();
  const idle = (await page.locator('#moves-idle').textContent()) ?? '';
  const untouched = pipeline.filter((id) => idle.includes(zh.transforms[id])).length;
  expect(tags + untouched, level).toBe(pipeline.length);
}

async function settled(page: Page): Promise<void> {
  await expect(verdictBox(page)).not.toHaveAttribute('data-state', /busy|idle/, {
    timeout: 20_000,
  });
  await expect(page.locator('#score')).toContainText('→', { timeout: 20_000 });
}

/**
 * Runs the code in the editor and waits for its result. Until the run starts, which on a busy
 * machine can take a moment, the page still shows the result before, settled.
 */
async function ran(page: Page): Promise<void> {
  const before = (await page.locator('#result').textContent()) ?? '';
  await page.locator('#go').click();
  await expect(page.locator('#result')).not.toHaveText(before, { timeout: 20_000 });
  await settled(page);
}

test('refuctors the first example as soon as the page opens', async ({ page }) => {
  const errors = watchErrors(page);
  await page.goto('./');
  await settled(page);
  await expect(verdictBox(page)).toHaveAttribute('data-state', 'pass');
  await expectTested(page);
  await expect(page.locator('#result')).not.toBeEmpty();
  await expectTransforms(page, 'intern');
  // Screen readers hear how the check came out, in a live region of its own.
  await expect(page.locator('#announce')).toHaveText(zh.verdictShort.pass);
  await expect(verdictBox(page)).not.toHaveAttribute('aria-live');
  expect(errors).toEqual([]);
});

test('calls the original makes differently in two runs are left out and said to be; when most are, the check is skipped', async ({
  page,
}) => {
  await page.goto('./');
  await settled(page);
  const source = page.locator('#source');
  // The URL of a blob is new every time, in every run.
  const blob = (name: string) =>
    `export function ${name}(a) {\n  return URL.createObjectURL(new Blob([String(a)])).slice(-36);\n}\n`;
  const add = 'export function add(a, b) {\n  return a + b;\n}\n';
  const scale = 'export function scale(a) {\n  return a * 3;\n}\n';
  await source.fill([add, scale, blob('token')].join('\n'));
  await ran(page);
  await expect(verdictBox(page)).toHaveAttribute('data-state', 'pass');
  await expect(verdict(page)).toContainText(anyCount(zh.verdict.masked(77)));
  await source.fill([blob('token'), blob('other'), add].join('\n'));
  await ran(page);
  await expect(verdictBox(page)).toHaveAttribute('data-state', 'skip');
  await expect(verdict(page)).toHaveText(zh.verdict.unverifiable.unstable);
});

test('calls that reach the network are refused it, left out and said to be; when most are, the check is skipped', async ({
  page,
}) => {
  await page.goto('./');
  await settled(page);
  const source = page.locator('#source');
  const add = 'export function add(a, b) {\n  return a + b;\n}\n';
  const scale = 'export function scale(a) {\n  return a * 3;\n}\n';
  const status =
    "export async function status(path) {\n  const reply = await fetch('https://example.com/' + path);\n  return reply.status;\n}\n";
  await source.fill([add, scale, status].join('\n'));
  await ran(page);
  await expect(verdictBox(page)).toHaveAttribute('data-state', 'pass');
  await expect(verdict(page)).toContainText(anyCount(zh.verdict.refused(77)));
  // The other ways out a worker has, one of them refused in a try block.
  const request =
    "export function request(path) {\n  const xhr = new XMLHttpRequest();\n  xhr.open('GET', 'https://example.com/' + path);\n  return xhr.readyState;\n}\n";
  const socket =
    "export function socket(path) {\n  try {\n    return new WebSocket('wss://example.com/' + path).readyState;\n  } catch {\n    return -1;\n  }\n}\n";
  await source.fill([request, socket, add].join('\n'));
  await ran(page);
  await expect(verdictBox(page)).toHaveAttribute('data-state', 'skip');
  await expect(verdict(page)).toHaveText(zh.verdict.unverifiable.refused);
});

test('code that loads a module as it runs is not run, from another machine or by a name it works out', async ({
  page,
}) => {
  await page.goto('./');
  await settled(page);
  const add = 'export function add(a, b) {\n  return a + b;\n}\n';
  const loads = (specifier: string) =>
    `export async function load(n) {\n  const m = await import(${specifier});\n  return m.x + n;\n}\n`;
  // A name that is never looked up anywhere, should it be loaded after all.
  for (const specifier of ["'https://refuctor.invalid/m.js'", "'./m' + n + '.js'"]) {
    await page.locator('#source').fill([add, loads(specifier)].join('\n'));
    await ran(page);
    await expect(verdictBox(page)).toHaveAttribute('data-state', 'skip');
    await expect(verdict(page)).toHaveText(zh.verdict.unverifiable.imports);
  }
});

test('code a tool generated comes back as it was, and is not checked', async ({ page }) => {
  await page.goto('./');
  await settled(page);
  const sandboxes: string[] = [];
  page.on('request', (request) => {
    if (/sandbox\.worker/.test(request.url())) sandboxes.push(request.url());
  });
  await page
    .locator('#source')
    .fill(
      '// Code generated by protoc-gen-js. DO NOT EDIT.\n\nexport function add(a, b) {\n  return a + b;\n}\n',
    );
  await ran(page);
  await expect(verdictBox(page)).toHaveAttribute('data-state', 'skip');
  await expect(verdict(page)).toHaveText(zh.verdict.keptGenerated);
  expect(sandboxes).toEqual([]);
});

test('code the page cannot run says why, in either language', async ({ page }) => {
  const cases = [
    {
      reason: 'jsx',
      code: 'export function Hello({ name }) {\n  return <p>Hello {name}</p>;\n}\n',
    },
    {
      reason: 'require',
      code: "const path = require('./path-utils');\n\nfunction join(a, b) {\n  return path.join(a, b);\n}\n\nmodule.exports = { join };\n",
    },
    {
      reason: 'node-builtins',
      code: "import { readFileSync } from 'node:fs';\n\nexport function size(path) {\n  return readFileSync(path, 'utf8').length;\n}\n",
    },
  ] as const;
  for (const [path, strings] of [
    ['./', ZH_STRINGS],
    ['./en/', EN_STRINGS],
  ] as const) {
    await page.goto(path);
    await settled(page);
    for (const { reason, code } of cases) {
      await page.locator('#source').fill(code);
      await ran(page);
      await expect(verdictBox(page)).toHaveAttribute('data-state', 'skip');
      await expect(verdict(page)).toHaveText(strings.verdict.unverifiable[reason]);
    }
  }
  // A require only tried, as code written for Node and the browser alike does, is tested.
  await page
    .locator('#source')
    .fill(
      "var lib;\ntry {\n  lib = require('crypto');\n} catch (e) {\n  lib = null;\n}\n\nfunction add(a, b) {\n  return a + b;\n}\n\nif (typeof module !== 'undefined') module.exports = { add };\n",
    );
  await ran(page);
  await expect(verdictBox(page)).toHaveAttribute('data-state', 'pass');
});

test('what the empty editor says fits in it on a phone, and code in it does not wrap', async ({
  page,
}) => {
  for (const path of ['./', './en/']) {
    await page.goto(path);
    const source = page.locator('#source');
    await source.fill('');
    // The placeholder laid out as the editor lays it out, at the editor's width.
    const fits = await source.evaluate((area: HTMLTextAreaElement) => {
      const style = getComputedStyle(area);
      const copy = document.createElement('div');
      const width =
        area.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
      copy.style.cssText = `position:absolute;visibility:hidden;width:${width}px;font:${style.font};white-space:${style.whiteSpace};tab-size:${style.tabSize}`;
      copy.textContent = area.placeholder;
      document.body.append(copy);
      const fit = copy.scrollWidth <= copy.clientWidth;
      copy.remove();
      return fit;
    });
    expect(fits).toBe(true);
    // The coloured layer under the code lays out the same lines as the editor: neither wraps.
    const numbers = Array.from({ length: 60 }, (_, i) => i).join(', ');
    await source.fill(`const longerThanAnyScreenIsWide = [${numbers}];`);
    await expect(source).toHaveCSS('white-space', 'pre');
    expect(await source.evaluate((area) => area.scrollWidth > area.clientWidth)).toBe(true);
  }
});

test('the shortcut is shown beside the button where there is a mouse, and works in the whole mode', async ({
  page,
  isMobile,
  browserName,
}) => {
  await page.goto('./');
  await settled(page);
  const keys = page.locator('#go-keys');
  const go = page.locator('#go');
  const source = page.locator('#source');
  if (isMobile) {
    await expect(keys).toBeHidden();
    expect(await source.getAttribute('placeholder')).not.toContain('Enter');
    return;
  }
  // Desktop Safari's user agent is a Mac's.
  const shortcut =
    browserName === 'webkit'
      ? { shown: '⌘Enter', aria: 'Meta+Enter' }
      : { shown: 'Ctrl+Enter', aria: 'Control+Enter' };
  await expect(keys).toBeVisible();
  await expect(keys).toHaveText(shortcut.shown);
  await expect(go).toHaveAttribute('aria-keyshortcuts', shortcut.aria);
  // On a line of its own: the editor does not wrap.
  expect(await source.getAttribute('placeholder')).toContain(`\n按 ${shortcut.shown} 重构`);
  // Just before the button, on its line.
  const [hint, button] = await Promise.all([keys.boundingBox(), go.boundingBox()]);
  if (!hint || !button) throw new Error('not laid out');
  expect(hint.x + hint.width).toBeLessThanOrEqual(button.x);
  expect(button.x - (hint.x + hint.width)).toBeLessThan(16);
  expect(Math.abs(hint.y + hint.height / 2 - (button.y + button.height / 2))).toBeLessThan(2);

  // Away from the editor, from the menu of examples, the shortcut refuctors too.
  const before = (await page.locator('#result').textContent()) ?? '';
  await source.fill('export function add(a, b) {\n  return a + b;\n}\n');
  await page.locator('#example').focus();
  await page.keyboard.press('ControlOrMeta+Enter');
  await expect(page.locator('#result')).not.toHaveText(before, { timeout: 20_000 });
  await settled(page);
});

test('the site carries the notices of the projects it holds, with no link to them', async ({
  page,
  request,
}) => {
  const notices = await request.get('./THIRD_PARTY_NOTICES.md');
  expect(notices.ok()).toBe(true);
  expect(await notices.text()).toContain('`fflate`');
  await page.goto('./');
  await expect(page.locator('a[href*="NOTICES"]')).toHaveCount(0);
});

test('the page runs only the scripts it ships, and breaks none of its own rules doing so', async ({
  page,
}) => {
  const broken: string[] = [];
  await page.exposeFunction('noteViolation', (rule: string) => broken.push(rule));
  await page.addInitScript(() => {
    document.addEventListener('securitypolicyviolation', (event) =>
      (window as unknown as { noteViolation(rule: string): void }).noteViolation(
        `${event.violatedDirective} ${event.blockedURI}`,
      ),
    );
  });
  await page.goto('./');
  await settled(page);
  await page.locator('#tab-diff').click();
  await expect(page.locator('#diff td.c').first()).toBeVisible();
  expect(broken).toEqual([]);
  // A script that got into the page some other way does not run.
  const ran = await page.evaluate(async () => {
    const script = document.createElement('script');
    script.textContent = 'window.injected = true';
    document.head.append(script);
    await new Promise((done) => setTimeout(done, 100));
    return (window as unknown as { injected?: boolean }).injected === true;
  });
  expect(ran).toBe(false);
  await expect.poll(() => broken).toEqual([expect.stringMatching(/^script-src/)]);
});

test('screen readers hear that the code is done while the check still runs', async ({ page }) => {
  // The check waits for its sandbox until let.
  let release = () => {};
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route(/sandbox\.worker/, async (route) => {
    await held;
    await route.continue();
  });
  await page.goto('./');
  await expect(page.locator('#result')).not.toBeEmpty({ timeout: 20_000 });
  await expect(page.locator('#announce')).toHaveText(zh.verdictShort.busy);
  release();
  await expect(page.locator('#announce')).not.toHaveText(zh.verdictShort.busy, {
    timeout: 20_000,
  });
});

test('every level and another mess still behave the same', async ({ page }) => {
  const errors = watchErrors(page);
  await page.goto('./');
  await settled(page);
  const first = await page.locator('#result').textContent();

  for (const level of ['contractor', 'legacy', 'summit'] as const) {
    await page.getByRole('radio', { name: zh.levels[level].name }).check();
    await settled(page);
    await expect(verdictBox(page), level).toHaveAttribute('data-state', 'pass');
    await expectTransforms(page, level);
  }

  await page.locator('#again').click();
  await settled(page);
  await expect(verdictBox(page)).toHaveAttribute('data-state', 'pass');
  expect(await page.locator('#result').textContent()).not.toBe(first);
  expect(errors).toEqual([]);
});

test('a level picked before the first result applies to it', async ({ page }) => {
  const errors = watchErrors(page);
  // The engine starts only when let: until then the first example waits for its result.
  let release = () => {};
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route(/engine\.worker/, async (route) => {
    await held;
    await route.continue();
  });
  await page.goto('./');
  await expect(page.locator('#result-pane')).toHaveAttribute('data-state', 'working');
  await page.getByRole('radio', { name: zh.levels.summit.name }).check();
  release();
  await settled(page);
  await expect(page.getByRole('radio', { name: zh.levels.summit.name })).toBeChecked();
  await expectTransforms(page, 'summit');
  expect(errors).toEqual([]);
});

test('shows the result as a diff, and what came of it in the status bar and the panel', async ({
  page,
}) => {
  const errors = watchErrors(page);
  await page.goto('./');
  await settled(page);
  // The status bar sums up the check; the panel has it in full, next to the details.
  await expect(page.locator('#verdict-short')).toHaveText(zh.verdictShort.pass);
  await expect(page.locator('#score')).toContainText('→');
  await expect(verdict(page)).toBeVisible();
  await expect(page.locator('#moves li').first()).toBeVisible();
  await expect(page.locator('#metrics li').first()).toBeVisible();
  // Folded down to its title, and open again. Phones have no fold.
  const toggle = page.locator('.panel-toggle');
  if (await toggle.isVisible()) {
    await toggle.click();
    await expect(toggle).toHaveAttribute('aria-expanded', 'false');
    await expect(page.locator('#metrics')).toBeHidden();
    await toggle.click();
    await expect(toggle).toHaveAttribute('aria-expanded', 'true');
    await expect(page.locator('#moves li').first()).toBeVisible();
  }

  // The diff, drawn again for each new result while it is shown.
  await page.locator('#tab-diff').click();
  await expect(page.locator('#viewer')).toBeHidden();
  const diff = page.locator('#diff .diff');
  await expect(diff).toHaveAttribute('data-layout', 'unified');
  await expect(diff.locator('td.c.del').first()).toBeVisible();
  await expect(diff.locator('td.c.add').first()).toBeVisible();
  // A diff this small is worked out on the page, at once.
  expect(
    await page.evaluate(() =>
      performance.getEntriesByType('resource').some((entry) => entry.name.includes('diff.worker')),
    ),
  ).toBe(false);
  const drawn = (await diff.textContent()) ?? '';
  await page.locator('#again').click();
  await settled(page);
  await expect(diff).not.toHaveText(drawn);
  await page.locator('#tab-result').click();
  await expect(page.locator('#viewer')).toBeVisible();
  expect(errors).toEqual([]);
});

test('every example passes its check, but Go, which the page does not run', async ({ page }) => {
  const errors = watchErrors(page);
  await page.goto('./');
  await settled(page);
  const ids = await page
    .locator('#example option')
    .evaluateAll((options) => options.map((o) => (o as HTMLOptionElement).value).filter(Boolean));
  const codeOf = new Map(
    LANGUAGE_IDS.flatMap((language) =>
      EXAMPLES[language].map((example) => [`${language}/${example.id}`, example.code]),
    ),
  );
  for (const id of ids) {
    await page.locator('#example').selectOption(id);
    // An example whose code the page fetches first shows when it comes.
    await expect(page.locator('#source'), id).toHaveValue(codeOf.get(id) ?? '');
    await settled(page);
    // When one is skipped, its note says why.
    const note = await verdict(page).textContent();
    const state = id.startsWith('go/') ? 'skip' : 'pass';
    await expect(verdictBox(page), `${id}: ${note}`).toHaveAttribute('data-state', state);
  }
  expect(errors).toEqual([]);
});

test('points at a syntax error and refuses empty input', async ({ page }) => {
  await page.goto('./');
  await settled(page);
  await page.locator('#source').fill('const broken = ;\nreturn 1;');
  await page.locator('#go').click();
  await expect(page.locator('#hint')).toHaveText(
    anyCount(zh.syntax({ message: '', line: 1, column: 77 })),
  );
  await expect(page.locator('#again')).toBeDisabled();

  await page.locator('#source').fill('   ');
  await page.locator('#go').click();
  await expect(page.locator('#hint')).toHaveText(zh.empty);
});

test('a run that fails takes the diff of the result before away', async ({ page }) => {
  await page.goto('./');
  await settled(page);
  await page.locator('#tab-diff').click();
  await expect(page.locator('#diff td.c').first()).toBeVisible();
  await page.locator('#source').fill('const broken = ;');
  await page.locator('#go').click();
  await expect(page.locator('#hint')).not.toBeEmpty();
  await expect(page.locator('#diff td.c')).toHaveCount(0);
});

test('colours the source as it is typed, line for line under the text', async ({ page }) => {
  await page.goto('./');
  await settled(page);
  const source = page.locator('#source');
  await expect(page.locator('#source-paint .tk-kw').first()).toHaveText('export');

  // Long enough that only the lines around the view are drawn.
  const lines = Array.from({ length: 600 }, (_, i) => `let value${i} = ${i}; // note ${i}`);
  await source.fill(lines.join('\n'));
  // How far below the top of its line a comment sits: the same at every line, wherever the view.
  const offsets: number[] = [];
  for (const line of [0, 150, 480]) {
    await source.evaluate((area, line) => {
      area.scrollTop = line * Number.parseFloat(getComputedStyle(area).lineHeight);
    }, line);
    const comment = page.locator('#source-paint .tk-co', {
      hasText: new RegExp(`^// note ${line}$`),
    });
    await expect(comment).toHaveCount(1);
    offsets.push(
      await comment.evaluate((span, line) => {
        const area = document.querySelector('#source') as HTMLTextAreaElement;
        const style = getComputedStyle(area);
        const lineTop =
          area.getBoundingClientRect().top +
          Number.parseFloat(style.paddingTop) +
          line * Number.parseFloat(style.lineHeight) -
          area.scrollTop;
        return span.getBoundingClientRect().top - lineTop;
      }, line),
    );
  }
  for (const offset of offsets) {
    expect(offset).toBeGreaterThanOrEqual(0);
    expect(offset).toBeLessThan(5);
    expect(Math.abs(offset - (offsets[0] as number))).toBeLessThan(0.5);
  }
});

test('colours long code again once typing stops, leaving the caret and the view where they were', async ({
  page,
}) => {
  await page.goto('./');
  await settled(page);
  const source = page.locator('#source');
  // Longer than code coloured at every key.
  const lines = Array.from({ length: 4000 }, (_, i) => `let value${i} = ${i}; // note ${i}`);
  // Pasted, as filling it in takes Playwright long.
  await source.evaluate((area: HTMLTextAreaElement, code) => {
    area.value = code;
    area.dispatchEvent(new InputEvent('input', { inputType: 'insertFromPaste', bubbles: true }));
  }, lines.join('\n'));
  await expect(page.locator('#source-paint .tk-co').first()).toBeVisible();
  const at = await source.evaluate((area: HTMLTextAreaElement) => {
    const at = area.value.indexOf('let value2000 ');
    // Focused with the caret at the end, the box scrolls there: placed first, then scrolled.
    area.focus();
    area.setSelectionRange(at, at);
    area.scrollTop = 1995 * Number.parseFloat(getComputedStyle(area).lineHeight);
    return at;
  });
  const scrollTop = await source.evaluate((area) => area.scrollTop);
  await page.keyboard.type('const ');
  // Typing or not, the colours on the line have moved with its text.
  expect(
    await page.evaluate(() =>
      [...document.querySelectorAll('#source-paint .tk-co')].some(
        (span) => span.textContent === '// note 2000',
      ),
    ),
  ).toBe(true);
  await expect(page.locator('#source-paint .tk-kw', { hasText: /^const$/ })).toHaveCount(1);
  expect(
    await source.evaluate((area: HTMLTextAreaElement) => [
      area.selectionStart,
      area.selectionEnd,
      area.scrollTop,
    ]),
  ).toEqual([at + 6, at + 6, scrollTop]);
  await expect(page.locator('#source-paint .tk-co', { hasText: /^\/\/ note 2000$/ })).toBeVisible();
});

test('selects all of a long source at once while a long result is shown', async ({ page }) => {
  test.setTimeout(120_000);
  await page.goto('./');
  await settled(page);
  const source = page.locator('#source');
  // Near the longest the page takes, of functions whose result runs to thousands of lines.
  const functions = Array.from(
    { length: 760 },
    (_, n) =>
      `export function calc${n}(items, rate) {\n  let total = 0;\n  for (const item of items) {\n    if (item.qty > ${n % 7}) total += item.price * item.qty;\n    else total -= ${n};\n  }\n  return Math.round(total * rate * 100) / 100;\n}\n`,
  );
  const code = functions.join('\n');
  await source.evaluate((area: HTMLTextAreaElement, code) => {
    area.value = code;
    area.dispatchEvent(new InputEvent('input', { inputType: 'insertFromPaste', bubbles: true }));
  }, code);
  const lines = page.locator('#lines');
  const before = (await lines.textContent()) ?? '';
  await page.locator('#go').click();
  await expect(lines).not.toHaveText(before, { timeout: 60_000 });
  await expect(lines).toContainText('→');

  // The result scrolled half way down stays where it is while the source is worked in.
  const viewer = page.locator('#viewer');
  await viewer.evaluate((box) => {
    box.scrollTop = box.scrollHeight / 2;
  });
  await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => setTimeout(done))));
  /** The first line of the block in the middle of the view, and how far down the view is. */
  const inView = () =>
    viewer.evaluate((box) => {
      const middle = box.getBoundingClientRect().top + box.clientHeight / 2;
      const block = [...document.querySelectorAll('#result-gutter .block')].find((part) => {
        const { top, bottom } = part.getBoundingClientRect();
        return top <= middle && bottom > middle;
      });
      const line = block?.textContent?.split('\n')[0];
      return { line, top: box.scrollTop, height: box.scrollHeight };
    });
  const placed = await inView();
  expect(placed.top).toBeGreaterThan(0);

  // Each way to select all takes moments, where Chrome took seconds beside a long result.
  const selectsAll = async (how: () => Promise<unknown>) => {
    await source.evaluate((area: HTMLTextAreaElement) => area.setSelectionRange(0, 0));
    const started = Date.now();
    await how();
    expect(Date.now() - started).toBeLessThan(3000);
    expect(
      await source.evaluate((area: HTMLTextAreaElement) => [
        area.selectionStart,
        area.selectionEnd,
      ]),
    ).toEqual([0, code.length]);
  };
  await source.focus();
  await selectsAll(() => page.keyboard.press('ControlOrMeta+A'));
  await selectsAll(() => source.evaluate(() => document.execCommand('selectAll')));
  expect(await inView()).toEqual(placed);

  // Leaving the source puts all of the result back, where it was.
  const hidden = page.locator('#result .block[hidden]');
  await page.locator('#go').focus();
  await expect(hidden).toHaveCount(0);
  expect(await inView()).toEqual(placed);

  // So does scrolling the result, which goes as far as it is scrolled.
  await source.focus();
  await selectsAll(() => page.keyboard.press('ControlOrMeta+A'));
  await viewer.evaluate((box) => {
    box.scrollTop -= 40;
  });
  await expect(hidden).toHaveCount(0);
  const scrolled = await inView();
  expect([scrolled.top, scrolled.height]).toEqual([placed.top - 40, placed.height]);

  // The same beside the diff of the result, half way down, once it no longer moves.
  await page.locator('#tab-diff').click();
  const body = page.locator('#diff .diff-body');
  // Worked out away from the page, then drawn in slices: on a busy machine either takes a while.
  await expect(page.locator('#diff td.c').first()).toBeAttached({ timeout: 30_000 });
  await expect(body).not.toHaveAttribute('aria-busy', 'true', { timeout: 30_000 });
  const diffAt = () => body.evaluate((box) => [box.scrollTop, box.scrollHeight]);
  const diffPlaced = await body.evaluate(async (box) => {
    box.scrollTop = box.scrollHeight / 2;
    const frame = () => new Promise((done) => requestAnimationFrame(() => setTimeout(done)));
    let at = '';
    for (let still = 0; still < 3; ) {
      await frame();
      const now = `${box.scrollTop} ${box.scrollHeight}`;
      still = now === at ? still + 1 : 0;
      at = now;
    }
    return [box.scrollTop, box.scrollHeight];
  });
  expect(diffPlaced[0]).toBeGreaterThan(0);
  await source.focus();
  await selectsAll(() => page.keyboard.press('ControlOrMeta+A'));
  expect(await diffAt()).toEqual(diffPlaced);
  await page.locator('#go').focus();
  await expect(page.locator('#diff .chunk[hidden]')).toHaveCount(0);
  expect(await diffAt()).toEqual(diffPlaced);
});

test('code without tests is still checked, with random calls', async ({ page }) => {
  const errors = watchErrors(page);
  await page.goto('./');
  await settled(page);
  await page.locator('#source').fill('export function add(a, b) {\n  return a + b;\n}');
  await ran(page);
  await expect(verdictBox(page)).toHaveAttribute('data-state', 'pass');
  await expect(verdict(page)).toContainText(zh.verdict.rows.calls.name);
  await expect(verdict(page)).not.toContainText(zh.verdict.rows.tests.name);
  await expect(verdict(page).locator(':scope > p')).toHaveText(zh.verdict.generated);
  expect(errors).toEqual([]);
});

test('the editors and the panel resize like an editor, and keep their sizes', async ({
  page,
  isMobile,
}) => {
  test.skip(isMobile, 'Phones stack the parts, with no sashes.');
  const errors = watchErrors(page);
  await page.goto('./');
  await settled(page);
  const first = page.locator('#panel-snippet .editors > .group').first();
  const panelBox = page.locator('#panel-snippet .panel');
  const width = async () => (await first.boundingBox())?.width ?? 0;
  const height = async () => (await panelBox.boundingBox())?.height ?? 0;
  const split = page.getByRole('separator', { name: zh.resize.editors });
  const over = page.getByRole('separator', { name: zh.resize.panel });

  const half = await width();
  const tall = await height();
  await drag(page, split, -150, 0);
  expect(await width()).toBeCloseTo(half - 150, -1);
  await drag(page, over, 0, -100);
  expect(await height()).toBeCloseTo(tall + 100, -1);
  // The arrow keys move a focused sash too.
  await split.focus();
  await page.keyboard.press('ArrowRight');
  expect(await width()).toBeCloseTo(half - 130, -1);

  await page.reload();
  await settled(page);
  expect(await width()).toBeCloseTo(half - 130, -1);
  expect(await height()).toBeCloseTo(tall + 100, -1);

  // A double click puts each back.
  await split.dblclick();
  await over.dblclick();
  expect(await width()).toBeCloseTo(half, -1);
  expect(await height()).toBeCloseTo(tall, -1);
  expect(errors).toEqual([]);
});

test('says when it cannot check', async ({ page }) => {
  await page.goto('./');
  await settled(page);
  await page
    .locator('#source')
    .fill("import x from 'y';\nexport function f(a) {\n  return x + a;\n}");
  await page.locator('#go').click();
  await expect(verdictBox(page)).toHaveAttribute('data-state', 'skip', { timeout: 20_000 });
  await expect(verdict(page)).toHaveText(zh.verdict.unverifiable.imports);
});

test('TypeScript runs with its types stripped, and says what cannot be', async ({ page }) => {
  const errors = watchErrors(page);
  await page.goto('./');
  await settled(page);
  await page.locator('#example').selectOption('typescript/orders');
  await settled(page);
  await expect(verdictBox(page)).toHaveAttribute('data-state', 'pass');
  await expect(page.locator('#result')).toContainText('enum Status');
  await page
    .locator('#source')
    .fill(
      'namespace Units {\n  export const cm = 1;\n}\nexport function f(a: number) {\n  return a * Units.cm;\n}',
    );
  await page.locator('#go').click();
  await expect(verdictBox(page)).toHaveAttribute('data-state', 'skip', { timeout: 20_000 });
  await expect(verdict(page)).toHaveText(zh.verdict.untranslatable('namespace'));
  expect(errors).toEqual([]);
});

test('the levels say what they add to TypeScript while the code is TypeScript', async ({
  page,
}) => {
  const errors = watchErrors(page);
  const note = page.locator('#level-note');
  const title = (level: Level) =>
    page.locator('#levels label').filter({ hasText: zh.levels[level].name });
  const typescript = zh.levelNotes.typescript ?? {};
  await page.goto('./');
  await settled(page);
  await page.getByRole('radio', { name: zh.levels.contractor.name }).check();
  await settled(page);
  await expect(note).toHaveText(zh.levelNote(zh.levels.contractor.name, zh.levels.contractor.note));

  await page.locator('#example').selectOption('typescript/orders');
  await settled(page);
  await expect(note).toHaveText(
    zh.levelNote(zh.levels.contractor.name, typescript.contractor ?? ''),
  );
  await expect(title('legacy')).toHaveAttribute('title', typescript.legacy ?? '');
  await expect(title('summit')).toHaveAttribute('title', zh.levels.summit.note);

  await page.locator('#example').selectOption('javascript/cart');
  await settled(page);
  await expect(note).toHaveText(zh.levelNote(zh.levels.contractor.name, zh.levels.contractor.note));
  await expect(title('legacy')).toHaveAttribute('title', zh.levels.legacy.note);
  expect(errors).toEqual([]);
});

test('a hanging original is cut off instead of freezing the page', async ({ page }) => {
  await page.goto('./');
  await settled(page);
  await page.locator('#source').fill('export function spin(n) {\n  while (true) {}\n}');
  await page.locator('#go').click();
  await expect(verdictBox(page)).toHaveAttribute('data-state', 'skip', { timeout: 20_000 });
  await expect(verdict(page)).toHaveText(zh.verdict.unverifiable.slow);
  // The page itself stays responsive.
  await page.locator('#source').fill('export function ok(a) {\n  return a + 1;\n}');
  await page.locator('#go').click();
  await expect(verdictBox(page)).toHaveAttribute('data-state', 'pass', { timeout: 20_000 });
});

test('a long diff comes in tables that line up, read on from one to the next, and open folds in place', async ({
  page,
}) => {
  await page.goto('./');
  await settled(page);
  // Notes no level touches between functions that all change: hundreds of rows, and folds.
  // A long line of Chinese takes fewer lines than guessed for it, so tables drawn again would not
  // be as high as they were.
  const code = Array.from({ length: 30 }, (_, i) =>
    [
      `// 说明 ${i}：${'金额按分计算，向下取整。'.repeat(14)}`,
      ...Array.from(
        { length: 12 },
        (_, k) => `// Note ${i}.${k}: totals are in cents, rounded down.`,
      ),
      `export function total${i}(items) {`,
      '  let sum = 0;',
      `  for (const item of items) sum += item.price * ${i};`,
      '  return sum;',
      '}',
    ].join('\n'),
  ).join('\n');
  await page.locator('#source').fill(code);
  await ran(page);
  await page.locator('#tab-diff').click();
  const diff = page.locator('#diff .diff');
  await expect(diff.locator('table').nth(2)).toBeAttached();
  await expect(page.locator('#diff .diff-body')).not.toHaveAttribute('aria-busy', 'true');
  const edges = await diff.evaluate((sheet) => {
    const left = (table: Element) =>
      [...(table.querySelector('tr:not(.fold)')?.children ?? [])].map((cell) =>
        Math.round(cell.getBoundingClientRect().left),
      );
    return [...sheet.querySelectorAll('table')].map(left);
  });
  for (const table of edges) expect(table).toEqual(edges[0]);
  // Rows 98 to 101, across where a table ends, copy as their lines, in every browser.
  const rows = await selectRows(diff, 98, 101);
  expect(await copied(page)).toBe(asCopied(rows));

  // Scrolled through, every table has been laid out; drawn again, they are back to the height
  // guessed for them. A fold opened halfway down still opens where it was clicked.
  const moved = await diff.evaluate(async (sheet) => {
    const body = sheet.closest('.diff-body') as HTMLElement;
    const frame = () =>
      new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
    for (let top = 0; top < body.scrollHeight; top += body.clientHeight) {
      body.scrollTop = top;
      await frame();
    }
    const folds = [...sheet.querySelectorAll<HTMLElement>('[data-fold]')];
    const fold = folds[Math.floor(folds.length / 2)] as HTMLElement;
    fold.scrollIntoView({ block: 'center' });
    await frame();
    const at = [...sheet.querySelectorAll('tr')].indexOf(fold.closest('tr') as HTMLTableRowElement);
    const top = fold.getBoundingClientRect().top;
    fold.click();
    await frame();
    // The tables away from the view are filled a few at a time.
    while (body.hasAttribute('aria-busy')) await frame();
    return (sheet.querySelectorAll('tr')[at] as Element).getBoundingClientRect().top - top;
  });
  expect(Math.abs(moved)).toBeLessThan(1);
});

test('scrolled up from the end of a long diff, the rows in view move only as far as it is scrolled', async ({
  page,
}) => {
  await page.goto('./');
  await settled(page);
  // Long lines of Chinese wrap to more lines than guessed for them, so every table laid out for
  // the first time is taller than the room kept for it.
  const code = Array.from({ length: 40 }, (_, i) =>
    [
      `// 说明 ${i}：${'金额按分计算，向下取整，再加上运费和税费。'.repeat(6 + (i % 5))}`,
      ...Array.from(
        { length: 6 },
        (_, k) => `// 备注 ${i}.${k}：${'这里的逻辑不要动。'.repeat(8)}`,
      ),
      `export function total${i}(items) {`,
      '  let sum = 0;',
      `  for (const item of items) sum += item.price * ${i};`,
      '  return sum;',
      '}',
    ].join('\n'),
  ).join('\n');
  await page.locator('#source').fill(code);
  await ran(page);
  await page.locator('#tab-diff').click();
  const body = page.locator('#diff .diff-body');
  await expect(page.locator('#diff td.c').first()).toBeAttached();
  await expect(body).not.toHaveAttribute('aria-busy', 'true');
  const jumps = await body.evaluate(async (body) => {
    const frame = () =>
      new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
    body.scrollIntoView({ block: 'start' });
    // To the end at once: the tables passed over are not laid out.
    body.scrollTop = body.scrollHeight;
    await frame();
    await frame();
    const jumps: number[] = [];
    while (body.scrollTop > 0) {
      const box = body.getBoundingClientRect();
      const middle = (Math.max(box.top, 0) + Math.min(box.bottom, innerHeight)) / 2;
      const row = document.elementFromPoint(box.left + box.width / 2, middle)?.closest('tr');
      if (!row) throw new Error(`nothing drawn in view at ${body.scrollTop}`);
      const was = row.getBoundingClientRect().top;
      const by = Math.min(300, body.scrollTop);
      body.scrollTop -= by;
      await frame();
      jumps.push(Math.round(row.getBoundingClientRect().top - was - by));
    }
    return jumps;
  });
  expect(jumps.length).toBeGreaterThan(10);
  expect(jumps.filter((jump) => jump !== 0)).toEqual([]);
});

test('a big diff is worked out away from the page, and comes coloured, marked and whole', async ({
  page,
}) => {
  await page.goto('./');
  await settled(page);
  // More than the page works out itself, the old and the new version together.
  const code = Array.from(
    { length: 160 },
    (_, i) => `export function subtotal${i}(items, rate) {
  let sum = 0;
  for (const item of items) sum += item.price * item.qty;
  const label = rate > ${i % 7} ? 'high' : 'low';
  return label === 'high' ? sum * rate : sum - ${i};
}`,
  ).join('\n');
  await page.locator('#source').evaluate((area: HTMLTextAreaElement, code) => {
    area.value = code;
    area.dispatchEvent(new InputEvent('input', { inputType: 'insertFromPaste', bubbles: true }));
  }, code);
  await ran(page);
  // The rows in the page the moment its first tables are, before they are painted.
  await page.evaluate(() => {
    const host = document.getElementById('diff') as HTMLElement;
    const observer = new MutationObserver(() => {
      if (!host.querySelector('.chunk')) return;
      observer.disconnect();
      host.dataset.first = JSON.stringify({
        rows: [...host.querySelectorAll('tr')].map((row) => row.outerHTML),
        empty: host.querySelectorAll('.chunk:empty').length,
        busy: host.querySelector('.diff-body')?.getAttribute('aria-busy'),
      });
    });
    observer.observe(host, { childList: true, subtree: true });
  });
  await page.locator('#tab-diff').click();
  const body = page.locator('#diff .diff-body');
  await expect(page.locator('#diff td.c').first()).toBeAttached();
  // Drawn in slices, which on a phone on a busy machine take a while.
  await expect(body).not.toHaveAttribute('aria-busy', 'true', { timeout: 30_000 });
  // The rows in view came at once, coloured and marked as they stay. The tables away from the
  // view came after them, and the diff said it was busy until they had.
  const first: { rows: string[]; empty: number; busy: string | null } = JSON.parse(
    (await page.locator('#diff').getAttribute('data-first')) ?? '{}',
  );
  const rows = await page.locator('#diff tr').evaluateAll((all) => all.map((row) => row.outerHTML));
  expect(first.rows.length).toBeGreaterThan(10);
  expect(rows.slice(0, first.rows.length)).toEqual(first.rows);
  expect(first.rows.join('')).toContain('class="tk-kw"');
  expect(first.empty).toBeGreaterThan(0);
  expect(first.busy).toBe('true');
  expect(rows.join('')).toContain('class="dw"');
  expect(
    await page.evaluate(() =>
      performance.getEntriesByType('resource').some((entry) => entry.name.includes('diff.worker')),
    ),
  ).toBe(true);

  // Every fold opened and every table filled, each side reads as its version of the code.
  const folds = page.locator('#diff .fold-button');
  while ((await folds.count()) > 0) {
    await folds.first().click();
    await expect(body).not.toHaveAttribute('aria-busy', 'true');
  }
  const sides = await page.locator('#diff .diff').evaluate((sheet) => {
    const a: string[] = [];
    const b: string[] = [];
    for (const row of sheet.querySelectorAll('tr')) {
      const [old, now, cell] = [...row.children] as HTMLElement[];
      const copy = cell?.cloneNode(true) as Element;
      copy.querySelector('.visually-hidden')?.remove();
      if (old?.dataset.n) a.push(copy.textContent ?? '');
      if (now?.dataset.n) b.push(copy.textContent ?? '');
    }
    return { a: a.join('\n'), b: b.join('\n') };
  });
  expect(sides.a).toBe(code);
  // The result's lines are in blocks, with no line break between one block and the next.
  const result = await page
    .locator('#result .block')
    .evaluateAll((blocks) => blocks.map((block) => block.textContent).join('\n'));
  expect(sides.b).toBe(result.replace(/\n$/, ''));
});

test('a big diff the worker cannot work out says so, and the page does not take it on', async ({
  page,
}) => {
  await page.route(/diff\.worker/, (route) => route.abort());
  await page.goto('./');
  await settled(page);
  const code = Array.from(
    { length: 160 },
    (_, i) => `export function subtotal${i}(items) {
  let sum = 0;
  for (const item of items) sum += item.price * item.qty;
  return sum - ${i};
}`,
  ).join('\n');
  await page.locator('#source').evaluate((area: HTMLTextAreaElement, code) => {
    area.value = code;
    area.dispatchEvent(new InputEvent('input', { inputType: 'insertFromPaste', bubbles: true }));
  }, code);
  await ran(page);
  await page.locator('#tab-diff').click();
  await expect(page.locator('#diff')).toContainText(zh.project.diffFailed);
  await expect(page.locator('#diff td.c')).toHaveCount(0);
});

test('copies the result', async ({ page, context, browserName }) => {
  // Chromium lets a test read the clipboard once allowed, Firefox by its settings
  // (playwright.config.ts), WebKit not at all.
  test.skip(browserName === 'webkit', 'WebKit does not let a test read the clipboard');
  if (browserName === 'chromium')
    await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await page.goto('./');
  await settled(page);
  await page.locator('#copy').click();
  await expect(page.locator('#status')).toHaveText(zh.copied);
  const pasted = await page.evaluate(() => navigator.clipboard.readText());
  // Windows puts CRLF on the clipboard. The copy keeps the line break the code ends with, which
  // the view has no line for.
  const shown = await page.locator('#result').textContent();
  expect(pasted.replace(/\r\n/g, '\n')).toBe(`${shown}\n`);
});

test('focus shows on the title bar and on the sashes, and the bar links are big enough to hit', async ({
  page,
  isMobile,
}) => {
  await page.goto('./');
  await settled(page);
  /** A colour token as the browser computes it. */
  const token = (name: string) =>
    page.evaluate((name) => {
      const probe = document.createElement('i');
      probe.style.color = `var(${name})`;
      document.body.append(probe);
      const colour = getComputedStyle(probe).color;
      probe.remove();
      return colour;
    }, name);
  const ring = (selector: string) =>
    page.locator(selector).evaluate((el) => {
      const style = getComputedStyle(el);
      return [style.outlineStyle, style.outlineWidth, style.outlineColor];
    });
  // From the keyboard: the mode picked, then the links on the bar.
  await page.locator('#go').focus();
  await page.locator('#tab-snippet').focus();
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('ArrowLeft');
  expect(await ring('#tab-snippet')).toEqual(['solid', '2px', await token('--focus')]);
  for (const link of await page.locator('.title-links a').all()) {
    // Safari leaves links out of the Tab order unless told otherwise: focused as from a key.
    await page.keyboard.press('Shift');
    await link.focus();
    expect(
      await link.evaluate((el) => getComputedStyle(el).outlineColor),
      (await link.textContent()) ?? '',
    ).toBe(await token('--bar-text'));
    expect((await link.boundingBox())?.height).toBeGreaterThanOrEqual(24);
  }
  if (isMobile) {
    // A link in a line of a note, taller to the finger than the line.
    const credit = page.locator('.credit a');
    const line = await page
      .locator('.credit')
      .evaluate((note) => getComputedStyle(note).lineHeight);
    expect((await credit.boundingBox())?.height).toBeGreaterThanOrEqual(24);
    expect(Number.parseFloat(line)).toBeLessThan(24);
    return;
  }
  // A sash, focused from the keyboard, shows at once in the focus colour.
  const sash = page.locator('.sash-x').first();
  await sash.focus();
  expect(
    await sash.evaluate((el) => {
      const line = getComputedStyle(el, '::before');
      return [line.backgroundColor, line.transitionDuration];
    }),
  ).toEqual([await token('--focus'), '0s']);
});

test('the English page speaks English', async ({ page }) => {
  const errors = watchErrors(page);
  await page.goto('./en/');
  await settled(page);
  await expect(page.locator('html')).toHaveAttribute('lang', 'en');
  await expectTested(page, EN_STRINGS.verdict);
  await expect(page.locator('#grade')).toContainText('→');
  expect(errors).toEqual([]);
});

test('code of its own comes back, with the same result, after a reload or a switch of language', async ({
  page,
}) => {
  const errors = watchErrors(page);
  await page.goto('./');
  await settled(page);
  const code = 'function twice(n) {\n  return n * 2;\n}\n';
  await page.getByRole('radio', { name: zh.levels.legacy.name }).check();
  await settled(page);
  await page.locator('#source').fill(code);
  await ran(page);
  await page.locator('#again').click();
  await settled(page);
  const result = await page.locator('#result').textContent();

  await page.reload();
  await expect(page.locator('#source')).toHaveValue(code);
  await settled(page);
  await expect(page.getByRole('radio', { name: zh.levels.legacy.name })).toBeChecked();
  expect(await page.locator('#result').textContent()).toBe(result);

  await page.locator('.lang-switch').click();
  await expect(page.locator('html')).toHaveAttribute('lang', 'en');
  await expect(page.locator('#source')).toHaveValue(code);
  await settled(page);

  // Code typed and not run comes back without a run; an example is not kept at all.
  const typed = 'const later = 1;\n';
  await page.locator('#source').fill(typed);
  await page.reload();
  await expect(page.locator('#source')).toHaveValue(typed);
  await expect(verdictBox(page)).toHaveAttribute('data-state', 'idle');
  await page.locator('#example').selectOption('javascript/cart');
  await settled(page);
  await page.reload();
  await settled(page);
  expect(await page.evaluate(() => sessionStorage.length)).toBe(0);
  expect(errors).toEqual([]);
});

test('menus are as big on touch screens as iOS needs, not to zoom into them', async ({
  page,
  isMobile,
}) => {
  test.skip(!isMobile, 'Only touch screens zoom into small menus');
  await page.goto('./');
  for (const menu of ['#example', '#language'])
    await expect(page.locator(menu)).toHaveCSS('font-size', '16px');
});

test.describe('on the narrowest phones', () => {
  test.use({ viewport: { width: 320, height: 568 } });

  for (const [language, path] of [
    ['Chinese', './'],
    ['English', './en/'],
  ] as const) {
    test(`the ${language} page fits their width, in both modes`, async ({ page }) => {
      const sideways = () =>
        page.evaluate(() => {
          const root = document.documentElement;
          return root.scrollWidth - root.clientWidth;
        });
      await page.goto(path);
      await settled(page);
      expect(await sideways()).toBe(0);
      await page.goto(`${path}#project`);
      await expect(page.locator('.project .levels label').first()).toBeVisible();
      expect(await sideways()).toBe(0);
    });
  }
});
