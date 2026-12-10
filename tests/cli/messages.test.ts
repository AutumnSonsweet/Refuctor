/** What the command line says of an entry it did not call, in both languages. */
import { describe, expect, it } from 'vitest';
import { failureText } from '../../src/cli/folder-report.ts';
import { GO_MESSAGES, unfoundGo } from '../../src/cli/go-messages.ts';
import { MESSAGES } from '../../src/cli/messages.ts';
import type { SidecarProblem } from '../../src/cli/sidecars.ts';

/**
 * Words a message does not use: a tool that answers or is busy, a guess at why, and fillers for
 * what did not finish. What ran out of time is said as a command, a limit and what became of it.
 */
const BANNED =
  /回话|及时|清闲|大概|可能是|太忙|还没完|没跑完|跑太久|就能核对|没做完|没核对完|未核对完|说明不了|answer|quieter|busy|probably|tells nothing|ran too long/;

/** What Refuctor itself runs into as an entry loads, but a syntax error, which Node throws too. */
const OWN: Exclude<SidecarProblem, 'SyntaxError'>[] = [
  'outside-copy',
  'namespace',
  'decorator',
  'export =',
  'import =',
];

it('says in the help that checking runs the code here, and how to keep it from running', () => {
  expect(MESSAGES.zh.usage).toContain(
    '这不是沙箱：\n不信任的代码请加 --no-calls，且不要指定 --test',
  );
  expect(MESSAGES.en.usage).toContain(
    'It is not a sandbox: for code you do not trust, use --no-calls',
  );
  for (const messages of Object.values(MESSAGES))
    expect(messages.usage).not.toMatch(/只读|only\s+read/);
});

it('says in the help that without Go the Go of a project is changed all the same, unchecked', () => {
  expect(MESSAGES.zh.usage).toContain(
    '未找到 Go 时\n这些文件仍会修改，但不核对，输出中会注明未核对。',
  );
  expect(MESSAGES.en.usage).toContain(
    'If no Go is found, those files are still changed but not checked, and the output\nsays they were not checked.',
  );
});

it('says what a file error means, and where, in words of its own', () => {
  const error = (code: string) => ({ code, path: 'D:/out', message: `${code}: whatever` });
  for (const code of ['EACCES', 'EPERM', 'EBUSY', 'ENOENT', 'ENOSPC', 'EROFS', 'ENAMETOOLONG']) {
    for (const messages of Object.values(MESSAGES)) {
      const said = messages.ioError(error(code));
      expect(said).toContain('D:/out');
      expect(said).not.toContain(code);
    }
  }
  expect(MESSAGES.zh.ioError(error('EPERM'))).toBe(
    '无法读写 D:/out：没有权限，或文件正被其他程序占用。',
  );
  // An error without a path, or one of no known kind, keeps Node's words.
  expect(MESSAGES.en.ioError({ code: 'EIO', path: 'D:/out', message: 'EIO: i/o error' })).toBe(
    'Could not read or write a file: EIO: i/o error',
  );
});

it('lists every exit code in the help', () => {
  for (const messages of Object.values(MESSAGES)) {
    const codes = messages.usage.slice(messages.usage.search(/退出码|Exit codes/));
    expect(codes.match(/\b[0-9] /g)).toEqual(['0 ', '1 ', '2 ', '3 ', '4 ']);
  }
});

