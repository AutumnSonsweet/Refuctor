import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { expect, type Page, test } from '@playwright/test';
import { strToU8, unzipSync, zipSync } from 'fflate';
import { GO_EXAMPLES } from '../../src/examples/go.ts';
import { ZH_STRINGS } from '../../src/ui/strings/zh.ts';
import { go, runGo } from '../helpers/go.ts';
import { GOSHOP } from '../helpers/goshop.ts';
import { removeFolder } from '../helpers/temp.ts';
import { openFiles } from './files.ts';

const zh = ZH_STRINGS;

const verdictBox = (page: Page) => page.locator('#verdict-box');
/** The Go engine and grammar, which the page fetches the first time code may be Go. */
const ENGINE = /\/assets\/(go-snippet-[\w-]{8}\.js|tree-sitter-go-[\w-]{8}\.wasm)$/;
/** The script with the Go examples' code, which the page fetches when one is picked. */
const EXAMPLES_SCRIPT = /\/assets\/go-[\w-]{8}\.js$/;

async function settled(page: Page): Promise<void> {
  await expect(verdictBox(page)).not.toHaveAttribute('data-state', /busy|idle/, {
    timeout: 60_000,
  });
}

/** Every URL the page and its workers ask for. */
function watchRequests(page: Page): string[] {
  const urls: string[] = [];
  page.context().on('request', (request) => urls.push(request.url()));
  return urls;
}

test('JavaScript alone never fetches anything of Go', async ({ page }) => {
  const urls = watchRequests(page);
  await page.goto('./');
  await settled(page);
  await page.locator('#example').selectOption('typescript/orders');
  await settled(page);
  expect(urls.filter((url) => ENGINE.test(url) || EXAMPLES_SCRIPT.test(url))).toEqual([]);
});

test('a Go example is messed up, coloured as Go, and its tests skipped', async ({ page }) => {
  const urls = watchRequests(page);
  await page.goto('./');
  await settled(page);
  for (const example of GO_EXAMPLES) {
    await page.locator('#example').selectOption(`go/${example.id}`);
    await expect(page.locator('#source')).toHaveValue(example.code);
    await settled(page);
    await expect(verdictBox(page), example.id).toHaveAttribute('data-state', 'skip');
    await expect(page.locator('#verdict')).toContainText(zh.verdict.unverifiable.compiled);
    await expect(page.locator('#result')).toContainText('package main');
    expect(await page.locator('#result').textContent()).not.toBe(example.code);
  }
  await expect(page.locator('#source-paint .tk-kw').first()).toHaveText('package');
  await expect(page.locator('#score')).not.toBeEmpty();
  expect(urls.filter((url) => EXAMPLES_SCRIPT.test(url))).toHaveLength(1);
});

test('Go pasted in is read as Go, and Go without its package clause is not', async ({ page }) => {
  await page.goto('./');
  await settled(page);
  const source = page.locator('#source');
  await source.fill('// Command hi says hi.\npackage main\n\nfunc main() {\n\tprintln("hi")\n}\n');
  await page.locator('#go').click();
  await settled(page);
  await expect(page.locator('#language option[value="auto"]')).toHaveText(zh.language.auto('Go'));
  await expect(verdictBox(page)).toHaveAttribute('data-state', 'skip');

  await source.fill('func main() {\n\tprintln("hi")\n}\n');
  await page.locator('#go').click();
  await expect(page.locator('#hint')).toContainText(
    zh.language.supported(['JavaScript', 'TypeScript', 'Python', 'Go']),
  );
});

const panel = (page: Page) => page.locator('#panel-project');

test('messes up a Go project, names the command for its tests, and it still builds and passes them', async ({
  page,
}, testInfo) => {
  // The go command checks the download in one browser only: the page makes the same in each.
  const checking = go !== undefined && testInfo.project.name === 'desktop';
  // Vetting, testing and running the copy take a minute on a busy machine.
  if (checking) test.slow();
  const errors: string[] = [];
  page.on('console', (message) => {
    if (message.type() === 'error') errors.push(message.text());
  });
  page.on('pageerror', (error) => errors.push(String(error)));
  await page.goto('./#project');
  await expect(panel(page).locator('.row[aria-current]')).toBeAttached({ timeout: 30_000 });
  const files = Object.fromEntries(GOSHOP.map((f) => [`goshop/${f.path}`, strToU8(f.code)]));
  await panel(page)
    .locator('input[accept*="zip"]')
    .setInputFiles({
      name: 'goshop.zip',
      mimeType: 'application/zip',
      buffer: Buffer.from(zipSync(files)),
    });
  await expect(panel(page).locator('.project-name')).toHaveText('goshop');
  await expect(panel(page)).not.toHaveAttribute('data-state', /.+/, { timeout: 30_000 });
  const { levels, levelNote, levelNotes } = zh;
  const note = levelNote(levels.legacy.name, levelNotes.go?.legacy ?? '');
  await expect(panel(page).getByText(note)).toHaveCount(1);
  // It has Go tests, which the command line runs with --test auto.
  await expect(panel(page).locator('.panel-col code')).toHaveText('--test auto');
  const changed = panel(page).locator('.file-list .row[data-status="modified"]');
  expect(await changed.count()).toBeGreaterThan(3);
  await expect(
    (await openFiles(panel(page))).locator('.row[data-status="modified"]').first(),
  ).toBeVisible();

  const [file] = await Promise.all([
    page.waitForEvent('download'),
    panel(page).getByRole('button', { name: zh.project.download }).click(),
  ]);
  const out = unzipSync(readFileSync(await file.path()));
  expect(errors).toEqual([]);
  if (!checking) return;
  const dir = mkdtempSync(join(tmpdir(), 'refuctor-e2e-go-'));
  try {
    const write = (root: string, entries: [string, Uint8Array | string][]) => {
      for (const [path, bytes] of entries) {
        mkdirSync(join(root, dirname(path)), { recursive: true });
        writeFileSync(join(root, path), bytes);
      }
    };
    write(dir, Object.entries(out));
    const root = join(dir, 'goshop-refuctored');
    const original = join(dir, 'goshop');
    write(
      original,
      GOSHOP.map((f) => [f.path, f.code]),
    );
    for (const args of [
      ['vet', './...'],
      ['test', './...'],
    ]) {
      const run = runGo(args, { cwd: root });
      expect(run.status, run.stdout + run.stderr).toBe(0);
    }
    expect(runGo(['run', '.'], { cwd: root }).stdout).toBe(
      runGo(['run', '.'], { cwd: original }).stdout,
    );
  } finally {
    removeFolder(dir);
  }
});
