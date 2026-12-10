// UI interaction audit.
//
// Drives the built site in both languages, at phone, tablet and desktop sizes (Windows 125% and
// 150% scaling included), in light and dark, in Chromium; and with `--engine`, in WebKit at the
// phones' sizes and a Mac's, and in Firefox at a desktop's. At each size it waits for the first
// result, then clicks every level, asks for another mess, copies, reads the status bar and the
// panel, folds it, drags the sashes, shows the result as a diff, loads an example, and tries a
// syntax error and empty input. Then the project mode: picking files, and on one column the
// steps from one to the next, the two diff layouts, a folded run of lines, the panel and the
// sash by the files, every level, another mess, folders, the unchanged files, the keyboard, a
// zip, a Python project's zip and a Go module's, each with the command the panel gives for its
// tests and the Go diff coloured as Go, a folder, a broken zip, a zip with more Python than the
// page takes, and the download, unzipped and checked. After each step it measures the layout:
// page overflow, boxes past the right edge, overlapping controls, text cut off, status bar items
// past the edge of the bar, tap targets too small on phones, and console errors.
//
//   npm run audit:ui -- [--base http://localhost:5179/Refuctor/] [--out ui-audit] [--quick]
//                       [--engine chromium|webkit|firefox|all, or several with commas]
//                       [--size 320x568, or several with commas, out of each engine's sizes]
//
// Serve dist/ first (npm run build && npm run preview). Writes <out>/report.json, a contact
// sheet at <out>/index.html, and the screenshots, in ui-audit/ unless told otherwise: not in
// test-results/, which the end-to-end tests empty each time they run. Exits 1 when any check
// fails.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { chromium, devices, firefox, webkit } from '@playwright/test';
import { strToU8, unzipSync, zipSync } from 'fflate';
import { EN_STRINGS } from '../src/ui/strings/en.ts';
import { ZH_STRINGS } from '../src/ui/strings/zh.ts';
import { DEV_PORT, BASE as SITE_BASE } from '../vite.config.ts';

const { values: args } = parseArgs({
  options: {
    base: { type: 'string', default: `http://localhost:${DEV_PORT}${SITE_BASE}` },
    out: { type: 'string', default: 'ui-audit' },
    quick: { type: 'boolean', default: false },
    engine: { type: 'string', default: 'chromium' },
    size: { type: 'string' },
  },
});
const BASE = args.base.endsWith('/') ? args.base : `${args.base}/`;
const OUT = resolve(args.out);

const sized = (v) => ({ ...v, name: `${v.w}x${v.h}` });
const ALL_VIEWPORTS = [
  { w: 320, h: 568, mobile: true, dpr: 2 },
  { w: 360, h: 740, mobile: true, dpr: 2 },
  { w: 390, h: 844, mobile: true, dpr: 3 },
  { w: 430, h: 932, mobile: true, dpr: 3 },
  { w: 768, h: 1024, mobile: true, dpr: 2 },
  { w: 1024, h: 768, dpr: 1 },
  { w: 1280, h: 720, dpr: 1.5 },
  { w: 1366, h: 768, dpr: 1 },
  { w: 1536, h: 864, dpr: 1.25 },
  { w: 1920, h: 1080, dpr: 1 },
  { w: 2560, h: 1440, dpr: 1 },
].map(sized);
const PHONES = ALL_VIEWPORTS.filter((v) => v.mobile && v.w < 768);
/**
 * The engines the audit can run in, the sizes each is tried at, the phone whose browser it says
 * it is at a phone's size, and what it is allowed: Chromium, which most people browse with, at
 * every size; WebKit, which iPhones and Safari run on, at the phones' sizes and a Mac's; Firefox,
 * which has no phone mode, at a desktop's. Only Chromium has to be allowed the clipboard, and the
 * others fail when it is asked for.
 */
