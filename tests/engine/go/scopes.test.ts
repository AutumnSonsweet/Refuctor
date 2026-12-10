import { beforeAll, describe, expect, it } from 'vitest';
import { analyze } from '../../../src/engine/go/analysis.ts';
import { parseGo } from '../../../src/engine/go/parse.ts';
import { isChanged } from '../../../src/engine/go/scopes.ts';
import { NAME_TYPES } from '../../../src/engine/go/tree.ts';
import { positionOf, textOf, walk } from '../../../src/engine/tree-sitter.ts';
import { GO_TEST_MS, go, judgeSnippets, loadGoGrammar } from '../../helpers/go.ts';
import { compareWithJudge } from './judge.ts';

beforeAll(loadGoGrammar);

const lines = (...rows: string[]) => `${rows.join('\n')}\n`;

function analysed(source: string) {
  const parsed = parseGo(source);
  if (!parsed.ok) throw new Error(parsed.error.message);
  return { ...parsed, analysis: analyze(parsed.source, parsed.root) };
}

/**
 * Every name in source order but the package's and `_`, with the line of the declaration it
 * stands for (`*` when that keeps its name), `-` for one declared outside the file, `.` for a
 * field, method or other name that is never looked up, `?` for a key that may be either.
 */
function owners(source: string): string {
  const { root, analysis } = analysed(source);
  const outside = new Set(analysis.outside);
  const out: string[] = [];
  walk(root, (node) => {
    if (!NAME_TYPES.has(node.type) || node.parent?.type === 'package_clause') return;
    const name = textOf(source, node);
    if (name === '_') return;
    const variable = analysis.variableAt.get(node);
    const line = variable && positionOf(source, variable.declaration.start).line;
    const owner = variable
      ? `${line}${variable.frozen ? '*' : ''}`
      : analysis.unsureKeys.has(node)
        ? '?'
        : outside.has(node)
          ? '-'
          : '.';
    out.push(`${name}:${owner}`);
  });
  return out.join(' ');
}

/** Why each variable of that name keeps its name, by declaration line. */
function frozen(source: string, name: string): (string | undefined)[] {
  const { analysis } = analysed(source);
  return analysis.all.flatMap((scope) =>
    [...scope.variables.values(), ...scope.labels.values()]
      .filter((variable) => variable.name === name)
      .map((variable) => variable.frozen),
  );
}

