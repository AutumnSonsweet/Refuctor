/**
 * The transforms only the Go legacy and summit levels run: code just in case, globals in a bag,
 * counts nobody reads, layers that pass calls on, a function that does every job, and dead code.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { refuctorGoFile } from '../../../src/engine/go/index.ts';
import { GO_PIPELINE } from '../../../src/engine/go/transforms/index.ts';
import type { RefuctorOptions } from '../../../src/engine/types.ts';
import { checkGoFile, differenceOf, findGo } from '../../../src/verify/go/toolchain.ts';
import { finishedCheck, go, goEnv, loadGoGrammar } from '../../helpers/go.ts';
import { alone, expectFormatted, GO_VERSION, lines, mess, messes, SWEEP } from './mess.ts';

beforeAll(loadGoGrammar);

describe('Go code just in case', () => {
  const source = lines(
    'package main',
    '',
    'import (',
    '\t"errors"',
    '\t"strconv"',
    '\t"sync"',
    ')',
    '',
    'var failure error',
    '',
    'type shelf struct{ err error }',
    '',
    'func parse(text string) (int, error) {',
    '\tn, err := strconv.Atoi(text)',
    '\tif err != nil {',
    '\t\treturn 0, err',
    '\t}',
    '\tvar wg sync.WaitGroup',
    '\tmu := sync.Mutex{}',
    '\ts := shelf{}',
    '\tvar total int',
    '\tcount := 0',
    '\tnames := []string{"a"}',
    '\tif failure != nil {',
    '\t\treturn 0, failure',
    '\t}',
    '\tif s.err != nil {',
    '\t\treturn 0, s.err',
    '\t}',
    '\tmu.Lock()',
    '\tmu.Unlock()',
    '\twg.Wait()',
    '\ttotal = n + count + len(names)',
    '\treturn total, errors.New("x")',
    '}',
  );
  let all: Set<string>;
  beforeAll(() => {
    all = messes(source, alone('just-in-case', 'legacy'));
  });

  it('checks an error twice, and uses each variable it has just declared', () => {
    const guard = '\tif err != nil {\n\t\treturn 0, err\n\t}\n';
    const found = [
      `${guard}${guard}`,
      '\tn, err := strconv.Atoi(text)\n\t_ = err\n',
      '\tvar total int\n\t_ = total\n',
      '\tcount := 0\n\t_ = count\n',
      '\tnames := []string{"a"}\n\t_ = names\n',
    ];
    expect(found.filter((text) => ![...all].some((code) => code.includes(text)))).toEqual([]);
  });

  it('copies no value that may hold a lock, and checks again only local variables', () => {
    for (const code of all) {
      // go vet reports a sync.WaitGroup or sync.Mutex copied, in a struct or not.
      expect(code).not.toMatch(/_ = (wg|mu|s)\n/);
      // A package's variable or a field may change between the two checks.
      expect(code.match(/if failure != nil/g)).toHaveLength(1);
      expect(code.match(/if s\.err != nil/g)).toHaveLength(1);
    }
  });

  it('is legacy code: the contractor writes none', () => {
    const contractor = mess(source, { level: 'contractor' });
    expect(contractor).not.toMatch(/\t_ = |(if err != nil \{\n\t\treturn 0, err\n\t\}\n){2}/);
  });
});

describe('Go dead code', () => {
  const source = lines(
    'package main',
    '',
    'import "fmt"',
    '',
    'type shelf struct{ items []string }',
    '',
    'func (s *shelf) add(item string) int {',
    '\ts.items = append(s.items, item)',
    '\treturn len(s.items)',
    '}',
    '',
    'func (shelf) size() int { return 0 }',
    '',
    'func (*shelf) name(prefix string) string {',
    '\treturn prefix + "shelf"',
    '}',
    '',
    'func first[T any](items []T) T {',
    '\treturn items[0]',
    '}',
    '',
    'func main() {',
    '\ts := &shelf{}',
    '\tfmt.Println(s.add("a"), s.name("my "), first(s.items))',
    '}',
  );

  it('defines old copies nothing calls, until the file is twenty times its size', () => {
    const code = mess(source, { ...alone('dead-code', 'summit'), locale: 'en' });
    expect(code.length / source.length).toBeGreaterThan(19);
    expect(code.length / source.length).toBeLessThan(22);
    // Each copy after the function it copies, its names made old, a method's receiver first.
    const copies = [
      [
        '\treturn len(s.items)\n}\n\n// ',
        'var _ = func(s_old *shelf, item_old string) int {\n',
        '\ts_old.items = append(s_old.items, item_old)\n\treturn len(s_old.items)\n}\n',
      ],
      [
        '\treturn prefix + "shelf"\n}\n\n// ',
        'var _ = func(_ *shelf, prefix_old string) string {\n\treturn prefix_old + "shelf"\n}\n',
      ],
      ['\ts_old := &shelf{}\n', 'var _ = func() {\n'],
    ];
    for (const [after, ...texts] of copies) {
      expect(code).toContain(after);
      for (const text of texts) expect(code).toContain(text);
    }
    // A copy comes after a comment, with a blank line above it.
    expect(code.match(/\n\n\/\/ [^\n]+\nvar _ = func/g)).toHaveLength(
      code.match(/var _ = func/g)?.length ?? -1,
    );
    // Functions on one line stay so only while they are short; literals take no type parameters.
    expect(code).not.toMatch(/var _ = func\((\w+ )?shelf\) int|var _ = func\(\w+ \[\]T\)/);
  });

  it('is the summit’s alone', () => {
    expect(mess(source, { level: 'legacy' })).not.toContain('var _ = func');
    expect(mess(source, { level: 'summit' })).toContain('var _ = func');
  });

  it('lays copies out as gofmt does: a parameter a line, and a blank line before what follows', () => {
    const tight = lines(
      'package main',
      '',
      'type box struct{ n int }',
      '',
      'func (b *box) add(',
      '\tn int,',
      '\tm int,',
      ') int {',
      '\tb.n += n + m',
      '\treturn b.n',
      '}',
      'func (b *box) get() int {',
      '\treturn b.n',
      '}',
    );
    const all = new Set(
      [1, 2, 3].map((seed) => mess(tight, { ...alone('dead-code', 'summit'), seed })),
    );
    for (const code of all) {
      expect(code).toContain('var _ = func(\n\tb_old *box,\n\tn_old int,\n\tm_old int,\n) int {\n');
      expect(code).toMatch(/\n}\n\nfunc \(b \*box\) get\(\) int \{\n/);
      expect(code.endsWith('}\n')).toBe(true);
    }
    expectFormatted(all);
  });
});

/** A program with variables at its top level, some of which may go into the bag. */
const GLOBALS = lines(
  'package main',
  '',
  'import (',
  '\t"fmt"',
  '\t"strings"',
  ')',
  '',
  '// verbose says whether to log.',
  'var verbose = false',
  '',
  'var count int // how many so far',
  '',
  'var (',
  '\t// prefix goes first.',
  '\tprefix = "> "',
  '\tlimit  = -3',
  '\tratio  float64',
  '\tname   string = "x"',
  ')',
  '',
  'var seen = make(map[string]bool)',
  '',
  'var Exported = 1',
  '',
  'var kept = 2',
  '',
  'func shout(s string) string {',
  '\tcount++',
  '\tif verbose {',
  '\t\tfmt.Println("shout", s)',
  '\t}',
  '\tseen[s] = true',
  '\treturn prefix + strings.ToUpper(s)',
  '}',
  '',
  'type box struct{ n int }',
  '',
  'func (b *box) add(n int) {',
  '\tb.n += n * limit',
  '}',
  '',
  '//go:noinline',
  'func twice(n int) int {',
  '\treturn 2 * n',
  '}',
  '',
  'func half(n int) int { return n / 2 }',
  '',
  'func main() {',
  '\tb := &box{}',
  '\tb.add(2)',
  '\tp := &kept',
  '\t*p++',
  '\tratio += 0.5',
  '\tfmt.Println(shout("hi"), shout("yo"), count, ratio, name, b.n, kept, len(seen), Exported)',
  '\tfmt.Println(twice(3), half(8))',
  '}',
);

