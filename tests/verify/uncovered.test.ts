import { describe, expect, it } from 'vitest';
import type { ProjectResult } from '../../src/engine/types.ts';
import { uncoveredChanges } from '../../src/verify/uncovered.ts';

const result: ProjectResult = {
  files: [
    { status: 'modified', path: 'app/cart.py', code: '' },
    { status: 'unchanged', path: 'app/money.py', code: '' },
    { status: 'moved', path: 'web/sum.js', from: 'web/total.js', code: '' },
    { status: 'added', path: 'web/helpers.ts', from: 'web/sum.js', by: 'relay-files', code: '' },
    { status: 'deleted', path: 'web/old.js' },
    { status: 'modified', path: 'README.md', code: '' },
    { status: 'modified', path: 'go/main.go', code: '' },
  ],
  runs: [],
  droppedIn: [],
  skipped: [],
};

describe('the changed files no check covers', () => {
  it('lists each language nothing checked, by the paths its changed files have now', () => {
    const covered = (language: string) => language === 'python';
    expect([...uncoveredChanges(result, covered)]).toEqual([
      ['javascript', ['web/sum.js']],
      ['typescript', ['web/helpers.ts']],
      ['go', ['go/main.go']],
    ]);
  });

  it('lists nothing when every language was checked', () => {
    expect(uncoveredChanges(result, () => true).size).toBe(0);
  });
});
