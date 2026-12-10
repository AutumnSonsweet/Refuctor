/** What the command line says of Go code and the Go toolchain's checks, in both languages. */
import type { KeptReason } from '../engine/go/hazards.ts';
import type { Locale } from '../engine/types.ts';
import type { GoListing, GoProjectFailure } from '../verify/go/project.ts';
import type { SandboxRun } from '../verify/go/sandbox.ts';
import type { FoundGo, GoCheck, GoCut, GoDifference } from '../verify/go/toolchain.ts';
import type { RunNote } from '../verify/go/verify.ts';
import { few, RUN_AGAIN } from './messages.ts';

/**
 * Why a Go that is there checks nothing: `version`, too old to check with, or `cut`, it did not
 * say its version in time. `command` is the go command as given.
 */
export type GoUnfound = { command: string } & ({ version: string } | { cut: GoCut });

/** Why the Go found checks nothing, when one is there; undefined when there is none. */
export function unfoundGo(
  found: Exclude<FoundGo, { ok: true }>,
  command: string,
): GoUnfound | undefined {
  if ('cut' in found) return { command, cut: found.cut };
  return found.old === undefined ? undefined : { command, version: found.old };
}

export interface GoMessages {
  /** `--go` names something that does not run Go: not one that did not answer in time. */
  goFails: (command: string) => string;
  /** No Go found, or one too old or too slow to answer to check with: `to`, the file written. */
  noGo: (unfound: GoUnfound | undefined, to: string) => string;
  /** A file left as it was: generated, or cgo. */
  kept: (reason: KeptReason) => string;
  /** `calls`: whether a main package is run too. */
  checking: (calls: boolean) => string;
  /** The lines that say what was compared and matched. `vet`: whether go vet ran. */
  same: (vet: boolean, run: RunNote) => string[];
  /** The original does not build on its own, with what the compiler said. */
  baseline: (output: string) => string;
  /** The versions still differ, so nothing was written. */
  differs: (difference: GoDifference) => string;
  /** A go command ran out of time, so the new version was written unchecked, to `to`. */
  cut: (cut: GoCut, to: string) => string;
  /**
   * The new version differs, and a go command ran out of time while the change to blame was
   * looked for, so nothing was written.
   */
  cutDiffers: (cut: GoCut, difference: GoDifference) => string;

  /**
   * A project's Go, with no Go found to build and vet it, or one too old or too slow to answer:
   * `to`, the folder its copy is in.
   */
  noGoForProject: (unfound: GoUnfound | undefined, to: string) => string;
  /** `--test auto`, with Go tests to run and no Go found to run them with. */
  noGoForTests: (unfound?: GoUnfound) => string;
  /** No --test given, though the project has Go tests. */
  goTests: string;
  /** A project's modules built and vetted, before and after; `unvetted`, those go vet failed on. */
  projectSame: (compared: number, unvetted: readonly string[]) => string;
  /** A module whose original does not build here: its Go was changed but not checked. */
  unbuilt: (module: string, output: string) => string;
  /** A module go list could not read, or ran out of time on: its Go is copied as it is. */
  unlisted: (failed: GoListing['failed'][number]) => string;
  /** Go files the go command does not build here, copied as they are. */
  notBuilt: (paths: readonly string[]) => string;
  /** How a project's new version differs, as the go command tells. */
  projectDiffers: (failure: Exclude<GoProjectFailure, GoCutIn>) => string;
  /** A project's go command that ran out of time, given by --timeout: on the original, or not. */
  projectCut: (cut: GoCutIn, original: boolean) => string;
}

/** A project's go command that ran out of time in a module. */
type GoCutIn = Extract<GoProjectFailure, { kind: 'cut' }>;

/** A go command's time limit in seconds. */
const seconds = (cut: GoCut) => cut.ms / 1000;

/**
 * The command that did not say the version in time, with the go command as given in place of
 * `go`: `go env GOVERSION`, `D:/go/bin/go.exe env GOVERSION`.
 */
