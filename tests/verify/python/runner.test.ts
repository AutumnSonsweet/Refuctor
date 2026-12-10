import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, isAbsolute, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { compareRuns } from '../../../src/verify/compare.ts';
import { planFor } from '../../../src/verify/inputs.ts';
import { localPython } from '../../../src/verify/python/local.ts';
import { surveyPython } from '../../../src/verify/python/survey.ts';
import type { FixedCall, Plan, RunResult, Trace } from '../../../src/verify/types.ts';
import { loadGrammar, python } from '../../helpers/python.ts';
import { removeFolder } from '../../helpers/temp.ts';

const lines = (...rows: string[]) => `${rows.join('\n')}\n`;

/** A plan that makes only the given calls. */
function fixedPlan(...calls: [string, ...unknown[]][]): Plan {
  const fixed: FixedCall[] = calls.map(([call, ...args]) => ({ call, args }));
  const survey = {
    ok: true as const,
    mode: 'module' as const,
    entries: [],
    strings: [],
    numbers: [],
  };
  return planFor(survey, fixed);
}

function finished(run: RunResult): Trace {
  if (!run.ok) throw new Error('the run never loaded');
  return run.trace;
}

/** Each call's result, as data. */
const results = (trace: Trace) => trace.calls.map((call) => JSON.parse(call.result) as unknown);