const ENGINES = {
  chromium: {
    type: chromium,
    viewports: ALL_VIEWPORTS,
    quick: ['390x844', '1024x768', '1366x768'],
    phone: devices['Pixel 7'],
    permissions: ['clipboard-read', 'clipboard-write'],
  },
  webkit: {
    type: webkit,
    viewports: [...PHONES, sized({ w: 1440, h: 900, dpr: 2 })],
    quick: ['390x844', '1440x900'],
    phone: devices['iPhone 13'],
  },
  firefox: { type: firefox, viewports: [sized({ w: 1440, h: 900, dpr: 1 })], quick: ['1440x900'] },
};
const ENGINE_NAMES = args.engine === 'all' ? Object.keys(ENGINES) : args.engine.split(',');
const unknown = ENGINE_NAMES.filter((name) => !Object.hasOwn(ENGINES, name));
if (unknown.length) {
  console.error(`--engine ${unknown.join(',')}: chromium, webkit, firefox or all`);
  process.exit(2);
}
const SCHEMES = args.quick ? ['light'] : ['light', 'dark'];
/** `syntax`: part of the hint for an error on line 1, whatever the column. */
const LANGS = {
  zh: { path: '', strings: ZH_STRINGS, syntax: '第 1 行' },
  en: { path: 'en/', strings: EN_STRINGS, syntax: 'line 1' },
};
/** A small project, opened as a zip and as a folder. */
const DEMO = {
  'package.json': '{ "name": "demo", "type": "module", "main": "index.js" }\n',
  'index.js': "import { add } from './lib/add.js';\n\nexport const total = add(1, 2);\n",
  'lib/add.js': 'export function add(a, b) {\n  return a + b;\n}\n',
};
/** A small Python project with pytest tests, opened as a zip. */
const PY_DEMO = {
  'pyproject.toml': '[project]\nname = "pyshop"\n',
  'pyshop/__init__.py': '',
  'pyshop/cart.py': 'def total(prices):\n    return sum(prices)\n',
  'tests/test_cart.py':
    'from pyshop.cart import total\n\n\ndef test_total():\n    assert total([1, 2]) == 3\n',
};
/** A small Go module with a test, opened as a zip. */
const GO_DEMO = {
  'go.mod': `module example.com/goshop

go 1.22
`,
  'cart/cart.go': `package cart

// Total adds up the prices.
func Total(prices []int) int {
	sum := 0
	for _, price := range prices {
		sum += price
	}
	return sum
}
`,
  'cart/cart_test.go': `package cart

import "testing"

func TestTotal(t *testing.T) {
	if Total([]int{1, 2}) != 3 {
		t.Fatal("not 3")
	}
}
`,
};
/** Touch-screen tap targets below this height fail. */
const MIN_TAP = 40;

const checks = [];
const shots = [];
const fail = (at, name, detail) => checks.push({ at, name, ok: false, detail });
const pass = (at, name) => checks.push({ at, name, ok: true });