/**
 * A program whose variables start with literals of Go's own types and with errors, which other
 * variables and comparisons refer to: the slices and arrays may go into the bag, the map and the
 * errors are made as the program starts, and stay.
 */
const VALUES = lines(
  'package main',
  '',
  'import (',
  '\t"errors"',
  '\t"fmt"',
  ')',
  '',
  'var errEmpty = errors.New("empty")',
  '',
  'var errLong = errors.New(`too long`)',
  '',
  'var all = []error{errEmpty, errLong}',
  '',
  'var words = []string{"a", "b"}',
  '',
  'var table = [...]int{1, 2, 3}',
  '',
  'var grid = [2][2]int{{1, 2}, {3, -4}}',
  '',
  'var lookup = map[string][]int{"a": {1}, "b": nil}',
  '',
  'var flags = [3]bool{1: true}',
  '',
  'var wrapped = fmt.Errorf("wrapped: %w", errEmpty)',
  '',
  'func check(s string) error {',
  '\tif s == "" {',
  '\t\treturn errEmpty',
  '\t}',
  '\tif len(s) > 3 {',
  '\t\treturn errLong',
  '\t}',
  '\treturn nil',
  '}',
  '',
  'func main() {',
  '\terr := check("")',
  '\tfmt.Println(err == errEmpty, err == all[0], errors.Is(wrapped, errEmpty))',
  '\tfmt.Println(errors.Is(check("long"), errLong), check("ok") == nil)',
  '\ttable[0] = 9',
  '\tp := &table[1]',
  '\t*p = 7',
  '\tgrid[1][1]++',
  '\twords = append(words, "c")',
  '\tlookup["c"] = []int{2}',
  '\tflags[2] = !flags[1]',
  '\tfmt.Println(len(all), words, table, grid, lookup, flags)',
  '}',
);