describe.skipIf(!python)('the Python runner', () => {
  const host = localPython(python as string);
  afterAll(() => host.close());

  it('is a CPython found on the PATH, started by its full path', () => {
    expect(isAbsolute(python as string)).toBe(true);
  });
  const run = async (code: string, ...calls: [string, ...unknown[]][]) =>
    finished(await host.run(code, fixedPlan(...calls)));

  it('writes values down so that only equal values look the same', async () => {
    const code = lines(
      'def values(n):',
      "    return [n, -0.0, float('inf'), float('nan'), 2**70, 1.5, 'é', b'\\x00', 1j,",
      "            (1, 2), {3, 1, 2}, frozenset(), {'k': [1]}, None, True, range(3)]",
      'def shared():',
      '    row = [0]',
      '    pair = (1,)',
      '    return [row, row, pair, pair]',
    );
    const trace = await run(code, ['values', 7], ['shared']);
    expect(results(trace)).toEqual([
      {
        ok: {
          list: [
            7,
            { n: '-0' },
            { n: 'Infinity' },
            { n: 'NaN' },
            { int: '0x400000000000000000' },
            1.5,
            'é',
            { bytes: '00', mutable: false },
            { complex: [0, 1] },
            { tuple: [1, 2], len: 2 },
            { set: [1, 2, 3], len: 3 },
            { frozenset: [], len: 0 },
            { dict: [['k', { list: [1], len: 1 }]], len: 1 },
            null,
            true,
            { range: [0, 3, 1] },
          ],
          len: 16,
        },
      },
      {
        ok: {
          list: [{ list: [0], len: 1 }, { ref: 1 }, { tuple: [1], len: 1 }, { tuple: [1], len: 1 }],
          len: 4,
        },
      },
    ]);
  });

  it("writes down the members of the standard library's enum loaded anew as members", async () => {
    const code = lines(
      'import sys',
      'sys.modules.pop("enum")',
      'import enum',
      'class Bits(enum.Flag):',
      '    R = 2',
      '    W = 4',
      'def bits():',
      '    return Bits.R, Bits.R | Bits.W, Bits(0)',
    );
    const trace = await run(code, ['bits']);
    const members = [
      ['R', 2],
      ['R|W', 6],
      [null, 0],
    ].map(([name, value]) => ({ enum: name, value }));
    expect(results(trace)).toEqual([{ ok: { tuple: members, len: 3 } }]);
  });

  it('leaves out the names and addresses a rename may change', async () => {
    const code = lines(
      'import asyncio',
      'class Cart:',
      '    def __init__(self):',
      '        self.items = [1]',
      'def make():',
      '    return Cart()',
      'def handle():',
      '    return make',
      'def doubles():',
      '    return (i * 2 for i in range(3))',
      'async def later(x):',
      '    await asyncio.sleep(3600)',
      '    return x',
      'def show():',
      '    print(make, Cart(), ValueError("quoting the code"))',
      '    raise KeyError("x")',
    );
    const trace = await run(code, ['make'], ['handle'], ['doubles'], ['later', 5], ['show']);
    const cart = { obj: [['items', { list: [1], len: 1 }]] };
    expect(results(trace)).toEqual([
      { ok: cart },
      { ok: { fn: 1 }, called: { ok: cart } },
      { ok: { iter: { items: [0, 2, 4] } } },
      { ok: 5 },
      { threw: 'KeyError' },
    ]);
    expect(trace.calls[4]?.logs).toEqual([
      'out:<function ? at 0x?> <snippet.Cart object at 0x?> quoting the code',
    ]);
  });

  it('keeps the name of the function a class is defined in, which its repr shows', async () => {
    const code = lines(
      'def make():',
      '    class Thing:',
      '        pass',
      '    return Thing()',
      'def show():',
      '    print(make(), type(make()).__qualname__)',
    );
    const trace = await run(code, ['show']);
    expect(trace.calls[0]?.logs).toEqual([
      'out:<snippet.make.<locals>.Thing object at 0x?> make.<locals>.Thing',
    ]);
  });

  it('logs output line by line, warnings by kind, and traceback frames without lines', async () => {
    const code = lines(
      'import logging, sys, traceback, warnings',
      'def noisy():',
      "    print('a', end='')",
      "    print('b')",
      "    sys.stderr.write('oops\\n')",
      "    warnings.warn('old', DeprecationWarning)",
      "    logging.getLogger('x').warning('careful')",
      '    try:',
      '        inner()',
      '    except ValueError:',
      '        traceback.print_exc()',
      'def inner():',
      "    raise ValueError('bad')",
    );
    const trace = await run(code, ['noisy']);
    expect(trace.calls[0]?.logs).toEqual([
      'out:ab',
      'err:oops',
      'warn:DeprecationWarning',
      'err:careful',
      'err:Traceback (most recent call last):',
      'err:  File "snippet.py"',
      'err:  File "snippet.py"',
      'err:ValueError: bad',
    ]);
  });

  it('gives every run the same clock, random numbers and process id', async () => {
    const code = lines(
      'import datetime, os, random, secrets, time, uuid',
      'def draw():',
      '    time.sleep(5)',
      '    return [time.time(), time.monotonic(), os.getpid(),',
      '            str(datetime.datetime.now(datetime.timezone.utc)),',
      '            random.random(), random.Random().random(), str(uuid.uuid4()),',
      '            secrets.token_hex(4)]',
    );
    const first = await run(code, ['draw']);
    const [result] = results(first) as { ok: { list: unknown[] } }[];
    expect(result?.ok.list.slice(0, 4)).toEqual([
      1489568405,
      1005,
      4242,
      '2017-03-15 09:00:05+00:00',
    ]);
    expect(await run(code, ['draw'])).toEqual(first);
  });

  it('runs the module as __main__ after the calls, when it has a main block', async () => {
    const code = lines(
      "print('loading', __name__)",
      'def f():',
      '    return 1',
      "if __name__ == '__main__':",
      "    print('main')",
      '    raise SystemExit(3)',
    );
    const trace = await run(code, ['f']);
    expect(trace.loadLogs).toEqual(['out:loading snippet']);
    expect(trace.calls.map((call) => [call.entry, call.result, call.logs])).toEqual([
      ['f', '{"ok":1}', []],
      ['__main__', '{"threw":"SystemExit:3"}', ['out:loading __main__', 'out:main']],
    ]);
    const plain = await run(lines('def f():', '    return 1'), ['f']);
    expect(plain.calls.map((call) => call.entry)).toEqual(['f']);
  });

  it('calls a function a call returns with its arguments, two deep, but no class', async () => {
    const code = lines(
      'def scale(n):',
      '    return lambda m: m * n',
      'def adder(n):',
      '    def add(m):',
      '        def more(k):',
      '            return lambda j: n + m + k + j',
      '        return more',
      '    return add',
      'def kind(n):',
      '    return int',
    );
    const trace = await run(code, ['scale', 3], ['adder', 1], ['kind', 2]);
    expect(results(trace)).toEqual([
      { ok: { fn: 1 }, called: { ok: 9 } },
      { ok: { fn: 1 }, called: { ok: { fn: 1 }, called: { ok: { fn: 1 } } } },
      { ok: { type: 1 } },
    ]);
  });

  it('takes a plan whose calls make a request of many megabytes', async () => {
    const count = 4000;
    const code = Array.from({ length: count }, (_, i) =>
      lines(`def f${i}(text, n):`, `    return len(text) + n + ${i}`),
    ).join('');
    const long = 'x'.repeat(400);
    const calls = Array.from({ length: 20_000 }, (_, i): [string, ...unknown[]] => [
      `f${i % count}`,
      long,
      i,
    ]);
    const trace = finished(await host.run(code, fixedPlan(...calls)));
    expect(trace.calls).toHaveLength(20_000);
    expect(JSON.parse(trace.calls[5]?.result ?? '')).toEqual({ ok: 400 + 5 + 5 });
  });

  it('hands the code none of the variables of the environment but what Python needs', async () => {
    process.env.REFUCTOR_PROBE_TOKEN = 'secret';
    const own = localPython(python as string);
    try {
      const code = lines(
        'import os',
        'def probe(n):',
        "    return [os.environ.get('REFUCTOR_PROBE_TOKEN', 'none'), 'PATH' in os.environ]",
      );
      const trace = finished(await own.run(code, fixedPlan(['probe', 1])));
      expect(results(trace)).toEqual([{ ok: { list: ['none', true], len: 2 } }]);
    } finally {
      own.close();
      delete process.env.REFUCTOR_PROBE_TOKEN;
    }
  });

  it('reports code that fails to load', async () => {
    const trace = await run(lines("print('before')", 'x = 1 / 0'), ['f']);
    expect(trace).toEqual({ loadLogs: ['out:before'], loadError: 'ZeroDivisionError', calls: [] });
  });

  it('starts every run from the state the first one found', async () => {
    const code = lines(
      'import builtins, logging, os, random, sys',
      "print(os.environ.get('LEAK'), getattr(builtins, 'leak', None), sys.path[-1] == 'x',",
      '      logging.getLogger().handlers, random.random(), sys.getrecursionlimit() == 500)',
      "os.environ['LEAK'] = '1'",
      'builtins.leak = 1',
      "sys.path.append('x')",
      'logging.basicConfig()',
      'sys.setrecursionlimit(500)',
      'random.seed(1)',
    );
    const first = await run(code);
    expect(first.loadLogs[0]).toMatch(/^out:None None False \[\] 0\.\d+ False$/);
    expect(await run(code)).toEqual(first);
  });

  it('refuses to write files, start processes or threads, or reach the network', async () => {
    const file = 'refuctor-runner-test.txt';
    const code = lines(
      'import os, socket, subprocess, threading',
      'def write():',
      `    open('${file}', 'w')`,
      'def spawn():',
      "    subprocess.run(['python', '--version'])",
      'def thread():',
      '    threading.Thread(target=print).start()',
      'def remove():',
      "    os.remove('nothing.txt')",
      'def connect():',
      "    socket.create_connection(('localhost', 9))",
    );
    const trace = await run(code, ['write'], ['spawn'], ['thread'], ['remove'], ['connect']);
    expect(results(trace)).toEqual(Array(5).fill({ threw: 'PermissionError' }));
    expect(existsSync(join(tmpdir(), file))).toBe(false);
  });

  it('marks a call it refused something, even when the code catches the refusal', async () => {
    const code = lines(
      'def save(text):',
      '    try:',
      "        open('refuctor-refused-test.txt', 'w')",
      "        return 'saved'",
      '    except PermissionError:',
      "        return 'kept'",
      'def add(a, b):',
      '    return [a, b]',
    );
    const trace = await run(code, ['save', 'x'], ['add', 1, 2]);
    expect(results(trace)[0]).toEqual({ ok: 'kept' });
    expect(trace.calls.map((call) => call.refused)).toEqual([true, undefined]);
  });

  it('refuses name lookups past getaddrinfo, ctypes loaded in part, and environments', async () => {
    const code = lines(
      'import importlib.util, socket',
      'def by_address():',
      "    return socket.gethostbyaddr('localhost')[0] != ''",
      'def name_info():',
      "    return socket.getnameinfo(('127.0.0.1', 80), 0)[1]",
      'def peek():',
      "    spec = importlib.util.find_spec('ctypes')",
      '    ctypes = importlib.util.module_from_spec(spec)',
      '    try:',
      '        spec.loader.exec_module(ctypes)',
      '    except BaseException:',
      '        pass',
      '    return ctypes.c_int.from_address(id(1)).value',
      'def environment():',
      "    return open('/proc/self/environ', 'rb').read(0)",
    );
    const trace = await run(code, ['by_address'], ['name_info'], ['peek'], ['environment']);
    const environment = process.platform === 'win32' ? 'FileNotFoundError' : 'PermissionError';
    expect(results(trace)).toEqual([
      { threw: 'PermissionError' },
      { threw: 'PermissionError' },
      { threw: 'PermissionError' },
      { threw: environment },
    ]);
  });

  it.runIf(process.platform === 'win32')('refuses _winapi calls that write files', async () => {
    const file = 'refuctor-winapi-test.txt';
    const code = lines(
      'import _winapi, sys',
      'def create():',
      `    _winapi.CreateFile('${file}', 0x40000000, 0, 0, 2, 0, 0)`,
      'def read():',
      `    _winapi.CreateFile('${file}', 0x80000000, 0, 0, 3, 0, 0)`,
      'def junction():',
      `    _winapi.CreateJunction('.', '${file}')`,
      'def copy():',
      `    _winapi.CopyFile2(sys.executable, '${file}', 0)`,
    );
    const trace = await run(code, ['create'], ['read'], ['junction'], ['copy']);
    expect(results(trace)).toEqual([
      { threw: 'PermissionError' },
      // Read only, and there is no such file.
      { threw: 'FileNotFoundError' },
      { threw: 'PermissionError' },
      { threw: 'PermissionError' },
    ]);
    expect(existsSync(join(tmpdir(), file))).toBe(false);
  });

  it('refuses the calls underneath subprocess too, and loading their modules anew', async () => {
    const windows = process.platform === 'win32';
    const code = windows
      ? lines(
          'import sys, _winapi',
          'def create():',
          "    _winapi.CreateProcess(None, 'cmd /c exit', None, None, False, 0, None, None, None)",
          'def open_own():',
          '    _winapi.OpenProcess(0x1000, False, 4242)',
          'def anew():',
          "    del sys.modules['_winapi']",
          '    import _winapi',
        )
      : lines(
          'import sys, _posixsubprocess',
          'def create():',
          '    _posixsubprocess.fork_exec()',
          'def open_own():',
          '    raise PermissionError()',
          'def anew():',
          "    del sys.modules['_posixsubprocess']",
          '    import _posixsubprocess',
        );
    // A process of its own, as the code takes a module out of sys.modules.
    const own = localPython(python as string);
    try {
      const plan = fixedPlan(['create'], ['open_own'], ['anew']);
      const trace = finished(await own.run(code, plan));
      expect(results(trace)).toEqual(Array(3).fill({ threw: 'PermissionError' }));
    } finally {
      own.close();
    }
  });

  it('ends a coroutine that waits for nothing instead of hanging, and runs timers in order', async () => {
    const code = lines(
      'import asyncio',
      'async def wait():',
      '    await asyncio.Event().wait()',
      'async def tick(name, delay, out):',
      '    await asyncio.sleep(delay)',
      '    out.append((name, asyncio.get_running_loop().time()))',
      'async def race():',
      '    out = []',
      "    await asyncio.gather(tick('slow', 60, out), tick('fast', 1, out))",
      '    return out',
      'def main():',
      '    return asyncio.run(race())',
    );
    const trace = await run(code, ['wait'], ['main']);
    expect(results(trace)).toEqual([
      { threw: 'Deadlock' },
      {
        ok: {
          list: [
            { tuple: ['fast', 1], len: 2 },
            { tuple: ['slow', 60], len: 2 },
          ],
          len: 2,
        },
      },
    ]);
  });

  it('ignores what the code writes past its own stdout', async () => {
    const code = lines(
      'import sys',
      'def f():',
      "    sys.__stdout__.write('half a line')",
      '    sys.__stdout__.flush()',
      '    return 1',
    );
    expect(results(await run(code, ['f'], ['f']))).toEqual([{ ok: 1 }, { ok: 1 }]);
  });

  it('finalizes objects in cycles in the call that dropped them, and never in a later run', async () => {
    const code = lines(
      'class Node:',
      '    def __init__(self):',
      '        self.me = self',
      '    def __del__(self):',
      "        print('gone')",
      'kept = []',
      'def churn():',
      '    Node()',
      'def keep():',
      '    kept.append(Node())',
    );
    const first = await run(code, ['churn'], ['keep']);
    expect(first.calls.map((call) => call.logs)).toEqual([['out:gone'], []]);
    expect(await run(code, ['churn'], ['keep'])).toEqual(first);
  });
});