/** Layout facts measured inside the page. */
function measure({ mobile, minTap }) {
  const out = { problems: [] };
  const vw = document.documentElement.clientWidth;
  if (document.documentElement.scrollWidth > vw + 1)
    out.problems.push(`page scrolls sideways (${document.documentElement.scrollWidth} > ${vw})`);
  const visible = (el) => {
    const r = el.getBoundingClientRect();
    const s = getComputedStyle(el);
    return r.width > 0 && r.height > 0 && s.visibility !== 'hidden' && s.display !== 'none';
  };
  const label = (el) =>
    `${el.tagName.toLowerCase()}${el.id ? `#${el.id}` : ''}${el.className && typeof el.className === 'string' ? `.${el.className.split(' ')[0]}` : ''}`;
  // Nothing outside the code boxes may stick out past the right edge.
  for (const el of document.querySelectorAll('.workbench *')) {
    if (el.closest('.code-box') || !visible(el)) continue;
    const r = el.getBoundingClientRect();
    if (r.right > vw + 0.5) out.problems.push(`${label(el)} sticks out to ${Math.round(r.right)}`);
  }
  // Pairs that sit side by side must not overlap.
  const pairs = [
    ['.brand', '.modes'],
    ['.brand', '.title-links'],
    ['.modes', '.title-links'],
    ['#panel-snippet .tool:nth-child(1)', '#panel-snippet .tool:nth-child(2)'],
    ['#panel-snippet .tool:nth-child(2)', '#panel-snippet .toolbar-end'],
    ['.project .tool:nth-child(1)', '.project .tool:nth-child(2)'],
    ['.project .tool:nth-child(2)', '.project .toolbar-end'],
    ['.diff-tab', '.tabs-actions'],
    ['.sidebar', '.project .diff-view'],
  ];
  // The columns of a panel, and the facts of a status bar, which wrap but must stay in the bar.
  for (const body of document.querySelectorAll('.panel-body')) {
    const cols = [...body.children].filter(visible);
    for (let i = 1; i < cols.length; i++) pairs.push([cols[i - 1], cols[i]]);
  }
  for (const bar of document.querySelectorAll('.statusbar')) {
    if (!visible(bar)) continue;
    const edge = bar.getBoundingClientRect();
    const items = [...bar.querySelectorAll('.status-item')].filter(visible);
    items.forEach((item, i) => {
      const r = item.getBoundingClientRect();
      if (r.right > edge.right + 0.5 || r.bottom > edge.bottom + 0.5)
        out.problems.push(`${label(item)} past the edge of the status bar`);
      if (items[i + 1]) pairs.push([item, items[i + 1]]);
    });
  }
  for (const [a, b] of pairs) {
    const ea = typeof a === 'string' ? document.querySelector(a) : a;
    const eb = typeof b === 'string' ? document.querySelector(b) : b;
    if (!ea || !eb || !visible(ea) || !visible(eb)) continue;
    const ra = ea.getBoundingClientRect();
    const rb = eb.getBoundingClientRect();
    const overlap =
      ra.left < rb.right - 0.5 &&
      rb.left < ra.right - 0.5 &&
      ra.top < rb.bottom - 0.5 &&
      rb.top < ra.bottom - 0.5;
    if (overlap) out.problems.push(`${label(ea)} overlaps ${label(eb)}`);
  }
  // Text that is cut off inside its own box.
  for (const el of document.querySelectorAll(
    'button:not(.row), select, .segmented span, .brand, .tool-label, .tool-note, .tab, .status-item, .col-title, .col-note, .verdict-title, .verdict p, .verdict dt, .verdict dd, .move-bars li > span, .dumbbells li > span, .hint, .diff-path, .diff-name, .project-name, .check',
  )) {
    if (!visible(el)) continue;
    if (el.scrollWidth > el.clientWidth + 1 && getComputedStyle(el).overflow !== 'visible')
      out.problems.push(`${label(el)} text cut off`);
    if (el.scrollWidth > el.clientWidth + 1 && el.matches('button, select, .segmented span'))
      out.problems.push(`${label(el)} text overflows`);
  }
  if (mobile) {
    for (const el of document.querySelectorAll(
      'button, select, .segmented label, .title-links a, .check',
    )) {
      if (!visible(el)) continue;
      const r = el.getBoundingClientRect();
      if (r.height < minTap)
        out.problems.push(`${label(el)} tap target ${Math.round(r.height)}px tall`);
    }
  }
  out.paneState = document.getElementById('result-pane')?.dataset.state;
  out.resultLength = document.getElementById('result')?.textContent?.length ?? 0;
  out.verdict = document.getElementById('verdict-box')?.dataset.state;
  return out;
}

async function settled(page) {
  await page.waitForFunction(
    () => {
      const v = document.getElementById('verdict-box');
      return (
        v &&
        v.dataset.state !== 'busy' &&
        v.dataset.state !== 'idle' &&
        /→/.test(document.getElementById('score')?.textContent ?? '')
      );
    },
    null,
    { timeout: 30_000 },
  );
}

/** The project mode has a result, and no job is running. */
async function projectSettled(page) {
  await page.waitForFunction(
    () => {
      const panel = document.getElementById('panel-project');
      return (
        panel &&
        !panel.hidden &&
        !panel.dataset.state &&
        panel.querySelector('.project-wait[hidden]') &&
        panel.querySelector('.project-main .row[aria-current]')
      );
    },
    null,
    { timeout: 30_000 },
  );
}

