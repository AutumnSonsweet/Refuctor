/** Everything the command line prints, in both languages. */
import type { Level, Locale, SyntaxProblem, TransformId } from '../engine/types.ts';
import type { LineChanges } from '../files/diff.ts';
import { LANGUAGE_IDS, LANGUAGES, type LanguageId } from '../languages.ts';
import { EN_STRINGS } from '../ui/strings/en.ts';
import { sentenceFor } from '../ui/strings/known.ts';
import { ZH_STRINGS } from '../ui/strings/zh.ts';
import type { Mismatch } from '../verify/compare.ts';
import type { Blame, Step } from '../verify/repair.ts';
import type { Verdict } from '../verify/verifier.ts';
import type { Problem } from './args.ts';
import type { Uncallable, UnusableEntry } from './entry-calls.ts';
import type { RanOut } from './folder-report.ts';
import type { SidecarProblem } from './sidecars.ts';

/** A transform left out of a file after an error; `detail`: what it threw, stack and all. */
type Failed = Blame & { detail?: string };

export interface Messages {
  usage: string;
  problem: (problem: Problem) => string;
  /** Points from a command line that could not be read to the usage. */
  seeHelp: string;
  notFound: (path: string) => string;
  folderOnly: (options: readonly string[]) => string;
  fileOnly: (option: string) => string;
  /** An output folder that is the project folder or inside it. */
  outInProject: string;
  outNotEmpty: (path: string) => string;
  noEntry: (path: string) => string;
  emptyProject: (path: string) => string;
  /** `--python` names something that does not run. */
  pythonFails: (command: string) => string;
  /** `--test auto` for a project with no Python and no Go tests. */
  autoWithoutTests: string;
  /** `--test auto`, and no Python found to run the tests with. */
  noPythonForTests: string;
  /** The copy's tests would import one of the project's modules from somewhere else. */
  importedElsewhere: (name: string, place: string) => string;
  /** A file that could not be read or written, said by what Node's error code means. */
  ioError: (error: { code?: string; path?: string; message: string }) => string;
  /** Under the error of a crash. */
  bug: string;

  sameFile: string;
  outExists: (path: string) => string;
  /** The folder an output file is to go in, which is not there. */
  noOutFolder: (folder: string) => string;
  notText: (path: string) => string;
  emptyFile: (path: string) => string;
  unknownLanguage: (path: string) => string;
  /** A file whose name says no language, in one not done here, or JSON. */
  otherLanguage: (path: string, name: string) => string;
  readingFile: (path: string, language: string, chars: number) => string;
  checking: string;
  syntax: (path: string, language: string, error: SyntaxProblem) => string;
  /** After a syntax error: the language that does read the file. */
  readsAs: (language: LanguageId) => string;
  /** After a syntax error that no language reads. */
  supported: string;
  /** After a syntax error: the language not done here that the code looks like. */
  looksLike: (name: string) => string;
  fileChanges: (language: string, lines: LineChanges) => string;
  fileSame: (calls: number, complete: boolean) => string;
  /** Calls left out of a single file's comparison, as the original made them differently twice. */
  fileMasked: (count: number) => string;
  /** Calls left out of a comparison, as the run refused them writing files or the network. */
  fileRefused: (count: number) => string;
  /** A file that says a tool generated it, copied as it is. */
  fileGenerated: string;
  fileUnchecked: (verdict: Unchecked) => string;
  noCalls: string;
  fileDiffers: (mismatch: Mismatch) => string;

  reading: (root: string, files: number, scripts: number) => string;
  step: (step: Step) => string;
  /** Transforms failed in these files, and the engine runs again without them there. */
  engineAgain: (left: readonly Blame[]) => string;
  /** A transform on the whole project that failed, which the run goes on without. */
  engineLeftOut: (id: TransformId) => string;

  heading: (level: Level, seed: number) => string;
  files: (counts: FileCounts) => string;
  unparsed: (paths: readonly string[]) => string;
  changes: (counts: readonly { id: TransformId; changes: number }[]) => string;
  /** `folder`: where the command ran, as a project path, when not at the top. */
  testsPassed: (command: string, folder: string) => string;
  callsSame: (path: string, functions: number, calls: number) => string;
  uncallable: (paths: readonly string[], reason: Uncallable) => string;
  unusable: (path: string, reason: UnusableEntry, error?: string) => string;
  callsNeedNewerNode: string;
  /** A Python file, on a machine without a Python to run it. */
  noPython: (written: Written) => string;
  /** Python to call, with a Python older than the runner runs on. */
  pythonTooOld: (command: string, version: string, written: Written) => string;
  /** A project's Python entries, with such a Python, where something else was checked. */
  pythonCallsTooOld: (command: string, version: string) => string;
  unchecked: string;
  /** No --test given, for a project of Python alone that has Python tests. */
  uncheckedPython: string;
  /** No --test given, though the project has Python tests besides other code. */
  pythonTests: string;
  /** No --test given, for a project of Python alone that has no tests, and nothing was called. */
  uncheckedNoTests: string;
  /** Python entry modules past the most that are called. */
  tooManyPythonEntries: (paths: readonly string[], most: number) => string;
  /** Files in a language the run changed, when something checked the copy but not that language. */
  changedUnchecked: (language: LanguageId, paths: readonly string[]) => string;
  /** Files of a folder that say a tool generated them, copied as they are. */
  generatedKept: (paths: readonly string[]) => string;
  blamed: (blames: readonly Blame[]) => string;
  /** Transforms left out of files after an error, each with the first line of what it threw. */
  failedIn: (failed: readonly Failed[]) => string;
  output: (path: string) => string;