const probe = ({ command, cut }: Extract<GoUnfound, { cut: GoCut }>) =>
  cut.command.replace(/^go(?= )/, command);

/** A module by its folder in the project, and the word after it: 项目里, tools 里. */
const zhModule = (module: string, word: string) =>
  module === '' ? `项目${word}` : `${module} ${word}`;
/** The same after a Chinese word: 在项目里, 在 tools 里. */
const zhAfter = (module: string, word: string) =>
  module === '' ? `项目${word}` : ` ${module} ${word}`;
const enModule = (module: string) => (module === '' ? 'the project' : `${module}/`);

/** What a go command said, without the lines that only name the package, `# refuctor.check`. */
const said = (output: string) =>
  output
    .trim()
    .split(/\r?\n/)
    .filter((line) => !line.startsWith('# '));

/** The first lines of what a go command said, which is where it puts the first errors. */
function head(output: string, lines = 10): string {
  const all = said(output);
  return all.length > lines ? `${all.slice(0, lines).join('\n')}\n…` : all.join('\n');
}

const firstLine = (output: string) => said(output)[0] ?? '';

const clip = (text: string, max = 120) => {
  const flat = JSON.stringify(text);
  return flat.length > max ? `${flat.slice(0, max)}…` : flat;
};

type Run = SandboxRun | GoCheck['run'];
type Finished = Extract<SandboxRun, { ok: true }>;

/** Where two runs that finished first part: exit code, stdout or stderr. */
function partedAt(a: Finished, b: Finished): 'exit' | 'stdout' | 'stderr' {
  if (a.exitCode !== b.exitCode) return 'exit';
  return a.stdout === b.stdout ? 'stderr' : 'stdout';
}

const ZH_UNFINISHED: Record<Extract<RunNote, object>['failed'], string> = {
  timeout: '超时',
  'too-much-output': '输出过多',
  'no-wasm': '编译不成 WebAssembly（wasip1）',
  'not-sandboxed': '无法运行',
  failed: '未能启动',
};

const EN_UNFINISHED: Record<Extract<RunNote, object>['failed'], string> = {
  timeout: 'timed out',
  'too-much-output': 'printed too much',
  'no-wasm': 'does not compile to WebAssembly (wasip1)',
  'not-sandboxed': 'cannot run in the sandbox',
  failed: 'did not start',
};

function zhRun(before: Run, after: Run): string {
  if (before?.ok && after?.ok) {
    switch (partedAt(before, after)) {
      case 'exit':
        return `在沙箱里原版退出码 ${before.exitCode}，新版 ${after.exitCode}`;
      case 'stdout':
        return `在沙箱里输出不同：原版 ${clip(before.stdout)}，新版 ${clip(after.stdout)}`;
      case 'stderr':
        return `在沙箱里 stderr 不同：原版 ${clip(before.stderr)}，新版 ${clip(after.stderr)}`;
    }
  }
  const why = after && !after.ok ? ZH_UNFINISHED[after.reason] : '未运行';
  return `在沙箱里原版正常结束，新版${why}`;
}

function enRun(before: Run, after: Run): string {
  if (before?.ok && after?.ok) {
    switch (partedAt(before, after)) {
      case 'exit':
        return `in the sandbox the original exited with ${before.exitCode}, the new version with ${after.exitCode}`;
      case 'stdout':
        return `in the sandbox the original printed ${clip(before.stdout)}, the new version ${clip(after.stdout)}`;
      case 'stderr':
        return `in the sandbox the original wrote ${clip(before.stderr)} to stderr, the new version ${clip(after.stderr)}`;
    }
  }
  const why = after && !after.ok ? EN_UNFINISHED[after.reason] : 'did not run';
  return `in the sandbox the original finished, the new version ${why}`;
}