/** The project mode, every step. */
async function projectFlow(page, where, L, mobile) {
  const words = L.strings.project;
  const panel = page.locator('#panel-project');
  const files = panel.locator('.file-list .row:not(.folder)');
  const view = panel.locator('.diff-view');
  const name = panel.locator('.project-name');
  await step(page, where, 'project', mobile, async () => {
    await page.goto(`${BASE}${L.path}#project`);
    await projectSettled(page);
  });
  await shot(page, where, 'project');
  await step(page, where, 'pick files', mobile, async () => {
    const count = await files.count();
    for (const i of [count - 1, 1, 0]) {
      const row = files.nth(i);
      await openFiles(page, panel);
      await clickCenter(page, row);
      const file = await row.locator('.row-name').textContent();
      if ((await row.getAttribute('aria-current')) !== 'true')
        throw new Error(`row ${i} not marked`);
      if ((await view.locator('.diff-name').textContent()) !== file)
        throw new Error(`row ${i} not shown`);
      const lines = await view.locator('.diff tr').count();
      if (!lines && !(await view.locator('.diff-empty').textContent()))
        throw new Error(`nothing shown for ${file}`);
    }
  });
  await step(page, where, 'file steps', mobile, async () => {
    const steps = view.locator('.diff-step');
    if (!(await steps.first().isVisible())) return;
    const name = view.locator('.diff-name');
    const before = await name.textContent();
    await clickCenter(page, steps.last());
    if ((await name.textContent()) === before) throw new Error('next file not shown');
    await clickCenter(page, steps.first());
    if ((await name.textContent()) !== before) throw new Error('previous file not shown');
  });
  await step(page, where, 'diff layout', mobile, async () => {
    await openFiles(page, panel);
    await clickCenter(page, panel.locator('.row[data-status="modified"]').first());
    const table = view.locator('.diff');
    const layouts = view.locator('.diff-layouts');
    if (await layouts.isVisible()) {
      await clickCenter(page, layouts.locator('label').last());
      if ((await table.getAttribute('data-layout')) !== 'unified') throw new Error('not unified');
      await clickCenter(page, layouts.locator('label').first());
      if ((await table.getAttribute('data-layout')) !== 'split') throw new Error('not split');
    } else if ((await table.getAttribute('data-layout')) !== 'unified')
      throw new Error('one column but not unified');
  });
  await step(page, where, 'unfold', mobile, async () => {
    const folds = view.locator('.fold-button');
    const before = await folds.count();
    if (!before) return;
    const lines = await view.locator('.diff tr').count();
    await clickCenter(page, folds.first());
    if ((await folds.count()) !== before - 1) throw new Error('fold still there');
    if ((await view.locator('.diff tr').count()) <= lines) throw new Error('no lines opened');
  });
  await shot(page, where, 'picked', true);
  await step(page, where, 'project panel', mobile, async () => {
    if (!(await panel.locator('.statusbar .verdict-mark').isVisible()))
      throw new Error('the status bar does not say the tests were not run');
    if (!(await panel.locator('.panel-col code').isVisible()))
      throw new Error('no note on checking');
    if (!(await panel.locator('.panel-col .move-bars li').first().isVisible()))
      throw new Error('no changes listed');
  });

  await step(page, where, 'project files width', mobile, async () => {
    const sash = panel.locator('.project-main > .sash-x');
    if (!(await sash.isVisible())) return;
    const sidebar = panel.locator('.sidebar');
    const width = (await sidebar.boundingBox()).width;
    await drag(page, sash, 90, 0);
    if ((await sidebar.boundingBox()).width <= width) throw new Error('file list not resized');
    await sash.dblclick();
  });

  const levels = panel.locator('.levels label');
  for (let i = (await levels.count()) - 1; i >= 0; i--) {
    await step(page, where, `project level ${i}`, mobile, async () => {
      await clickCenter(page, levels.nth(i));
      await projectSettled(page);
    });
  }
  await step(page, where, 'project another mess', mobile, async () => {
    await clickCenter(page, panel.locator('.toolbar-end .quiet'));
    await projectSettled(page);
    if (!(await panel.locator('.statusbar .status-value').textContent()))
      throw new Error('nothing in the status bar');
  });
  await step(page, where, 'folder', mobile, async () => {
    await openFiles(page, panel);
    const folder = panel.locator('.row.folder').first();
    await clickCenter(page, folder);
    if ((await folder.getAttribute('aria-expanded')) !== 'false') throw new Error('not closed');
    await clickCenter(page, folder);
    if ((await folder.getAttribute('aria-expanded')) !== 'true') throw new Error('not opened');
  });
  await step(page, where, 'unchanged files', mobile, async () => {
    const toggle = panel.locator('.files-foot .check');
    const unchanged = panel.locator('.row[data-status="unchanged"]');
    await openFiles(page, panel);
    if (!(await toggle.isVisible())) return;
    const shown = Number(/\d+/.exec(await toggle.textContent())?.[0]);
    await clickCenter(page, toggle);
    if ((await unchanged.count()) !== shown) throw new Error(`${shown} promised`);
    await clickCenter(page, unchanged.first());
    if ((await view.locator('.diff').getAttribute('data-layout')) !== 'single')
      throw new Error('unchanged file not shown as it is');
    await openFiles(page, panel);
    await clickCenter(page, toggle);
    if ((await unchanged.count()) !== 0) throw new Error('unchanged files still listed');
    if (!(await panel.locator('.row[aria-current]').isVisible())) throw new Error('none shown');
  });
  await shot(page, where, 'unchanged');
  await step(page, where, 'list keyboard', mobile, async () => {
    const current = panel.locator('.row[aria-current]');
    const before = await current.getAttribute('title');
    await openFiles(page, panel);
    await current.focus();
    // Folders are passed over by the arrow keys without being shown.
    for (let i = 0; i < 6 && (await current.getAttribute('title')) === before; i++)
      await page.keyboard.press('ArrowDown');
    if ((await current.getAttribute('title')) === before) throw new Error('ArrowDown did not move');
    if (!(await page.evaluate(() => document.activeElement?.matches('.row[aria-current]'))))
      throw new Error('focus left the list');
  });
  await step(page, where, 'tabs keyboard', mobile, async () => {
    await page.locator('#tab-project').focus();
    await page.keyboard.press('ArrowLeft');
    if (!(await page.locator('#panel-snippet').isVisible()) || (await panel.isVisible()))
      throw new Error('ArrowLeft did not open the snippet mode');
    await page.keyboard.press('ArrowRight');
    if (!(await panel.isVisible()) || !page.url().endsWith('#project'))
      throw new Error('ArrowRight did not open the project mode');
  });
  await step(page, where, 'open zip', mobile, async () => {
    const zip = zipSync(
      Object.fromEntries(Object.entries(DEMO).map(([p, t]) => [`demo/${p}`, strToU8(t)])),
    );
    await panel
      .locator('input[accept*="zip"]')
      .setInputFiles({ name: 'demo.zip', mimeType: 'application/zip', buffer: Buffer.from(zip) });
    await name.filter({ hasText: /^demo$/ }).waitFor({ timeout: 10_000 });
    await projectSettled(page);
    const listed = await files.count();
    const toggle = panel.locator('.files-foot .check');
    const hidden = (await toggle.isVisible())
      ? Number(/\d+/.exec(await toggle.textContent())?.[0])
      : 0;
    if (listed + hidden !== Object.keys(DEMO).length)
      throw new Error(`${listed} listed and ${hidden} unchanged for the zip`);
  });
  await step(page, where, 'download', mobile, async () => {
    const [download] = await Promise.all([
      page.waitForEvent('download', { timeout: 15_000 }),
      clickCenter(page, panel.locator('.go')),
    ]);
    if (download.suggestedFilename() !== 'demo-refuctored.zip')
      throw new Error(`downloaded ${download.suggestedFilename()}`);
    const names = Object.keys(unzipSync(readFileSync(await download.path())));
    if (
      !names.includes('demo-refuctored/package.json') ||
      names.some((n) => !n.startsWith('demo-refuctored/'))
    )
      throw new Error(`zip holds ${names.join(', ')}`);
  });
  await step(page, where, 'open Python zip', mobile, async () => {
    const zip = zipSync(
      Object.fromEntries(Object.entries(PY_DEMO).map(([p, t]) => [`pyshop/${p}`, strToU8(t)])),
    );
    await panel
      .locator('input[accept*="zip"]')
      .setInputFiles({ name: 'pyshop.zip', mimeType: 'application/zip', buffer: Buffer.from(zip) });
    await name.filter({ hasText: /^pyshop$/ }).waitFor({ timeout: 30_000 });
    await projectSettled(page);
    const command = await panel.locator('.verdict code').textContent();
    if (command !== '--test auto') throw new Error(`the panel names ${command}`);
  });
  await shot(page, where, 'python');
  await step(page, where, 'open Go zip', mobile, async () => {
    const zip = zipSync(
      Object.fromEntries(Object.entries(GO_DEMO).map(([p, t]) => [`goshop/${p}`, strToU8(t)])),
    );
    await panel
      .locator('input[accept*="zip"]')
      .setInputFiles({ name: 'goshop.zip', mimeType: 'application/zip', buffer: Buffer.from(zip) });
    await name.filter({ hasText: /^goshop$/ }).waitFor({ timeout: 30_000 });
    await projectSettled(page);
    const command = await panel.locator('.verdict code').textContent();
    if (command !== '--test auto') throw new Error(`the panel names ${command}`);
    await clickCenter(page, panel.locator('.row[data-status="modified"]').first());
    if ((await view.locator('.diff .tk-kw').count()) === 0) throw new Error('Go not coloured');
  });
  await shot(page, where, 'go');
  await step(page, where, 'open folder', mobile, async () => {
    await panel.locator('input[webkitdirectory]').setInputFiles(FOLDER);
    await name.filter({ hasText: 'folder-demo' }).waitFor({ timeout: 10_000 });
    await projectSettled(page);
  });
  await step(page, where, 'broken zip', mobile, async () => {
    await panel.locator('input[accept*="zip"]').setInputFiles({
      name: 'broken.zip',
      mimeType: 'application/zip',
      buffer: Buffer.from('not a zip at all'),
    });
    await panel.locator('.hint').filter({ hasText: words.notZip }).waitFor({ timeout: 10_000 });
    // Still listed, if folded away on one column.
    if (!(await panel.locator('.row[aria-current]').count())) throw new Error('result gone');
  });
  await shot(page, where, 'broken-zip');
  await step(page, where, 'too much Python', mobile, async () => {
    // A little over the 512 KB of Python the page takes.
    const zip = zipSync({ 'big/big.py': strToU8(`${'# '.repeat(40)}\n`.repeat(6600)) });
    await panel
      .locator('input[accept*="zip"]')
      .setInputFiles({ name: 'big.zip', mimeType: 'application/zip', buffer: Buffer.from(zip) });
    await panel
      .locator('.hint')
      .filter({ hasText: words.tooMuchPython(512) })
      .waitFor({ timeout: 10_000 });
    // Still listed, if folded away on one column.
    if (!(await panel.locator('.row[aria-current]').count())) throw new Error('result gone');
  });
  await shot(page, where, 'too-much-python');
}