describe.skipIf(!python)('runs compared', () => {
  const host = localPython(python as string);
  beforeAll(loadGrammar);
  afterAll(() => host.close());

  const original = lines(
    'def total(prices, rate):',
    '    subtotal = 0',
    '    for price in prices:',
    '        subtotal += price',
    '    print(subtotal)',
    '    return subtotal * rate',
  );

  async function compare(changed: string) {
    const survey = surveyPython(original);
    if (!survey.ok) throw new Error(survey.reason);
    const plan = planFor(survey);
    const before = await host.run(original, plan);
    if (!before.ok) throw new Error('the original never loaded');
    return compareRuns(before, await host.run(changed, plan), 10_000);
  }

  it('agree when only names changed', async () => {
    const renamed = lines(
      'def zongji(prices, rate):',
      '    jieguo = 0',
      '    for x in prices:',
      '        jieguo += x',
      '    print(jieguo)',
      '    return jieguo * rate',
      'total = zongji',
    );
    expect(await compare(renamed)).toBeUndefined();
  });

  it('tell a version that computes something else', async () => {
    expect(await compare(original.replace('subtotal * rate', 'subtotal + rate'))).toMatchObject({
      where: 'result',
      entry: 'total',
    });
    expect(await compare(original.replace('print(subtotal)', 'print(rate)'))).toMatchObject({
      where: 'logs',
    });
  });
});