describe('tests that ran past --timeout', () => {
  const test = { command: 'npm test', cwd: '/out', folder: '', env: {} };
  const result = { passed: false, timedOut: true, output: '', ms: 5_000 };
  const cutBy = (original: boolean, originalMs?: number) =>
    ({
      kind: 'cut',
      cut: {
        kind: 'tests',
        test,
        result,
        ranOut: { original, limitMs: 5_000, ...(originalMs && { originalMs }) },
      },
    }) as const;

  it('say so of the new version, with how long the original took, and blame nothing', () => {
    expect(failureText(MESSAGES.en, GO_MESSAGES.en, cutBy(false, 1_234), '/out')).toBe(
      [
        '',
        'A check timed out, so the new version is unchecked.',
        'Tests timed out: npm test ran past --timeout (5 s) on the new version; the original took 1.2 s. Give a bigger --timeout and run again.',
        'The copy in /out is removed.',
      ].join('\n'),
    );
    expect(failureText(MESSAGES.zh, GO_MESSAGES.zh, cutBy(false, 41_000), '/out')).toContain(
      '测试超时：npm test 在新版上超过 --timeout 5 秒，原版用时 41 秒。可调大 --timeout 后重新运行。',
    );
    expect(MESSAGES.en.testsCut('npm test', 'web', { original: false, limitMs: 5_000 })).toBe(
      'Tests timed out: npm test (run in web) ran past --timeout (5 s) on the new version. Give a bigger --timeout and run again.',
    );
    const tools = { original: false, limitMs: 600_000, originalMs: 41_000 };
    expect(MESSAGES.zh.testsCut('go test ./...', 'tools', tools)).toBe(
      '测试超时：go test ./...（tools）在新版上超过 --timeout 600 秒，原版用时 41 秒。可调大 --timeout 后重新运行。',
    );
  });

  it('say so of the original checked once more', () => {
    expect(failureText(MESSAGES.en, GO_MESSAGES.en, cutBy(true, 800), '/out')).toContain(
      'Tests timed out: npm test ran past --timeout (5 s) on the original the second time; the first time it took 0.8 s. Give a bigger --timeout and run again.',
    );
    expect(MESSAGES.zh.testsCut('npm test', '', { original: true, limitMs: 5_000 })).toBe(
      '测试超时：npm test 第二次在原版上运行时超过 --timeout 5 秒。可调大 --timeout 后重新运行。',
    );
  });
});

describe('a message that says to run again, after something was written', () => {
  it('says to delete the file written first, or to empty the folder of the copy', () => {
    const old = { command: 'go', version: '1.20' };
    expect(GO_MESSAGES.en.noGo(undefined, '/a/b.go')).toBe(
      'Not checked: no Go 1.21 or later found. Install Go, or give one with --go, then delete /a/b.go and run again to check.',
    );
    expect(GO_MESSAGES.zh.noGo(old, '/a/b.go')).toBe(
      '未核对：go 是 Go 1.20，核对需要 1.21 或更高版本。用 --go 指定更新的 Go，删除 /a/b.go 后重新运行可核对。',
    );
    expect(GO_MESSAGES.en.noGoForProject(old, '/out')).toBe(
      'Go not checked with go build and go vet: go is Go 1.20, and checking needs 1.21 or later. To check it, empty or delete /out, or pick another output folder, and run again with a newer one given with --go.',
    );
    expect(GO_MESSAGES.zh.noGoForProject(undefined, '/out')).toBe(
      '未用 go build 和 go vet 核对 Go：未找到 Go 1.21 或更高版本。安装 Go 或用 --go 指定，清空或删除 /out（或换一个输出目录）后重新运行可核对。',
    );
    expect(MESSAGES.en.noPython({ file: '/a/b.py' })).toBe(
      'Not checked: no Python 3.10 or later found. Install Python, then delete /a/b.py and run again to check.',
    );
    expect(MESSAGES.zh.pythonTooOld('python3', '3.8.10', { folder: '/out' })).toBe(
      '未核对：python3 是 Python 3.8.10，核对需要 3.10 或更高版本。用 --python 指定更新的 Python，清空或删除 /out（或换一个输出目录）后重新运行可核对。',
    );
  });

  it('says when some of a copy to take away could not be', () => {
    const test = { command: 'npm test', cwd: '/out', folder: '', env: {} };
    const result = { passed: false, timedOut: false, output: 'failed', ms: 10 };
    const failure = { kind: 'tests', test, result } as const;
    const baseline = { kind: 'baseline', failure } as const;
    expect(failureText(MESSAGES.en, GO_MESSAGES.en, baseline, '/out', true)).toContain(
      '\nThe copy in /out could not all be removed; empty or delete it before running again.',
    );
    expect(failureText(MESSAGES.zh, GO_MESSAGES.zh, baseline, '/out', true)).toContain(
      '\n/out 中的副本未能全部删除；重新运行前先清空或删除它。',
    );
  });
});

