import { beforeAll, describe, expect, it } from 'vitest';
import { Edits } from '../../../src/engine/python/edits.ts';
import { parsePython } from '../../../src/engine/python/parse.ts';
import { type PyNode, textOf, walk } from '../../../src/engine/python/tree.ts';
import { compileWithPython, loadGrammar, python } from '../../helpers/python.ts';

beforeAll(loadGrammar);

const lines = (...rows: string[]) => `${rows.join('\n')}\n`;

/** Edits for a source, and a way to find the outermost node that starts with some text. */
function setUp(source: string) {
  const parsed = parsePython(source);
  if (!parsed.ok) throw new Error(parsed.error.message);
  const edits = new Edits(parsed.source, parsed.root);
  const node = (text: string, type?: string): PyNode => {
    let found: PyNode | undefined;
    walk(parsed.root, (n) => {
      const matches = type ? n.type === type : n.named && n.type !== 'module';
      if (!found && matches && textOf(parsed.source, n).startsWith(text)) found = n;
    });
    if (!found) throw new Error(`no node ${text}`);
    return found;
  };
  return { edits, node };
}

/** Every output here must still be Python. */
const outputs: string[] = [];
function applied(edits: Edits): string {
  const output = edits.apply();
  const parsed = parsePython(output);
  expect(parsed.ok ? undefined : parsed.error, output).toBeUndefined();
  outputs.push(output);
  return output;
}

describe('edits', () => {
  it('replaces and inserts by offset, in the order they were made', () => {
    const { edits } = setUp('abc = 1\n');
    edits.insert(0, 'x');
    edits.replace(0, 3, 'def');
    edits.insert(0, 'y');
    edits.insert(3, '!');
    expect(edits.count).toBe(4);
    expect(edits.apply()).toBe('xydef! = 1\n');
  });

  it('throws when edits overlap', () => {
    const { edits } = setUp('abc = 1\n');
    edits.replace(0, 3, 'x');
    edits.replace(2, 5, 'y');
    expect(() => edits.apply()).toThrow('overlap');
    const inside = setUp('abc = 1\n').edits;
    inside.replace(0, 3, 'x');
    inside.insert(1, 'y');
    expect(() => inside.apply()).toThrow('overlap');
  });

  it('puts a statement before another on its own line, at its indentation', () => {
    const { edits, node } = setUp(lines('def f(x):', '\tif x:', '\t\treturn x'));
    edits.statementBefore(node('return x'), 'y = x');
    expect(applied(edits)).toBe(lines('def f(x):', '\tif x:', '\t\ty = x', '\t\treturn x'));
  });

  it('joins a statement with a semicolon where the other shares its line', () => {
    const { edits, node } = setUp(lines('def f(x): return x', 'def g(): a = 1; b = 2'));
    edits.statementBefore(node('return x'), 'y = x');
    edits.statementBefore(node('b = 2'), 'c = 3');
    expect(applied(edits)).toBe(lines('def f(x): y = x; return x', 'def g(): a = 1; c = 3; b = 2'));
  });

  it('puts a statement after a definition, at the definition’s indentation', () => {
    const { edits, node } = setUp(
      lines('def f(x):', '    if x:', '        return x  # a comment', '', 'def g(): return 1'),
    );
    edits.statementAfter(node('def f'), 'h = f');
    edits.statementAfter(node('def g'), 'k = g');
    expect(applied(edits)).toBe(
      lines(
        'def f(x):',
        '    if x:',
        '        return x  # a comment',
        'h = f',
        '',
        'def g(): return 1',
        'k = g',
      ),
    );
  });

  it('puts a statement after a docstring, on the header line or its own', () => {
    const one = setUp(lines('def f(x): "doc"'));
    one.edits.statementAfter(one.node('"doc"', 'expression_statement'), 'y = x');
    expect(applied(one.edits)).toBe(lines('def f(x): "doc"; y = x'));
    const own = setUp(lines('def f(x):', '    """doc"""', '    return x'));
    own.edits.statementAfter(own.node('"""doc"""', 'expression_statement'), 'y = x');
    expect(applied(own.edits)).toBe(
      lines('def f(x):', '    """doc"""', '    y = x', '    return x'),
    );
  });

  it('puts comments above a statement that starts its line, and nowhere else', () => {
    const { edits, node } = setUp(lines('if x:', '    a = 1; b = 2', 'c = (1 +', '     2)'));
    expect(edits.commentAbove(node('a = 1'), ['first', '', 'second'])).toBe(true);
    expect(edits.commentAbove(node('b = 2'), ['never'])).toBe(false);
    expect(edits.commentAbove(node('2'), ['never'])).toBe(false);
    expect(applied(edits)).toBe(
      lines(
        'if x:',
        '    # first',
        '    #',
        '    # second',
        '    a = 1; b = 2',
        'c = (1 +',
        '     2)',
      ),
    );
  });

  it('refuses text that would spill onto another line', () => {
    const { edits, node } = setUp(lines('a = 1'));
    expect(() => edits.commentAbove(node('a = 1'), ['one\nimport os'])).toThrow('not one line');
    expect(() => edits.statementBefore(node('a = 1'), 'b = 2\rc = 3')).toThrow('not one line');
    expect(edits.count).toBe(0);
  });

  it('treats a line that goes on from a backslash as part of the line before', () => {
    const { edits, node } = setUp(lines('a = 1; \\', 'b = 2'));
    expect(edits.startsLine(node('b = 2'))).toBe(false);
    expect(edits.commentAbove(node('b = 2'), ['never'])).toBe(false);
    edits.statementBefore(node('b = 2'), 'c = 3');
    expect(applied(edits)).toBe(lines('a = 1; \\', 'c = 3; b = 2'));
  });

  it.skipIf(!python)('leaves code CPython compiles', () => {
    expect(outputs.length).toBeGreaterThan(5);
    expect(compileWithPython(outputs)).toEqual(outputs.map(() => undefined));
  });
});
