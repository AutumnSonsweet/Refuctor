/** What npm says of the package: where it lives, and that a packed copy is built afresh. */
import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';

const pkg = JSON.parse(readFileSync('package.json', 'utf8')) as {
  homepage: string;
  repository: { url: string };
  bugs: { url: string };
  scripts: Record<string, string>;
};
const page = readFileSync('index.html', 'utf8');

it('points to the site and the repository the page itself points to', () => {
  const site = /<link rel="canonical" href="([^"]+)"/.exec(page)?.[1];
  const source = /<a href="(https:\/\/github\.com\/[^"]+)">/.exec(page)?.[1];
  expect(pkg.homepage).toBe(site);
  expect(pkg.repository.url).toBe(`git+${source}.git`);
  expect(pkg.bugs.url).toBe(`${source}/issues`);
});

it('builds the command line afresh before it is packed, with nothing left of an older build', () => {
  expect(pkg.scripts.prepack).toBe('npm run build:cli');
  const steps = pkg.scripts['build:cli']?.split(' && ') ?? [];
  expect(steps[0]).toContain("rmSync('dist-cli'");
  expect(steps.slice(1)).toEqual(['tsc -p tsconfig.cli.json', 'node scripts/cli-assets.mjs']);
});
