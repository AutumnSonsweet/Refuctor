/** The Go contractor's transforms: arrow code, boolean detours, old idioms and cloned functions. */
import { beforeAll, describe, expect, it } from 'vitest';
import { refuctorGoFile } from '../../../src/engine/go/index.ts';
import type { Level } from '../../../src/engine/types.ts';
import { loadGoGrammar } from '../../helpers/go.ts';
import { alone, expectFormatted, lines, mess, messes } from './mess.ts';
import { SAMPLES } from './samples.ts';

beforeAll(loadGoGrammar);

/** The texts no mess of the set has. */
const missing = (all: Set<string>, ...texts: string[]) =>
  texts.filter((text) => ![...all].some((code) => code.includes(text)));

describe('the Go pipelines', () => {
  it('run the transforms of each level in order, and those of the levels below', () => {
    const ids = (level: Level) => {
      const result = refuctorGoFile(SAMPLES.shelf, { level, seed: 1, locale: 'zh' }, 'main.go');
      return result.ok ? result.runs.map((run) => run.id) : [];
    };
    const contractor = [
      'arrow-code',
      'boolean-detour',
      'old-idioms',
      'rename-lying',
      'rename-meaningless',
      'clone-functions',
      'rename-style',
    ];
    const legacy = [
      'god-function',
      'lasagna',
      ...contractor,
      'global-bag',
      'write-only',
      'just-in-case',
      'comments',
    ];
    expect(ids('contractor')).toEqual([...contractor, 'comments']);
    expect(ids('legacy')).toEqual(legacy);
    expect(ids('summit')).toEqual([...legacy, 'dead-code']);
  });
});