describe('a go command that ran out of time', () => {
  const cut = { command: 'go build', ms: 120_000 };

  it('says so of a single file, which is written unchecked, and not that it does not build', () => {
    expect(GO_MESSAGES.zh.cut(cut, '/a/main.refuctored.go')).toBe(
      '核对超时：go build 超过 120 秒，已终止。新版已写出，未核对；删除 /a/main.refuctored.go 后重新运行可核对。',
    );
    expect(GO_MESSAGES.en.cut(cut, '/a/main.refuctored.go')).toBe(
      'Check timed out: go build ran over 120 s and was stopped. The new version is written, unchecked; delete /a/main.refuctored.go and run again to check it.',
    );
  });

  it('says the check of a project timed out, and that the copy is removed', () => {
    const failure = { kind: 'go', failure: { kind: 'cut', module: 'tools', ...cut } } as const;
    const text = failureText(MESSAGES.en, GO_MESSAGES.en, { kind: 'cut', cut: failure }, '/out');
    expect(text).toBe(
      [
        '',
        'A check timed out, so the new version is unchecked.',
        'go build in tools/ ran past --timeout (120 s) and was stopped. Give a bigger --timeout and run again.',
        'The copy in /out is removed.',
      ].join('\n'),
    );
    const zh = { kind: 'cut', cut: failure } as const;
    expect(failureText(MESSAGES.zh, GO_MESSAGES.zh, zh, '/out')).toContain(
      'go build（tools）超过 --timeout 120 秒，已终止。',
    );
  });

  it('says how the new version failed before the check of a project timed out', () => {
    const cutIn = { kind: 'go', failure: { kind: 'cut', module: '', ...cut } } as const;
    const failure = {
      kind: 'go',
      failure: { kind: 'build', module: '', output: './main.go:3:1: undefined: x\n' },
    } as const;
    const repaired = { kind: 'cut', cut: cutIn, failure } as const;
    expect(failureText(MESSAGES.en, GO_MESSAGES.en, repaired, '/out')).toBe(
      [
        '',
        'The new version failed a check, and a check timed out while the change to blame was looked for:',
        "The two versions differ: the new version doesn't build in the project: ./main.go:3:1: undefined: x",
        'go build in the project ran past --timeout (120 s) and was stopped. Give a bigger --timeout and run again.',
        'The copy in /out is removed.',
      ].join('\n'),
    );
    expect(failureText(MESSAGES.zh, GO_MESSAGES.zh, repaired, '/out')).toContain(
      '新版未通过核对；查找出错的改动时，一项核对超时：',
    );
  });

  it('says the original could not be checked when a go command ran out of time on it', () => {
    const failure = {
      kind: 'go',
      failure: { kind: 'cut', module: 'tools', ...cut },
      original: true,
    } as const;
    expect(failureText(MESSAGES.en, GO_MESSAGES.en, { kind: 'baseline', failure }, '/out')).toBe(
      [
        '',
        'The check of the original timed out (--timeout), so there is nothing to compare with.',
        'go build in tools/ ran past --timeout (120 s) on the original and was stopped. Give a bigger --timeout and run again.',
        'The copy in /out is removed.',
      ].join('\n'),
    );
    expect(failureText(MESSAGES.zh, GO_MESSAGES.zh, { kind: 'baseline', failure }, '/out')).toBe(
      [
        '',
        '原版核对超时（--timeout），无法比较。',
        'go build（tools）在原版上超过 --timeout 120 秒，已终止。可调大 --timeout 后重新运行。',
        '已删除 /out 中的副本。',
      ].join('\n'),
    );
  });

  it('says a Go that did not say its version in time timed out, not that there is none', () => {
    const slow = { command: 'go env GOVERSION', ms: 60_000 };
    const unfound = unfoundGo({ ok: false, cut: slow }, 'D:/go/bin/go.exe');
    expect(unfound).toEqual({ command: 'D:/go/bin/go.exe', cut: slow });
    expect(unfoundGo({ ok: false, missing: true }, 'go')).toBeUndefined();
    expect(unfoundGo({ ok: false, missing: true, old: '1.20' }, 'go')).toEqual({
      command: 'go',
      version: '1.20',
    });
    const file = '/a/main.refuctored.go';
    expect(GO_MESSAGES.zh.noGo(unfound, file)).toBe(
      '未核对：D:/go/bin/go.exe env GOVERSION 超过 60 秒未返回。新版已写出，未核对；删除 /a/main.refuctored.go 后重新运行可核对。',
    );
    expect(GO_MESSAGES.zh.noGo(unfoundGo({ ok: false, cut: slow }, 'go'), file)).toBe(
      '未核对：go env GOVERSION 超过 60 秒未返回。新版已写出，未核对；删除 /a/main.refuctored.go 后重新运行可核对。',
    );
    expect(GO_MESSAGES.en.noGo(unfound, file)).toBe(
      'Not checked: D:/go/bin/go.exe env GOVERSION did not return within 60 s. The new version is written, unchecked; delete /a/main.refuctored.go and run again to check it.',
    );
    expect(GO_MESSAGES.en.noGoForProject(unfound, '/out')).toBe(
      'Go not checked with go build and go vet: D:/go/bin/go.exe env GOVERSION did not return within 60 s. To check it, empty or delete /out, or pick another output folder, and run again.',
    );
    expect(GO_MESSAGES.zh.noGoForTests(unfound)).toBe(
      '--test auto 无法运行项目的 Go 测试：D:/go/bin/go.exe env GOVERSION 超过 60 秒未返回。可重新运行。',
    );
    for (const words of Object.values(GO_MESSAGES))
      for (const line of [
        words.noGo(unfound, file),
        words.noGoForProject(unfound, '/out'),
        words.noGoForTests(unfound),
      ]) {
        expect(line).not.toMatch(/没找到|未找到|跑不起来|no Go|does not run/);
        expect(line).not.toMatch(BANNED);
      }
  });

  it('says go list ran out of time on a module, not what it said', () => {
    const failed = { module: '', output: '', cut: { command: 'go list', ms: 600_000 } };
    expect(GO_MESSAGES.en.unlisted(failed)).toBe(
      'The Go in the project was copied as it is: go list ran past --timeout (600 s) and was stopped.',
    );
    expect(GO_MESSAGES.zh.unlisted(failed)).toBe(
      '项目里的 Go 原样复制：go list 超过 --timeout 600 秒，已终止。',
    );
  });
});