/** Drags a sash from its middle by dx, dy. */
async function drag(page, sash, dx, dy) {
  const box = await sash.boundingBox();
  const x = box.x + box.width / 2;
  const y = box.y + box.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + dx, y + dy, { steps: 6 });
  await page.mouse.up();
}

/** Opens the file list where one column folds it into its head; opening a file folds it again. */
async function openFiles(page, panel) {
  const toggle = panel.locator('.files-toggle');
  if ((await toggle.isVisible()) && (await toggle.getAttribute('aria-expanded')) === 'false')
    await clickCenter(page, toggle);
}

async function clickCenter(page, locator) {
  await locator.scrollIntoViewIfNeeded();
  const box = await locator.boundingBox();
  if (!box) throw new Error('no box');
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
}

async function step(page, at, name, mobile, run) {
  const where = `${at} ${name}`;
  try {
    await run();
    const m = await page.evaluate(measure, { mobile, minTap: MIN_TAP });
    if (m.problems.length) fail(where, 'layout', m.problems);
    else pass(where, 'layout');
    return m;
  } catch (error) {
    fail(where, 'step', String(error).split('\n')[0]);
    return undefined;
  }
}

/**
 * Pages being shot. For a screenshot Playwright adds a style of its own to the page, which WebKit
 * holds to the page's content policy and refuses, saying so on the console: that is the audit's,
 * not the page's.
 */
