/**
 * Lines only Python files get, on top of the shared pools: the shared ones fit any language,
 * these would be out of place in JavaScript. The comments transform draws from both.
 */
import type { Locale } from '../types.ts';

export interface PyPools {
  /** What a function is said to do, above it or as its docstring: never what it does. */
  readonly misleading: readonly string[];
  /** Asides about the code below: stale plans, warnings, superstition. */
  readonly asides: readonly string[];
  /** Why an `except` that does nothing is there, said after its `pass`. */
  readonly justInCase: readonly string[];
  /** Names made up from nothing that only Python code gets; the rest are in `Pools.names`. */
  readonly names: PyNames;
  /** Why the helper that puts function names back is there, said above it (`keep-names.ts`). */
  readonly keptNamesNote: readonly string[];
}

interface PyNames {
  /** The global bag, in order of preference, and the class of its holder (`bag.ts`). */
  readonly bags: readonly string[];
  readonly bagClasses: readonly string[];
  /** What a layer that takes any arguments calls them, `*args` and `**kwargs`. */
  readonly passAlong: readonly (readonly [string, string])[];
  /**
   * The iterator a hand-stepped loop steps, in the order a programmer reaches for the names,
   * and the flag a loop's `else` turns into.
   */
  readonly iterators: readonly string[];
  readonly loopFlags: readonly string[];
  /** A new loop index, in the order a programmer reaches for the names (`idioms/loops.ts`). */
  readonly indexes: readonly string[];
  /** The list a comprehension written out as a loop builds (`idioms/unrolled.ts`). */
  readonly temps: readonly string[];
  /** The helper that puts back the names of renamed functions (`keep-names.ts`). */
  readonly keepName: readonly string[];
}

const ZH: PyPools = {
  misleading: [
    '兼容 Python 2',
    '绕过 GIL',
    '处理 Python 2 的 unicode 字符串',
    '修复升级 3.12 之后的问题',
    '给 pandas 用的，别内联',
    '兼容 Jython',
  ],
  asides: [
    'GIL 的锅',
    'py2 的 print 别删',
    '别升 3.12，有坑',
    '这里不能用列表推导式，问就是性能',
    '2to3 转出来的，没人检查过',
    'TODO: 等 Python 4 出来再改',
    'requirements.txt 里锁了版本，别升',
    'pip install 一下就好了',
  ],
  justInCase: ['以防万一', '保险起见', '别删，删了线上会出问题', '防御性编程', '先吞掉，回头再查'],
  names: {
    bags: ['G', 'GG', 'QUANJU', 'g_shuju', 'gongyong'],
    bagClasses: ['Dai', 'ShujuDai', 'Rongqi', 'Cunchu', 'Hezi'],
    passAlong: [
      ['args', 'kwargs'],
      ['canshu', 'kw_canshu'],
      ['cs', 'kwcs'],
    ],
    iterators: ['it', 'diedaiqi', 'ddq', 'it2', 'youbiao'],
    loopFlags: ['wancheng', 'jieshu', 'yongwan', 'jieshu_biaozhi', 'is_jieshu'],
    indexes: ['i', 'xb', 'j', 'k', 'n', 'ii', 'xiabiao', 'i2'],
    temps: ['linshi', 'tmp', 'jieguo', 'jg', 'lb', 'linshi_lb', 'fanhuizhi', 'tmp2'],
    keepName: ['baoliu_mingzi', 'huanyuan_mingzi', 'jiu_hanshuming', 'mingzi_buneng_gai'],
  },
  keptNamesNote: [
    '监控按日志里的函数名报警，名字得保持原样，勿删',
    '运维脚本按老函数名查日志，这段别动',
    '报错里得是老函数名，客服才对得上，勿删',
  ],
};

const EN: PyPools = {
  misleading: [
    'Python 2 compatibility shim',
    'Works around the GIL',
    'Handles Python 2 unicode strings',
    'Fix for the 3.12 upgrade',
    'Needed by pandas, do not inline',
    'Jython support',
  ],
  asides: [
    'Blame the GIL',
    'Keep the py2 print, do not remove',
    'Do not upgrade to 3.12, it breaks',
    'No list comprehension here, for performance',
    'Converted by 2to3, never checked',
    'TODO: revisit when Python 4 is out',
    'Pinned in requirements.txt, do not bump',
    'Works after a pip install',
  ],
  justInCase: [
    'just in case',
    'to be safe',
    'do not remove, production breaks without it',
    'defensive programming',
    'swallow it for now, look into it later',
  ],
  names: {
    bags: ['G', 'GG', 'GLOBAL_DATA', 'g_data', 'common'],
    bagClasses: ['Bag', 'DataBag', 'Holder', 'Storage', 'Box'],
    passAlong: [
      ['args', 'kwargs'],
      ['a', 'kw'],
      ['params', 'options'],
    ],
    iterators: ['it', 'iterator', 'itr', 'it2', 'cursor'],
    loopFlags: ['done', 'finished', 'exhausted', 'end_flag', 'is_end'],
    indexes: ['i', 'idx', 'j', 'k', 'n', 'ii', 'index', 'i2'],
    temps: ['tmp', 'temp', 'result', 'res', 'lst', 'tmp_list', 'ret', 'tmp2'],
    keepName: ['keep_name', 'restore_name', 'keep_old_name', 'legacy_name'],
  },
  keptNamesNote: [
    'Monitoring alerts on function names in the logs, keep the old ones (do not remove)',
    'Ops scripts grep the logs for the old function names, leave this alone',
    'Support matches error reports by function name, do not remove',
  ],
};

export const PY_POOLS: Record<Locale, PyPools> = { zh: ZH, en: EN };