describe.skipIf(!python)('a run beside modules named like the standard library', () => {
  const folder = mkdtempSync(join(tmpdir(), 'refuctor-shadow-'));
  writeFileSync(join(folder, 'json.py'), lines('def dumps(value):', '    return "mine"'));
  writeFileSync(join(folder, 'threading.py'), lines('def local():', '    return "mine"'));
  const beside = localPython(python as string, undefined, folder);
  const elsewhere = localPython(python as string);
  afterAll(async () => {
    await Promise.all([beside.close(), elsewhere.close()]);
    removeFolder(folder);
  });
  const code = lines(
    'import json, threading',
    'def which():',
    '    return json.dumps(1), type(threading.local()).__name__',
  );

  it("imports the code's own, though the runner loaded the standard library's", async () => {
    // Twice: the run after puts the code's own back in place of the runner's again.
    for (const _ of [1, 2]) {
      const trace = finished(await beside.run(code, fixedPlan(['which'])));
      expect(results(trace)).toEqual([{ ok: { tuple: ['mine', 'str'], len: 2 } }]);
    }
    const trace = finished(await elsewhere.run(code, fixedPlan(['which'])));
    expect(results(trace)).toEqual([{ ok: { tuple: ['1', '_local'], len: 2 } }]);
  });
});

