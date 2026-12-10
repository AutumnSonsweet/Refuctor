import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { expect, type Locator, type Page, test } from '@playwright/test';
import { strToU8, unzipSync, zipSync } from 'fflate';
import { EXAMPLE_PROJECT, EXAMPLE_PROJECT_NAME } from '../../src/examples/project.ts';
import { LANGUAGES, PROJECT_LANGUAGE_IDS } from '../../src/languages.ts';
import { ZH_STRINGS } from '../../src/ui/strings/zh.ts';
import { findPython } from '../../src/verify/python/local.ts';
import { LEDGER } from '../helpers/ledger.ts';
import { PYSHOP, PYSHOP_APP } from '../helpers/pyshop.ts';
import { removeFolder } from '../helpers/temp.ts';
import { openFiles } from './files.ts';

/** The local CPython, which runs a downloaded Python project's tests where there is one. */
const python3 = findPython();

/**
 * The environment for a child process, without the colour switches: Playwright sets FORCE_COLOR,
 * and with NO_COLOR also set where the tests started, Node warns about the two on stderr.
 */
const plainEnv = (): NodeJS.ProcessEnv =>
  Object.fromEntries(
    Object.entries(process.env).filter(([name]) => name !== 'NO_COLOR' && name !== 'FORCE_COLOR'),
  );

const words = ZH_STRINGS.project;
const panel = (page: Page) => page.locator('#panel-project');

/** Fails the test on any console error or uncaught exception. */
function watchErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on('console', (message) => {
    if (message.type() === 'error') errors.push(message.text());
  });
  page.on('pageerror', (error) => errors.push(String(error)));
  return errors;
}

/** A result is shown and no job runs. */
async function settled(page: Page): Promise<void> {
  await expect(panel(page).locator('.row[aria-current]')).toBeAttached({ timeout: 30_000 });
  await expect(panel(page)).not.toHaveAttribute('data-state', /.+/, { timeout: 30_000 });
}

async function download(page: Page): Promise<{ name: string; files: Record<string, Uint8Array> }> {
  const [file] = await Promise.all([
    page.waitForEvent('download'),
    panel(page).getByRole('button', { name: words.download }).click(),
  ]);
  return { name: file.suggestedFilename(), files: unzipSync(readFileSync(await file.path())) };
}

/** Opens every folded run of unchanged lines in the diff. */
async function unfold(page: Page): Promise<void> {
  const fold = panel(page).locator('.fold-button');
  while ((await fold.count()) > 0) await fold.first().click();
}

/**
 * The old text in the diff: the code on each row with an old line number, in either layout,
 * without what is there for screen readers.
 */