const shooting = new WeakSet();

async function shot(page, at, label, fullPage = false) {
  const file = `${at.replace(/ /g, '_')}_${label}.png`;
  shooting.add(page);
  try {
    await page.screenshot({ path: join(OUT, file), fullPage });
  } finally {
    shooting.delete(page);
  }
  shots.push({ at, label, file });
}

/** The snippet mode, every step. */
async function snippetFlow(page, at, L, mobile) {
  await step(page, at, 'first result', mobile, async () => {
    await page.goto(BASE + L.path);
    await settled(page);
  });
  await shot(page, at, 'first');

  const levels = page.locator('.levels label');
  const count = await levels.count();
  for (let i = count - 1; i >= 0; i--) {
    const m = await step(page, at, `level ${i}`, mobile, async () => {
      await clickCenter(page, levels.nth(i));
      await settled(page);
    });
    if (m && (m.verdict !== 'pass' || m.paneState !== 'done' || m.resultLength === 0)) {
      const { verdict, paneState, resultLength } = m;
      fail(`${at} level ${i}`, 'result', { verdict, paneState, resultLength });
    }
  }
  await step(page, at, 'another mess', mobile, async () => {
    await clickCenter(page, page.locator('#again'));
    await settled(page);
  });
  await step(page, at, 'copy', mobile, async () => {
    await clickCenter(page, page.locator('#copy'));
    await page.locator('#status').filter({ hasText: L.strings.copied }).waitFor({ timeout: 3000 });
  });
  await step(page, at, 'summary and details', mobile, async () => {
    for (const id of ['#verdict-short', '#score', '#grade', '#lines', '#verdict'])
      if (!(await page.locator(id).isVisible())) throw new Error(`${id} not shown`);
    for (const id of ['#moves', '#metrics'])
      if (!(await page.locator(`${id} li`).first().isVisible())) throw new Error(`${id} empty`);
  });
  await shot(page, at, 'panel', true);
  await step(page, at, 'fold panel', mobile, async () => {
    const toggle = page.locator('#panel-snippet .panel-toggle');
    // Phones keep the panel open.
    if (!(await toggle.isVisible())) return;
    await clickCenter(page, toggle);
    if ((await toggle.getAttribute('aria-expanded')) !== 'false') throw new Error('not folded');
    if (await page.locator('#metrics').isVisible()) throw new Error('still showing');
    await clickCenter(page, toggle);
    if (!(await page.locator('#metrics').isVisible())) throw new Error('not opened again');
  });
  await step(page, at, 'resize', mobile, async () => {
    const split = page.locator('#sash-editors');
    // Phones stack the parts and have no sashes.
    if (!(await split.isVisible())) return;
    const first = page.locator('#panel-snippet .editors > .group').first();
    const panelBox = page.locator('#panel-snippet .panel');
    const width = (await first.boundingBox()).width;
    const height = (await panelBox.boundingBox()).height;
    await drag(page, split, -160, 0);
    await drag(page, page.locator('#panel-snippet > .sash-y'), 0, -80);
    if ((await first.boundingBox()).width >= width) throw new Error('editors not resized');
    if ((await panelBox.boundingBox()).height <= height) throw new Error('panel not resized');
  });
  await shot(page, at, 'resized', true);
  await step(page, at, 'resize back', mobile, async () => {
    const split = page.locator('#sash-editors');
    if (!(await split.isVisible())) return;
    await split.dblclick();
    await page.locator('#panel-snippet > .sash-y').dblclick();
  });
  await step(page, at, 'diff tab', mobile, async () => {
    await clickCenter(page, page.locator('#tab-diff'));
    const table = page.locator('#diff .diff');
    await table.locator('td.c.add').first().waitFor({ timeout: 10_000 });
    if (await page.locator('#viewer').isVisible()) throw new Error('code still shown');
    const drawn = await table.textContent();
    await clickCenter(page, page.locator('#again'));
    await settled(page);
    await page.waitForFunction(
      (before) => document.querySelector('#diff .diff')?.textContent !== before,
      drawn,
      { timeout: 10_000 },
    );
  });
  await shot(page, at, 'diff');
  await step(page, at, 'result tabs keyboard', mobile, async () => {
    await page.locator('#tab-diff').focus();
    await page.keyboard.press('ArrowLeft');
    if (!(await page.locator('#viewer').isVisible())) throw new Error('code not shown');
    if (!(await page.evaluate(() => document.activeElement?.id === 'tab-result')))
      throw new Error('focus did not follow');
  });
  await step(page, at, 'example', mobile, async () => {
    const options = await page
      .locator('#example option')
      .evaluateAll((o) => o.map((x) => x.value).filter(Boolean));
    const before = await page.locator('#source').inputValue();
    await page.locator('#example').selectOption(options[options.length - 1]);
    // Python's examples show a moment after they are picked, once the page has fetched them.
    await page.waitForFunction(
      (code) => document.getElementById('source')?.value !== code,
      before,
      { timeout: 5000 },
    );
    await settled(page);
  });
  await step(page, at, 'syntax error', mobile, async () => {
    await page.locator('#source').fill('const broken = ;');
    await clickCenter(page, page.locator('#go'));
    await page.locator('#hint').filter({ hasText: L.syntax }).waitFor({ timeout: 5000 });
  });
  await shot(page, at, 'syntax');
  await step(page, at, 'empty', mobile, async () => {
    await page.locator('#source').fill('');
    await clickCenter(page, page.locator('#go'));
    await page.locator('#hint').filter({ hasText: L.strings.empty }).waitFor({ timeout: 3000 });
  });
  await step(page, at, 'keyboard focus ring', mobile, async () => {
    await page.locator('#go').focus();
    await page.keyboard.press('Shift+Tab');
    await page.keyboard.press('Tab');
    const outline = await page.locator('#go').evaluate((el) => getComputedStyle(el).outlineStyle);
    if (outline === 'none') throw new Error('no focus ring on the main button');
  });
}