describe.skipIf(!python)('a run beside a module the standard library imports', () => {
  const folder = mkdtempSync(join(tmpdir(), 'refuctor-shadow-'));
  const write = (path: string, ...rows: string[]) => {
    mkdirSync(dirname(join(folder, path)), { recursive: true });
    writeFileSync(join(folder, path), lines(...rows));
  };
  // queue imports heapq when it loads.
  write(
    'heapq.py',
    'print("the folder\'s own heapq.py")',
    'def heappush(heap, item):',
    '    heap.append(item)',
    'def heappop(heap):',
    '    return heap.pop(0)',
  );
  // Python loaded os to start: no file stands in for it.
  write('os.py', 'sep = "mine"');
  // A folder with no __init__.py loses to the standard library's json.
  write('json/notes.txt', 'not a module');
  write('concurrent/__init__.py', '');
  write('concurrent/futures.py', 'WHO = "mine"');
  write('src/json.py', 'def dumps(value):', '    return "root"');
  write('src/main.py', 'import json', 'def which():', '    return json.dumps(1)');
  const host = localPython(python as string, undefined, folder);
  afterAll(async () => {
    await host.close();
    removeFolder(folder);
  });

  it("loads anew what a run of the code itself would, and so the code's own module", async () => {
    const code = lines(
      'import os, json, queue, concurrent.futures, enum',
      'class Color(enum.Enum):',
      '    RED = 1',
      'def which():',
      '    return os.sep == "mine", json.dumps(1), concurrent.futures.WHO, Color.RED',
    );
    for (const _ of [1, 2]) {
      const trace = finished(await host.run(code, fixedPlan(['which'])));
      expect(trace.loadLogs).toEqual(["out:the folder's own heapq.py"]);
      expect(results(trace)).toEqual([
        { ok: { tuple: [false, '1', 'mine', { enum: 'RED', value: 1 }], len: 4 } },
      ]);
    }
  });

  it('imports from the import roots of a project first', async () => {
    const trace = finished(
      await host.run({ module: 'main', roots: ['src'] }, fixedPlan(['which'])),
    );
    expect(results(trace)).toEqual([{ ok: 'root' }]);
  });
});

