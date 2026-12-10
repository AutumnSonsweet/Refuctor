/**
 * Lines and names only Go files get, on top of the shared pools: the shared ones fit any
 * language, these would be out of place elsewhere. The asides copy what Go code really says
 * (`TODO(name):`, `ignore error`, `best effort`, `should never happen` are all over the standard
 * library); the rest makes fun of what Go programmers know too well.
 *
 * No line may start like a list item, a heading or a code block, or like a directive: gofmt
 * rewrites such doc comments, and the Go tools obey directives (`tests/engine/go/pools.test.ts`).
 */
import type { Locale } from '../types.ts';

export interface GoPools {
  /** What a function is said to do, above it: never what it does. */
  readonly misleading: readonly string[];
  /** Asides about the code below: stale plans, warnings, superstition. */
  readonly asides: readonly string[];
  /** Names made up from nothing that only Go code gets. */
  readonly names: GoNames;
}

interface GoNames {
  /** What a method calls its receiver, as programmers from other languages would. */
  readonly receivers: readonly string[];
  /** Names that say the opposite of a common Go name: `err` that is `ok` when set. */
  readonly lies: ReadonlyMap<string, readonly string[]>;
  /** A new loop index, in the order a programmer reaches for the names (`old-idioms.ts`). */
  readonly indexes: readonly string[];
  /** The variable that holds the package's globals (`transforms/bag.ts`). */
  readonly bags: readonly string[];
}

const ZH: GoPools = {
  misleading: [
    '并发安全，多个 goroutine 随便调',
    '兼容 Go 1.0',
    '绕过 GOPATH 的问题',
    'cgo 要用，别内联',
    '零内存分配，跑过 benchmark',
    '给 vendor 里那份用的',
  ],
  asides: [
    'TODO(老王): 处理一下错误',
    '错误先忽略',
    '尽力而为',
    '不可能走到这里',
    '这里没有数据竞争，-race 误报',
    '别开 -race 跑',
    '从 vendor 里抄的',
    'go mod tidy 之后再删',
    '泛型出来之前写的，先不动',
  ],
  names: {
    receivers: ['this', 'self', 'me'],
    lies: new Map([
      ['err', ['ok', 'chengGong', 'meiCuo']],
      ['ok', ['shiBai', 'cuoLe']],
      ['found', ['meiZhaoDao', 'queShi']],
      ['done', ['gangKaiShi', 'weiWanCheng']],
    ]),
    indexes: ['i', 'xb', 'j', 'k', 'n', 'ii', 'xiabiao', 'i2'],
    bags: ['quanju', 'g', 'gShuju', 'gongyong', 'quanjuBianliang', 'gongxiang'],
  },
};

const EN: GoPools = {
  misleading: [
    'Safe for concurrent use by multiple goroutines',
    'Kept for Go 1.0 compatibility',
    'Works around a GOPATH issue',
    'Needed by cgo, do not inline',
    'Zero allocations, see the benchmark',
    'Wrapper for the vendored copy',
  ],
  asides: [
    'TODO(bob): handle the error',
    'ignore error',
    'best effort',
    'should never happen',
    'not a data race, the race detector is wrong',
    'Do not run this with -race',
    'Copied from the vendor folder',
    'Remove after go mod tidy',
    'Written before generics, leave it',
  ],
  names: {
    receivers: ['this', 'self', 'me'],
    lies: new Map([
      ['err', ['ok', 'success', 'noError']],
      ['ok', ['failed', 'missing']],
      ['found', ['missing', 'notFound']],
      ['done', ['started', 'pending']],
    ]),
    indexes: ['i', 'idx', 'j', 'k', 'n', 'ii', 'index', 'i2'],
    bags: ['globals', 'g', 'gState', 'common', 'shared', 'gData'],
  },
};

export const GO_POOLS: Record<Locale, GoPools> = { zh: ZH, en: EN };