describe('Go scopes', () => {
  it('puts parameters in the body’s block, which := then reuses, and sees a := from its end', () => {
    const source = lines(
      'package p',
      '',
      'func f(x int) (err error) {',
      '\tx, y := x+1, 2',
      '\t{',
      '\t\tx := x * y',
      '\t\t_ = x',
      '\t}',
      '\treturn err',
      '}',
    );
    expect(owners(source)).toBe('f:3 x:3 int:- err:3 error:- x:3 y:4 x:3 x:6 x:3 y:4 x:6 err:3');
  });

  it('gives if, for, switch, select and every case a block, and else if the if’s', () => {
    const source = lines(
      'package p',
      '',
      'func g(v any, xs []int, ch chan int) {',
      '\tif a := 1; a > 0 {',
      '\t} else if b := a; b > 0 {',
      '\t\t_ = a + b',
      '\t}',
      '\tfor i := 0; i < 3; i++ {',
      '\t\ti := i',
      '\t\t_ = i',
      '\t}',
      '\tfor k, w := range xs {',
      '\t\t_, _ = k, w',
      '\t}',
      '\tswitch q := len(xs); q {',
      '\tcase 1:',
      '\t\tq := q',
      '\t\t_ = q',
      '\t}',
      '\tswitch v := v.(type) {',
      '\tcase int:',
      '\t\t_ = v',
      '\t}',
      '\tselect {',
      '\tcase r, ok := <-ch:',
      '\t\t_, _ = r, ok',
      '\t}',
      '}',
    );
    expect(owners(source)).toBe(
      'g:3 v:3 any:- xs:3 int:- ch:3 int:- a:4 a:4 b:5 a:4 b:5 a:4 b:5 i:8 i:8 i:8 i:9 i:8 i:9 ' +
        'k:12 w:12 xs:3 k:12 w:12 q:15 len:- xs:3 q:15 q:17 q:15 q:17 v:20 v:3 int:- v:20 ' +
        'r:25 ok:25 ch:3 r:25 ok:25',
    );
  });

  it('tells the keys of struct literals, which name fields, from the keys of maps', () => {
    const source = lines(
      'package p',
      '',
      'type node struct{ next *node; val int }',
      '',
      'func h() {',
      '\ttype local struct{ next *local }',
      '\tn := node{val: 1}',
      '\tm := map[string]int{"a": n.val}',
      '\tval := 2',
      '\t_ = []node{{val: val}}',
      '\t_ = struct{ val int }{val: val}',
      '\t_ = m',
      '}',
      '',
      'func k[T any](t T) {',
      '\t_ = T{val: 1}',
      '}',
    );
    expect(owners(source)).toBe(
      'node:3 next:. node:3 val:. int:- h:5 local:6 next:. local:6 n:7 node:3 val:. m:8 ' +
        'string:- int:- n:7 val:. val:9 node:3 val:. val:9 val:. int:- val:. val:9 m:8 ' +
        'k:15 T:15 any:- t:15 T:15 T:15 val:?',
    );
  });

  it('keeps the name a key stands for when the literal’s type is not known', () => {
    const source = lines(
      'package p',
      '',
      'import "other"',
      '',
      'func f(name, Name string) {',
      '\t_ = Unknown{name: 1}',
      '\t_ = other.T{name: 1, Name: 2}',
      '}',
    );
    expect(owners(source)).toBe(
      'f:5 name:5* Name:5* string:- Unknown:- name:5* other:- T:. name:5* Name:5*',
    );
    expect(frozen(source, 'name')).toEqual(['may be a field name']);
    expect(frozen(source, 'Name')).toEqual(['may be a field name']);
  });

  it('keeps names a constant group repeats, and gives labels a namespace per function', () => {
    const source = lines(
      'package p',
      '',
      'func c() {',
      '\tconst k = 1',
      '\tconst (',
      '\t\ta = k * 2',
      '\t\tk2',
      '\t)',
      '\t_ = a + k2',
      '}',
      '',
      'func labels() {',
      'loop:',
      '\tfor {',
      '\t\tf := func() {',
      '\t\tloop:',
      '\t\t\tfor {',
      '\t\t\t\tbreak loop',
      '\t\t\t}',
      '\t\t}',
      '\t\tf()',
      '\t\tbreak loop',
      '\t}',
      '}',
    );
    expect(owners(source)).toBe(
      'c:3 k:4* a:6* k:4* k2:7* a:6* k2:7* labels:12 loop:13 f:15 loop:16 loop:16 f:15 loop:13',
    );
    expect(frozen(source, 'k')).toEqual(['repeated in a constant group']);
  });

  it('reads package-level names in any order, and a receiver’s type parameters', () => {
    const source = lines(
      'package p',
      '',
      'import str "strings"',
      '',
      'var top = str.ToUpper(name)',
      '',
      'var name = "x"',
      '',
      'func (l *List[T]) Len(n int) int { return len(l.items) + n }',
      '',
      'type List[T any] struct{ items []T }',
      '',
      'func u() {',
      '\ttrue := false',
      '\t_ = true',
      '\tvar fn func(a, b int) bool',
      '\t_ = fn',
      '\ta := 1',
      '\t_ = a',
      '}',
    );
    expect(owners(source)).toBe(
      'str:3 top:5 str:3 ToUpper:. name:7 name:7 l:9 List:11 T:9 Len:. n:9 int:- int:- len:- ' +
        'l:9 items:. n:9 List:11 T:11 any:- items:. T:11 u:13 true:14 false:- true:14 fn:16 ' +
        'a:. b:. int:- bool:- fn:16 a:18 a:18',
    );
  });

  it('reads (a, b, c int) as three names, though tree-sitter reads a as a type', () => {
    const source = lines(
      'package p',
      '',
      'func many(a, b, c, d, e, f, g, h, i, j int) int { return a + j }',
    );
    expect(owners(source)).toBe(
      'many:3 a:3 b:3 c:3 d:3 e:3 f:3 g:3 h:3 i:3 j:3 int:- int:- a:3 j:3',
    );
  });
});