describe('an entry that did not load', () => {
  it('says in a sentence what Refuctor itself ran into', () => {
    expect(MESSAGES.zh.unusable('src/a.ts', 'load-error', 'outside-copy')).toBe(
      'src/a.ts 未调用：它所在的文件夹链接到副本外，无法在副本里运行',
    );
    expect(MESSAGES.en.unusable('src/a.ts', 'load-error', 'namespace')).toBe(
      'src/a.ts not called: TypeScript it imports has a namespace that holds code, which cannot run with its types stripped',
    );
    for (const messages of Object.values(MESSAGES)) {
      const lines = OWN.map((problem) => messages.unusable('src/a.ts', 'load-error', problem));
      expect(new Set(lines).size).toBe(OWN.length);
      for (const line of lines) expect(line).not.toMatch(/原版|the original/);
    }
  });

  it('says how each version loaded where they parted there, and what a call gave elsewhere', () => {
    const { zh, en } = MESSAGES;
    const load = (actual: string, expected = 'ok') =>
      ({ where: 'load-error', expected, actual }) as const;
    expect(zh.callsDiffer('src/a.ts', load('namespace'))).toBe(
      'src/a.ts：原版加载正常，新版无法加载（它导入的 TypeScript 里有带代码的命名空间，去掉类型后无法运行）',
    );
    expect(en.callsDiffer('src/a.ts', load('decorator'))).toBe(
      'src/a.ts: the original loaded, the new version could not load (TypeScript it imports has decorators, which cannot run with its types stripped)',
    );
    expect(zh.callsDiffer('src/a.ts', load('TypeError'))).toBe(
      'src/a.ts：原版加载正常，新版加载时抛出 TypeError',
    );
    expect(en.callsDiffer('src/a.ts', load('ok', 'RangeError'))).toBe(
      'src/a.ts: the original threw RangeError as it loaded, the new version loaded',
    );
    const stuck = { where: 'load-time', expected: 'loaded', actual: 'stuck' } as const;
    expect(zh.callsDiffer('src/a.ts', stuck)).toBe('src/a.ts：原版加载正常，新版加载超时');
    const hung = { where: 'time', expected: 'finished', actual: 'stuck' } as const;
    expect(en.callsDiffer('src/a.ts', hung)).toBe(
      'src/a.ts: the original finished, the new version timed out',
    );
    const call = { where: 'result', entry: 'f', args: '[1]', expected: '2', actual: '3' } as const;
    expect(zh.callsDiffer('src/a.ts', call)).toBe('src/a.ts：f([1]) 原版 2，新版 3');
    expect(en.fileDiffers(call)).toMatch(
      /Nothing was written: f\(\[1\]\) gave 2 before and 3 after$/,
    );
    for (const problem of OWN) {
      expect(zh.fileDiffers(load(problem))).not.toMatch(
        /\bok\b|outside-copy|namespace|decorator|import =/,
      );
      expect(en.callsDiffer('a', load(problem))).not.toMatch(/\bok\b|outside-copy|import =/);
    }
    for (const m of [stuck, hung])
      expect(zh.callsDiffer('a', m)).not.toMatch(/stuck|loaded|finished/);
  });

  it('names any other error as the original threw it', () => {
    const { zh, en } = MESSAGES;
    expect(zh.unusable('src/a.ts', 'load-error', 'TypeError')).toBe(
      'src/a.ts 未调用：原版加载时抛出 TypeError',
    );
    expect(en.unusable('src/a.ts', 'load-error', 'SyntaxError')).toBe(
      'src/a.ts not called: the original throws SyntaxError as it loads',
    );
    expect(en.unusable('src/a.ts', 'load-error', 'constructor')).toBe(
      'src/a.ts not called: the original throws constructor as it loads',
    );
    expect(en.unusable('src/a.ts', 'stuck')).toBe(
      'src/a.ts not called: the original times out while loading',
    );
  });
});