/** How a single file's new version differs. */
function zhDifference(d: GoDifference): string {
  if (d.kind === 'build') return `新版编译失败：${firstLine(d.output)}`;
  if (d.kind === 'vet')
    return `go vet 的 ${d.analyzer} 检查原版 ${d.before} 处，新版 ${d.after} 处`;
  return zhRun(d.before, d.after);
}

function enDifference(d: GoDifference): string {
  if (d.kind === 'build') return `the new version doesn't build: ${firstLine(d.output)}`;
  if (d.kind === 'vet')
    return `go vet's ${d.analyzer} check finds ${d.before} in the original, ${d.after} in the new version`;
  return enRun(d.before, d.after);
}

const ZH: GoMessages = {
  goFails: (command) => `--go 指定的 ${command} 无法运行。`,
  noGo: (unfound, to) => {
    const again = RUN_AGAIN.zh({ file: to });
    return unfound === undefined
      ? `未核对：未找到 Go 1.21 或更高版本。安装 Go 或用 --go 指定，${again}可核对。`
      : 'cut' in unfound
        ? `未核对：${probe(unfound)} 超过 ${seconds(unfound.cut)} 秒未返回。新版已写出，未核对；${again}可核对。`
        : `未核对：${unfound.command} 是 Go ${unfound.version}，核对需要 1.21 或更高版本。用 --go 指定更新的 Go，${again}可核对。`;
  },
  kept: (reason) =>
    reason === 'generated'
      ? '这是工具生成的文件（标着 Code generated … DO NOT EDIT.），原样复制，未改动。'
      : '这个文件用了 cgo（import "C"），原样复制，未改动。',
  checking: (calls) =>
    calls
      ? '编译原版和新版、跑 go vet，main 包再在沙箱里运行，比对结果……'
      : '编译原版和新版、跑 go vet，比对结果……',
  same: (vet, run) => {
    const built = vet
      ? '编译和 go vet：原版和新版都编译通过，vet 的发现相同'
      : '编译：原版和新版都编译通过（go vet 未能运行，未比较）';
    const ran =
      run === 'same'
        ? '运行 main：在沙箱里原版和新版输出相同'
        : run === 'off'
          ? '未运行：指定了 --no-calls'
          : run === 'library'
            ? '未运行：不是 main 包'
            : run === 'unstable'
              ? '未比较运行结果：原版在沙箱里两次运行输出不同'
              : `未比较运行结果：原版在沙箱里${ZH_UNFINISHED[run.failed]}（${firstLine(run.detail)}）`;
    return [built, ran];
  },
  baseline: (output) =>
    '未核对：原版单独编译失败。单个文件在临时 module 里编译，只能找到标准库；' +
    `用到同一个包的其他文件或别的模块时，对整个目录运行 refuctor。编译器输出：\n${head(output)}`,
  differs: (d) => `两版不同，这是屎山重构器的 bug，未写出文件。${zhDifference(d)}`,
  cut: (cut, to) =>
    `核对超时：${cut.command} 超过 ${seconds(cut)} 秒，已终止。新版已写出，未核对；${RUN_AGAIN.zh({ file: to })}可核对。`,
  cutDiffers: (cut, d) =>
    `两版不同，未写出文件：${zhDifference(d)}。查找出错的改动时，${cut.command} 超过 ${seconds(cut)} 秒，已终止。可重新运行。`,

  noGoForProject: (unfound, to) => {
    const again = RUN_AGAIN.zh({ folder: to });
    return unfound === undefined
      ? `未用 go build 和 go vet 核对 Go：未找到 Go 1.21 或更高版本。安装 Go 或用 --go 指定，${again}可核对。`
      : 'cut' in unfound
        ? `未用 go build 和 go vet 核对 Go：${probe(unfound)} 超过 ${seconds(unfound.cut)} 秒未返回。${again}可核对。`
        : `未用 go build 和 go vet 核对 Go：${unfound.command} 是 Go ${unfound.version}，核对需要 1.21 或更高版本。用 --go 指定更新的 Go，${again}可核对。`;
  },
  noGoForTests: (unfound) =>
    unfound && 'cut' in unfound
      ? `--test auto 无法运行项目的 Go 测试：${probe(unfound)} 超过 ${seconds(unfound.cut)} 秒未返回。可重新运行。`
      : '--test auto 无法运行项目的 Go 测试：未找到 Go 1.21 或更高版本。用 --go 指定一个。',
  goTests: '项目里有 Go 测试，加 --test auto 可运行。',
  projectSame: (compared, unvetted) =>
    `编译和 go vet：${compared > 1 ? `${compared} 个 module 都是` : ''}原版和新版都编译通过，vet 的发现相同` +
    (unvetted.length > 0
      ? `（${unvetted.map((m) => zhModule(m, '的')).join('、')} go vet 未能运行，只比较了编译）`
      : ''),
  unbuilt: (module, output) =>
    `${zhModule(module, '里')}的 Go 已改动，未核对：原版在这台机器上编译失败。go build 输出：\n${head(output)}`,
  unlisted: ({ module, output, cut }) =>
    cut
      ? `${zhModule(module, '里')}的 Go 原样复制：go list 超过 --timeout ${seconds(cut)} 秒，已终止。`
      : `${zhModule(module, '里')}的 Go 原样复制：go list 无法读取。go list 输出：\n${head(output)}`,
  notBuilt: (paths) =>
    `原样复制了这台机器上不编译的 Go 文件（用于其他系统、标有 //go:build ignore，或不在任何 go.mod 下）：` +
    few(paths, '、', (_, total) => ` 等 ${total} 个`),
  projectDiffers: (f) => {
    const why =
      f.kind === 'build'
        ? `新版在${zhAfter(f.module, '里')}编译失败：${firstLine(f.output)}`
        : f.kind === 'vet'
          ? `${zhModule(f.module, '里')} go vet 的 ${f.analyzer} 检查原版 ${f.before} 处，新版 ${f.after} 处`
          : `go vet 能检查${zhAfter(f.module, '的')}原版，无法检查新版：${firstLine(f.output)}`;
    return `两版不同：${why}`;
  },
  projectCut: (cut, original) =>
    `${cut.command}${cut.module ? `（${cut.module}）` : ' '}${original ? '在原版上' : ''}超过 --timeout ${seconds(cut)} 秒，已终止。可调大 --timeout 后重新运行。`,
};