describe('names gofmt lines up', () => {
  it('keeps names on neighbouring lines that end in comments', () => {
    const source = lines(
      'package p',
      '',
      'func f() {',
      '\tshort := 1 // one',
      '\tlonger := 2 // two',
      '\talone := 3 // three',
      '',
      '\t_, _, _ = short, longer, alone',
      '}',
    );
    expect(frozen(source, 'short')).toEqual(['lined up by gofmt']);
    expect(frozen(source, 'longer')).toEqual(['lined up by gofmt']);
    expect(frozen(source, 'alone')).toEqual(['lined up by gofmt']);
    const apart = lines('package p', '', 'func f() {', '\tx := 1 // one', '', '\t_ = x', '}');
    expect(frozen(apart, 'x')).toEqual([undefined]);
  });

  it('keeps the names of a group of specs and the keys of a literal written one per line', () => {
    const source = lines(
      'package p',
      '',
      'func f(a, bb string) {',
      '\tvar (',
      '\t\tx   = 1',
      '\t\tyyy = 2',
      '\t)',
      '\tvar z = 3',
      '\tm := map[string]int{',
      '\t\ta:  x,',
      '\t\tbb: yyy,',
      '\t}',
      '\t_, _ = m, z',
      '}',
    );
    expect(frozen(source, 'x')).toEqual(['lined up by gofmt']);
    expect(frozen(source, 'yyy')).toEqual(['lined up by gofmt']);
    expect(frozen(source, 'a')).toEqual(['lined up by gofmt']);
    expect(frozen(source, 'z')).toEqual([undefined]);
    expect(frozen(source, 'm')).toEqual([undefined]);
  });

  it('keeps the names in the type column of a group, but not those in its values', () => {
    const source = lines(
      'package p',
      '',
      'func f() {',
      '\tconst size = 3',
      '\tconst step = 2',
      '\tvar (',
      '\t\tgrid  [size]int = [size]int{1, step, 3}',
      '\t\tlabel string    = "g"',
      '\t)',
      '\t_, _ = grid, label',
      '}',
    );
    expect(frozen(source, 'size')).toEqual(['lined up by gofmt']);
    expect(frozen(source, 'grid')).toEqual(['lined up by gofmt']);
    expect(frozen(source, 'step')).toEqual([undefined]);
  });

  it('keeps the names of functions declared one per line, whose bodies it lines up', () => {
    const source = lines(
      'package p',
      '',
      'func (s set) Len() int            { return len(s) }',
      'func (s set) Less(i, j int) bool { return s[i] < s[j] }',
      '',
      'func alone(n int) int { return n }',
    );
    expect(frozen(source, 's')).toEqual(['lined up by gofmt', 'lined up by gofmt']);
    expect(frozen(source, 'n')).toEqual([undefined]);
  });
});