describe('calls left out of a comparison', () => {
  it('counts them on a line of their own', () => {
    expect(MESSAGES.zh.fileMasked(3)).toBe('另有 3 次调用在原版上两次运行结果不同，未比较');
    expect(MESSAGES.en.fileMasked(1)).toBe(
      'One more call gave the original different results in two runs, and was not compared',
    );
  });
});

describe('files a tool generated', () => {
  it('names the first few and counts the rest', () => {
    const paths = ['a_pb2.py', 'b_pb2.py', 'gen/c.ts', 'gen/d.ts', 'gen/e.ts', 'gen/f.ts'];
    expect(MESSAGES.en.generatedKept(paths.slice(0, 2))).toBe(
      'Files a tool generated, copied as they are: a_pb2.py, b_pb2.py',
    );
    expect(MESSAGES.zh.generatedKept(paths)).toMatch(
      /^工具生成的文件，原样复制，未改动：a_pb2\.py、.* 等 6 个$/,
    );
    expect(MESSAGES.en.generatedKept(paths)).toMatch(/ and \d+ more$/);
  });
});

describe('a run of the engine that starts over', () => {
  it('names the first few transforms that failed and counts the rest', () => {
    const left = ['a.js', 'b.js', 'c.js', 'd.js'].map((path) => ({
      path,
      id: 'comments' as const,
    }));
    expect(MESSAGES.zh.engineAgain(left.slice(0, 1))).toBe(
      '变换出错，去掉 a.js 的「误导注释」，重新生成……',
    );
    expect(MESSAGES.zh.engineAgain(left)).toMatch(/c\.js 的「误导注释」等 4 处，重新生成……$/);
    expect(MESSAGES.en.engineAgain(left)).toMatch(
      / in c\.js and 1 more, which failed, and running again\.\.\.$/,
    );
  });

  it('says which transform it goes on without in every file', () => {
    expect(MESSAGES.zh.engineLeftOut('relay-files')).toBe(
      '「转手导出」出错，整个项目不再使用它，继续生成……',
    );
    expect(MESSAGES.en.engineLeftOut('relay-files')).toBe(
      'Leaving out Re-export relays in every file, which failed, and going on...',
    );
  });
});

