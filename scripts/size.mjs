// Fails when the build grows past its budgets, all measured gzipped.
//
// The page budget covers what each page loads before it runs: its entry script and everything it
// modulepreloads. Workers, wasm, diffs and the project mode load afterwards, and have budgets of
// their own.
import { readdirSync, readFileSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import { PYODIDE_FILES, PYODIDE_FOLDER } from '../src/workers/pyodide.ts';
import { BASE } from '../vite.config.ts';

const PAGES = ['dist/index.html', 'dist/en/index.html'];
const PAGE_BUDGET = 30 * 1024;
const LAZY_BUDGETS = [
  // The worker grows by some 17 KB when the build no longer leaves out the parts of @babel/types
  // the engine does not call (vite.config.ts). 210 KB: a project's Go is read here before the Go
  // engine loads (engine/go/layout.ts: what the go command builds, what //go:embed reaches), and
  // the tuning table holds the Go transforms' odds. 216 KB: the intern level edits the original
  // text in place (engine/print-edits.ts) rather than printing it again.
  { name: 'engine worker (Babel)', pattern: /^engine\.worker-.*\.js$/, budget: 216 * 1024 },
  {
    name: 'score worker, tree-sitter and the JavaScript grammar',
    pattern: /^(score\.worker-.*\.js|tree-sitter(-javascript)?-[\w-]{8}\.wasm)$/,
    budget: 200 * 1024,
  },
  {
    name: 'TypeScript grammar, fetched the first time TypeScript is scored',
    pattern: /^tree-sitter-typescript-[\w-]{8}\.wasm$/,
    budget: 220 * 1024,
  },
  { name: 'sandbox worker', pattern: /^sandbox\.worker-.*\.js$/, budget: 10 * 1024 },
  {
    name: 'tree-sitter in the engine worker, and what the engines that read with it share (Python, Go)',
    pattern: /^tree-sitter-[\w-]{8}\.js$/,
    budget: 20 * 1024,
  },
  {
    name: 'Python engine in the engine worker, loaded the first time code may be Python',
    pattern: /^python-snippet-[\w-]{8}\.js$/,
    budget: 55 * 1024,
  },
  {
    name: 'Python grammar, fetched the first time Python is read or scored',
    pattern: /^tree-sitter-python-[\w-]{8}\.wasm$/,
    budget: 80 * 1024,
  },
  {
    name: 'Go engine in the engine worker, loaded the first time code may be Go',
    pattern: /^go-snippet-[\w-]{8}\.js$/,
    budget: 25 * 1024,
  },
  {
    name: 'Go grammar, fetched the first time Go is read or scored',
    pattern: /^tree-sitter-go-[\w-]{8}\.wasm$/,
    budget: 60 * 1024,
  },
  {
    name: 'Python worker (Pyodide host and runner) and its handle on the page, loaded the first time Python is tested',
    pattern: /^(python\.worker|python-host)-.*\.js$/,
    // 20 KB: it locks the page's storage away from the code under test (workers/storage-lock.ts).
    budget: 20 * 1024,
  },
  {
    name: 'Python examples on the page, fetched the first time one is picked',
    pattern: /^python-[\w-]{8}\.js$/,
    budget: 4 * 1024,
  },
  {
    name: 'Go examples on the page, fetched the first time one is picked',
    pattern: /^go-[\w-]{8}\.js$/,
    budget: 4 * 1024,
  },
  {
    name: 'project mode on the page (folders, zips, .gitignore)',
    pattern: /^project-.*\.(js|css)$/,
    budget: 16 * 1024,
  },
  {
    name: 'diffs on the page (the project mode, the diff tab of a snippet)',
    pattern: /^diff-view-.*\.(js|css)$/,
    budget: 9 * 1024,
  },
  {
    name: 'diff worker (line diff, word marks, colours), loaded the first time a big diff is shown',
    pattern: /^diff\.worker-.*\.js$/,
    budget: 6 * 1024,
  },
  {
    name: 'project mode in the engine worker (zip, .gitignore)',
    pattern: /^(web-project|zip|gitignore)-.*\.js$/,
    budget: 16 * 1024,
  },
];

const kb = (n) => `${(n / 1024).toFixed(1)} KB`;
const gz = (file) => gzipSync(readFileSync(file), { level: 9 }).length;

/** The scripts a page asks for before it runs: entry and modulepreloads. */
function scriptsOf(page) {
  const html = readFileSync(page, 'utf8');
  const urls = [
    ...html.matchAll(/<script[^>]*type="module"[^>]*src="([^"]+)"/g),
    ...html.matchAll(/<link[^>]*rel="modulepreload"[^>]*href="([^"]+)"/g),
  ].map((m) => m[1]);
  return [...new Set(urls)].map((url) => `dist/${url.replace(BASE, '')}`);
}

let failed = false;
function check(label, files, budget) {
  let total = 0;
  console.log(label);
  for (const file of files) {
    const size = gz(file);
    total += size;
    console.log(`  ${file}  ${kb(size)}`);
  }
  const over = total > budget || files.length === 0;
  failed ||= over;
  console.log(`  total ${kb(total)}, budget ${kb(budget)}${over ? '  OVER BUDGET' : ''}`);
}

for (const page of PAGES) check(page, scriptsOf(page), PAGE_BUDGET);
const assets = readdirSync('dist/assets');
// The stylesheet both pages wait for before they show, named in vite.config.ts.
check(
  "the pages' styles",
  assets.filter((f) => /^app-[\w-]{8}\.css$/.test(f)).map((f) => `dist/assets/${f}`),
  8 * 1024,
);
for (const { name, pattern, budget } of LAZY_BUDGETS) {
  check(
    name,
    assets.filter((f) => pattern.test(f)).map((f) => `dist/assets/${f}`),
    budget,
  );
}

// Pyodide's own files, copied as they are: a budget that notices a release that grows, or a
// package that comes along with it.
check(
  'Python runtime (Pyodide), downloaded the first time Python is tested',
  PYODIDE_FILES.map((file) => `dist/${PYODIDE_FOLDER}${file}`),
  6.5 * 1024 * 1024,
);

if (failed) {
  console.error('Over budget, or a file is missing.');
  process.exit(1);
}
