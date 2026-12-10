import type { Untranslatable } from '../../engine/strip.ts';
import type { TransformId } from '../../engine/types.ts';
import { sentenceFor } from './known.ts';
import type { Strings } from './types.ts';

const TRANSFORMS: Record<TransformId, string> = {
  'rename-lying': '名字说谎',
  'rename-meaningless': '无意义的名字',
  'rename-style': '拼写事故、风格混搭',
  comments: '误导注释',
  'arrow-code': '箭头型嵌套',
  'boolean-detour': '绕远的布尔判断',
  'useless-ops': '没用的运算',
  'clone-functions': '复制粘贴',
  'god-function': '万能函数',
  lasagna: '千层饼包装',
  'reuse-variables': '变量复用',
  'global-bag': '全局大口袋',
  'write-only': '只写不读的全局字段',
  'discarded-calls': '丢掉返回值的调用',
  'dead-code': '永远不跑的死代码',
  'move-files': '文件乱放',
  'relay-files': '转手导出',
  'dead-files': '没人用的备份文件',
  'any-types': '到处是 any',
  'lying-types': '类型别名说谎',
  'type-dolls': '类型套娃',
  'old-idioms': '老派写法',
  'lying-hints': '类型注解说谎',
  'just-in-case': '以防万一',
};

/** TypeScript that has no JavaScript form, by what it uses, in the command line's words too. */
const UNTRANSLATABLE: Record<Untranslatable, string> = {
  namespace: '代码里有带代码的命名空间，去掉类型也跑不了，跳过了测试。',
  decorator: '代码里有装饰器，去掉类型也跑不了，跳过了测试。',
  'export =': '代码里有 export =，去掉类型也跑不了，跳过了测试。',
  'import =': '代码里有 import x =，去掉类型也跑不了，跳过了测试。',
};

/** A count the way Chinese writes it: 20万 for whole ten thousands, 5000 otherwise. */
const count = (n: number) => (n >= 10_000 && n % 10_000 === 0 ? `${n / 10_000}万` : `${n} `);