  baseline: string;
  /** The original's tests ran longer than --timeout. */
  baselineTimedOut: string;
  /** A go command ran longer than --timeout on the original. */
  baselineCut: string;
  unstable: string;
  failing: (blamed: number) => string;
  /** A check did not finish, so nothing is known of the new version. */
  cut: string;
  /**
   * The new version failed a check, and a check did not finish while the change to blame was
   * looked for: the lines after it say how it failed, then what did not finish.
   */
  cutFailing: string;
  testsFailed: (command: string, folder: string, timedOut: boolean, output: string) => string;
  /** Tests that ran past --timeout on the new version, or on the original checked once more. */
  testsCut: (command: string, folder: string, ranOut: RanOut) => string;
  callsDiffer: (path: string, mismatch: Mismatch) => string;
  restored: (path: string) => string;
  /** The copy taken away, after the original failed its own checks or a check did not finish. */
  removed: (path: string) => string;
  /** The copy to take away, some of which could not be. */
  notRemoved: (path: string) => string;
}

/**
 * What a run wrote, which a second run does not write over: a file, or the copy of a folder. A
 * message that says to run again says what to do with it first.
 */
export type Written = { file: string } | { folder: string };

/** To run again over what a run wrote, in each language: to say after a comma. */
export const RUN_AGAIN: Record<Locale, (written: Written) => string> = {
  zh: (written) =>
    'file' in written
      ? `删除 ${written.file} 后重新运行`
      : `清空或删除 ${written.folder}（或换一个输出目录）后重新运行`,
  en: (written) =>
    'file' in written
      ? `delete ${written.file} and run again`
      : `empty or delete ${written.folder}, or pick another output folder, and run again`,
};

/** Why a single file's versions were not compared. */
type Unchecked = Extract<Verdict, { kind: 'unverifiable' }>;

/** The languages a single file may be read in, as --language takes them. */
const LANGUAGE_OPTIONS = { zh: LANGUAGE_IDS.join('、'), en: LANGUAGE_IDS.join(', ') };
const LANGUAGE_NAMES = LANGUAGE_IDS.map((id) => LANGUAGES[id].name);

/** What became of the files, in the words of `git status`, and the lines of all changed. */
interface FileCounts {
  modified: number;
  renamed: number;
  added: number;
  unchanged: number;
  linesAdded: number;
  linesRemoved: number;
}

/** "+412 -35", as a diff stat puts it. */
const stat = ({ linesAdded, linesRemoved }: FileCounts) => `+${linesAdded} -${linesRemoved}`;

/** Milliseconds as seconds to say: to a tenth under ten seconds, whole ones above. */
function secondsOf(ms: number): string {
  return String(ms < 10_000 ? Math.round(ms / 100) / 10 : Math.round(ms / 1000));
}

/** The last lines of a test run, which is where runners put the failures. */
function tail(output: string, lines = 30): string {
  return output.trimEnd().split(/\r?\n/).slice(-lines).join('\n');
}

const clip = (text: string, max = 160) => (text.length > max ? `${text.slice(0, max)}…` : text);

/** How many paths a line names before it only counts the rest. */
const SHOWN = 3;

export function few(
  paths: readonly string[],
  separator: string,
  more: (rest: number, total: number) => string,
): string {
  const shown = paths.slice(0, SHOWN).join(separator);
  return paths.length > SHOWN ? shown + more(paths.length - SHOWN, paths.length) : shown;
}

/** "1 file", "2 files". */
const n = (count: number, one: string, many = `${one}s`) => `${count} ${count === 1 ? one : many}`;

/**
 * What kept an entry from loading that Refuctor itself ran into, said as a sentence. A syntax
 * error is left out: Node throws one as well, and the error's name says it.
 */
type LoadProblem = Exclude<SidecarProblem, 'SyntaxError'>;

const ZH_LOAD_PROBLEMS: Record<LoadProblem, string> = {
  'outside-copy': '它所在的文件夹链接到副本外，无法在副本里运行',
  namespace: '它导入的 TypeScript 里有带代码的命名空间，去掉类型后无法运行',
  decorator: '它导入的 TypeScript 里有装饰器，去掉类型后无法运行',
  'export =': '它导入的 TypeScript 里有 export =，去掉类型后无法运行',
  'import =': '它导入的 TypeScript 里有 import x =，去掉类型后无法运行',
};

const EN_LOAD_PROBLEMS: Record<LoadProblem, string> = {
  'outside-copy': 'it is in a folder that links out of the copy, so it cannot run there',
  namespace:
    'TypeScript it imports has a namespace that holds code, which cannot run with its types stripped',
  decorator: 'TypeScript it imports has decorators, which cannot run with its types stripped',
  'export =': 'TypeScript it imports uses export =, which cannot run with its types stripped',
  'import =': 'TypeScript it imports uses import x =, which cannot run with its types stripped',
};

/** How a version loaded, as `compareTraces` puts it: `ok`, or what it threw or ran into. */
function zhLoaded(state: string): string {
  if (state === 'ok') return '加载正常';
  const own = sentenceFor(ZH_LOAD_PROBLEMS, state);
  return own ? `无法加载（${own}）` : `加载时抛出 ${state}`;
}

function enLoaded(state: string): string {
  if (state === 'ok') return 'loaded';
  const own = sentenceFor(EN_LOAD_PROBLEMS, state);
  return own ? `could not load (${own})` : `threw ${state} as it loaded`;
}