/**
 * A program whose method, called through an interface, reads variables before their turn to be
 * initialized comes: the order of initialization does not follow such a call. The constant and
 * the slice and array literals are there from the start; the map is not yet. In a bag in place
 * of `limit`, the map would be made before the call.
 */
const EARLY = lines(
  'package main',
  '',
  'import (',
  '\t"errors"',
  '\t"fmt"',
  ')',
  '',
  'type getter interface{ Get() int }',
  '',
  'type box struct{}',
  '',
  'func (box) Get() int {',
  '\treturn limit + len(sizes) + len(grid[1]) + len(table)',
  '}',
  '',
  'var limit = 10',
  '',
  'var g0 getter = box{}',
  '',
  'var first = g0.Get()',
  '',
  'var sizes = []int{1, 2}',
  '',
  'var grid = [2][]int{{1}, {2, 3}}',
  '',
  'var table = map[string]int{"a": 1}',
  '',
  'var errBad = errors.New("bad")',
  '',
  'func main() {',
  '\tfmt.Println(first, limit, sizes, grid, len(table), errBad)',
  '}',
);

/** Each bag of a mess: its name, and its text from `var` to the brace that ends it. */
const bagsOf = (code: string) =>
  [...code.matchAll(/^var (\w+) (?:= )?struct \{\n[\s\S]*?^\}(?:\{\n[\s\S]*?^\})?$/gm)].map(
    ([text, name]) => ({ name: name as string, text }),
  );

/** The options that run the bag's transforms of the legacy level and skip the rest. */
const BAGS = {
  level: 'legacy',
  skip: GO_PIPELINE.legacy
    .map((transform) => transform.id)
    .filter((id) => id !== 'global-bag' && id !== 'write-only'),
} as const;