function oldText(page: Page): Promise<string> {
  return panel(page)
    .locator('.diff')
    .evaluate((diff) => {
      const split = (diff as HTMLElement).dataset.layout === 'split';
      const lines: string[] = [];
      for (const row of diff.querySelectorAll('tr:not(.fold)')) {
        const [number, next, last] = [...row.children] as HTMLElement[];
        if (number?.dataset.n === undefined) continue;
        const copy = (split ? next : last)?.cloneNode(true) as Element;
        copy.querySelector('.visually-hidden')?.remove();
        lines.push(copy.textContent ?? '');
      }
      return lines.join('\n');
    });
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

const CHANGED = ':is([data-status="modified"], [data-status="renamed"], [data-status="added"])';

test('opens the example project and shows each change as a diff', async ({ page }) => {
  const errors = watchErrors(page);
  await page.goto('./#project');
  await settled(page);
  const files = panel(page).locator('.file-list .row:not(.folder)');
  await expect(panel(page).locator('.project-name')).toHaveText(EXAMPLE_PROJECT_NAME);
  const changed = await panel(page).locator(`.file-list .row${CHANGED}`).count();
  expect(changed).toBeGreaterThan(0);
  // Only changed files are listed at first, and the first of them is shown.
  await expect(files).toHaveCount(changed);
  await expect(panel(page).locator('.statusbar')).toContainText(words.changed(changed));
  await expect(files.first()).toHaveAttribute('aria-current', 'true');
  await expect(panel(page).getByRole('button', { name: words.download })).toBeEnabled();

  // The page runs no tests here: the status bar says so, and the panel says why.
  await expect(panel(page).locator('.statusbar .verdict-mark')).toHaveText(
    ZH_STRINGS.verdictShort.skip,
  );
  await expect(panel(page).locator('.panel-col code')).toHaveText('--test');

  // The first level that moves files: a renamed file, with its old path and text on the left.
  await (await openFiles(panel(page))).locator('.row[data-status="renamed"]').first().click();
  const view = panel(page).locator('.diff-view');
  await expect(view.locator('.diff-tab')).toContainText(words.statuses.renamed);
  await expect(view.locator('.diff-letter')).toHaveText(words.letters.renamed);
  const from = (await view.locator('.diff-from').textContent()) ?? '';
  expect(Object.keys(EXAMPLE_PROJECT)).toContain(from);
  await unfold(page);
  expect(await oldText(page)).toBe(EXAMPLE_PROJECT[from]?.replace(/\n$/, ''));

  // Unified: as many red and green lines as the header counts.
  // Phones have room for one column only, and no switch.
  const layouts = view.locator('.diff-layouts');
  if (await layouts.isVisible()) await layouts.getByRole('radio', { name: words.unified }).check();
  await expect(view.locator('.diff')).toHaveAttribute('data-layout', 'unified');
  const removed = await view.locator('td.c.del').count();
  const added = await view.locator('td.c.add').count();
  await expect(view.locator('.diff-head .stat')).toHaveText(`+${added}−${removed}`);

  // A new file is all green, one column, whatever the layout.
  await (await openFiles(panel(page))).locator('.row[data-status="added"]').first().click();
  await expect(view.locator('td.c.add').first()).toBeVisible();
  await expect(view.locator('td.c.del')).toHaveCount(0);
  await expect(view.locator('.diff-layouts')).toBeHidden();

  // The files left alone, when asked for, shown as they are.
  await openFiles(panel(page));
  const toggle = panel(page).locator('.files-foot .check');
  const shown = Number(/\d+/.exec((await toggle.textContent()) ?? '')?.[0]);
  expect(shown).toBeGreaterThan(0);
  await toggle.click();
  const unchanged = panel(page).locator('.row[data-status="unchanged"]');
  await expect(unchanged).toHaveCount(shown);
  await unchanged.first().click();
  await expect(view.locator('.diff')).toHaveAttribute('data-layout', 'single');
  await expect(view.locator('td.c:is(.del, .add)')).toHaveCount(0);

  // Folders fold away.
  const folder = (await openFiles(panel(page))).locator('.row.folder').first();
  await folder.click();
  await expect(folder).toHaveAttribute('aria-expanded', 'false');
  await expect(folder.locator('xpath=following-sibling::ul')).toBeHidden();
  await folder.click();
  await expect(folder).toHaveAttribute('aria-expanded', 'true');
  expect(errors).toEqual([]);
});

test('downloads a project whose own tests still pass', async ({ page }) => {
  await page.goto('./#project');
  await settled(page);
  await panel(page)
    .getByRole('radio', { name: ZH_STRINGS.levels.summit.name })
    .check({ force: true });
  await settled(page);
  const { name, files } = await download(page);
  expect(name).toBe(`${EXAMPLE_PROJECT_NAME}-refuctored.zip`);
  const dir = mkdtempSync(join(tmpdir(), 'refuctor-e2e-'));
  try {
    for (const [path, bytes] of Object.entries(files)) {
      expect(path.startsWith(`${EXAMPLE_PROJECT_NAME}-refuctored/`)).toBe(true);
      mkdirSync(join(dir, dirname(path)), { recursive: true });
      writeFileSync(join(dir, path), bytes);
    }
    const root = join(dir, `${EXAMPLE_PROJECT_NAME}-refuctored`);
    const test = spawnSync(process.execPath, ['test/checkout.test.js'], {
      cwd: root,
      encoding: 'utf8',
      env: plainEnv(),
    });
    expect(test.stderr).toBe('');
    expect(test.status).toBe(0);
  } finally {
    removeFolder(dir);
  }
});

test('opens a zip, and keeps the result when the next one is broken', async ({ page }) => {
  await page.goto('./#project');
  await settled(page);
  const zipInput = panel(page).locator('input[accept*="zip"]');
  const zip = zipSync({
    'calc/package.json': strToU8('{ "name": "calc", "type": "module", "main": "index.js" }\n'),
    'calc/index.js': strToU8("import { add } from './add.js';\nexport const sum = add(2, 3);\n"),
    'calc/add.js': strToU8('export const add = (a, b) => a + b;\n'),
    'calc/node_modules/left-pad/index.js': strToU8('module.exports = 1;\n'),
    'calc/../../evil.js': strToU8('export {};\n'),
  });
  await zipInput.setInputFiles({
    name: 'calc-main.zip',
    mimeType: 'application/zip',
    buffer: Buffer.from(zip),
  });
  await expect(panel(page).locator('.project-name')).toHaveText('calc');
  await settled(page);
  // The file whose name leads out of the zip is left out, and the status bar says so.
  await expect(panel(page).locator('.statusbar')).toContainText(words.outside(1));
  expect((await download(page)).name).toBe('calc-refuctored.zip');

  await zipInput.setInputFiles({
    name: 'broken.zip',
    mimeType: 'application/zip',
    buffer: Buffer.from('nope'),
  });
  await expect(panel(page).locator('.hint')).toHaveText(words.notZip);
  await expect(panel(page).locator('.project-name')).toHaveText('calc');
  await expect(panel(page).locator('.row[aria-current]')).toBeAttached();

  // A zip whose file comes out other than it went in: a byte of its text changed.
  const damaged = Buffer.from(
    zipSync({ 'shop/a.js': strToU8('export const a = 1;\n') }, { level: 0 }),
  );
  damaged.write('2', damaged.indexOf('= 1;') + 2);
  await zipInput.setInputFiles({ name: 'shop.zip', mimeType: 'application/zip', buffer: damaged });
  await expect(panel(page).locator('.hint')).toHaveText(words.notZip);
  await expect(panel(page).locator('.project-name')).toHaveText('calc');
});

test('messes up a project of TypeScript alone, and says what it reads when there is no code', async ({
  page,
}) => {
  await page.goto('./#project');
  await settled(page);
  // The levels say what they add to TypeScript once there is some.
  const { levels, levelNote, levelNotes } = ZH_STRINGS;
  const legacy = panel(page).locator('.levels label').filter({ hasText: levels.legacy.name });
  await expect(legacy).toHaveAttribute('title', levels.legacy.note);
  await expect(
    panel(page).getByText(levelNote(levels.legacy.name, levels.legacy.note)),
  ).toHaveCount(1);
  const zipInput = panel(page).locator('input[accept*="zip"]');
  const files = Object.fromEntries(LEDGER.map((f) => [`ledger/${f.path}`, strToU8(f.code)]));
  await zipInput.setInputFiles({
    name: 'ledger.zip',
    mimeType: 'application/zip',
    buffer: Buffer.from(zipSync(files)),
  });
  await expect(panel(page).locator('.project-name')).toHaveText('ledger');
  await settled(page);
  const typescript = levelNotes.typescript?.legacy ?? '';
  await expect(legacy).toHaveAttribute('title', typescript);
  await expect(panel(page).getByText(levelNote(levels.legacy.name, typescript))).toHaveCount(1);
  expect(await panel(page).locator(`.file-list .row${CHANGED}`).count()).toBeGreaterThan(0);
  const { files: out } = await download(page);
  expect(new TextDecoder().decode(out['ledger-refuctored/src/legacy.d.ts'])).toBe(
    LEDGER.find((f) => f.path === 'src/legacy.d.ts')?.code,
  );

  await zipInput.setInputFiles({
    name: 'notes.zip',
    mimeType: 'application/zip',
    buffer: Buffer.from(zipSync({ 'notes/README.md': strToU8('# Notes\n') })),
  });
  await expect(panel(page).locator('.hint')).toHaveText(
    words.noScripts(PROJECT_LANGUAGE_IDS.map((id) => LANGUAGES[id].name)),
  );
});

test('messes up a Python project, names the command for its tests, and they still pass', async ({
  page,
}) => {
  const errors = watchErrors(page);
  await page.goto('./#project');
  await settled(page);
  await expect(panel(page).locator('.panel-col code')).toHaveText('--test');
  const files = Object.fromEntries(PYSHOP.map((f) => [`pyshop/${f.path}`, strToU8(f.code)]));
  await panel(page)
    .locator('input[accept*="zip"]')
    .setInputFiles({
      name: 'pyshop.zip',
      mimeType: 'application/zip',
      buffer: Buffer.from(zipSync(files)),
    });
  await expect(panel(page).locator('.project-name')).toHaveText('pyshop');
  await settled(page);
  const { levels, levelNote, levelNotes } = ZH_STRINGS;
  const python = levelNotes.python?.legacy ?? '';
  await expect(panel(page).getByText(levelNote(levels.legacy.name, python))).toHaveCount(1);
  // It has Python tests, which the command line runs with --test auto.
  await expect(panel(page).locator('.panel-col code')).toHaveText('--test auto');
  expect(await panel(page).locator(`.file-list .row${CHANGED}`).count()).toBeGreaterThan(3);
  const { files: out } = await download(page);
  const dir = mkdtempSync(join(tmpdir(), 'refuctor-e2e-'));
  try {
    for (const [path, bytes] of Object.entries(out)) {
      mkdirSync(join(dir, dirname(path)), { recursive: true });
      writeFileSync(join(dir, path), bytes);
    }
    const root = join(dir, 'pyshop-refuctored');
    expect(readFileSync(join(root, 'setup.py'), 'utf8')).toBe(
      PYSHOP.find((f) => f.path === 'setup.py')?.code,
    );
    if (python3) {
      const run = spawnSync(python3, ['-m', 'unittest', 'discover', '-q'], {
        cwd: root,
        encoding: 'utf8',
        env: { ...plainEnv(), PYTHONPATH: join(root, 'src'), PYTHONDONTWRITEBYTECODE: '1' },
      });
      expect(run.status, run.stderr).toBe(0);
    }
  } finally {
    removeFolder(dir);
  }
  expect(errors).toEqual([]);
});

test('says a file is empty where its lines would be, whether it is new or was so', async ({
  page,
}) => {
  const errors = watchErrors(page);
  await page.goto('./#project');
  await settled(page);
  // The application, not the library: a module of a packaged project keeps its place.
  const files = Object.fromEntries(PYSHOP_APP.map((f) => [`pyshop/${f.path}`, strToU8(f.code)]));
  await panel(page)
    .locator('input[accept*="zip"]')
    .setInputFiles({
      name: 'pyshop.zip',
      mimeType: 'application/zip',
      buffer: Buffer.from(zipSync(files)),
    });
  await expect(panel(page).locator('.project-name')).toHaveText('pyshop');
  await settled(page);
  const view = panel(page).locator('.diff-view');
  const note = view.locator('.diff-empty:not(.diff-working)');

  // An empty file the run left alone.
  await openFiles(panel(page));
  await panel(page).locator('.files-foot .check').click();
  await panel(page).locator('.row[title="tests/__init__.py"]').click();
  await expect(view.locator('.diff-name')).toHaveText('__init__.py');
  await expect(note).toHaveText(words.emptyFile);
  await expect(note).toBeVisible();
  await expect(view.locator('.diff tr')).toHaveCount(0);

  // A file with lines says nothing of the kind.
  await (await openFiles(panel(page))).locator(`.row${CHANGED}`).first().click();
  await expect(view.locator('td.c').first()).toBeVisible();
  await expect(note).toBeHidden();

  // A package a module moved into: its __init__.py is new and empty. Not every seed moves one.
  const made = panel(page).locator('.row[data-status="added"][title$="/__init__.py"]');
  for (let tries = 0; tries < 8 && (await made.count()) === 0; tries++) {
    await panel(page).getByRole('button', { name: words.again }).click();
    await settled(page);
  }
  await openFiles(panel(page));
  await made.first().click();
  await expect(view.locator('.diff-tab')).toContainText(words.statuses.added);
  await expect(note).toHaveText(words.emptyFile);
  await expect(note).toBeVisible();
  await expect(view.locator('.diff tr')).toHaveCount(0);
  expect(errors).toEqual([]);
});

/**
 * Has the engine worker hand back the file at `path`, of `lines` lines, emptied. Neither engine
 * leaves a file with nothing in it, but the page must say so where it shows when one does.
 */
async function emptiedByTheRun(page: Page, path: string, lines: number): Promise<void> {
  await page.addInitScript(
    ({ path, lines }) => {
      type Run = {
        result: { files: { path: string; from?: string }[] };
        lines: Record<string, unknown>;
      };
      const emptied = (data: { ok?: boolean; value?: Run }) => {
        const run = data.ok ? data.value : undefined;
        if (!run?.result?.files) return data;
        const files = run.result.files.filter((f) => f.path !== path && f.from !== path);
        files.push({ status: 'modified', path, code: '' } as (typeof files)[number]);
        files.sort((a, b) => (a.path < b.path ? -1 : 1));
        const changed = { ...run.lines, [path]: { added: 0, removed: lines } };
        return { ...data, value: { ...run, result: { ...run.result, files }, lines: changed } };
      };
      const handler = Object.getOwnPropertyDescriptor(Worker.prototype, 'onmessage');
      const Native = Worker;
      window.Worker = class extends Native {
        constructor(url: string | URL, options?: WorkerOptions) {
          super(url, options);
          if (!handler?.set || !String(url).includes('engine.worker')) return;
          const set = handler.set;
          Object.defineProperty(this, 'onmessage', {
            set(listen: (event: { data: unknown }) => void) {
              set.call(this, (event: MessageEvent) => listen({ data: emptied(event.data) }));
            },
          });
        }
      };
    },
    { path, lines },
  );
}

test('says a file the run left empty is so by its path, without a scroll past its lines', async ({
  page,
}) => {
  const errors = watchErrors(page);
  const lines = 160;
  await emptiedByTheRun(page, 'src/long.js', lines);
  await page.goto('./#project');
  await settled(page);
  const code = Array.from({ length: lines }, (_, i) => `export const line${i} = ${i};`);
  const files = {
    'long/package.json': strToU8('{ "name": "long", "main": "src/long.js" }\n'),
    'long/src/long.js': strToU8(`${code.join('\n')}\n`),
  };
  await panel(page)
    .locator('input[accept*="zip"]')
    .setInputFiles({
      name: 'long.zip',
      mimeType: 'application/zip',
      buffer: Buffer.from(zipSync(files)),
    });
  await expect(panel(page).locator('.project-name')).toHaveText('long');
  await settled(page);
  await (await openFiles(panel(page))).locator('.row[title="src/long.js"]').click();
  const view = panel(page).locator('.diff-view');
  await expect(view.locator('.diff-name')).toHaveText('long.js');
  // Its lines, all of them removed, run past the view.
  await expect(view.locator('td.c').first()).toBeVisible();
  await expect(view.locator('.diff-empty:not(.diff-working)')).toBeHidden();
  const note = view.locator('.diff-emptied:not(:empty)');
  await expect(note).toHaveCount(1);
  await expect(note).toHaveText(words.emptyFile);
  await expect(note).toBeInViewport();
  await expect(view.locator('.crumbs')).toContainText(words.emptyFile);
  // It stays as the lines scroll.
  await view.locator('.diff-body').evaluate((body) => {
    body.scrollTop = body.scrollHeight;
  });
  await expect(note).toBeInViewport();
  // The next file shown says nothing of it.
  await openFiles(panel(page));
  await panel(page).getByRole('checkbox').check();
  await panel(page).locator('.row[title="package.json"]').click();
  await expect(view.locator('.diff-name')).toHaveText('package.json');
  await expect(note).toHaveCount(0);
  expect(errors).toEqual([]);
});

test('folding the folder of the file shown keeps the file list in the tab order', async ({
  page,
}) => {
  await page.goto('./#project');
  await settled(page);
  const list = await openFiles(panel(page));
  const shown = list.locator('.row[aria-current]');
  await expect(shown).toHaveAttribute('tabindex', '0');
  // The folder it is in, folded with the mouse: the one tab stop of the list moves onto it.
  const folder = list.locator('li:has(.row[aria-current]) > .row.folder').last();
  await folder.click();
  await expect(shown).toBeHidden();
  await expect(list.locator('[tabindex="0"]')).toHaveCount(1);
  await expect(folder).toHaveAttribute('tabindex', '0');
});

test('the rows of the file list are plain boxes, named in words for a screen reader', async ({
  page,
}) => {
  await page.goto('./#project');
  await settled(page);
  const list = await openFiles(panel(page));
  // Anything positioned, turned or clipped is laid out and hit apart from the rest: thousands of
  // rows of such things make every click and pointer move on the list slow.
  const apart = await list.evaluate((root) =>
    [...root.querySelectorAll('*')].flatMap((el) =>
      [getComputedStyle(el), getComputedStyle(el, '::before'), getComputedStyle(el, '::after')]
        .filter(
          (style) =>
            style.position !== 'static' || style.transform !== 'none' || style.clipPath !== 'none',
        )
        .map(() => el.outerHTML.slice(0, 80)),
    ),
  );
  expect(apart).toEqual([]);
  const shown = list.locator('.row[aria-current]');
  const path = (await shown.getAttribute('title')) ?? '';
  const status = (await shown.getAttribute('data-status')) as keyof typeof words.statuses;
  await expect(shown).toHaveAccessibleName(`${path} ${words.statuses[status]}`);
  // A tree as ARIA has it: its items at their levels, folders open or shut.
  const tree = page.getByRole('tree', { name: words.files });
  await expect(
    tree.getByRole('treeitem', { name: `${path} ${words.statuses[status]}` }),
  ).toBeVisible();
  const folder = tree.getByRole('treeitem', { expanded: true }).first();
  await expect(folder).toHaveAttribute('aria-level', '1');
  await expect(folder).toHaveAccessibleName(/\S/);
  const inside = folder.locator(
    'xpath=following-sibling::ul[@role="group"]/li/*[@role="treeitem"]',
  );
  await expect(inside.first()).toHaveAttribute('aria-level', '2');
});

test('a level picked while a project opens applies to that project', async ({ page }) => {
  await page.goto('./#project');
  await settled(page);
  // Large enough that the engine is still at it when the level changes.
  const count = 150;
  const files: Record<string, Uint8Array> = {
    'calc/index.js': strToU8(
      Array.from({ length: count }, (_, i) => `export { f${i} } from './lib/f${i}.js';\n`).join(''),
    ),
  };
  for (let i = 0; i < count; i++) {
    files[`calc/lib/f${i}.js`] = strToU8(
      `export function f${i}(a, b) {\n  if (a > b) {\n    return a - b + ${i};\n  }\n  return a + b;\n}\n`,
    );
  }
  await panel(page)
    .locator('input[accept*="zip"]')
    .setInputFiles({
      name: 'calc.zip',
      mimeType: 'application/zip',
      buffer: Buffer.from(zipSync(files)),
    });
  const intern = panel(page).getByRole('radio', { name: ZH_STRINGS.levels.intern.name });
  // The levels wait while the zip is read, and come back while the engine works on it.
  await expect(intern).toBeEnabled();
  await expect(panel(page).locator('.project-main')).toHaveAttribute('aria-busy', 'true');
  await intern.check({ force: true });
  await settled(page);
  await expect(panel(page).locator('.project-name')).toHaveText('calc');
  await expect(intern).toBeChecked();
  // Intern only renames and comments: nothing moves or appears.
  await expect(
    panel(page).locator('.row:is([data-status="renamed"], [data-status="added"])'),
  ).toHaveCount(0);
});

test('keeps the mode in the address and in the link to the other language', async ({ page }) => {
  await page.goto('./');
  await page.getByRole('tab', { name: '项目', exact: true }).click();
  await expect(page).toHaveURL(/#project$/);
  await expect(page.locator('.lang-switch')).toHaveAttribute('href', /en\/#project$/);
  await settled(page);
  await page.locator('.lang-switch').click();
  await expect(page.getByRole('tab', { name: 'Project', exact: true })).toHaveAttribute(
    'aria-selected',
    'true',
  );
  await expect(page.locator('#panel-project')).toBeVisible();
  await page.getByRole('tab', { name: 'File', exact: true }).click();
  await expect(page).not.toHaveURL(/#project/);
  await expect(page.locator('#panel-snippet')).toBeVisible();
  // A hash typed with the page open, or a link to it, switches too.
  await page.evaluate(() => {
    location.hash = '#project';
  });
  await expect(page.locator('#panel-project')).toBeVisible();
  await expect(page.getByRole('tab', { name: 'Project', exact: true })).toHaveAttribute(
    'aria-selected',
    'true',
  );
});

test('opened on the project mode, runs the example file only once the file mode shows', async ({
  page,
}) => {
  await page.addInitScript(() => {
    const post = Worker.prototype.postMessage;
    const seen = window as unknown as { refuctors: number };
    seen.refuctors = 0;
    Worker.prototype.postMessage = function (
      this: Worker,
      ...args: Parameters<Worker['postMessage']>
    ) {
      if ((args[0] as { method?: string } | undefined)?.method === 'refuctor') seen.refuctors++;
      return post.apply(this, args);
    } as Worker['postMessage'];
  });
  const refuctors = () =>
    page.evaluate(() => (window as unknown as { refuctors: number }).refuctors);
  await page.goto('./#project');
  await settled(page);
  expect(await refuctors()).toBe(0);
  await page.getByRole('tab', { name: '文件', exact: true }).click();
  await expect(page.locator('#result')).not.toBeEmpty({ timeout: 20_000 });
  expect(await refuctors()).toBe(1);
});

test('on a phone the file list folds into a line that says what changed, and steps go from file to file', async ({
  page,
  isMobile,
}) => {
  await page.goto('./#project');
  await settled(page);
  const list = panel(page).locator('.file-list');
  const toggle = panel(page).locator('.files-toggle');
  const view = panel(page).locator('.diff-view');
  const previous = view.getByRole('button', { name: words.previousFile });
  const next = view.getByRole('button', { name: words.nextFile });
  if (!isMobile) {
    // Beside the diff the list is always open, with nothing to fold it and no steps.
    await expect(list.locator('.row[aria-current]')).toBeVisible();
    await expect(toggle).toBeHidden();
    await expect(previous).toBeHidden();
    await expect(next).toBeHidden();
    return;
  }
  const changed = await list.locator(`.row${CHANGED}`).count();
  const head = panel(page).locator('.sidebar-head');
  await expect(head).toContainText(EXAMPLE_PROJECT_NAME);
  await expect(toggle).toHaveText(words.changed(changed));
  await expect(toggle).toHaveAttribute('aria-expanded', 'false');
  await expect(list).toBeHidden();
  expect((await head.boundingBox())?.height).toBeGreaterThanOrEqual(24);

  // The whole line opens it, the project's name too.
  const name = await panel(page).locator('.project-name').boundingBox();
  if (!name) throw new Error('no name');
  await page.mouse.click(name.x + 4, name.y + name.height / 2);
  await expect(toggle).toHaveAttribute('aria-expanded', 'true');
  await expect(list.locator('.row[aria-current]')).toBeVisible();

  // A file opened from it folds it away and brings its diff into sight.
  const files = list.locator('.row:not(.folder)');
  const paths = await files.evaluateAll((rows) => rows.map((r) => r.getAttribute('title') ?? ''));
  const nameOf = (at: number) => paths[at]?.slice(paths[at].lastIndexOf('/') + 1) ?? '';
  await files.nth(2).click();
  await expect(toggle).toHaveAttribute('aria-expanded', 'false');
  await expect(list).toBeHidden();
  await expect(view.locator('.diff-name')).toHaveText(nameOf(2));
  await expect(view.locator('.diff-head')).toBeInViewport();

  // The steps beside its tab, big enough for a finger, go through the files in the list's order.
  for (const button of [previous, next]) {
    const box = await button.boundingBox();
    expect(Math.min(box?.width ?? 0, box?.height ?? 0)).toBeGreaterThanOrEqual(24);
  }
  await next.click();
  await expect(view.locator('.diff-name')).toHaveText(nameOf(3));
  await previous.click();
  await previous.click();
  await expect(view.locator('.diff-name')).toHaveText(nameOf(1));
  await previous.click();
  await expect(view.locator('.diff-name')).toHaveText(nameOf(0));
  await expect(previous).toBeDisabled();
  await expect(next).toBeEnabled();

  // The arrow keys go through the list and leave it open; Enter opens the file and folds it.
  await toggle.click();
  await list.locator('.row[aria-current]').focus();
  await page.keyboard.press('ArrowDown');
  await expect(view.locator('.diff-name')).toHaveText(nameOf(1));
  await expect(toggle).toHaveAttribute('aria-expanded', 'true');
  await page.keyboard.press('Enter');
  await expect(toggle).toHaveAttribute('aria-expanded', 'false');
  await expect(toggle).toBeFocused();
});

test('the file list is as wide as it was left', async ({ page, isMobile }) => {
  test.skip(isMobile, 'Phones put the files over the diff, with no sash.');
  await page.goto('./#project');
  await settled(page);
  const sidebar = panel(page).locator('.sidebar');
  const width = async () => (await sidebar.boundingBox())?.width ?? 0;
  const sash = panel(page).getByRole('separator', { name: words.resizeFiles });
  const before = await width();
  await drag(page, sash, 80, 0);
  expect(await width()).toBeCloseTo(before + 80, -1);
  await page.reload();
  await settled(page);
  expect(await width()).toBeCloseTo(before + 80, -1);
  await sash.dblclick();
  expect(await width()).toBeCloseTo(before, -1);
});