/** Every step at one size, in one language and colour scheme, in a fresh context. */
async function auditAt(browser, at, { lang, L, vp, scheme, phone, permissions }) {
  const context = await browser.newContext({
    viewport: { width: vp.w, height: vp.h },
    deviceScaleFactor: vp.dpr,
    isMobile: Boolean(vp.mobile),
    hasTouch: Boolean(vp.mobile),
    userAgent: vp.mobile ? phone.userAgent : undefined,
    colorScheme: scheme,
    locale: lang === 'zh' ? 'zh-CN' : 'en-US',
    permissions,
  });
  const page = await context.newPage();
  const errors = [];
  page.on('console', (msg) => {
    if (msg.type() !== 'error') return;
    if (shooting.has(page) && /^Refused to apply a stylesheet/.test(msg.text())) return;
    errors.push(msg.text());
  });
  page.on('pageerror', (e) => errors.push(String(e)));
  await snippetFlow(page, at, L, vp.mobile);
  await projectFlow(page, at, L, vp.mobile);
  if (errors.length) fail(at, 'console', errors);
  else pass(at, 'console');
  await closed(context, `${at} context`);
}

/**
 * Closes a context or a browser, or gives up after a while. On Windows a WebKit that has gone
 * away can leave its page process holding the pipe, and the close never comes back.
 */
