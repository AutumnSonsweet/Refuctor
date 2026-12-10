import { describe, expect, it } from 'vitest';
import { GO_POOLS } from '../../../src/engine/go/pools.ts';
import { EN } from '../../../src/engine/pools/en.ts';
import { ZH } from '../../../src/engine/pools/zh.ts';
import { go, gofmt } from '../../helpers/go.ts';

/** The lines the Go comments write above functions, which gofmt reads as doc comments. */
const DOC_LINES = [ZH, EN].flatMap((pools) => {
  const { misleading, stale, doNotTouch, magic } = pools.comments;
  return [...misleading, ...stale, ...doNotTouch, ...magic];
});
const GO_LINES = Object.values(GO_POOLS).flatMap((pools) => [...pools.misleading, ...pools.asides]);

/** Every line the Go comments may write. */
const ALL_LINES = [
  ...DOC_LINES,
  ...GO_LINES,
  ...[ZH, EN].flatMap((pools) => [...pools.comments.oldCode, ...pools.comments.banners.flat()]),
];

describe('the Go pools', () => {
  it('have lines that read as plain text to gofmt and the Go tools', () => {
    for (const line of ALL_LINES) {
      expect(line, line).toBe(line.trim());
      expect(line, line).not.toMatch(/\n/);
      // A list item, a heading or a code block, which gofmt rewrites in a doc comment.
      expect(line, line).not.toMatch(/^([-*+•] |\d+[.)] |# )/);
      // What the Go tools read in a comment.
      expect(line, line).not.toMatch(/^(go:|line |export |extern |\+build|nolint|Deprecated:)/i);
      expect(line, line).not.toMatch(/^((unordered )?output:|BUG\()/i);
    }
  });

  it('name receivers and lies with names that are Go identifiers', () => {
    for (const { names } of Object.values(GO_POOLS)) {
      const all = [...names.receivers, ...[...names.lies.values()].flat()];
      for (const name of all) expect(name).toMatch(/^[a-z][A-Za-z0-9]*$/);
      for (const [name, lies] of names.lies) expect(lies).not.toContain(name);
    }
  });

  it.runIf(go)('have doc comment lines gofmt leaves as they are', () => {
    const functions = [...DOC_LINES, ...GO_LINES].map((line, i) => `// ${line}\nfunc f${i}() {}\n`);
    const source = `package p\n\n${functions.join('\n')}`;
    expect(gofmt(source)).toBe(source);
  });
});