it('says a single file that requires other modules requires them, not imports them', () => {
  const unchecked = { kind: 'unverifiable', reason: 'require' } as const;
  expect(MESSAGES.en.fileUnchecked(unchecked)).toContain('it requires other modules');
  expect(MESSAGES.zh.fileUnchecked(unchecked)).toContain('代码 require 了别的模块');
  for (const messages of Object.values(MESSAGES))
    expect(messages.fileUnchecked(unchecked)).toContain('refuctor');
});

describe('a transform left out of a file after an error', () => {
  const failed = [
    {
      path: 'a.js',
      id: 'comments' as const,
      detail: 'TypeError: x is undefined\n    at run (a.ts:1:1)',
    },
    { path: 'b.js', id: 'comments' as const },
  ];

  it('is named with the first line of what it threw, where that is known', () => {
    expect(MESSAGES.zh.failedIn(failed)).toBe(
      '变换出错，已跳过：a.js 的「误导注释」（TypeError: x is undefined），b.js 的「误导注释」',
    );
    expect(MESSAGES.en.failedIn(failed)).toBe(
      'Left out after an error: Misleading comments in a.js (TypeError: x is undefined), Misleading comments in b.js',
    );
  });
});

it('says what timed out as the command, the limit and what became of it, guessing no cause', () => {
  const goCut = { command: 'go build', ms: 120_000 };
  const projectCut = (module: string) =>
    ({ kind: 'cut', module, command: 'go build ./...', ms: 600_000 }) as const;
  const ok = { ok: true, exitCode: 0, stdout: 'a', stderr: '' } as const;
  const hung = {
    kind: 'run',
    before: ok,
    after: { ok: false, reason: 'timeout', detail: '' },
  } as const;
  const unverifiable = (reason: 'stuck' | 'slow' | 'unstable') =>
    ({ kind: 'unverifiable', reason }) as const;
  for (const locale of ['zh', 'en'] as const) {
    const m = MESSAGES[locale];
    const go = GO_MESSAGES[locale];
    const lines = [
      m.usage,
      m.cut,
      m.cutFailing,
      m.baselineCut,
      m.baselineTimedOut,
      m.unstable,
      m.failing(2),
      m.importedElsewhere('pkg', '/home/pkg/__init__.py'),
      m.fileSame(10, false),
      m.testsCut('npm test', '', { original: false, limitMs: 5_000, originalMs: 800 }),
      m.testsCut('npm test', 'web', { original: true, limitMs: 5_000, originalMs: 800 }),
      m.unusable('src/a.ts', 'stuck'),
      m.unusable('src/a.ts', 'slow'),
      m.unusable('src/a.ts', 'unstable'),
      m.fileUnchecked(unverifiable('stuck')),
      m.fileUnchecked(unverifiable('slow')),
      m.fileUnchecked(unverifiable('unstable')),
      m.callsDiffer('src/a.ts', { where: 'time', expected: 'finished', actual: 'stuck' }),
      go.cut(goCut, '/a/main.refuctored.go'),
      go.cutDiffers(goCut, hung),
      go.differs(hung),
      go.projectCut(projectCut(''), false),
      go.projectCut(projectCut('tools'), true),
      go.unlisted({ module: 'tools', output: '', cut: { command: 'go list', ms: 600_000 } }),
      ...go.same(true, 'unstable'),
      ...go.same(true, { failed: 'timeout', detail: '' }),
    ];
    for (const line of lines) expect(line).not.toMatch(BANNED);
  }
});