/** Where two versions first parted: how they loaded, or what a call gave. */
function zhDifference(m: Mismatch): string {
  switch (m.where) {
    case 'load-error':
      return `原版${zhLoaded(m.expected)}，新版${zhLoaded(m.actual)}`;
    case 'load-time':
      return '原版加载正常，新版加载超时';
    case 'time':
      return '原版正常结束，新版超时';
    case 'died':
      return '原版正常结束，新版进程中途退出';
    default:
      return `${m.entry ? `${m.entry}(${clip(m.args ?? '')}) ` : ''}原版 ${clip(m.expected)}，新版 ${clip(m.actual)}`;
  }
}

function enDifference(m: Mismatch): string {
  switch (m.where) {
    case 'load-error':
      return `the original ${enLoaded(m.expected)}, the new version ${enLoaded(m.actual)}`;
    case 'load-time':
      return 'the original loaded, the new version timed out loading';
    case 'time':
      return 'the original finished, the new version timed out';
    case 'died':
      return "the original finished, the new version's process ended partway";
    default:
      return `${m.entry ? `${m.entry}(${clip(m.args ?? '')}) ` : ''}gave ${clip(m.expected)} before and ${clip(m.actual)} after`;
  }
}

const ZH: Messages = {
  usage: `用法：refuctor <项目目录或文件> [选项]

将项目或单个文件重构成屎山，写到新位置，不修改原文件。
核对会在本机运行你的代码：调用其中的函数；指定 --test 时还会运行测试命令。这不是沙箱：
不信任的代码请加 --no-calls，且不要指定 --test。

  -o, --out <路径>      输出位置，默认与输入同级：目录为 <目录名>-refuctored，
                        文件为 <文件名>-refuctored.<扩展名>
  -l, --level <档位>    intern 实习生、contractor 外包、legacy 祖传、summit 屎山之巅，默认 intern
  -s, --seed <数字>     随机种子，相同的种子生成相同的屎山，默认 1
      --locale <zh|en>  名字、注释和提示信息的语言，默认跟随系统
      --language <语言> 单个文件的读取语言：${LANGUAGE_OPTIONS.zh}；
                        默认按扩展名判断，无法判断时按内容判断
  -t, --test <命令>     项目的测试命令，在副本中于重构前后各运行一次（仅用于目录）；
                        auto：运行项目的 Python 测试，有 pytest 时用 pytest，否则用 unittest；
                        以及 Go 测试：在每个含测试的 go.mod 所在目录运行 go test ./...
      --timeout <秒>    单次测试的时限，默认 600（仅用于目录）
      --python <路径>   使用的 Python，默认依次查找：当前虚拟环境、项目中的 .venv 或 venv、
                        PATH 上的 python3 或 python
      --go <路径>       用于编译和 vet 的 Go，需要 1.21 或更高版本，默认 PATH 上的 go
      --entry <路径>    入口文件，用于补充 package.json、HTML 和 pyproject.toml 未列出的入口；
                        可指定多次（仅用于目录）
      --no-calls        不调用函数比对：目录为入口模块导出的函数，单个文件为其自身的函数；
                        Go 文件不运行 main
  -h, --help            显示本帮助
  -v, --version         显示版本号

单个文件的核对方式与网页相同：按代码中的用法生成参数，随机调用原版和新版，比对输出；
不受网页的长度和时间限制。Go 文件不调用函数，而是编译原版和新版并运行 go vet，main 包
另编译为 WebAssembly 在沙箱中运行并比对结果，不在本机直接运行。项目中的 Go 在每个 go.mod
所在目录于重构前后各运行 go build 和 go vet 比对，只修改本机会编译的文件。未找到 Go 时
这些文件仍会修改，但不核对，输出中会注明未核对。

副本中的 node_modules 链接到原项目的包。测试中向包目录写入内容的命令（如 prisma generate、
patch-package）会写入原项目的 node_modules。

退出码：0 完成；1 核对未通过，未写出改动；2 命令行有误；3 文件读写出错；
4 屎山重构器自身的 bug。`,
  problem: (p) => {
    switch (p.code) {
      case 'target':
        return '缺少项目目录或文件。';
      case 'extra':
        return '只能给一个项目目录或文件。';
      case 'level':
        return `没有「${p.value}」这一档，可选 intern、contractor、legacy、summit。`;
      case 'seed':
        return `「${p.value}」不是有效的种子，须为非负整数。`;
      case 'locale':
        return `「${p.value}」不是有效的语言，可选 zh、en。`;
      case 'timeout':
        return `「${p.value}」不是有效的超时，须为正的秒数。`;
      case 'language':
        return `没有「${p.value}」这种语言，可选 ${LANGUAGE_OPTIONS.zh}。`;
      case 'unknown':
        return `未知选项 ${p.option}。`;
      case 'missing':
        return `${p.option} 需要一个值。`;
      case 'unwanted':
        return `${p.option} 不接受值。`;
      case 'parse':
        return p.message;
    }
  },
  seeHelp: '所有选项见 refuctor --help。',
  notFound: (path) => `找不到 ${path}。`,
  folderOnly: (options) => `${options.join('、')} 只用于项目目录，不用于单个文件。`,
  fileOnly: (option) => `${option} 只用于单个文件；项目按扩展名识别语言。`,
  outInProject: '输出目录不能是项目目录本身，也不能在它里面。',
  outNotEmpty: (path) => `${path} 不是空目录。换一个输出目录，或先清空它。`,
  noEntry: (path) => `项目里没有入口文件 ${path}。`,
  emptyProject: (path) => `${path} 里没有文件。`,
  pythonFails: (command) => `--python 指定的 ${command} 无法运行。`,
  autoWithoutTests:
    '--test auto 只运行 Python 和 Go 测试，这个项目里没有 Python 文件，也没有 Go 测试。请给出测试命令，例如 --test "npm test"。',
  noPythonForTests: '--test auto 无法运行测试：未找到 Python。用 --python 指定一个。',
  importedElsewhere: (name, place) =>
    `测试会从副本外 import ${name}：${place}，测到的是原版，不是新版。以 pip install -e 安装的包会出现这种情况。换一个没有装它的虚拟环境，用 --python 指定其中的 Python。`,
  ioError: ({ code, path, message }) => {
    if (path === undefined) return `读写文件出错：${message}`;
    switch (code) {
      case 'EACCES':
        return `没有权限读写 ${path}。`;
      case 'EPERM':
        return `无法读写 ${path}：没有权限，或文件正被其他程序占用。`;
      case 'EBUSY':
        return `${path} 正被其他程序占用。`;
      case 'ENOENT':
        return `找不到 ${path}。`;
      case 'ENOSPC':
        return `磁盘已满，无法写入 ${path}。`;
      case 'EROFS':
        return `${path} 在只读磁盘上，无法写入。`;
      case 'ENAMETOOLONG':
        return `路径过长：${path}`;
      default:
        return `读写文件出错：${message}`;
    }
  },
  bug: '这是屎山重构器自身的 bug。请把上面的内容提交到 https://github.com/AutumnSonsweet/Refuctor/issues',

  sameFile: '输出文件不能是原文件本身。',
  outExists: (path) => `${path} 已存在。换一个输出文件，或先移走它。`,
  noOutFolder: (folder) => `目录 ${folder} 不存在，无法写出结果。先创建它，或换一个 --out。`,
  notText: (path) => `无法读取 ${path}：要 UTF-8 编码的文本。`,
  emptyFile: (path) => `${path} 是空文件，没有可重构的代码。`,
  unknownLanguage: (path) => ZH_STRINGS.language.unknownFile(path, LANGUAGE_NAMES),
  otherLanguage: (path, name) =>
    `${path} 看起来是 ${name}，这里不支持。${ZH_STRINGS.language.supported(LANGUAGE_NAMES)}`,
  readingFile: (path, language, chars) => `读取 ${path}：${language}，${chars} 个字符`,
  checking: '随机调用原版和新版，比对输出……',
  syntax: (path, language, { line, column }) =>
    `${path} 按 ${language} 读，` +
    (line === undefined ? '有语法错误。' : `第 ${line} 行第 ${column ?? 1} 列有语法错误。`),
  readsAs: (language) => `按 ${LANGUAGES[language].name} 可以读取：加上 --language ${language}。`,
  supported: ZH_STRINGS.language.supported(LANGUAGE_NAMES),
  looksLike: (name) => ZH_STRINGS.language.other(name, LANGUAGE_NAMES),
  fileChanges: (language, { added, removed }) => `${language}，+${added} -${removed}`,
  fileSame: (calls, complete) =>
    `随机调用：${calls} 次，原版和新版输出相同${complete ? '' : '（之后的调用超时，未比较）'}`,
  fileMasked: (count) => `另有 ${count} 次调用在原版上两次运行结果不同，未比较`,
  fileRefused: (count) => `另有 ${count} 次调用要写文件、联网或启动进程，核对时不允许，未比较`,
  fileGenerated:
    '这是工具生成的文件（开头标着 Code generated … DO NOT EDIT. 或 @generated），原样复制，未改动。',
  fileUnchecked: (verdict) => {
    const words = ZH_STRINGS.verdict;
    switch (verdict.reason) {
      case 'imports':
        return '未核对：代码 import 了别的模块，单个文件无法单独运行。对整个目录运行 refuctor，可连同 import 的模块一起核对。';
      case 'require':
        return '未核对：代码 require 了别的模块，单个文件无法单独运行。对整个目录运行 refuctor，可连同 require 的模块一起核对。';
      case 'untranslatable':
        return words.untranslatable(verdict.construct);
      case 'load-error':
        return words.loadError(verdict.error);
      default:
        return words.unverifiable[verdict.reason];
    }
  },
  noCalls: '未核对：指定了 --no-calls。',
  fileDiffers: (m) => `两版输出不同，这是屎山重构器的 bug，未写出文件。${zhDifference(m)}`,

  reading: (root, files, scripts) => `读取 ${root}：${files} 个文件，其中 ${scripts} 个代码文件`,
  step: (step) => {
    switch (step.kind) {
      case 'original':
        return step.again ? '新版未通过，重新测试原版……' : '测试原版……';
      case 'refuctored': {
        const last = step.blamed.at(-1);
        return last ? `撤销 ${blameText(ZH, last)}，重新测试……` : '测试新版……';
      }
      case 'probe':
        return `二分查找：还剩 ${step.left} 处改动待测……`;
    }
  },
  engineAgain: (left) => {
    const shown = left.slice(0, MOST_SHOWN).map((b) => blameText(ZH, b));
    const more = left.length > MOST_SHOWN ? `等 ${left.length} 处` : '';
    return `变换出错，去掉 ${shown.join('，')}${more}，重新生成……`;
  },
  engineLeftOut: (id) => `「${ZH_STRINGS.transforms[id]}」出错，整个项目不再使用它，继续生成……`,

  heading: (level, seed) => `${ZH_STRINGS.levels[level].name}，种子 ${seed}`,
  files: (counts) => {
    const { modified, renamed, added, unchanged } = counts;
    const changed = modified + renamed + added;
    if (changed === 0) return `没有文件改动；未更改 ${unchanged} 个`;
    const kinds = [
      modified ? `修改 ${modified}` : '',
      renamed ? `重命名 ${renamed}` : '',
      added ? `新文件 ${added}` : '',
    ].filter(Boolean);
    return `${changed} 个文件有改动（${kinds.join('，')}），${stat(counts)}；未更改 ${unchanged} 个`;
  },
  unparsed: (paths) => `语法错误，没有改动：${paths.join('、')}`,
  changes: (counts) =>
    counts.map(({ id, changes }) => `${ZH_STRINGS.transforms[id]} ${changes} 处`).join('，'),
  testsPassed: (command, folder) =>
    `测试：原版和新版都通过（${command}${folder ? `，${folder}` : ''}）`,
  callsSame: (path, functions, calls) =>
    `入口调用：${path} 导出的 ${functions} 个函数，调用 ${calls} 次，输出相同`,
  uncallable: (paths, reason) =>
    `未调用 ${few(paths, '、', (_, total) => ` 等 ${total} 个入口`)}：` +
    {
      'not-module': '不是 Node 能直接加载的模块（普通脚本、JSX，或认不出导出的 CommonJS）',
      'not-strippable':
        '去掉类型后无法运行（用了装饰器、带代码的命名空间、export = 或 import x =）',
      'not-importable': '不在能 import 的位置',
      'no-functions': '没有导出函数',
    }[reason],
  unusable: (path, reason, error) => {
    const why = {
      'load-error': `加载时抛出 ${error ?? '错误'}`,
      stuck: '加载超时',
      slow: '第一次调用超时',
      died: '进程中途退出',
      silent: '调用后没有可比较的结果',
      unstable: '两次运行结果不同',
      refused: '大多数调用要写文件、联网或启动进程，核对时不允许',
    }[reason];
    return `${path} 未调用：${sentenceFor(ZH_LOAD_PROBLEMS, error) ?? `原版${why}`}`;
  },
  callsNeedNewerNode: '未调用函数比对：在只读权限下调用需要 Node 20 或更高版本。',
  noPython: (written) =>
    `未核对：未找到 Python 3.10 或更高版本。安装 Python，${RUN_AGAIN.zh(written)}可核对。`,
  pythonTooOld: (command, version, written) =>
    `未核对：${command} 是 Python ${version}，核对需要 3.10 或更高版本。用 --python 指定更新的 Python，${RUN_AGAIN.zh(written)}可核对。`,
  pythonCallsTooOld: (command, version) =>
    `未调用 Python 入口：${command} 是 Python ${version}，调用需要 3.10 或更高版本。用 --python 指定更新的 Python。`,
  unchecked: '未核对：没有 --test，入口也没有可调用的导出函数。',
  uncheckedPython: '未核对：没有 --test。项目里有 Python 测试，加 --test auto 可运行。',
  pythonTests: '项目里有 Python 测试，加 --test auto 可运行。',
  uncheckedNoTests: '未核对：没有 --test，项目里也未找到 Python 测试。',
  tooManyPythonEntries: (paths, most) =>
    `Python 入口模块超过 ${most} 个，只调用了前 ${most} 个，未调用 ${few(paths, '、', (_, total) => ` 等 ${total} 个`)}`,
  changedUnchecked: (language, paths) =>
    `已改动、未核对的 ${LANGUAGES[language].name} 文件：${few(paths, '、', (_, total) => ` 等 ${total} 个`)}`,
  generatedKept: (paths) =>
    `工具生成的文件，原样复制，未改动：${few(paths, '、', (_, total) => ` 等 ${total} 个`)}`,
  blamed: (blames) => `测试未通过，已撤销：${blames.map((b) => blameText(ZH, b)).join('，')}`,
  failedIn: (failed) => `变换出错，已跳过：${failed.map((f) => failedText(ZH, f)).join('，')}`,
  output: (path) => `输出：${path}`,

  baseline:
    '原版未通过测试，无法比较。先让原版的测试在副本里通过：副本里没有 git 忽略的文件，测试需要构建产物或 .env 时，把构建步骤写进 --test。',
  baselineTimedOut: '原版测试超时（--timeout），无法比较。测试本身耗时长时，调大 --timeout。',
  baselineCut: '原版核对超时（--timeout），无法比较。',
  unstable: '原版第二次运行结果不同：测试或代码本身不稳定，无法确定是哪处改动的问题。',
  failing: (blamed) =>
    `撤销 ${blamed} 处改动后仍未通过。测试读取源码本身（例如快照测试）时会出现这种情况。`,
  cut: '核对超时，新版未核对。',
  cutFailing: '新版未通过核对；查找出错的改动时，一项核对超时：',
  testsFailed: (command, folder, timedOut, output) =>
    `${command}${folder ? `（${folder}）` : ' '}${timedOut ? '超时' : '未通过'}，最后几行输出：\n${tail(output)}`,
  testsCut: (command, folder, { original, limitMs, originalMs }) => {
    const ran = `测试超时：${command}${folder ? `（${folder}）` : ' '}`;
    const limit = `超过 --timeout ${secondsOf(limitMs)} 秒`;
    if (original) {
      const first = originalMs === undefined ? '' : `，第一次用时 ${secondsOf(originalMs)} 秒`;
      return `${ran}第二次在原版上运行时${limit}${first}。可调大 --timeout 后重新运行。`;
    }
    const before = originalMs === undefined ? '' : `，原版用时 ${secondsOf(originalMs)} 秒`;
    return `${ran}在新版上${limit}${before}。可调大 --timeout 后重新运行。`;
  },
  callsDiffer: (path, m) => `${path}：${zhDifference(m)}`,
  restored: (path) => `${path} 中的源文件已还原为原版。`,
  removed: (path) => `已删除 ${path} 中的副本。`,
  notRemoved: (path) => `${path} 中的副本未能全部删除；重新运行前先清空或删除它。`,
};