describe.skipIf(!python)('a run beside modules asyncio imported', () => {
  const folder = mkdtempSync(join(tmpdir(), 'refuctor-shadow-'));
  // The runner keeps what asyncio imported as asyncio has it, and sets aside the rest whole.
  writeFileSync(join(folder, 'string.py'), lines('X = "mine"'));
  writeFileSync(join(folder, 'textwrap.py'), lines('X = "mine"'));
  const host = localPython(python as string, undefined, folder);
  afterAll(async () => {
    await host.close();
    removeFolder(folder);
  });

  it('keeps a package whole, and what asyncio holds as asyncio has it', async () => {
    const code = lines(
      'import asyncio, concurrent.futures, importlib.util',
      'async def wrapped():',
      '    done = concurrent.futures.Future()',
      '    done.set_result(7)',
      '    return await asyncio.wrap_future(done)',
      'def which():',
      '    return importlib.util.find_spec("json") is not None, asyncio.run(wrapped())',
    );
    const trace = finished(await host.run(code, fixedPlan(['which'])));
    expect(results(trace)).toEqual([{ ok: { tuple: [true, 7], len: 2 } }]);
  });

  it('sets aside every submodule of a package it sets aside, and compiled code', () => {
    const script = lines(
      'import runpy, sys, types',
      'from importlib.machinery import ModuleSpec',
      'runner = runpy.run_path(sys.argv[1], run_name="refuctor_runner")',
      'def fake(name, origin):',
      '    module = types.ModuleType(name)',
      '    module.__spec__ = ModuleSpec(name, None, origin=origin)',
      '    sys.modules[name] = module',
      'fake("refuctor_pkg", "lib/refuctor_pkg/__init__.py")',
      'fake("refuctor_pkg.frozen", "frozen")',
      'fake("refuctor_compiled", "lib.zip/refuctor_compiled.pyc")',
      'fake("refuctor_native", "lib/refuctor_native.pyd")',
      'aside = runner["_set_aside"]({"roots": [sys.argv[2]]})',
      'names = ["string", "refuctor_pkg.frozen", "refuctor_compiled", "refuctor_native"]',
      'print(*(name in aside for name in names))',
    );
    const runner = fileURLToPath(new URL('../../../src/verify/python/runner.py', import.meta.url));
    const out = spawnSync(python as string, ['-B', '-c', script, runner, folder], {
      encoding: 'utf8',
    });
    expect(out.stderr).toBe('');
    expect(out.stdout.trim()).toBe('True True True False');
  });
});

