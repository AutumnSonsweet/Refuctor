/**
 * What a project's files say about its Python, read the same on the page and on the command
 * line: the folders its packages are imported from, and how its tests run.
 *
 * Only what is written out plainly counts. A packaging config that computes its folders, or one
 * in a form this does not know, leaves the folder it is in as the place packages come from.
 */

import { languageOf } from '../../languages.ts';
import type { ProjectFile } from '../types.ts';
import { fileNameOf, folderOf, inFolder } from './paths.ts';

const CONFIGS = /(?:^|\/)(?:pyproject\.toml|setup\.cfg|setup\.py)$/;
const IDENTIFIER = /^[\p{ID_Start}_][\p{ID_Continue}]*$/u;

/** The sections of a TOML file by their header, each with the text up to the next header. */
function tomlSections(text: string): Map<string, string> {
  const sections = new Map<string, string>();
  let name = '';
  let body: string[] = [];
  for (const line of `${text}\n[]`.split(/\r?\n/)) {
    const header = line.match(/^\s*\[\[?\s*([^\]]*?)\s*\]\]?\s*(?:#.*)?$/);
    if (!header) {
      body.push(line);
      continue;
    }
    sections.set(name, `${sections.get(name) ?? ''}${body.join('\n')}\n`);
    name = header[1] as string;
    body = [];
  }
  return sections;
}

/** The folder a pyproject.toml says its packages are in, relative to it, if it says one. */
function pyprojectSource(text: string): string | undefined {
  const sections = tomlSections(text);
  const section = (name: string) => sections.get(name) ?? '';
  const quoted = '["\']([^"\']+)["\']';
  return (
    // setuptools: [tool.setuptools.package-dir] "" = "src", or package-dir = {"" = "src"}
    section('tool.setuptools.package-dir').match(
      new RegExp(`^\\s*["']{2}\\s*=\\s*${quoted}`, 'm'),
    )?.[1] ??
    section('tool.setuptools').match(
      new RegExp(`package-dir\\s*=\\s*\\{[^}]*["']{2}\\s*=\\s*${quoted}`),
    )?.[1] ??
    // setuptools: [tool.setuptools.packages.find] where = ["src"]
    section('tool.setuptools.packages.find').match(
      new RegExp(`where\\s*=\\s*\\[\\s*${quoted}`),
    )?.[1] ??
    // poetry: packages = [{ include = "pkg", from = "src" }]
    section('tool.poetry').match(new RegExp(`from\\s*=\\s*${quoted}`))?.[1] ??
    // pdm: [tool.pdm.build] package-dir = "src"
    section('tool.pdm.build').match(new RegExp(`package-dir\\s*=\\s*${quoted}`))?.[1] ??
    // hatch: [tool.hatch.build.targets.wheel] packages = ["src/pkg"]
    hatchSource(section('tool.hatch.build.targets.wheel'))
  );
}

function hatchSource(section: string): string | undefined {
  const first = section.match(/packages\s*=\s*\[\s*["']([^"']+)["']/)?.[1];
  return first?.includes('/') ? folderOf(first) : undefined;
}

/** The folder a setup.cfg or setup.py maps the root package to: `package_dir = {"": "src"}`. */
function setupSource(path: string, text: string): string | undefined {
  if (path.endsWith('.cfg')) return text.match(/^\s*package_dir\s*=\s*(?:\n\s+)?=\s*(\S+)/m)?.[1];
  return text.match(/package_dir\s*=\s*(?:dict\(\s*)?\{\s*["']{2}\s*:\s*["']([^"']+)["']/)?.[1];
}

/** The folder packages are imported from for the configs in one folder, `scope`. */
function rootFor(
  scope: string,
  configs: readonly ProjectFile[],
  paths: ReadonlySet<string>,
): string {
  const said = configs
    .filter((f) => folderOf(f.path) === scope)
    .map((f) =>
      fileNameOf(f.path) === 'pyproject.toml'
        ? pyprojectSource(f.code)
        : setupSource(f.path, f.code),
    )
    .find((source) => source !== undefined);
  const src = inFolder(scope, 'src');
  const srcHolds =
    !paths.has(`${src}/__init__.py`) &&
    [...paths].some((path) => path.startsWith(`${src}/`) && path.endsWith('/__init__.py'));
  const source = said?.replace(/^\.\/|\/$/g, '');
  return source && source !== '.' ? inFolder(scope, source) : srcHolds ? src : scope;
}

/**
 * The folders the project's packages are imported from, with `''` for the project's own: for
 * each folder with a pyproject.toml, setup.cfg or setup.py, the one its config maps packages to,
 * or else its `src` when that holds a package and is none itself, or else the folder itself.
 */
export function importRoots(files: readonly ProjectFile[]): string[] {
  const paths = new Set(files.map((f) => f.path));
  const configs = files.filter((f) => CONFIGS.test(f.path));
  const scopes = new Set(configs.map((f) => folderOf(f.path)));
  if (scopes.size === 0) scopes.add('');
  return [...new Set([...scopes].map((scope) => rootFor(scope, configs, paths)))].sort();
}

/** Sections of a pyproject.toml that make it a package others install. */
const PACKAGING =
  /^(?:project|tool\.(?:setuptools|poetry)(?:\..+)?|tool\.(?:hatch|pdm)\.build(?:\..+)?)$/;

/** Whether a config packages its folder for others to install, not only sets up tools. */
function packages(file: ProjectFile): boolean {
  switch (fileNameOf(file.path)) {
    case 'setup.py':
      return true;
    case 'setup.cfg':
      return /^\s*\[(?:metadata|options(?:\.[^\]]*)?)\]/m.test(file.code);
    default:
      return [...tomlSections(file.code).keys()].some((name) => PACKAGING.test(name));
  }
}

/**
 * The import roots of the folders a config packages for others to install: one with a
 * pyproject.toml that has `[project]` or setuptools', poetry's, hatch's or pdm's package
 * settings, a setup.cfg with metadata or options, or a setup.py. Code outside the project may
 * import any public module of theirs by its name.
 */
export function packagedRoots(files: readonly ProjectFile[]): string[] {
  const paths = new Set(files.map((f) => f.path));
  const configs = files.filter((f) => CONFIGS.test(f.path));
  const scopes = new Set(configs.filter(packages).map((f) => folderOf(f.path)));
  return [...new Set([...scopes].map((scope) => rootFor(scope, configs, paths)))].sort();
}

/**
 * The names of the modules and regular packages right in the roots, which `import name` finds
 * there: what a package installed from the project's own folder would be imported as.
 */
export function topLevelModules(files: readonly ProjectFile[], roots: readonly string[]): string[] {
  const names = new Set<string>();
  for (const { path } of files) {
    for (const root of roots) {
      const inside = root ? (path.startsWith(`${root}/`) ? path.slice(root.length + 1) : '') : path;
      const [first, second] = inside.split('/');
      if (!first) continue;
      const name =
        second === undefined
          ? languageOf(first) === 'python' && first.replace(/\.pyw?$/, '')
          : second === '__init__.py' && inside === `${first}/__init__.py` && first;
      if (name && IDENTIFIER.test(name)) names.add(name);
    }
  }
  return [...names].sort();
}

/** A file pytest or unittest would collect tests from, by its name. */
const TEST_FILE =
  /(?:^|\/)(?:test_[^/]*|[^/]*_test)\.py$|(?:^|\/)tests?\/(?:[^/]+\/)*test[^/]*\.py$/;

export const isTestPath = (path: string) => TEST_FILE.test(path);

/**
 * How the project's tests run, if it has any: with pytest when it has pytest's config, a
 * conftest.py, or tests that import pytest or need nothing; with unittest when all its tests
 * import unittest.
 */
export function testFramework(files: readonly ProjectFile[]): 'pytest' | 'unittest' | undefined {
  const named = (name: string) => files.find((f) => fileNameOf(f.path) === name);
  const says = (name: string, header: RegExp) =>
    files.some((f) => fileNameOf(f.path) === name && header.test(f.code));
  const tests = files.filter((f) => TEST_FILE.test(f.path));
  const pytest =
    named('conftest.py') !== undefined ||
    named('pytest.ini') !== undefined ||
    says('pyproject.toml', /^\s*\[tool\.pytest\.ini_options\]/m) ||
    says('setup.cfg', /^\s*\[tool:pytest\]/m) ||
    says('tox.ini', /^\s*\[pytest\]/m) ||
    tests.some((f) => /^\s*(?:import|from)\s+pytest\b/m.test(f.code));
  if (pytest) return 'pytest';
  if (tests.length === 0) return undefined;
  return tests.every((f) => /^\s*(?:import|from)\s+unittest\b/m.test(f.code))
    ? 'unittest'
    : 'pytest';
}