const EN: GoMessages = {
  goFails: (command) => `The Go given with --go, ${command}, does not run.`,
  noGo: (unfound, to) => {
    const again = RUN_AGAIN.en({ file: to });
    return unfound === undefined
      ? `Not checked: no Go 1.21 or later found. Install Go, or give one with --go, then ${again} to check.`
      : 'cut' in unfound
        ? `Not checked: ${probe(unfound)} did not return within ${seconds(unfound.cut)} s. The new version is written, unchecked; ${again} to check it.`
        : `Not checked: ${unfound.command} is Go ${unfound.version}, and checking needs 1.21 or later. To check, ${again} with a newer one given with --go.`;
  },
  kept: (reason) =>
    reason === 'generated'
      ? 'A tool generated this file (it says Code generated … DO NOT EDIT.), so it was copied as it is.'
      : 'This file uses cgo (import "C"), so it was copied as it is.',
  checking: (calls) =>
    calls
      ? 'Building and vetting the original and the new version, running main in a sandbox, comparing...'
      : 'Building and vetting the original and the new version, comparing...',
  same: (vet, run) => {
    const built = vet
      ? 'Build and go vet: both versions build, and vet finds the same'
      : "Build: both versions build (go vet didn't run, so it wasn't compared)";
    const ran =
      run === 'same'
        ? 'Running main: same output from both versions in the sandbox'
        : run === 'off'
          ? 'Not run: --no-calls was given'
          : run === 'library'
            ? 'Not run: not a main package'
            : run === 'unstable'
              ? 'Runs not compared: in the sandbox the original printed different output in two runs'
              : `Runs not compared: in the sandbox the original ${EN_UNFINISHED[run.failed]} (${firstLine(run.detail)})`;
    return [built, ran];
  },
  baseline: (output) =>
    "Not checked: the original doesn't build on its own. A single file is built in a module of its own, with only the standard library; if it uses other files of its package or other modules, give refuctor the whole folder. The compiler said:\n" +
    head(output),
  differs: (d) =>
    `The two versions differ, which is a bug in Refuctor. Nothing was written: ${enDifference(d)}`,
  cut: (cut, to) =>
    `Check timed out: ${cut.command} ran over ${seconds(cut)} s and was stopped. The new version is written, unchecked; ${RUN_AGAIN.en({ file: to })} to check it.`,
  cutDiffers: (cut, d) =>
    `The two versions differ, so nothing was written: ${enDifference(d)}. While the change to blame was looked for, ${cut.command} ran over ${seconds(cut)} s and was stopped. Run again.`,

  noGoForProject: (unfound, to) => {
    const again = RUN_AGAIN.en({ folder: to });
    return unfound === undefined
      ? `Go not checked with go build and go vet: no Go 1.21 or later found. Install Go, or give one with --go, then ${again} to check it.`
      : 'cut' in unfound
        ? `Go not checked with go build and go vet: ${probe(unfound)} did not return within ${seconds(unfound.cut)} s. To check it, ${again}.`
        : `Go not checked with go build and go vet: ${unfound.command} is Go ${unfound.version}, and checking needs 1.21 or later. To check it, ${again} with a newer one given with --go.`;
  },
  noGoForTests: (unfound) =>
    unfound && 'cut' in unfound
      ? `--test auto cannot run the project's Go tests: ${probe(unfound)} did not return within ${seconds(unfound.cut)} s. Run again.`
      : "--test auto cannot run the project's Go tests: no Go 1.21 or later found. Name one with --go.",
  goTests: 'The project has Go tests; add --test auto to run them.',
  projectSame: (compared, unvetted) =>
    `Build and go vet: ${compared > 1 ? `in all ${compared} modules, ` : ''}both versions build, and vet finds the same` +
    (unvetted.length > 0
      ? ` (go vet didn't run in ${unvetted.map(enModule).join(', ')}, so only builds were compared there)`
      : ''),
  unbuilt: (module, output) =>
    `The Go in ${enModule(module)} was changed but not checked: the original doesn't build on this machine. go build said:\n${head(output)}`,
  unlisted: ({ module, output, cut }) =>
    cut
      ? `The Go in ${enModule(module)} was copied as it is: go list ran past --timeout (${seconds(cut)} s) and was stopped.`
      : `The Go in ${enModule(module)} was copied as it is: go list could not read it. go list said:\n${head(output)}`,
  notBuilt: (paths) =>
    'Copied as they are, Go files this machine does not build (for another system, marked //go:build ignore, or under no go.mod): ' +
    few(paths, ', ', (rest) => ` and ${rest} more`),
  projectDiffers: (f) => {
    const why =
      f.kind === 'build'
        ? `the new version doesn't build in ${enModule(f.module)}: ${firstLine(f.output)}`
        : f.kind === 'vet'
          ? `go vet's ${f.analyzer} check finds ${f.before} in ${enModule(f.module)} in the original, ${f.after} in the new version`
          : `go vet looked at ${enModule(f.module)} in the original, and could not in the new version: ${firstLine(f.output)}`;
    return `The two versions differ: ${why}`;
  },
  projectCut: (cut, original) =>
    `${cut.command} in ${enModule(cut.module)} ran past --timeout (${seconds(cut)} s)${original ? ' on the original' : ''} and was stopped. Give a bigger --timeout and run again.`,
};

export const GO_MESSAGES: Record<Locale, GoMessages> = { zh: ZH, en: EN };