describe.skipIf(!python)("a run beside a module of the code's own named enum", () => {
  const folder = mkdtempSync(join(tmpdir(), 'refuctor-shadow-'));
  writeFileSync(
    join(folder, 'enum.py'),
    lines('class Meta(type):', '    pass', 'class Record(metaclass=Meta):', '    pass'),
  );
  const host = localPython(python as string, undefined, folder);
  afterAll(async () => {
    await host.close();
    removeFolder(folder);
  });

  it('writes down the fields of its classes, which are no Enum', async () => {
    const code = (scale: number) =>
      lines(
        'import enum',
        'class Point(enum.Record):',
        '    def __init__(self, x):',
        `        self.x = x * ${scale}`,
        'def make(x):',
        '    return Point(x)',
      );
    for (const scale of [1, 100]) {
      const trace = finished(await host.run(code(scale), fixedPlan(['make', 1])));
      expect(results(trace)).toEqual([{ ok: { obj: [['x', scale]] } }]);
    }
  });
});

describe.skipIf(!python)('a run beside modules the runner itself still needs', () => {
  const folder = mkdtempSync(join(tmpdir(), 'refuctor-shadow-'));
  // What the runner masks printed text with and reads a main block with, and what it imports
  // a project's module with.
  writeFileSync(join(folder, 're.py'), lines('def find(text, word):', '    return word in text'));
  writeFileSync(join(folder, 'tokenize.py'), lines('def tokens(text):', '    return text.split()'));
  writeFileSync(join(folder, 'importlib.py'), lines('MINE = True'));
  writeFileSync(
    join(folder, 'main.py'),
    lines(
      'import importlib, re',
      'from tokenize import tokens',
      'def count(text):',
      '    print(count, re.find(text, "a"), importlib.MINE)',
      '    return len(tokens(text))',
      'if __name__ == "__main__":',
      '    print("words:", count("a b c"))',
    ),
  );
  const host = localPython(python as string, undefined, folder);
  afterAll(async () => {
    await host.close();
    removeFolder(folder);
  });

  it('masks and reports what the code prints, while the code imports its own', async () => {
    const code = lines('import re', 'def show():', '    print(show, re.find("ab", "a"))');
    const trace = finished(await host.run(code, fixedPlan(['show'])));
    expect(trace.calls.map((call) => call.logs)).toEqual([['out:<function ? at 0x?> True']]);
  });

  it("runs a project's module as __main__ after its calls", async () => {
    const trace = finished(
      await host.run({ module: 'main', roots: [''] }, fixedPlan(['count', 'a b'])),
    );
    expect(trace.calls.map((call) => [call.entry, call.result, call.logs])).toEqual([
      ['count', '{"ok":2}', ['out:<function ? at 0x?> True True']],
      ['__main__', '{"ok":null}', ['out:<function ? at 0x?> True True', 'out:words: 3']],
    ]);
  });
});