describe('Go arrow code', () => {
  const guarded = lines(
    'package main',
    '',
    'import (',
    '\t"errors"',
    '\t"strconv"',
    ')',
    '',
    'func load(text string) (int, error) {',
    '\tif text == "" {',
    '\t\treturn 0, errors.New("empty")',
    '\t}',
    '\tn, err := strconv.Atoi(text)',
    '\tif err != nil {',
    '\t\treturn 0, err',
    '\t}',
    '\tif !valid(n) {',
    '\t\treturn 0, errors.New("invalid")',
    '\t}',
    '\treturn n * 2, nil',
    '}',
    '',
    'func valid(n int) bool {',
    '\tif n < 0 {',
    '\t\treturn false',
    '\t}',
    '\treturn n < 100',
    '}',
  );

  it('turns guards round into a pyramid, and puts a return after an if in an else', () => {
    expect(mess(guarded, { ...alone('arrow-code'), seed: 10 })).toBe(
      lines(
        'package main',
        '',
        'import (',
        '\t"errors"',
        '\t"strconv"',
        ')',
        '',
        'func load(text string) (int, error) {',
        '\tif text != "" {',
        '\t\tn, err := strconv.Atoi(text)',
        '\t\tif err == nil {',
        '\t\t\tif valid(n) {',
        '\t\t\t\treturn n * 2, nil',
        '\t\t\t} else {',
        '\t\t\t\treturn 0, errors.New("invalid")',
        '\t\t\t}',
        '\t\t} else {',
        '\t\t\treturn 0, err',
        '\t\t}',
        '\t} else {',
        '\t\treturn 0, errors.New("empty")',
        '\t}',
        '}',
        '',
        'func valid(n int) bool {',
        '\tif n < 0 {',
        '\t\treturn false',
        '\t} else {',
        '\t\treturn n < 100',
        '\t}',
        '}',
      ),
    );
    expect(missing(messes(guarded, alone('arrow-code')), '\tif !(n < 0) {\n')).toEqual([]);
  });

  it('leaves code that a block of its own or an else would change', () => {
    const sources = [
      // `:=` would declare a new err in the block, instead of setting the result.
      lines(
        'package main',
        '',
        'import "strconv"',
        '',
        'func parse(text string) (n int, err error) {',
        '\tif text == "" {',
        '\t\treturn 0, nil',
        '\t}',
        '\tm, err := strconv.Atoi(text)',
        '\treturn n + m, err',
        '}',
      ),
      // A goto may not jump into a block.
      lines(
        'package main',
        '',
        'func jump(n int) int {',
        '\tif n < 0 {',
        '\t\treturn 0',
        '\t}',
        '\tgoto done',
        'done:',
        '\treturn n',
        '}',
      ),
      // fallthrough must stay the last statement of its case.
      lines(
        'package main',
        '',
        'func kind(n int) string {',
        '\tswitch n {',
        '\tcase 0:',
        '\t\tif n < 0 {',
        '\t\t\treturn "never"',
        '\t\t}',
        '\t\tfallthrough',
        '\tcase 1:',
        '\t\treturn "small"',
        '\t}',
        '\treturn "big"',
        '}',
      ),
      // In the if, or its else, v would be the v of `v, ok := m["a"]`.
      lines(
        'package main',
        '',
        'func lookup(m map[string]int, v int) int {',
        '\tif v, ok := m["a"]; !ok {',
        '\t\treturn v',
        '\t}',
        '\treturn v + 1',
        '}',
      ),
      // In the if's else, the bare return would return results the if's v and err hide, which
      // Go does not allow; nor in the if, turned round.
      lines(
        'package main',
        '',
        'func run(n int, get func(int) (int, error)) (v int, err error) {',
        '\tv = n + 1',
        '\tif v, err := get(n); err != nil {',
        '\t\treturn v, err',
        '\t}',
        '\treturn',
        '}',
      ),
      // Hiding one of them is enough.
      lines(
        'package main',
        '',
        'func span(xs []int, check func([]int) error) (low, high int, err error) {',
        '\tif err := check(xs); err != nil {',
        '\t\treturn 0, 0, err',
        '\t}',
        '\treturn',
        '}',
      ),
      // A raw string one tab deeper would hold another tab.
      lines(
        'package main',
        '',
        'func usage(args []string) string {',
        '\tif len(args) > 0 {',
        '\t\treturn args[0]',
        '\t}',
        '\ttext := `usage:',
        '  run it`',
        '\treturn text',
        '}',
      ),
      // gofmt lines up the comments at the ends of lines next to each other.
      lines(
        'package main',
        '',
        'func clamp(n int) int {',
        '\tif n > 9 {',
        '\t\treturn 9 // the most',
        '\t}',
        '\treturn n',
        '}',
      ),
    ];
    for (const source of sources) {
      expect(messes(source, alone('arrow-code'))).toEqual(new Set([source]));
    }
  });

  it('keeps the parentheses a composite literal needs in a condition', () => {
    const source = lines(
      'package main',
      '',
      'type point struct{ x, y int }',
      '',
      'func (p point) in(n int) bool { return p.x < n }',
      '',
      'func at(x, y int) int {',
      '\tif !(point{x, y}.in(9)) {',
      '\t\treturn 0',
      '\t}',
      '\treturn x + y',
      '}',
    );
    const all = messes(source, alone('arrow-code'));
    // Without them, `point{` would start the if's body.
    expect(missing(all, '\tif (point{x, y}.in(9)) {\n')).toEqual([]);
    for (const code of all) expect(code).toMatch(/\tif !?\(point\{x, y\}\.in\(9\)\) \{\n/);
  });
});

describe('Go boolean detours', () => {
  const source = lines(
    'package main',
    '',
    'type flag bool',
    '',
    'type point struct{ x, y int }',
    '',
    'func ready(ok bool, n int, done flag) bool {',
    '\tif ok {',
    '\t\tn++',
    '\t}',
    '\tif !done {',
    '\t\tn--',
    '\t}',
    '\tfor n > 0 && ok {',
    '\t\tn--',
    '\t}',
    '\treturn n < 3 && ok',
    '}',
    '',
    'func small(n int) bool {',
    '\treturn n < 3',
    '}',
    '',
    'func named(done flag) flag {',
    '\treturn !done',
    '}',
    '',
    'func origin(p point) bool {',
    '\treturn p == point{}',
    '}',
    '',
    'func differ(a, b string) bool {',
    '\tx := a != b',
    '\treturn x',
    '}',
  );
  let all: Set<string>;
  beforeAll(() => {
    all = messes(source, alone('boolean-detour'));
  });

  it('asks whether conditions hold the long way, and returns comparisons through an if', () => {
    expect(
      missing(
        all,
        '\tif ok == true {\n',
        '\tif !!ok {\n',
        '\tif done == false {\n',
        '\tfor (n > 0 && ok) == true {\n',
        '\tfor !!(n > 0 && ok) {\n',
        '\tx := !(a == b)\n',
        '\tif n < 3 {\n\t\treturn true\n\t}\n\treturn false\n',
      ),
    ).toEqual([]);
  });

  it('returns through an if only untyped booleans, and never a composite literal', () => {
    for (const code of all) {
      // `n < 3 && ok` and `!done` are of ok's and done's types, which may be named ones.
      expect(code).toContain('\treturn n < 3 && ok\n');
      expect(code).toContain('\treturn !done\n');
      // `if p == point{} {` reads `point{` as the start of the if's body.
      expect(code).toContain('\treturn p == point{}\n');
    }
  });

  it('changes nothing where a true or a false is not Go’s', () => {
    const own = source.replace('type flag bool', 'type flag bool\n\nconst true = 1 == 1');
    expect(messes(own, alone('boolean-detour'))).toEqual(new Set([own]));
    // Another file of the package may declare one.
    const elsewhere = messes(source, alone('boolean-detour'), new Set(['false']));
    expect(elsewhere).toEqual(new Set([source]));
  });
});

describe('old Go idioms', () => {
  const source = lines(
    'package main',
    '',
    'import "fmt"',
    '',
    'func show(values []any) {',
    '\tfor i := range 3 {',
    '\t\tfmt.Println(i, values)',
    '\t}',
    '\tfor range 2 {',
    '\t\tfmt.Println("again")',
    '\t}',
    '\tfor i := range 4 {',
    '\t\ti++',
    '\t\tfmt.Println(i)',
    '\t}',
    '\tcount := 0',
    '\tname := "shelf"',
    '\tcount++',
    '\tswitch count {',
    '\tcase 1:',
    '\t\tfmt.Println(name)',
    '\tdefault:',
    '\t\tpanic("no")',
    '\t}',
    '}',
    '',
    'func main() {',
    '\tshow(nil)',
    '}',
  );
  let all: Set<string>;
  beforeAll(() => {
    all = messes(source, alone('old-idioms'));
  });

  it('writes interface{}, i += 1, three-part loops, typed vars and needless breaks and returns', () => {
    expect(
      missing(
        all,
        'func show(values []interface{}) {',
        '\tfor i := 0; i < 3; i++ {\n\t\tfmt.Println(i, values)',
        '\tfor i := 0; i < 2; i++ {\n\t\tfmt.Println("again")',
        '\ti += 1\n',
        '\ti = i + 1\n',
        '\tcount += 1\n',
        '\tcount = count + 1\n',
        '\tvar count int = 0\n',
        '\tvar name string = "shelf"\n',
        '\t\tfmt.Println(name)\n\t\tbreak\n\tdefault:',
        '\tshow(nil)\n\treturn\n}',
      ),
    ).toEqual([]);
  });

  it('counts no loop whose variable changes, and adds nothing after what never ends', () => {
    for (const code of all) {
      expect(code).toContain('\tfor i := range 4 {\n');
      expect(code).toContain('\t\tpanic("no")\n\t}\n}\n');
    }
    const own = source.replace('import "fmt"', 'import "fmt"\n\ntype any = int');
    for (const code of messes(own, alone('old-idioms'))) expect(code).not.toContain('interface{}');
    // Nor where another file of the package declares any, int or string.
    for (const code of messes(source, alone('old-idioms'), new Set(['any', 'int', 'string']))) {
      expect(code).not.toMatch(/interface\{\}|var \w+ (int|string) =/);
    }
  });

  it('counts no loop whose variable a receive or another loop sets', () => {
    const loops = lines(
      'package main',
      '',
      'import "fmt"',
      '',
      'func main() {',
      '\tjump := make(chan int, 1)',
      '\tjump <- 3',
      '\tfor i := range 6 {',
      '\t\tselect {',
      '\t\tcase i = <-jump:',
      '\t\tdefault:',
      '\t\t}',
      '\t\tfmt.Print(i, " ")',
      '\t}',
      '\tfor j := range 3 {',
      '\t\tfor j = range 2 {',
      '\t\t}',
      '\t\tfmt.Print(j, " ")',
      '\t}',
      '\tfor k := range 2 {',
      '\t\tfmt.Print(k)',
      '\t}',
      '}',
    );
    const all = messes(loops, alone('old-idioms'));
    expect(missing(all, '\tfor k := 0; k < 2; k++ {\n')).toEqual([]);
    for (const code of all) {
      expect(code).toContain('\tfor i := range 6 {\n');
      expect(code).toContain('\tfor j := range 3 {\n');
    }
  });
});

describe('Go cloned functions', () => {
  const source = lines(
    'package main',
    '',
    'import "fmt"',
    '',
    'type box struct{}',
    '',
    'func (box) size() int { return 1 }',
    '',
    'func double(n int) int {',
    '\treturn n * 2',
    '}',
    '',
    '//go:noinline',
    'func triple(n int) int {',
    '\treturn n * 3',
    '}',
    '',
    'func first[T any](items []T) T {',
    '\treturn items[0]',
    '}',
    '',
    'func report(values []int) {',
    '\ttotal := box{}.size()',
    '\tfor _, v := range values {',
    '\t\ttotal += double(v) + triple(v)',
    '\t}',
    '\tfmt.Println(total, double(total), first(values))',
    '}',
    '',
    'func shadow(n int) int {',
    '\treturn double(n) + 1',
    '}',
    '',
    'func later() func() int {',
    '\treturn func() int {',
    '\t\treturn double(4)',
    '\t}',
    '}',
  );

  it('gives a function a copy of another as a closure at its top, and calls the copy', () => {
    const report = (code: string) =>
      code.slice(code.indexOf('func report'), code.indexOf('func shadow'));
    expect(report(mess(source, { ...alone('clone-functions'), seed: 3 }))).toBe(
      lines(
        'func report(values []int) {',
        '\tdouble_copy := func(n int) int {',
        '\t\treturn n * 2',
        '\t}',
        '\ttotal := box{}.size()',
        '\tfor _, v := range values {',
        '\t\ttotal += double_copy(v) + triple(v)',
        '\t}',
        '\tfmt.Println(total, double_copy(total), first(values))',
        '}',
        '',
      ),
    );
  });

  it('copies no method, generic or marked function, nor into closures or where names hide', () => {
    for (const code of messes(source, alone('clone-functions'))) {
      expect(code).not.toMatch(/(size|triple|first)\S* := func/);
      // shadow's n would hide the n that double's body reads.
      expect(code).toContain('func shadow(n int) int {\n\treturn double(n) + 1\n}');
      // A closure would capture the copy, and take it to the heap.
      expect(code).toContain('func later() func() int {\n\treturn func() int {\n');
    }
  });

  it('leaves the layout gofmt gave the copied functions and the calls as gofmt would', () => {
    const lined = lines(
      'package main',
      '',
      'func one() int   { return 1 }',
      'func three() int { return 3 }',
      '',
      'func count(n int) int {',
      'loop:',
      '\tfor n > one() {',
      '\t\tn -= three()',
      '\t\tcontinue loop',
      '\t}',
      '\treturn n',
      '}',
      '',
      'func pair() int {',
      '\ta := one()   // first',
      '\tb := three() // second',
      '\treturn a + b',
      '}',
    );
    const all = messes(lined, alone('clone-functions'));
    // Each copy a tab in, above the label, on one line without the spaces that lined it up.
    expect(missing(all, ' := func() int { return 1 }\n', ' := func() int { return 3 }\n')).toEqual(
      [],
    );
    for (const code of all) {
      for (const [line] of code.matchAll(/^.* := func.*$/gm)) {
        expect(line).toMatch(/^\t\S+ := func\(\) int \{ return [13] \}$/);
      }
      // A longer name on a line whose comment gofmt lines up would move the comments.
      expect(code).toContain('\ta := one()   // first\n\tb := three() // second\n');
    }
    expectFormatted(all);
  });
});
