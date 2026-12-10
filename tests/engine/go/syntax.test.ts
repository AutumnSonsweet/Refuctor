import { beforeAll, describe, expect, it } from 'vitest';
import { parseGo } from '../../../src/engine/go/parse.ts';
import { go, gofmt, loadGoGrammar } from '../../helpers/go.ts';

beforeAll(loadGoGrammar);

const lines = (...rows: string[]) => `${rows.join('\n')}\n`;

/** Valid Go that the engine must read. */
const ACCEPTED = [
  lines('package main'),
  lines('// Package p does nothing.', 'package p'),
  lines('//go:build linux', '', 'package p'),
  lines(
    'package main',
    '',
    'import (',
    '\t"fmt"',
    '\tstr "strings"',
    '\t. "math"',
    '\t_ "embed"',
    ')',
    '',
    'func main() { fmt.Println(str.ToUpper("x"), Pi) }',
  ),
  lines(
    'package p',
    '',
    'type List[T any] struct{ items []T }',
    '',
    'func (l *List[T]) Push(v T) { l.items = append(l.items, v) }',
    '',
    'func Map[K comparable, V any, M ~map[K]V](m M, f func(V) V) M { return m }',
  ),
  lines('package p', '', 'type Number interface{ ~int | ~float64 }', 'type A = int'),
  lines(
    'package p',
    '',
    'func f(xs []int, seq func(func(int) bool)) {',
    '\tfor i := range 10 {',
    '\t\t_ = i',
    '\t}',
    '\tfor x := range seq {',
    '\t\t_ = x',
    '\t}',
    '\tfor range xs {',
    '\t}',
    '}',
  ),
  lines(
    'package p',
    '',
    'func f(ch chan int, v any) {',
    '\tselect {',
    '\tcase x, ok := <-ch:',
    '\t\t_, _ = x, ok',
    '\tcase ch <- 1:',
    '\tdefault:',
    '\t}',
    '\tswitch t := v.(type) {',
    '\tcase int, string:',
    '\t\t_ = t',
    '\t}',
    'outer:',
    '\tfor {',
    '\t\tbreak outer',
    '\t}',
    '\tgoto end',
    'end:',
    '}',
  ),
  lines('package p', '', 'const (', '\tA = iota', '\tB', ')', '', 'var x, y = 1, `raw', 'string`'),
  lines('package p', '', 'type sum [sha256.Size]byte', '', 'var s = new(int)'),
  lines('package p', '', 'func f(a, b, c, d, e, f, g, h, i, j int) {}'),
  // CR LF line breaks and a byte order mark, which the compiler reads past.
  '\uFEFFpackage p\r\n\r\nvar x = 1\r\n',
];

/** Code Go refuses or the grammar cannot read, with what the engine says and where. */
const REFUSED: [source: string, message: string, line: number, column: number][] = [
  [lines('func main() {}'), 'starts with a package clause', 1, 1],
  [lines('// a comment', 'import "fmt"'), 'starts with a package clause', 2, 1],
  [lines('def f():', '    return 1'), 'syntax error', 1, 1],
  [lines('package p', '', 'x := 1'), 'statements must be inside a function', 3, 1],
  [lines('package p', '', 'func f() {}', '', 'import "fmt"'), 'imports must come before', 5, 1],
  [lines('package p', '', 'package q'), 'one package clause', 3, 1],
  [lines('package p', '', 'func f() {', '\tfor a, b, c := range x {}', '}'), 'at most two', 4, 6],
  [lines('package p', '', 'func f[T](x T) {}'), 'needs a constraint', 3, 8],
  [lines('package p', '', 'func f() {'), 'syntax error', 3, 10],
  [
    lines('package p', '', 'type Set[K comparable] = map[K]bool'),
    'generic type aliases (Go 1.24)',
    3,
    24,
  ],
  [lines('package p', '', 'type (', '\tSet[K comparable] = map[K]bool', ')'), 'Go 1.24', 4, 20],
  [lines('package p', '', 'var x = new(42)'), 'new(42) (Go 1.26)', 3, 1],
  [lines('package p', '', 'var k = new("key")'), 'Go 1.26', 3, 13],
  [
    lines('package p', '', 'func (r *R) N[T any](n T) T { return n }'),
    'generic methods (Go 1.27)',
    3,
    1,
  ],
  [lines('package p', '', 'func f() { g(h[int32, int32]) }'), 'syntax error', 3, 14],
];

describe('reading Go', () => {
  it.each(ACCEPTED)('reads valid Go %#', (source) => {
    const parsed = parseGo(source);
    expect(parsed.ok ? undefined : parsed.error).toBeUndefined();
  });

  it.each(REFUSED)('refuses %j', (source, message, line, column) => {
    const parsed = parseGo(source);
    expect(parsed.ok).toBe(false);
    if (parsed.ok) return;
    expect(parsed.error.message).toContain(message);
    expect([parsed.error.line, parsed.error.column]).toEqual([line, column]);
  });

  it('drops a byte order mark and CR LF, and leaves a lone CR', () => {
    const parsed = parseGo('\uFEFFpackage p\r\n\r\n// a\rb\r\nvar x = 1\r\n');
    expect(parsed.ok && parsed.source).toBe('package p\n\n// a\rb\nvar x = 1\n');
  });

  it('refuses code nested deeper than the engine walks', () => {
    const deep = `package p\n\nvar x = ${'('.repeat(1200)}1${')'.repeat(1200)}\n`;
    const parsed = parseGo(deep);
    expect(!parsed.ok && parsed.error.message).toBe('too deeply nested');
  });

  it.runIf(go)('agrees with gofmt on what is Go', () => {
    for (const source of ACCEPTED.slice(0, -1)) expect(() => gofmt(source)).not.toThrow();
    for (const [source, message] of REFUSED) {
      // gofmt formats a snippet with no package clause, and the toolchain here reads newer
      // syntax than the grammar.
      if (/package clause|Go 1\.2\d|syntax error/.test(message)) continue;
      expect(() => gofmt(source), source).toThrow();
    }
  });
});