describe("Go's global bag", () => {
  let all: Set<string>;
  beforeAll(() => {
    all = messes(GLOBALS, alone('global-bag', 'legacy'));
  });

  it('moves variables into one struct, with their comments, and reads them from it', () => {
    const fields = [
      '\t// verbose says whether to log.',
      '\tverbose bool',
      '\tcount   int // how many so far',
      '\t// prefix goes first.',
      '\tprefix string',
      '\tlimit  int',
      '\tratio  float64',
      '\tname   string',
    ];
    const values = ['\tverbose: false,', '\tprefix:  "> ",', '\tlimit:   -3,', '\tname:    "x",'];
    const every = [...all].find((code) => code.includes('\tverbose bool\n\tcount   int'));
    const [bag] = every ? bagsOf(every) : [];
    if (!every || !bag) throw new Error('no mess took every variable that may go');
    expect(bag.text).toBe(
      `var ${bag.name} = struct {\n${fields.join('\n')}\n}{\n${values.join('\n')}\n}`,
    );
    expect(every).toContain(`\treturn ${bag.name}.prefix + strings.ToUpper(s)\n`);
    expect(every).toContain(`\tb.n += n * ${bag.name}.limit\n`);
    expect(every).toContain(`\t${bag.name}.count++\n\tif ${bag.name}.verbose {\n`);
    expect(every).toContain(`\t${bag.name}.ratio += 0.5\n`);
    expect(every).not.toMatch(/^var (verbose|count|prefix)|^var \(/m);
  });

  it('leaves exported variables, and those set by a call or whose address is taken', () => {
    for (const code of all) {
      for (const kept of ['var seen = make(map[string]bool)', 'var Exported = 1', 'var kept = 2'])
        expect(code).toContain(`\n${kept}\n`);
      expect(code).toContain('\tp := &kept\n');
    }
  });

  it('takes two variables at least, and lays the file out as gofmt does', () => {
    for (const code of all) {
      for (const { text } of bagsOf(code)) {
        const struct = text.slice(0, text.indexOf('\n}'));
        expect(struct.match(/^\t\w+ +\S+/gm)?.length).toBeGreaterThanOrEqual(2);
      }
    }
    expect(new Set([...all].map((code) => bagsOf(code)[0]?.name)).size).toBeGreaterThan(3);
    expectFormatted(all);
  });

  it("moves slice and array literals of Go's own types made of constants, typed as they are", () => {
    const fields = ['\twords []string', '\ttable [3]int', '\tgrid  [2][2]int', '\tflags [3]bool'];
    const values = [
      '\twords: []string{"a", "b"},',
      '\ttable: [...]int{1, 2, 3},',
      '\tgrid:  [2][2]int{{1, 2}, {3, -4}},',
      '\tflags: [3]bool{1: true},',
    ];
    const codes = messes(VALUES, alone('global-bag', 'legacy'));
    const every = [...codes].find((code) => code.includes('\twords []string\n\ttable [3]int\n'));
    const [bag] = every ? bagsOf(every) : [];
    if (!every || !bag) throw new Error('no mess took every variable that may go');
    expect(bag.text).toBe(
      `var ${bag.name} = struct {\n${fields.join('\n')}\n}{\n${values.join('\n')}\n}`,
    );
    expect(every).toContain(`\tp := &${bag.name}.table[1]\n`);
    expectFormatted(codes);
  });

  it('leaves maps and errors, which the program makes as it starts', () => {
    const aliased = VALUES.replace('\t"errors"\n', '\terrs "errors"\n').replace(
      /errors\.(New|Is)/g,
      'errs.$1',
    );
    for (const source of [VALUES, aliased]) {
      for (const code of messes(source, alone('global-bag', 'legacy'))) {
        expect(code).toMatch(/\nvar errEmpty = (errors|errs)\.New\("empty"\)\n/);
        expect(code).toContain('\nvar all = []error{errEmpty, errLong}\n');
        expect(code).toContain('\nvar lookup = map[string][]int{"a": {1}, "b": nil}\n');
      }
    }
  });

  it('leaves a map and an error that code may read before their turn, through an interface', () => {
    const codes = [...messes(EARLY, alone('global-bag', 'legacy'))];
    expect(codes.some((code) => bagsOf(code).length > 0)).toBe(true);
    for (const code of codes) {
      expect(code).toContain('\nvar table = map[string]int{"a": 1}\n');
      expect(code).toContain('\nvar errBad = errors.New("bad")\n');
    }
  });

  it('moves nothing another file of the package spells, nor anything where that is not known', () => {
    for (const code of messes(
      GLOBALS,
      alone('global-bag', 'legacy'),
      new Set(['count', 'limit']),
    )) {
      expect(code).toContain('\nvar count int // how many so far\n');
      // A group goes whole or not at all.
      expect(code).toContain('\n\tprefix = "> "\n');
    }
    const options = { ...alone('global-bag', 'legacy'), seed: 1, locale: 'en' } as const;
    const unknown = refuctorGoFile(GLOBALS, options as RefuctorOptions, 'main.go');
    expect(unknown.ok && unknown.code).toBe(GLOBALS);
  });

  it('leaves a file that imports reflect or unsafe, or whose names code may reach unchecked', () => {
    const variants = [
      GLOBALS.replace('\t"strings"\n', '\t"strings"\n\t"unsafe"\n'),
      GLOBALS.replace('\t"fmt"\n', '\t"fmt"\n\t"reflect"\n'),
      GLOBALS.replace(
        '\t"strings"\n)\n',
        '\t"strings"\n\t_ "unsafe"\n)\n\n//go:linkname nanotime\n',
      ),
      `${GLOBALS}\nfunc nanotime() int64\n`,
    ];
    for (const variant of variants) {
      for (const code of messes(variant, BAGS)) expect(code).toBe(variant);
    }
  });
});

describe('Go counts nobody reads', () => {
  let all: Set<string>;
  beforeAll(() => {
    all = messes(GLOBALS, alone('write-only', 'legacy'));
  });

  it('count calls in a bag of their own as functions start, imported as gofmt sorts it', () => {
    const counted = [...all].filter((code) => /\n\t\w+\.\w+\.Add\(1\)\n/.test(code));
    expect(counted.length).toBeGreaterThan(20);
    for (const code of counted) {
      const [bag] = bagsOf(code);
      if (!bag) throw new Error(`no bag:\n${code}`);
      expect(bag.text).toMatch(/^var \w+ struct \{\n(\t\w+ +atomic\.Int64\n)+\}$/);
      expect(code).toContain('import (\n\t"fmt"\n\t"strings"\n\t"sync/atomic"\n)\n\nvar ');
      for (const [, name, field] of code.matchAll(/\n\t(\w+)\.(\w+)\.Add\(1\)\n/g)) {
        expect(name).toBe(bag.name);
        expect(bag.text).toMatch(new RegExp(`\\n\\t${field} +atomic\\.Int64\\n`));
      }
    }
    expectFormatted(all);
  });

  it('count in the global bag, after a blank line, where there is one', () => {
    const both = [...messes(GLOBALS, BAGS)].filter((code) => code.includes('.Add(1)'));
    expect(both.some((code) => /\tname +string\n\n\t\w+ +atomic\.Int64\n/.test(code))).toBe(true);
    expectFormatted(both);
  });

  it('count nothing in a function with a directive, or written on one line', () => {
    for (const code of all) {
      expect(code).toContain('//go:noinline\nfunc twice(n int) int {\n\treturn 2 * n\n}\n');
      expect(code).toContain('\nfunc half(n int) int { return n / 2 }\n');
    }
  });

  it('use atomic as the file imports it, and nothing before Go 1.19 or where the name is taken', () => {
    const aliased = GLOBALS.replace('\t"strings"\n', '\t"strings"\n\tat "sync/atomic"\n');
    const codes = [...messes(aliased, alone('write-only', 'legacy'))];
    expect(codes.some((code) => code.includes(' at.Int64\n'))).toBe(true);
    expect(codes.every((code) => !code.includes('atomic.Int64'))).toBe(true);
    for (const code of messes(GLOBALS, alone('write-only', 'legacy'), new Set(['atomic'])))
      expect(code).toBe(GLOBALS);
    for (const version of ['1.18', '1.4', undefined]) {
      for (const { seed, locale } of SWEEP.slice(0, 5)) {
        const options = { ...alone('write-only', 'legacy'), seed, locale } as RefuctorOptions;
        const pkg = { names: new Set<string>(), readsLines: false, words: new Set<string>() };
        const result = refuctorGoFile(GLOBALS, options, 'main.go', { ...pkg, version });
        expect(result.ok && result.code).toBe(GLOBALS);
      }
    }
  });
});

/** A program with functions that may get layers, and functions that may not. */
const LAYERED = lines(
  'package main',
  '',
  'import (',
  '\t"errors"',
  '\t"fmt"',
  '\t"strings"',
  ')',
  '',
  '// total adds them up.',
  'func total(xs ...int) (sum int) {',
  '\tfor _, x := range xs {',
  '\t\tsum += x',
  '\t}',
  '\treturn sum',
  '}',
  '',
  'func pair(int, string) (int, error) { return 0, nil }',
  '',
  'func shout(_ int, s string) string {',
  '\treturn strings.ToUpper(s)',
  '}',
  '',
  'func even(n int) bool {',
  '\tif n == 0 {',
  '\t\treturn true',
  '\t}',
  '\treturn odd(n - 1)',
  '}',
  '',
  'func odd(n int) bool {',
  '\tif n == 0 {',
  '\t\treturn false',
  '\t}',
  '\treturn even(n - 1)',
  '}',
  '',
  'func fact(n int) int {',
  '\tif n <= 1 {',
  '\t\treturn 1',
  '\t}',
  '\treturn n * fact(n-1)',
  '}',
  '',
  'func cleanup() {',
  '\tif r := recover(); r != nil {',
  '\t\tfmt.Println("recovered", r)',
  '\t}',
  '}',
  '',
  'func log(msg string) {',
  '\tfmt.Println(msg)',
  '}',
  '',
  'func a() int  { return 1 }',
  'func bb() int { return 2 }',
  '',
  '//go:noinline',
  'func kept(n int) int { return n }',
  '',
  'func Exported() int { return total(1) }',
  '',
  'func apply(f func(...int) int) int { return f(4, 5) }',
  '',
  'func risky() (err error) {',
  '\tdefer cleanup()',
  '\tdefer log("deferred")',
  '\treturn errors.New("x")',
  '}',
  '',
  'func main() {',
  '\tfmt.Println(total(1, 2, 3), total(), apply(total))',
  '\tn, err := pair(1, "x")',
  '\tfmt.Println(n, err, shout(1, "hi"), even(4), fact(5))',
  '\tlog("hello")',
  '\tfmt.Println(a(), bb(), kept(3), Exported(), risky())',
  '\tfunc() {',
  '\t\tdefer func() { fmt.Println(recover()) }()',
  '\t\tpanic(shout(0, "boom"))',
  '\t}()',
  '}',
);

/** A program with functions that take and return the same, some of which may merge. */
const GOD = lines(
  'package main',
  '',
  'import (',
  '\t"errors"',
  '\t"fmt"',
  '\t"strconv"',
  '\t"strings"',
  ')',
  '',
  '// parseAge reads an age.',
  'func parseAge(s string) (int, error) {',
  '\tn, err := strconv.Atoi(strings.TrimSpace(s))',
  '\tif err != nil {',
  '\t\treturn 0, err',
  '\t}',
  '\tif n < 0 {',
  '\t\treturn 0, errors.New("negative")',
  '\t}',
  '\treturn n, nil',
  '}',
  '',
  'func parseCount(s string) (int, error) {',
  '\tif s == "" {',
  '\t\treturn 0, nil',
  '\t}',
  '\treturn strconv.Atoi(s)',
  '}',
  '',
  'func parseFixed(string) (int, error) { return 42, nil }',
  '',
  'func parseLen(text string) (int, error) {',
  '\tfor i, r := range text {',
  "\t\tif r == '!' {",
  '\t\t\treturn i, nil',
  '\t\t}',
  '\t}',
  '\treturn len(text), nil',
  '}',
  '',
  'func greet(name string) {',
  '\tfmt.Println("hello", name)',
  '}',
  '',
  'func wave(who string) {',
  '\tif who == "" {',
  '\t\treturn',
  '\t}',
  '\tfmt.Println("wave", who)',
  '}',
  '',
  'func shout(s string) {',
  '\ts, n := strings.ToUpper(s), len(s)',
  '\tfmt.Println(s, n)',
  '}',
  '',
  'func sum(xs ...int) int {',
  '\tt := 0',
  '\tfor _, x := range xs {',
  '\t\tt += x',
  '\t}',
  '\treturn t',
  '}',
  '',
  'func product(ys ...int) int {',
  '\tp := 1',
  '\tfor _, y := range ys {',
  '\t\tp *= y',
  '\t}',
  '\treturn p',
  '}',
  '',
  'func withDefer(s string) {',
  '\tdefer fmt.Println("done", s)',
  '}',
  '',
  'func main() {',
  '\tfor _, s := range []string{"12", " 7 ", "-1", "x", ""} {',
  '\t\ta, err := parseAge(s)',
  '\t\tc, err2 := parseCount(s)',
  '\t\tf, _ := parseFixed(s)',
  '\t\tl, _ := parseLen(s + "!")',
  '\t\tfmt.Println(a, err, c, err2, f, l)',
  '\t}',
  '\tgreet("bob")',
  '\twave("amy")',
  '\twave("")',
  '\tshout("hey")',
  '\tfmt.Println(sum(1, 2, 3), product(2, 3), sum(), product())',
  '\twithDefer("x")',
  '\tapply := parseCount',
  '\tfmt.Println(apply("5"))',
  '}',
);

/** A layer of `total`: its name, and the name of the function it calls. */
const LAYER = /\nfunc (\w+)\(xs \.\.\.int\) int \{\n\treturn (\w+)\(xs\.\.\.\)\n\}\n/g;

describe('Go layers that only pass calls on', () => {
  let all: Set<string>;
  beforeAll(() => {
    all = messes(LAYERED, alone('lasagna', 'legacy'));
  });

  it('come after the function, each calling the one before, and callers enter at different ones', () => {
    const layered = [...all].filter((code) => code.includes('(xs...)\n'));
    expect(layered.length).toBeGreaterThan(3);
    for (const code of layered) {
      const layers = [...code.matchAll(LAYER)].map(([, name, next]) => ({ name, next }));
      const names = layers.map(({ name }) => name);
      expect(layers.map(({ next }) => next)).toEqual(['total', ...names.slice(0, -1)]);
      expect(code).toContain(`\tfmt.Println(${names.at(-1)}(1, 2, 3), `);
      // A function value stays the function.
      expect(code).toContain('(total))\n');
      expect(code).toContain('\treturn sum\n}\n\nfunc ');
    }
    expectFormatted(all);
  });

  it('name the parameters that have no name, and give results their types alone', () => {
    const codes = [...all].join('\n');
    expect(codes).toMatch(
      /\nfunc \w+\((\w+) int, (\w+) string\) \(int, error\) \{\n\treturn \w+\(\1, \2\)\n\}\n/,
    );
    expect(codes).toMatch(
      /\nfunc \w+\((\w+) int, s string\) string \{\n\treturn \w+\(\1, s\)\n\}\n/,
    );
    expect(codes).toMatch(/\nfunc \w+\(msg string\) \{\n\t\w+\(msg\)\n\}\n/);
  });

  it('leave recursion, deferred calls, directives and functions lined up on one line', () => {
    for (const code of all) {
      expect(code).not.toMatch(/\{\n\t(return )?(even|odd|fact|kept|Exported|cleanup|a)\(/);
      expect(code).toContain('\tdefer cleanup()\n\tdefer log("deferred")\n');
      expect(code).toContain('\nfunc a() int  { return 1 }\nfunc bb() int { return 2 }\n');
      expect(code).toContain(', even(4), fact(5))\n');
    }
  });
});

/** A do-everything function's header: its name, its first parameter's name, and its second's. */
const GOD_HEADER = /\nfunc (\w+)\((\w+) int, (\w+) string\) \(int, error\) \{\n/;

describe('Go do-everything function', () => {
  let all: Set<string>;
  beforeAll(() => {
    all = messes(GOD, alone('god-function', 'legacy'));
  });

  it('takes in functions that take and return the same, which then call it with their number', () => {
    let seen = 0;
    for (const code of all) {
      const [, god, selector, param] = GOD_HEADER.exec(code) ?? [];
      const forwarder = `\nfunc parseAge(s string) (int, error) {\n\treturn ${god}(`;
      const at = code.indexOf(forwarder);
      if (!god || at === -1) continue;
      seen++;
      const mode = code.slice(at + forwarder.length).split(',')[0];
      expect(code).toContain(`// parseAge reads an age.${forwarder}${mode}, s)\n}\n`);
      expect(code).toContain(`\n\tswitch ${selector} {\n`);
      expect(code).toContain(
        `\n\tcase ${mode}:\n\t\tn, err := strconv.Atoi(strings.TrimSpace(${param}))\n\t\tif err != nil {\n`,
      );
      expect(code).toContain('\n\tdefault:\n\t\tpanic("unreachable")\n\t}\n}\n');
    }
    expect(seen).toBeGreaterThan(3);
    const variadic = /\nfunc \w+\(\w+ int, \w+ \.\.\.int\) int \{\n\tswitch /;
    expect([...all].some((code) => variadic.test(code))).toBe(true);
    expectFormatted(all);
  });

  it('leaves bodies that need a function of their own', () => {
    for (const code of all) {
      expect(code).toContain('func shout(s string) {\n\ts, n := strings.ToUpper(s), len(s)\n');
      expect(code).toContain('func withDefer(s string) {\n\tdefer fmt.Println("done", s)\n}\n');
    }
  });

  it('has callers call it with a magic number, where gofmt leaves the arguments as they are', () => {
    const codes = [...all];
    expect(codes.some((code) => /\t\ta, err := \w+\(\d, s\)\n/.test(code))).toBe(true);
    for (const code of codes) expect(code).toContain('parseLen(s + "!")');
  });
});

/**
 * Functions that take any number of values of any type, some passing them on to fmt.Printf, which
 * go vet takes for wrappers of it.
 */
const WRAPPERS = lines(
  'package main',
  '',
  'import "fmt"',
  '',
  'func logf(format string, args ...any) {',
  '\tfmt.Printf(format, args...)',
  '}',
  '',
  'func joinAll(sep string, parts ...any) {',
  '\tfmt.Println(sep, parts)',
  '}',
  '',
  'func warnf(format string, args ...interface{}) {',
  '\tfmt.Printf(format, args...)',
  '}',
  '',
  'func noteAll(sep string, parts ...interface{}) {',
  '\tfmt.Print(sep, parts, "\\n")',
  '}',
  '',
  'func main() {',
  '\tlogf("%d\\n", 1)',
  '\tjoinAll(", ", "a", 1)',
  '\tjoinAll("-", "b")',
  '\twarnf("%s\\n", "x")',
  '\tnoteAll(";", 2)',
  '}',
);

describe('Go functions that take any number of anything', () => {
  it('stay out of the do-everything function, which vet would take for a wrapper of fmt.Printf', () => {
    for (const code of messes(WRAPPERS, alone('god-function', 'legacy')))
      expect(code).toBe(WRAPPERS);
  });
});

/** Functions called with what another call returns, and with arguments of their own. */
const PASSED_ON = lines(
  'package main',
  '',
  'import "fmt"',
  '',
  'func pair() (int, string) {',
  '\treturn 1, "a"',
  '}',
  '',
  'func three() (int, int, int) {',
  '\treturn 1, 2, 3',
  '}',
  '',
  'func show(n int, s string) error {',
  '\tfmt.Println(n, s)',
  '\treturn nil',
  '}',
  '',
  'func tell(n int, s string) error {',
  '\tfmt.Println(s, n)',
  '\treturn nil',
  '}',
  '',
  'func sum(xs ...int) int {',
  '\tt := 0',
  '\tfor _, x := range xs {',
  '\t\tt += x',
  '\t}',
  '\treturn t',
  '}',
  '',
  'func product(ys ...int) int {',
  '\tp := 1',
  '\tfor _, y := range ys {',
  '\t\tp *= y',
  '\t}',
  '\treturn p',
  '}',
  '',
  'func main() {',
  '\t_ = show(pair())',
  '\t_ = tell(pair())',
  '\t_ = show(2, "b")',
  '\t_ = tell(3, "c")',
  '\tnums := []int{4, 5}',
  '\tfmt.Println(sum(three()), product(three()))',
  '\tfmt.Println(sum(nums...), product(nums...), sum(1, 2), product(6))',
  '\tfmt.Println(sum(), product(7, 8, 9))',
  '}',
);

describe('Go calls that pass on what another call returns', () => {
  it('keep calling the function, not the do-everything function', () => {
    const codes = [...messes(PASSED_ON, alone('god-function', 'legacy'))];
    expect(codes.some((code) => code.includes('\tswitch '))).toBe(true);
    for (const code of codes) {
      expect(code).toContain('\t_ = show(pair())\n\t_ = tell(pair())\n');
      expect(code).toContain('\tfmt.Println(sum(three()), product(three()))\n');
      // Nor does a variadic function called with fewer arguments or more than it has parameters.
      expect(code).toContain('\tfmt.Println(sum(), product(7, 8, 9))\n');
    }
    // Arguments one a parameter, or spread into the variadic one, go to it.
    expect(codes.some((code) => /\t_ = \w+\(\d, 2, "b"\)\n/.test(code))).toBe(true);
    expect(codes.some((code) => /\(\w+\(\d, nums\.\.\.\), /.test(code))).toBe(true);
    expectFormatted(codes);
  });

  it('go through layers, which take what the function takes', () => {
    const codes = [...messes(PASSED_ON, alone('lasagna', 'legacy'))];
    const entered = /\t_ = (?!show\b)\w+\(pair\(\)\)\n/;
    expect(codes.some((code) => entered.test(code))).toBe(true);
    expect(codes.some((code) => /\tfmt\.Println\((?!sum\b)\w+\(three\(\)\), /.test(code))).toBe(
      true,
    );
    expectFormatted(codes);
  });
});

describe.runIf(go)('Go legacy programs with Go', () => {
  /** What Go makes of a program: its build, go vet's findings, and a run. */
  const check = async (code: string) => {
    const found = findGo(go, goEnv());
    if (!found.ok) throw new Error('go does not run');
    return finishedCheck(
      await checkGoFile(
        found.toolchain,
        { name: 'main.go', code },
        { goVersion: GO_VERSION, run: true, runTimeoutMs: 30_000, env: goEnv() },
      ),
    );
  };

  it('build, vet and print the same with globals and counts in a bag', async () => {
    const original = await check(GLOBALS);
    expect(original.vet).toEqual({ ok: true, findings: {} });
    expect(original.run).toMatchObject({ ok: true, exitCode: 0 });
    const codes = new Set([
      ...SWEEP.slice(0, 2).map((options) => mess(GLOBALS, { ...BAGS, ...options })),
      ...SWEEP.slice(2, 4).map((options) => mess(GLOBALS, { level: 'legacy', ...options })),
    ]);
    expect([...codes].some((code) => code.includes('.Add(1)\n'))).toBe(true);
    expect([...codes].some((code) => code.includes('.count++\n'))).toBe(true);
    for (const code of codes) {
      expect(differenceOf(original, await check(code)), code).toBeUndefined();
    }
    // Four builds for the host, four for wasip1 and four vets, on a machine that may be busy.
  }, 300_000);

  it('read what is in the bag as early as before, through an interface', async () => {
    // A bag in place of `limit`, before the call, and one after it, which is there before any
    // code runs all the same: the compiler writes a struct literal of slices into the program.
    const late = EARLY.replace('var limit = 10\n\n', '').replace(
      'var first = g0.Get()\n',
      'var first = g0.Get()\n\nvar limit = 10\n',
    );
    for (const source of [EARLY, late]) {
      const original = await check(source);
      expect(original.vet).toEqual({ ok: true, findings: {} });
      // The constant and the literals are there before any code runs, the map not yet.
      expect(original.run).toMatchObject({
        ok: true,
        stdout: '14 10 [1 2] [[1] [2 3]] 1 bad\n',
      });
      const codes = new Set(
        SWEEP.slice(0, 6).map((options) =>
          mess(source, { ...alone('global-bag', 'legacy'), ...options }),
        ),
      );
      const bagged = [...codes].filter((code) => bagsOf(code).length > 0);
      expect(bagged.length).toBeGreaterThan(0);
      for (const code of bagged) {
        expect(differenceOf(original, await check(code)), code).toBeUndefined();
      }
    }
  }, 300_000);

  it('keep literals as they were in the bag, and errors the same errors beside it', async () => {
    const original = await check(VALUES);
    expect(original.vet).toEqual({ ok: true, findings: {} });
    expect(original.run).toMatchObject({
      ok: true,
      exitCode: 0,
      stdout: expect.stringContaining('true true true\ntrue true\n'),
    });
    const codes = new Set(
      SWEEP.slice(0, 3).map((options) => mess(VALUES, { ...BAGS, ...options })),
    );
    expect([...codes].some((code) => code.includes('.table'))).toBe(true);
    for (const code of codes) {
      expect(differenceOf(original, await check(code)), code).toBeUndefined();
    }
  }, 300_000);

  it('vet layers of wrappers of fmt.Printf as it vets the functions', async () => {
    const original = await check(WRAPPERS);
    expect(original.vet).toEqual({ ok: true, findings: {} });
    const codes = new Set(
      SWEEP.slice(0, 4).map((options) =>
        mess(WRAPPERS, { ...alone('lasagna', 'legacy'), ...options }),
      ),
    );
    const layered = [...codes].filter((code) => code.includes('(format, args...)\n}\n\nfunc '));
    expect(layered.length).toBeGreaterThan(0);
    for (const code of layered) {
      expect(differenceOf(original, await check(code)), code).toBeUndefined();
    }
  }, 300_000);

  it('build and print the same with calls of a do-everything function, or of layers, that pass on what another call returns', async () => {
    const original = await check(PASSED_ON);
    expect(original.vet).toEqual({ ok: true, findings: {} });
    const codes = new Set(
      ['god-function', 'lasagna'].flatMap((id) =>
        SWEEP.slice(0, 2).map((options) =>
          mess(PASSED_ON, { ...alone(id as 'lasagna', 'legacy'), ...options }),
        ),
      ),
    );
    for (const code of codes) {
      expect(differenceOf(original, await check(code)), code).toBeUndefined();
    }
  }, 300_000);

  it('run the same with layers and a do-everything function', async () => {
    for (const source of [LAYERED, GOD]) {
      const original = await check(source);
      expect(original.vet).toEqual({ ok: true, findings: {} });
      expect(original.run).toMatchObject({ ok: true, exitCode: 0 });
      const codes = new Set(
        SWEEP.slice(0, 3).map((options) => mess(source, { level: 'legacy', ...options })),
      );
      for (const code of codes) {
        expect(differenceOf(original, await check(code)), code).toBeUndefined();
      }
    }
  }, 300_000);
});