async function closed(thing, what) {
  let timer;
  const late = new Promise((done) => {
    timer = setTimeout(() => done(true), 30_000);
  });
  const gone = thing.close().then(
    () => false,
    () => false,
  );
  if (await Promise.race([gone, late])) console.warn(`${what} did not close in 30 s; going on`);
  clearTimeout(timer);
}

mkdirSync(OUT, { recursive: true });
const FOLDER = join(OUT, 'folder-demo');
for (const [path, text] of Object.entries(DEMO)) {
  mkdirSync(join(FOLDER, path, '..'), { recursive: true });
  writeFileSync(join(FOLDER, path), text);
}

for (const engine of ENGINE_NAMES) {
  const { type, viewports, quick, phone, permissions } = ENGINES[engine];
  const browser = await type.launch();
  for (const [lang, L] of Object.entries(LANGS)) {
    const sizes = args.quick ? quick : args.size?.split(',');
    for (const vp of sizes ? viewports.filter((v) => sizes.includes(v.name)) : viewports) {
      for (const scheme of SCHEMES) {
        // Chromium's are named as they were before there were other engines.
        const at = [engine === 'chromium' ? '' : engine, lang, vp.name, scheme].filter(Boolean);
        await auditAt(browser, at.join(' '), { lang, L, vp, scheme, phone, permissions });
      }
    }
  }
  await closed(browser, engine);
}

const failed = checks.filter((c) => !c.ok);
writeFileSync(join(OUT, 'report.json'), JSON.stringify({ checks, shots }, null, 2));
const cells = shots
  .map(
    (s) =>
      `<figure><img src="${s.file}" loading="lazy"><figcaption>${s.at} ${s.label}</figcaption></figure>`,
  )
  .join('\n');
writeFileSync(
  join(OUT, 'index.html'),
  `<!doctype html><meta charset="utf-8"><title>UI audit</title><style>body{font:13px system-ui;margin:16px}figure{display:inline-block;margin:6px;vertical-align:top}img{max-width:420px;max-height:520px;border:1px solid #ccc}</style><p>${checks.length - failed.length} passed, ${failed.length} failed</p>${cells}`,
);
console.log(`${checks.length - failed.length} passed, ${failed.length} failed`);
for (const c of failed) console.log(`FAIL ${c.at}: ${c.name} ${JSON.stringify(c.detail)}`);
process.exit(failed.length ? 1 : 0);