const EN: Messages = {
  usage: `Usage: refuctor <project folder or file> [options]

Refactors a project or a single file into a mess, written somewhere new; the original is not
changed. Checking runs your code on this machine: it calls your functions, and with --test runs
your test command. It is not a sandbox: for code you do not trust, use --no-calls and leave out
--test.

  -o, --out <path>       output path; default beside the input: <folder>-refuctored for a
                         folder, <name>-refuctored.<extension> for a file
  -l, --level <level>    intern, contractor, legacy or summit; default intern
  -s, --seed <number>    the same seed makes the same mess; default 1
      --locale <zh|en>   language of names, comments and these messages; default from the system
      --language <name>  the language to read a single file in: ${LANGUAGE_OPTIONS.en};
                         default from its extension, or else from its code
  -t, --test <command>   the project's test command, run in the copy before and after (folders);
                         auto runs its Python tests, with pytest if installed, else unittest,
                         and its Go tests, with go test ./... where each go.mod with tests is
      --timeout <secs>   time limit for one test run; default 600 (folders)
      --python <path>    the Python to run with; default the active virtual environment's, then
                         the project's .venv or venv, then python3 or python on the PATH
      --go <path>        the Go to build and vet with, 1.21 or later; default go on the PATH
      --entry <path>     an entry file package.json, HTML and pyproject.toml do not name; may
                         be repeated (folders)
      --no-calls         do not call functions to compare: the entry modules' exports for a
                         folder, a single file's own functions for a file; for a Go file, do
                         not run main
  -h, --help             show this help
  -v, --version          show the version

A single file is checked as the page checks it: arguments made from how the code uses them,
random calls to the original and the new version, outputs compared. There is no limit on its
length or on how long that takes. A Go file is built and vetted instead, and a main package
compiled to WebAssembly and run in a sandbox, never natively on this machine. A project's Go is
built and vetted before and after where each go.mod is, and only the files this machine builds
are changed. If no Go is found, those files are still changed but not checked, and the output
says they were not checked.

The copy's node_modules links to the project's packages. A test step that writes into a package
folder, such as prisma generate or patch-package, writes into the project's node_modules.

Exit codes: 0 done; 1 the check did not pass, and no change was written; 2 the command line was
wrong; 3 a file could not be read or written; 4 a bug in Refuctor.`,
  problem: (p) => {
    switch (p.code) {
      case 'target':
        return 'Give a project folder or a file.';
      case 'extra':
        return 'Give one project folder or one file only.';
      case 'level':
        return `There is no level "${p.value}". Pick intern, contractor, legacy or summit.`;
      case 'seed':
        return `The seed must be a whole number, not "${p.value}".`;
      case 'locale':
        return `The locale is zh or en, not "${p.value}".`;
      case 'timeout':
        return `The timeout is a number of seconds, not "${p.value}".`;
      case 'language':
        return `There is no language "${p.value}". Pick one of ${LANGUAGE_OPTIONS.en}.`;
      case 'unknown':
        return `There is no ${p.option} option.`;
      case 'missing':
        return `${p.option} needs a value after it.`;
      case 'unwanted':
        return `${p.option} takes no value.`;
      case 'parse':
        return p.message;
    }
  },
  seeHelp: 'See refuctor --help for every option.',
  notFound: (path) => `${path} is not there.`,
  folderOnly: (options) =>
    `${options.join(', ')} ${options.length === 1 ? 'is' : 'are'} for project folders, not single files.`,
  fileOnly: (option) =>
    `${option} is for single files: in a project, each file's extension says its language.`,
  outInProject: 'The output folder cannot be the project folder, or inside it.',
  outNotEmpty: (path) => `${path} is not empty. Pick another output folder or empty it first.`,
  noEntry: (path) => `The project has no entry file ${path}.`,
  emptyProject: (path) => `${path} holds no files.`,
  pythonFails: (command) => `The Python given with --python, ${command}, does not run.`,
  autoWithoutTests:
    '--test auto runs Python and Go tests, and this project has no Python files and no Go tests. Give the test command instead, such as --test "npm test".',
  noPythonForTests: '--test auto cannot run the tests: no Python found. Name one with --python.',
  importedElsewhere: (name, place) =>
    `The tests would import ${name} from outside the copy: ${place}, and so test the original, not the new version. This happens with packages installed by pip install -e. Use a virtual environment without it, and name its Python with --python.`,
  ioError: ({ code, path, message }) => {
    if (path === undefined) return `Could not read or write a file: ${message}`;
    switch (code) {
      case 'EACCES':
        return `No permission to read or write ${path}.`;
      case 'EPERM':
        return `Could not read or write ${path}: no permission, or another program has it open.`;
      case 'EBUSY':
        return `${path} is in use by another program.`;
      case 'ENOENT':
        return `${path} is not there.`;
      case 'ENOSPC':
        return `The disk is full: ${path} could not be written.`;
      case 'EROFS':
        return `${path} is on a read-only disk.`;
      case 'ENAMETOOLONG':
        return `The path is too long: ${path}`;
      default:
        return `Could not read or write a file: ${message}`;
    }
  },
  bug: 'This is a bug in Refuctor. Please report it, with the lines above, at https://github.com/AutumnSonsweet/Refuctor/issues',

  sameFile: 'The output file cannot be the file itself.',
  outExists: (path) => `${path} is already there. Pick another output file or move it first.`,
  noOutFolder: (folder) =>
    `There is no folder ${folder} to write the result in. Make it first, or give another --out.`,
  notText: (path) => `Can't read ${path}: it has to be UTF-8 text.`,
  emptyFile: (path) => `${path} is empty: there is no code to refuctor.`,
  unknownLanguage: (path) => EN_STRINGS.language.unknownFile(path, LANGUAGE_NAMES),
  otherLanguage: (path, name) =>
    `${path} looks like ${name}, which isn't supported. ${EN_STRINGS.language.supported(LANGUAGE_NAMES)}`,
  readingFile: (path, language, chars) => `Reading ${path}: ${language}, ${n(chars, 'character')}`,
  checking: 'Calling the original and the new version at random, comparing outputs...',
  syntax: (path, language, { line, column }) =>
    `${path}, read as ${language}, has a syntax error` +
    (line === undefined ? '. ' : ` at line ${line}, column ${column ?? 1}. `),
  readsAs: (language) => `It reads as ${LANGUAGES[language].name}: add --language ${language}.`,
  supported: EN_STRINGS.language.supported(LANGUAGE_NAMES),
  looksLike: (name) => EN_STRINGS.language.other(name, LANGUAGE_NAMES),
  fileChanges: (language, { added, removed }) => `${language}, +${added} -${removed}`,
  fileSame: (calls, complete) =>
    `Random calls: ${calls}, same output from the original and the new version` +
    (complete ? '' : ' (later calls timed out and were not compared)'),
  fileMasked: (count) =>
    `${count === 1 ? 'One more call' : `${count} more calls`} gave the original different results in two runs, and ${count === 1 ? 'was' : 'were'} not compared`,
  fileRefused: (count) =>
    `${count === 1 ? 'One more call' : `${count} more calls`} tried to write files, reach the network or start processes, which a check does not allow, and ${count === 1 ? 'was' : 'were'} not compared`,
  fileGenerated:
    'A tool generated this file (its top says Code generated … DO NOT EDIT. or @generated), so it was copied as it is.',
  fileUnchecked: (verdict) => {
    const words = EN_STRINGS.verdict;
    switch (verdict.reason) {
      case 'imports':
        return "Not checked: it imports other modules, so a single file can't run alone. Give refuctor the whole folder to check it with what it imports.";
      case 'require':
        return "Not checked: it requires other modules, so a single file can't run alone. Give refuctor the whole folder to check it with what it requires.";
      case 'untranslatable':
        return words.untranslatable(verdict.construct);
      case 'load-error':
        return words.loadError(verdict.error);
      default:
        return words.unverifiable[verdict.reason];
    }
  },
  noCalls: 'Not checked: --no-calls was given.',
  fileDiffers: (m) =>
    `The two versions differ, which is a bug in Refuctor. Nothing was written: ${enDifference(m)}`,

  reading: (root, files, scripts) =>
    `Reading ${root}: ${n(files, 'file')}, ${scripts} of them code`,
  step: (step) => {
    switch (step.kind) {
      case 'original':
        return step.again
          ? 'The new version failed. Testing the original again...'
          : 'Testing the original...';
      case 'refuctored': {
        const last = step.blamed.at(-1);
        return last
          ? `Leaving out ${blameText(EN, last)}, testing again...`
          : 'Testing the new version...';
      }
      case 'probe':
        return `Bisecting: ${step.left} changes left to test...`;
    }
  },
  engineAgain: (left) => {
    const shown = left.slice(0, MOST_SHOWN).map((b) => blameText(EN, b));
    const more = left.length > MOST_SHOWN ? ` and ${left.length - MOST_SHOWN} more` : '';
    return `Leaving out ${shown.join(', ')}${more}, which failed, and running again...`;
  },
  engineLeftOut: (id) =>
    `Leaving out ${EN_STRINGS.transforms[id]} in every file, which failed, and going on...`,

  heading: (level, seed) => `${EN_STRINGS.levels[level].name}, seed ${seed}`,
  files: (counts) => {
    const { modified, renamed, added, unchanged } = counts;
    const changed = modified + renamed + added;
    if (changed === 0) return `No files changed; ${unchanged} unchanged`;
    const kinds = [
      modified ? `${modified} modified` : '',
      renamed ? `${renamed} renamed` : '',
      added ? `${added} added` : '',
    ].filter(Boolean);
    return `${n(changed, 'file')} changed (${kinds.join(', ')}), ${stat(counts)}; ${unchanged} unchanged`;
  },
  unparsed: (paths) => `Syntax errors, left unchanged: ${paths.join(', ')}`,
  changes: (counts) =>
    counts.map(({ id, changes }) => `${EN_STRINGS.transforms[id]} ${changes}`).join(', '),
  testsPassed: (command, folder) =>
    `Tests: the original and the new version both pass (${command}${folder ? `, run in ${folder}` : ''})`,
  callsSame: (path, functions, calls) =>
    `Entry calls: ${n(functions, 'function')} exported by ${path}, called ${n(calls, 'time')}, same output`,
  uncallable: (paths, reason) => {
    const one = paths.length === 1;
    const why = {
      'not-module': one
        ? 'not a module Node can load (a plain script, JSX, or CommonJS whose exports could not be read)'
        : 'not modules Node can load (plain scripts, JSX, or CommonJS whose exports could not be read)',
      'not-strippable':
        'TypeScript that cannot run with its types stripped (decorators, a namespace that holds code, export = or import x =)',
      'not-importable': one ? 'no import can reach it' : 'no import can reach them',
      'no-functions': one ? 'exports no functions' : 'export no functions',
    }[reason];
    return `Not called, ${why}: ${few(paths, ', ', (rest) => ` and ${rest} more`)}`;
  },
  unusable: (path, reason, error) => {
    const why = {
      'load-error': `throws ${error ?? 'an error'} as it loads`,
      stuck: 'times out while loading',
      slow: 'times out on its first call',
      died: 'ends its process partway',
      silent: 'leaves nothing to compare',
      unstable: 'gives different results in two runs',
      refused:
        'mostly writes files, reaches the network or starts processes, which a check does not allow',
    }[reason];
    return `${path} not called: ${sentenceFor(EN_LOAD_PROBLEMS, error) ?? `the original ${why}`}`;
  },
  callsNeedNewerNode:
    'No functions called to compare: calling them with read-only permissions needs Node 20 or later.',
  noPython: (written) =>
    `Not checked: no Python 3.10 or later found. Install Python, then ${RUN_AGAIN.en(written)} to check.`,
  pythonTooOld: (command, version, written) =>
    `Not checked: ${command} is Python ${version}, and checking needs 3.10 or later. To check, ${RUN_AGAIN.en(written)} with a newer one given with --python.`,
  pythonCallsTooOld: (command, version) =>
    `Python entries not called: ${command} is Python ${version}, and calling them needs 3.10 or later. Give a newer one with --python.`,
  unchecked: 'Not checked: no --test, and no entry exports functions to call.',
  uncheckedPython:
    'Not checked: no --test. The project has Python tests; add --test auto to run them.',
  pythonTests: 'The project has Python tests; add --test auto to run them.',
  uncheckedNoTests: 'Not checked: no --test, and no Python tests found in the project.',
  tooManyPythonEntries: (paths, most) =>
    `More than ${most} Python entry modules; called the first ${most}, not ${few(paths, ', ', (rest) => ` and ${rest} more`)}`,
  changedUnchecked: (language, paths) =>
    `Changed ${LANGUAGES[language].name} files nothing checked: ${few(paths, ', ', (rest) => ` and ${rest} more`)}`,
  generatedKept: (paths) =>
    `Files a tool generated, copied as they are: ${few(paths, ', ', (rest) => ` and ${rest} more`)}`,
  blamed: (blames) =>
    `Failed the tests, left out: ${blames.map((b) => blameText(EN, b)).join(', ')}`,
  failedIn: (failed) =>
    `Left out after an error: ${failed.map((f) => failedText(EN, f)).join(', ')}`,
  output: (path) => `Output: ${path}`,

  baseline:
    'The original fails the tests, so there is nothing to compare with. Make its tests pass in the copy first: the copy leaves out files git ignores, so if the tests need build output or a .env file, put the build step in --test.',
  baselineTimedOut:
    "The original's tests timed out (--timeout), so there is nothing to compare with. If they take long, give a bigger --timeout.",
  baselineCut:
    'The check of the original timed out (--timeout), so there is nothing to compare with.',
  unstable:
    'The original gave a different result the second time: the tests or the code do not repeat themselves, so no change can be blamed.',
  failing: (blamed) =>
    `Still failing after leaving out ${n(blamed, 'change')}. This happens when tests read the source itself, as snapshot tests do.`,
  cut: 'A check timed out, so the new version is unchecked.',
  cutFailing:
    'The new version failed a check, and a check timed out while the change to blame was looked for:',
  testsFailed: (command, folder, timedOut, output) =>
    `${command}${folder ? ` (run in ${folder})` : ''} ${timedOut ? 'timed out' : 'failed'}. Its last lines:\n${tail(output)}`,
  testsCut: (command, folder, { original, limitMs, originalMs }) => {
    const ran = `Tests timed out: ${command}${folder ? ` (run in ${folder})` : ''} ran past --timeout (${secondsOf(limitMs)} s)`;
    if (original) {
      const first =
        originalMs === undefined ? '' : `; the first time it took ${secondsOf(originalMs)} s`;
      return `${ran} on the original the second time${first}. Give a bigger --timeout and run again.`;
    }
    const before = originalMs === undefined ? '' : `; the original took ${secondsOf(originalMs)} s`;
    return `${ran} on the new version${before}. Give a bigger --timeout and run again.`;
  },
  callsDiffer: (path, m) => `${path}: ${enDifference(m)}`,
  restored: (path) => `The source files in ${path} are back to the original.`,
  removed: (path) => `The copy in ${path} is removed.`,
  notRemoved: (path) =>
    `The copy in ${path} could not all be removed; empty or delete it before running again.`,
};

/** How many failed transforms a progress line names before it only counts the rest. */
const MOST_SHOWN = 3;

function blameText(messages: Messages, { path, id }: Blame): string {
  return messages === ZH
    ? `${path} 的「${ZH_STRINGS.transforms[id]}」`
    : `${EN_STRINGS.transforms[id]} in ${path}`;
}

/**
 * A transform left out of a file after an error, and the first line of what it threw where that
 * is known: the message, where the stack starts.
 */
function failedText(messages: Messages, failed: Failed): string {
  const text = blameText(messages, failed);
  const first = failed.detail?.split('\n', 1)[0]?.trim();
  if (!first) return text;
  return messages === ZH ? `${text}（${first}）` : `${text} (${first})`;
}

export const MESSAGES: Record<Locale, Messages> = { zh: ZH, en: EN };