export const ZH_STRINGS: Strings = {
  lang: 'zh',
  levels: {
    intern: { name: '实习生', note: '只动名字和注释。机器分几乎不变，人已经看不懂了。' },
    contractor: { name: '外包', note: '再加层层嵌套、绕远的判断、没用的运算和复制粘贴。' },
    legacy: { name: '祖传', note: '再加万能函数、全局变量和一层套一层的包装。' },
    summit: { name: '屎山之巅', note: '全部叠满，体积翻二十倍。' },
  },
  levelNotes: {
    typescript: {
      contractor: '再加层层嵌套、绕远的判断、没用的运算和复制粘贴，类型别名也开始说谎。',
      legacy: '再加万能函数、全局变量和一层套一层的包装，参数全成了 any，类型还要套娃。',
    },
    python: {
      contractor:
        '再加层层嵌套、绕远的判断、没用的运算和复制粘贴，还换上老派写法，类型注解也开始说谎。',
      legacy:
        '再加万能函数、全局变量和一层套一层的包装，global、import 和 try 以防万一多写几遍，循环改成 while 里手动调 next()。',
    },
    go: {
      contractor: '再加层层嵌套、绕远的判断和复制粘贴，还换上老派写法。',
      legacy:
        '再加万能函数、全局变量和一层套一层的包装，还有没人看的计数器，err 连着判断两遍，变量声明完再 _ = 一下。',
    },
  },
  levelNote: (name, note) => `${name}：${note}`,
  transforms: TRANSFORMS,

  working: '重构中……',
  pasteHere: (languages, keys) =>
    `把 ${languages.join('、')} 代码贴在这里${keys ? `，或者把文件拖进来\n按 ${keys} 重构` : ''}`,
  language: {
    auto: (name) => `自动检测（${name}）`,
    accept: (name) => `接受检测到的语言：${name}`,
    supported: (names) => `目前支持 ${names.join('、')}。`,
    other: (name, names) => `看起来是 ${name}，这里不支持。目前支持 ${names.join('、')}。`,
    unknownFile: (file, names) => `看不出 ${file} 是什么语言的代码，目前支持 ${names.join('、')}。`,
    notText: '读不了这个文件，要 UTF-8 编码的文本。',
    unreadable: (file) => `读不了 ${file}，请重新打开。`,
  },
  empty: '先贴点代码进来。',
  tooLong: (max) => `太长了，网页最多 ${count(max)}个字符，更长的用命令行版。`,
  syntax: ({ line, column }) =>
    line === undefined
      ? '有语法错误，先让它能跑起来。'
      : `第 ${line} 行第 ${column ?? 1} 列有语法错误，先让它能跑起来。`,
  broken: '出故障了，再点一次试试。',
  tooSlow: '太长了，网页里重构超时。这么长的代码用命令行版，在自己电脑上跑。',

  copied: '复制好了。',
  copyFailed: '复制不了，已经全选，请手动复制。',

  scoring: '计算中……',
  scoreFailed: '这次没评出分。',
  tooLarge: (kb, limit) => `${kb} KB，超过 ${limit} KB，fuck-u-code 不给分。`,
  lines: (before, after) => `${before} 行 → ${after} 行`,
  quip: (comment) => `fuck-u-code 评语：${comment}`,

  verdictShort: { pass: '测试通过', fail: '测试未通过', skip: '测试已跳过', busy: '测试运行中' },
  verdictTitle: { pass: '通过', fail: '未通过', skip: '已跳过', busy: '运行中' },
  verdict: {
    rows: {
      tests: { name: '示例测试', value: (n) => `${n}/${n} 通过` },
      calls: { name: '随机调用', value: (n) => `${n}/${n} 相同` },
      printed: { name: '打印输出', value: (n) => `${n}/${n} 相同` },
    },
    generated: '参数按代码里的用法生成，不需要测试。',
    cut: '之后的调用超时，未比较。',
    masked: (count) => `另有 ${count} 次调用，原来的代码自己跑两遍结果就不一样，没有比较。`,
    refused: (count) => `另有 ${count} 次调用要写文件、联网或开进程，测试时不许做这些，没有比较。`,
    keptGenerated:
      '这段代码开头标着是工具生成的（Code generated … DO NOT EDIT. 或 @generated），原样保留，没有改。',
    repaired: (names) => `${names.map((name) => `「${name}」`).join('')}改变了输出，已经撤下重做。`,
    unverifiable: {
      imports: '代码 import 了别的模块，浏览器里没法单独跑，跳过了测试。',
      'no-entries': '没找到能调用的函数，跳过了测试。模块要 export 函数，脚本要有顶层函数。',
      silent: '代码跑起来什么也不输出，没有东西可对比。',
      stuck: '原来的代码加载超时，跳过了测试。',
      slow: '原来的代码第一次调用超时，跳过了测试。',
      died: '原来的代码跑到一半就退出了，跳过了测试。',
      unstable: '原来的代码两次运行结果不同，跳过了测试。',
      refused: '原来的代码大多数调用都要写文件、联网或开进程，测试时不许做这些，跳过了测试。',
      compiled:
        'Go 代码要编译才能跑，网页上不测，跳过了测试。命令行版会编译、跑 go vet，并在沙箱里运行 main 比对输出。',
      jsx: 'JSX 要先编译成 JavaScript 才能跑，这里不编译，跳过了测试。',
      require: '代码 require 了别的模块，浏览器里没有这些模块，跳过了测试。命令行版能测。',
      'node-builtins': '代码 import 了 Node 自带的模块，浏览器里没有，跳过了测试。命令行版能测。',
    },
    loadError: (error) => `原来的代码一加载就抛 ${error ?? '错误'}，跳过了测试。`,
    missingModule:
      '代码 import 了浏览器里没有的模块，跳过了测试。网页上只有 Python 标准库，用到别的包的代码请用命令行版测。',
    untranslatable: (construct) =>
      sentenceFor(UNTRANSLATABLE, construct) ??
      `代码里的 ${construct} 去掉类型也跑不了，跳过了测试。`,
    different: '两版的输出不一样，这是屎山重构器的 bug。',
  },
  runtime: {
    name: 'Python 运行环境',
    downloading: (percent) => `下载中 ${percent}%`,
    starting: '启动中',
    firstTime: '只在第一次下载，约 6 MB。',
    busyShort: (percent) => `测试运行中（下载 Python ${percent}%）`,
    problems: {
      download: '没下载到 Python 运行环境，跳过了测试。',
      start: 'Python 运行环境没能启动，跳过了测试。',
      unsupported: '这个浏览器跑不了 Python 测试，跳过了。换个新一点的浏览器，或者用命令行版。',
      declined: '没下载 Python 运行环境，跳过了测试。',
    },
    retry: { download: '重新下载', start: '再试一次' },
    ask: '对比测试要在浏览器里跑 Python，得先下载 Python 运行环境，约 6 MB，只下这一次。',
    download: '下载并测试',
    notNow: '这次不测',
    notRun: { title: '未运行', short: '测试未运行' },
  },
  changeCount: (count) => `${count} 处`,
  blamed: '改了输出，已撤下',
  skipped: '出了错，跳过了',
  idle: (names) => `这次没用上：${names.join('、')}`,
  sameScores: (names, all) =>
    `${all ? '全部' : '其余'} ${names.length} 项不变：${names.join('、')}`,
  scoreLegend: { was: '原来', now: '现在' },

  resize: { editors: '调整原代码和重构后的宽度', panel: '调整明细的高度' },

  collapsePanel: '收起明细',
  expandPanel: '展开明细',

  project: {
    open: '打开',
    openFolder: '文件夹',
    openZip: 'zip 文件',
    example: '示例项目',
    dropHint: '也可以直接拖进页面',
    levelsLabel: '屎化程度',
    again: '换一种屎法',
    download: '下载 zip',
    noDownloadHere: '微信里下载不了，用浏览器打开这个页面再下载。',

    reading: '正在读取……',
    working: '正在重构……',
    changed: (files) => `${files} 个文件有改动`,
    ignored: (files) => `按 .gitignore 跳过 ${files} 个文件`,
    outside: (files) => `跳过 ${files} 个路径指到 zip 外面的文件`,
    showUnchanged: (files) => `显示未更改的文件（${files}）`,
    empty: '里面没有文件。',
    noScripts: (languages) => `里面没有能改的代码文件（支持 ${languages.join('、')}）。`,
    unreadableScripts: '里面的代码文件都读不了：要 UTF-8 编码的。',
    tooMany: (max) => `文件太多了，最多 ${max} 个，node_modules 不算。`,
    tooManyToWalk: (max) =>
      `这个文件夹太大，超过 ${max} 个文件和文件夹。请拖进只放这个项目的文件夹。`,
    tooLarge: (mb) => `太大了，最多 ${mb} MB，node_modules 不算。`,
    tooMuchCode: (mb) => `代码太多了，网页最多处理 ${mb} MB，更大的项目用命令行版。`,
    tooMuchPython: (kb) => `Python 代码太多了，网页最多处理 ${kb} KB 的 Python，更长的用命令行版。`,
    tooSlow: '项目太大，网页里重构超时。这么大的项目用命令行版，在自己电脑上跑。',
    zipTooLarge: (mb) => `zip 太大了，最多 ${mb} MB。node_modules 不用打进去。`,
    unzipTooSlow: 'zip 太大，网页里解压超时。这么大的项目用命令行版，在自己电脑上跑。',
    notZip: '这不是 zip 文件，或者已经损坏了。',
    encrypted: '这个 zip 有密码，打不开。',
    unsupported: '这个 zip 的压缩方式网页解不开，换成普通的 zip 再试。',
    unreadable: '有文件读不出来。',
    untested: (command) => `网页版不运行项目自己的测试。要跑测试，用命令行加 ${command}。`,
    details: '明细',
    resizeFiles: '调整文件列表的宽度',
    previousFile: '上一个文件',
    nextFile: '下一个文件',
    check: '对比测试',

    files: '文件',
    statuses: {
      modified: '修改',
      renamed: '重命名',
      added: '新文件',
      unchanged: '未更改',
      error: '语法错误',
    },
    letters: { modified: 'M', renamed: 'R', added: 'A', unchanged: '', error: '!' },
    copyOf: (path) => `${path} 的副本，没有被引用`,
    relayFor: (path) => `转发导出，${path} 改从这里导入`,
    packageFor: (path) => `空的包文件，${path} 挪到了这个文件夹底下`,
    syntaxError: ({ line }) =>
      line === undefined ? '有语法错误，没有改动' : `第 ${line} 行有语法错误，没有改动`,

    diffLayout: '差异显示方式',
    split: '并排',
    unified: '内联',
    unchangedLines: (lines) => `${lines} 行未更改`,
    moreLines: (lines) => `显示剩下的 ${lines} 行`,
    removedLine: '删除：',
    addedLine: '添加：',
    binary: '二进制文件，不显示差异。',
    tooBig: '文件太大，不显示差异。',
    emptyFile: '空文件',
    diffWorking: '正在计算差异',
    diffFailed: '差异没算出来，刷新页面再试一次。',
    changes: '重构明细',
  },
};
