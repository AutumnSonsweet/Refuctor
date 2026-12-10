// Scores the samples in tests/score/samples, one or more per language, with the published
// fuck-u-code CLI and writes the results to tests/score/fixtures.json, so the test suite can check
// that the in-browser scorer agrees.
//
//   npm run fixtures:score
//
// The CLI is installed into a temporary folder with nested dependencies: when npm hoists
// tree-sitter-wasms, the CLI cannot find its wasm files and silently falls back to a regex
// parser, which gives different scores.
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import { languageOf } from '../src/languages.ts';

const VERSION = '2.2.2';
const samples = resolve('tests/score/samples');
const out = resolve('tests/score/fixtures.json');
const tool = mkdtempSync(join(tmpdir(), 'fuck-u-code-'));

/** Runs npm through the same CLI that started this script when possible, else through a shell. */
function npm(args, options) {
  const cli = process.env.npm_execpath;
  if (cli) return execFileSync(process.execPath, [cli, ...args], options);
  return execFileSync(`npm ${args.join(' ')}`, { ...options, shell: true });
}

try {
  npm(['init', '-y'], { cwd: tool, stdio: 'ignore' });
  npm(
    [
      'install',
      `eff-u-code@${VERSION}`,
      '--install-strategy=nested',
      '--ignore-scripts',
      '--no-audit',
      '--no-fund',
    ],
    { cwd: tool, stdio: 'inherit' },
  );
  const cli = join(tool, 'node_modules', 'eff-u-code', 'dist', 'index.js');
  // On Windows, Node 24 trips a libuv assertion as the CLI exits after scoring TypeScript. The
  // report is written by then, so a complete report counts and the exit status does not.
  const run = spawnSync(process.execPath, [cli, 'analyze', samples, '-f', 'json'], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    maxBuffer: 64 * 1024 * 1024,
  });
  if (run.error) throw run.error;
  if (/falling back to regex parser/i.test(run.stdout + run.stderr))
    throw new Error('CLI fell back to the regex parser');
  let report;
  try {
    report = JSON.parse(run.stdout.slice(run.stdout.indexOf('{')));
  } catch {
    throw new Error(`CLI gave no report (exit ${run.status}):
${run.stderr}`);
  }
  const fixtures = {};
  for (const file of [...report.files].sort((a, b) => a.path.localeCompare(b.path))) {
    fixtures[basename(file.path)] = {
      score: file.score,
      metrics: Object.fromEntries(file.metrics.map((m) => [m.name, m.normalizedScore])),
    };
  }
  const expected = readdirSync(samples).filter((f) => languageOf(f));
  const missing = expected.filter((f) => !(f in fixtures));
  if (missing.length) throw new Error(`CLI skipped: ${missing.join(', ')}`);
  writeFileSync(out, `${JSON.stringify({ version: VERSION, files: fixtures }, null, 2)}\n`);
  console.log(`Wrote ${Object.keys(fixtures).length} fixtures to ${out}`);
} finally {
  rmSync(tool, { recursive: true, force: true });
}