describe('files left alone', () => {
  it('leaves generated files and cgo files', () => {
    const generated = lines('// Code generated by stringer; DO NOT EDIT.', '', 'package p');
    expect(analysed(generated).analysis.kept).toBe('generated');
    const late = lines('package p', '', '// Code generated by stringer; DO NOT EDIT.');
    expect(analysed(late).analysis.kept).toBeUndefined();
    const cgo = lines('package p', '', '// #include <stdio.h>', 'import "C"');
    expect(analysed(cgo).analysis.kept).toBe('cgo');
  });

  it('knows code that reads its own line numbers', () => {
    const reads = (imports: string, body: string) =>
      analysed(lines('package p', '', imports, '', `func f() { ${body} }`)).analysis.readsLines;
    expect(reads('import "runtime"', '_, _, _, _ = runtime.Caller(0)')).toBe(true);
    expect(reads('import "runtime"', '_ = runtime.FuncForPC(0)')).toBe(true);
    expect(reads('import "runtime/debug"', '_ = debug.Stack()')).toBe(true);
    expect(reads('import "log"', 'log.SetFlags(log.Lshortfile)')).toBe(true);
    expect(reads('import "log/slog"', '_ = slog.HandlerOptions{AddSource: true}')).toBe(true);
    expect(reads('import "go.uber.org/zap/zapcore"', '_ = zapcore.DebugLevel')).toBe(true);
    // slog as it was before the standard library had it, and packages that log or keep the
    // caller's file and line.
    const exp = 'import "golang.org/x/exp/slog"';
    expect(reads(exp, '_ = slog.HandlerOptions{AddSource: true}')).toBe(true);
    expect(reads(exp, '_ = slog.HandlerOptions{Level: slog.LevelWarn}')).toBe(false);
    for (const path of [
      'github.com/inconshreveable/log15',
      'github.com/inconshreveable/log15/v3',
      'gopkg.in/inconshreveable/log15.v2',
      'github.com/juju/errors',
    ])
      expect(reads(`import x "${path}"`, '_ = x.New')).toBe(true);
    expect(reads('', '_ = 1')).toBe(false);
    // Under whatever name the file has for the package, called or not.
    expect(reads('import rt "runtime"', '_, _, _, _ = rt.Caller(1)')).toBe(true);
    expect(reads('import rt "runtime"', 'where := rt.Caller; _ = where')).toBe(true);
    expect(reads('import . "runtime"', '_, _, _, _ = Caller(1)')).toBe(true);
    expect(reads('import . "log"', 'SetFlags(LstdFlags | Lshortfile)')).toBe(true);
    // The package's names, not others that sound like them.
    expect(reads('import "runtime/debug"', 'debug.SetGCPercent(50)')).toBe(false);
    expect(reads('import "log/slog"', '_ = slog.HandlerOptions{Level: slog.LevelWarn}')).toBe(
      false,
    );
    expect(reads('', 'type Stack[T any] []T; _ = Stack[int]{}')).toBe(false);
    expect(reads('', 'var s struct{ Stack []byte }; _ = s.Stack')).toBe(false);
  });

  it('knows log flags that print the file and line, or may', () => {
    const reads = (body: string) =>
      analysed(lines('package p', '', 'import "log"', '', `func f(flags int) { ${body} }`)).analysis
        .readsLines;
    expect(reads('log.SetFlags(flags)')).toBe(true);
    expect(reads('log.Default().SetFlags(flags + 1)')).toBe(true);
    expect(reads('_ = log.New(nil, "", flags)')).toBe(true);
    // Numbers with the file's flags in them.
    expect(reads('log.SetFlags(19)')).toBe(true);
    expect(reads('_ = log.New(nil, "", 0x0_8)')).toBe(true);
    expect(reads('log.SetFlags(0)')).toBe(false);
    expect(reads('log.SetFlags(log.LstdFlags | log.Lmicroseconds)')).toBe(false);
    expect(reads('_ = log.New(nil, "", (log.Ldate + 2) | log.LUTC)')).toBe(false);
  });

  it('knows a //line directive only where Go reads one', () => {
    const reads = (...rows: string[]) =>
      analysed(lines('package p', '', ...rows)).analysis.readsLines;
    expect(reads('//line other.go:10', 'var x = 1')).toBe(true);
    expect(reads('var x = /*line other.go:10*/ 1')).toBe(true);
    expect(reads('func f() {', '\t//line other.go:10', '}')).toBe(false);
    expect(reads('var x = 1 //line other.go:10')).toBe(false);
  });

  it('reads no line numbers in a field or method that only shares a name', () => {
    const source = lines(
      'package p',
      '',
      'import "runtime/debug"',
      '',
      'type frames struct{ Stack []string }',
      '',
      'func (f frames) Caller() string { return f.Stack[0] }',
      '',
      'func init() {',
      '\tdebug.SetGCPercent(50)',
      '\t_ = frames{Stack: []string{"main"}}.Caller()',
      '}',
    );
    expect(analysed(source).analysis.readsLines).toBe(false);
  });
});