describe.skipIf(!python)('a run that does not finish', () => {
  const host = localPython(python as string, 1500);
  afterAll(() => host.close());

  it('is cut off, and the next run starts a new process', async () => {
    const code = lines(
      'def spin():',
      '    while True:',
      '        pass',
      'def ok():',
      '    return 1',
    );
    const cut = finished(await host.run(code, fixedPlan(['ok'], ['spin'], ['ok'])));
    expect(cut.cut).toBe(true);
    expect(results(cut)).toEqual([{ ok: 1 }]);
    const next = finished(await host.run(code, fixedPlan(['ok'])));
    expect(next).toEqual({
      loadLogs: [],
      calls: [expect.objectContaining({ result: '{"ok":1}' })],
    });
  });

  it('is stuck when the code never finishes loading', async () => {
    expect(await host.run(lines('while True:', '    pass'), fixedPlan())).toEqual({
      ok: false,
      reason: 'stuck',
    });
  });
});

describe.skipIf(!python)('a runner whose host goes away', () => {
  /** A host in a process of its own: starts the runner on a call that never returns, then
   * prints the runner's process id once the call is under way. */
  const HOST = `
    const { spawn } = require('node:child_process');
    const [python, runner, request] = process.argv.slice(1);
    const child = spawn(python, ['-B', '-s', runner], { stdio: ['pipe', 'pipe', 'ignore'] });
    let heard = '';
    child.stdout.on('data', (chunk) => {
      heard += chunk;
      if (/"type": ?"loaded"/.test(heard)) {
        console.log(child.pid);
        heard = '';
      }
    });
    child.stdin.write(request + '\\n');
  `;
  const REQUEST = JSON.stringify({
    code: lines('def spin():', '    while True:', '        pass'),
    seed: 1,
    calls: [{ entry: 'spin', args: [] }],
  });
  const RUNNER = fileURLToPath(new URL('../../../src/verify/python/runner.py', import.meta.url));

  const alive = (pid: number) => {
    try {
      process.kill(pid, 0);
      return true;
    } catch {
      return false;
    }
  };

  /** Whether the process ends within the time given. */
  async function ends(pid: number, ms: number): Promise<boolean> {
    for (const until = Date.now() + ms; Date.now() < until; ) {
      if (!alive(pid)) return true;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    return !alive(pid);
  }

  it('ends in the middle of a call when its host dies', async () => {
    const host = spawn(process.execPath, ['-e', HOST, python as string, RUNNER, REQUEST], {
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    let pid = 0;
    try {
      pid = await new Promise<number>((resolve, reject) => {
        host.stdout.setEncoding('utf8');
        host.stdout.once('data', (chunk: string) => resolve(Number(chunk.trim())));
        host.once('exit', () => reject(new Error('the host ended before the call began')));
      });
      // On Windows Node's children are in a job that ends with it; elsewhere a killed host leaves
      // them running, and only the end of the runner's stdin is left to tell it.
      host.kill();
      expect(await ends(pid, 10_000)).toBe(true);
    } finally {
      host.kill();
      if (pid && alive(pid)) process.kill(pid);
    }
  }, 30_000);

  it('ends in the middle of a call when its stdin closes, with no kill', async () => {
    // localPython's close() ends stdin before it kills: a kill that reaches only a launcher in
    // front of Python leaves it with nothing but its stdin closing.
    const child = spawn(python as string, ['-B', '-s', RUNNER], {
      stdio: ['pipe', 'pipe', 'ignore'],
    });
    try {
      await new Promise<void>((resolve) => {
        let heard = '';
        child.stdout.setEncoding('utf8');
        child.stdout.on('data', (chunk: string) => {
          heard += chunk;
          if (/"type": ?"loaded"/.test(heard)) resolve();
        });
        child.stdin.write(`${REQUEST}\n`);
      });
      const exited = new Promise((resolve) => child.once('exit', resolve));
      child.stdin.end();
      expect(await Promise.race([exited, delay(10_000, 'still running')])).toBe(0);
    } finally {
      child.kill();
    }
  }, 30_000);
});

function delay<T>(ms: number, value: T): Promise<T> {
  return new Promise((resolve) => setTimeout(() => resolve(value), ms));
}
