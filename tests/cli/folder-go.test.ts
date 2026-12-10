import { afterEach, describe, expect, it, vi } from 'vitest';
import type { CliOptions } from '../../src/cli/args.ts';
import { folderGo } from '../../src/cli/folder-go.ts';
import { FAILED, USAGE } from '../../src/cli/output.ts';
import type { Project } from '../../src/cli/project-files.ts';
import type { FoundGo } from '../../src/verify/go/toolchain.ts';

/** A project with a Go module and its tests. */
const PROJECT: Project = {
  files: [
    { path: 'go.mod', code: 'module example.com/m\n\ngo 1.22\n' },
    { path: 'm.go', code: 'package m\n' },
    { path: 'm_test.go', code: 'package m\n' },
  ],
  others: [],
  unreadable: [],
  formats: new Map(),
  links: new Map(),
  git: false,
};

const OPTIONS: CliOptions = {
  target: 'project',
  out: undefined,
  language: undefined,
  level: 'legacy',
  seed: 1,
  locale: 'en',
  test: 'auto',
  timeoutMs: 600_000,
  python: undefined,
  go: 'go',
  entries: [],
  calls: true,
  folderOnly: [],
};

describe("a project's Go on the command line", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('fails a run whose Go did not say its version in time, and refuses one with no Go to run its tests', () => {
    const said = vi.spyOn(console, 'error').mockImplementation(() => {});
    const slow: FoundGo = { ok: false, cut: { command: 'go env GOVERSION', ms: 60_000 } };
    expect(folderGo(PROJECT, OPTIONS, () => slow)).toBe(FAILED);
    expect(said.mock.calls.join('\n')).toContain('go env GOVERSION did not return within 60 s');
    const none: FoundGo = { ok: false, missing: true, old: '1.20.1' };
    expect(folderGo(PROJECT, OPTIONS, () => none)).toBe(USAGE);
  });
});