/** Snippets that exercise every rule, for go/types to judge. */
const JUDGED = [
  lines(
    'package main',
    '',
    'import (',
    '\t"fmt"',
    '\tstr "strings"',
    ')',
    '',
    'type pair[K comparable, V any] struct {',
    '\tkey K',
    '\tval V',
    '}',
    '',
    'func (p *pair[K, V]) swap() (k K, v V) { k, v = p.key, p.val; return }',
    '',
    'type shape interface{ area() float64 }',
    '',
    'type square struct{ side float64 }',
    '',
    'func (s square) area() float64 { return s.side * s.side }',
    '',
    'func main() {',
    '\tx := 1',
    '\tx, y := x+1, x',
    '\tif x := y; x > 0 {',
    '\t\tfmt.Println(x)',
    '\t} else if z := x * 2; z > 0 {',
    '\t\tfmt.Println(z)',
    '\t}',
    '\tvar s shape = square{side: 2}',
    '\tswitch s := s.(type) {',
    '\tcase square:',
    '\t\tfmt.Println(s.side)',
    '\tdefault:',
    '\t\tfmt.Println(s)',
    '\t}',
    '\tm := map[string]pair[string, int]{"a": {key: "k", val: x}}',
    '\tfor k, v := range m {',
    '\t\tfmt.Println(k, v.key, str.ToUpper(k))',
    '\t}',
    '\tconst (',
    '\t\ta = iota * 10',
    '\t\tb',
    '\t)',
    '\tch := make(chan int, 1)',
    '\tch <- a + b',
    '\tselect {',
    '\tcase got, ok := <-ch:',
    '\t\tfmt.Println(got, ok)',
    '\t}',
    'outer:',
    '\tfor i := range 3 {',
    '\t\tfor j := 0; j < i; j++ {',
    '\t\t\tif j > 1 {',
    '\t\t\t\tcontinue outer',
    '\t\t\t}',
    '\t\t}',
    '\t}',
    '\tf := func(true bool) bool { return !true }',
    '\tfmt.Println(f(false), y)',
    '}',
  ),
];

describe.runIf(go)('Go scopes against go/types', { timeout: GO_TEST_MS }, () => {
  it('agree on every name of the snippets', () => {
    judgeSnippets(JUDGED).forEach((judged, i) => {
      expect(judged.errors).toBe(0);
      const comparison = compareWithJudge(JUDGED[i] as string, judged);
      expect(comparison.disagreements).toEqual([]);
      expect(comparison.agreed).toBeGreaterThan(50);
    });
  });
});

/** Bodies of a `for v := range 3` loop, and whether they may change its v. */
const WRITES: readonly (readonly [body: string, written: boolean])[] = [
  ['fmt.Println(v)', false],
  ['ch <- v', false],
  ['x = v', false],
  ['v = 1', true],
  ['v += 2', true],
  ['v++', true],
  ['v--', true],
  ['p := &v\n_ = p', true],
  ['(v) = 3', true],
  ['v, x = x, v', true],
  ['v, err = strconv.Atoi("3")', true],
  ['fmt.Sscan("4", &v)', true],
  ['select {\ncase v = <-ch:\ndefault:\n}', true],
  ['for v = range 2 {\n}', true],
  ['func() { v = 5 }()', true],
  ['v, w := 1, 2\n_, _ = v, w', false],
  ['if v := 2; v > 1 {\n}', false],
  ['var v = 2\n_ = v', false],
  ['for v := range 2 {\n\t_ = v\n}', false],
  ['select {\ncase v := <-ch:\n\t_ = v\ndefault:\n}', false],
];

/**
 * A loop with that body. With `constant`, v is a constant the loop body sees instead, which
 * nothing may change: go/types then finds errors where the body would change it.
 */
const writing = (body: string, constant: boolean) =>
  lines(
    'package p',
    '',
    'import (',
    '\t"fmt"',
    '\t"strconv"',
    ')',
    '',
    'var _, _ = fmt.Sprint, strconv.Itoa',
    '',
    'func f(ch chan int, x int, err error) {',
    ...(constant ? ['\tconst v = 0', '\tfor range 3 {'] : ['\tfor v := range 3 {']),
    '\t\t_ = v',
    ...body.split('\n').map((line) => `\t\t${line}`),
    '\t}',
    '\t_, _, _ = ch, x, err',
    '}',
  );

describe('what may change a variable', () => {
  it('is any write to it, wherever it is written from, and no write to one that hides it', () => {
    for (const [body, written] of WRITES) {
      const { analysis } = analysed(writing(body, false));
      const [loop] = analysis.all
        .flatMap((scope) => [...scope.variables.values()])
        .filter((variable) => variable.name === 'v')
        .sort((a, b) => a.declaration.start - b.declaration.start);
      expect(loop && isChanged(loop), body).toBe(written);
    }
  });

  it.runIf(go)('is what go/types refuses to do to a constant', { timeout: GO_TEST_MS }, () => {
    const judged = judgeSnippets(
      WRITES.flatMap(([body]) => [writing(body, false), writing(body, true)]),
    );
    WRITES.forEach(([body, written], i) => {
      expect(judged[2 * i]?.errors, body).toBe(0);
      expect((judged[2 * i + 1]?.errors ?? 0) > 0, body).toBe(written);
    });
  });
});
