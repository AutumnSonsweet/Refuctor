import { strToU8, zipSync } from 'fflate';
import { describe, expect, it } from 'vitest';
import { PAGE_LIMITS } from '../../src/files/project.ts';
import { unzip } from '../../src/files/zip.ts';
import {
  dropped,
  exampleProject,
  type Loaded,
  load,
  picked,
  WALK_LIMIT,
} from '../../src/ui/project-input.ts';
import { TimeoutError } from '../../src/workers/rpc.ts';
import { repo } from '../helpers/repo.ts';

/** A file as a folder picker gives it, with its path from the folder. */
const fileAt = (path: string, data: string | Uint8Array<ArrayBuffer> = 'x') => {
  const file = new File([data], path.split('/').pop() as string);
  Object.defineProperty(file, 'webkitRelativePath', { value: path });
  return file;
};
const asList = (files: File[]) => files as unknown as FileList;
const unzipHere = async (zip: Blob) => unzip(new Uint8Array(await zip.arrayBuffer()), PAGE_LIMITS);
const paths = (loaded: Loaded) =>
  loaded.ok ? loaded.project.entries.map((e) => e.path).sort() : loaded.problem;

describe('opening a project', () => {
  it('names it after the folder, without node_modules, .git or system files', async () => {
    const source = picked(
      asList([
        fileAt('shop/index.js'),
        fileAt('shop/src/a.js'),
        fileAt('shop/node_modules/x/index.js'),
        fileAt('shop/.git/HEAD'),
        fileAt('shop/.DS_Store'),
      ]),
    );
    const loaded = await load(source, unzipHere);
    expect(loaded.ok && loaded.project.name).toBe('shop');
    expect(paths(loaded)).toEqual(['index.js', 'src/a.js']);
  });

  it('takes loose files as they are', async () => {
    const loaded = await load(
      picked(asList([new File(['1'], 'a.js'), new File(['2'], 'b.js')])),
      unzipHere,
    );
    expect(loaded.ok && loaded.project.name).toBe('project');
    expect(paths(loaded)).toEqual(['a.js', 'b.js']);
  });

  it('opens one loose zip as a zip, and a zip inside a folder as a file', async () => {
    const zip = new File([zipSync({ 'shop/index.js': strToU8('export {};\n') })], 'shop-main.zip');
    expect(picked(asList([zip])).kind).toBe('zip');
    const loaded = await load(picked(asList([zip])), unzipHere);
    expect(loaded.ok && loaded.project.name).toBe('shop');
    expect(paths(loaded)).toEqual(['index.js']);
    const inFolder = fileAt('stuff/shop.zip');
    expect(picked(asList([inFolder])).kind).toBe('files');
  });

  it('names a zip with no folder in it after the zip', async () => {
    const zip = new File(
      [zipSync({ 'index.js': strToU8('1'), 'a.js': strToU8('2') })],
      'Tools.ZIP',
    );
    const loaded = await load({ kind: 'zip', file: zip }, unzipHere);
    expect(loaded.ok && loaded.project.name).toBe('Tools');
  });

  it('says why it cannot', async () => {
    const files = (count: number, size = 1) =>
      picked(
        asList(Array.from({ length: count }, (_, i) => fileAt(`p/${i}.js`, 'x'.repeat(size)))),
      );
    expect(paths(await load(files(PAGE_LIMITS.files + 1), unzipHere))).toBe('too-many');
    expect(paths(await load(files(1, PAGE_LIMITS.bytes + 1), unzipHere))).toBe('too-large');
    expect(paths(await load(files(2, PAGE_LIMITS.codeBytes / 2 + 1), unzipHere))).toBe(
      'too-much-code',
    );
    const python = picked(asList([fileAt('p/a.py', 'x'.repeat(PAGE_LIMITS.pythonBytes + 1))]));
    expect(paths(await load(python, unzipHere))).toBe('too-much-python');
    expect(PAGE_LIMITS.pythonBytes).toBe(512 * 1024);
    expect(paths(await load(picked(asList([fileAt('p/node_modules/a.js')])), unzipHere))).toBe(
      'empty',
    );
    const notZip = new File(['nope'], 'a.zip');
    expect(paths(await load({ kind: 'zip', file: notZip }, unzipHere))).toBe('bad');
    const failing = async () => {
      throw new Error('gone');
    };
    const zip = new File([zipSync({ 'a.js': strToU8('1') })], 'a.zip');
    expect(paths(await load({ kind: 'zip', file: zip }, failing))).toBe('unreadable');
    const slow = async () => {
      throw new TimeoutError('unzip took too long');
    };
    expect(paths(await load({ kind: 'zip', file: zip }, slow))).toBe('unzip-too-slow');
  });

  it('leaves out what git ignores and does not track, when the folder has its index', async () => {
    const files: Record<string, string> = {
      '.gitignore': 'logs/\n',
      'index.js': '1',
      'logs/kept.log': 'tracked',
    };
    const { index } = repo(files, [
      ['add', '.gitignore', 'index.js'],
      ['add', '-f', 'logs/kept.log'],
    ]);
    // More ignored files than the page takes: they do not count.
    const logs = Array.from({ length: PAGE_LIMITS.files + 1 }, (_, i) =>
      fileAt(`shop/logs/${i}.log`),
    );
    const folder = [
      ...Object.entries(files).map(([path, text]) => fileAt(`shop/${path}`, text)),
      fileAt('shop/.git/index', index),
      ...logs,
    ];
    const loaded = await load(picked(asList(folder)), unzipHere);
    expect(paths(loaded)).toEqual(['.gitignore', 'index.js', 'logs/kept.log']);
    expect(loaded.ok && loaded.project.ignored.length).toBe(PAGE_LIMITS.files + 1);
    const withoutIndex = await load(
      picked(asList(folder.filter((f) => f.name !== 'index'))),
      unzipHere,
    );
    expect(paths(withoutIndex)).toBe('too-many');
  });

  it('asks thousands of files their size and reads them a few at a time, letting the page go on between', async () => {
    let tasks = 0;
    let ticking = true;
    const tick = () => {
      if (!ticking) return;
      tasks++;
      setImmediate(tick);
    };
    setImmediate(tick);
    // The task each file was asked its size, or to be read, in. As in Chromium and WebKit, the
    // first size a file is asked takes the system a moment.
    const sizedIn: number[] = [];
    const readIn: number[] = [];
    const folder = Array.from({ length: PAGE_LIMITS.files }, (_, i) => {
      const file = fileAt(`shop/src/${i}.js`);
      Object.defineProperty(file, 'size', {
        get: () => {
          sizedIn.push(tasks);
          return 1;
        },
      });
      file.arrayBuffer = async () => {
        readIn.push(tasks);
        return new ArrayBuffer(1);
      };
      return file;
    });
    try {
      const loaded = await load(picked(asList(folder)), unzipHere);
      expect(loaded.ok && loaded.project.entries.length).toBe(PAGE_LIMITS.files);
    } finally {
      ticking = false;
    }
    const most = (inTask: number[]) => {
      const counts = new Map<number, number>();
      for (const task of inTask) counts.set(task, (counts.get(task) ?? 0) + 1);
      return Math.max(...counts.values());
    };
    expect(most(sizedIn)).toBeLessThanOrEqual(50);
    expect(most(readIn)).toBeLessThanOrEqual(200);
  });

  it('gives the example project as bytes', () => {
    const project = exampleProject('demo', { 'a.js': 'const 文 = 1;\n' });
    expect(project.name).toBe('demo');
    expect(new TextDecoder().decode(project.entries[0]?.bytes)).toBe('const 文 = 1;\n');
  });
});

/** A folder as a drop hands it over: entries read in batches, as browsers give them, later. */
type Tree = { [name: string]: string | Uint8Array<ArrayBuffer> | Gone | Tree };

/** A file that cannot be read, from when `fail` is called: moved or deleted since the drop. */
class Gone {
  fail: () => void = () => undefined;
}

const later = (run: () => void) => setTimeout(run, 0);

function entryOf(name: string, node: Tree[string]): FileSystemEntry {
  if (node instanceof Gone) {
    return {
      name,
      isFile: true,
      isDirectory: false,
      file: (_ok: unknown, fail: (error: Error) => void) => {
        node.fail = () => fail(new DOMException('gone', 'NotFoundError'));
      },
    } as unknown as FileSystemEntry;
  }
  if (typeof node === 'string' || node instanceof Uint8Array) {
    const file = new File([node], name);
    return {
      name,
      isFile: true,
      isDirectory: false,
      file: (ok: (file: File) => void) => later(() => ok(file)),
    } as unknown as FileSystemEntry;
  }
  const children = Object.entries(node);
  return {
    name,
    isFile: false,
    isDirectory: true,
    createReader() {
      let at = 0;
      return {
        readEntries(ok: (entries: FileSystemEntry[]) => void) {
          const batch = children.slice(at, at + 100).map(([n, child]) => entryOf(n, child));
          at += 100;
          later(() => ok(batch));
        },
      };
    },
    getFile(
      child: string,
      _options: unknown,
      ok: (entry: FileSystemEntry) => void,
      fail: () => void,
    ) {
      const found = node[child];
      later(() => (found !== undefined ? ok(entryOf(child, found)) : fail()));
    },
  } as unknown as FileSystemEntry;
}

const drop = (name: string, tree: Tree) => dropped({ entries: [entryOf(name, tree)], files: [] });
const many = (count: number, text = 'x'): Tree =>
  Object.fromEntries(Array.from({ length: count }, (_, i) => [`${i}.js`, text]));

describe('dropping a folder', () => {
  it('counts only the files the project keeps, however many git leaves out', async () => {
    const files: Record<string, string> = { '.gitignore': 'build/\n' };
    const deep: Tree = {};
    for (let i = 1; i <= 20; i++) {
      files[`src/a/b/c/f${i}.js`] = `export const v${i} = ${i};\n`;
      deep[`f${i}.js`] = files[`src/a/b/c/f${i}.js`] as string;
    }
    const { index } = repo(files, [['add', '.']]);
    const build: Tree = {};
    for (let d = 0; d < 40; d++) build[`chunk${d}`] = many(100);
    const loaded = await load(
      drop('shop', {
        '.git': { index, HEAD: 'ref: refs/heads/main' },
        '.gitignore': 'build/\n',
        build,
        src: { a: { b: { c: deep } } },
      }),
      unzipHere,
    );
    expect(paths(loaded)).toEqual(['.gitignore', ...Object.keys(files).slice(1)].sort());
    expect(loaded.ok && loaded.project.ignored.length).toBe(4000);
  });

  it('leaves Python environments out without counting them', async () => {
    const loaded = await load(
      drop('app', { 'main.py': 'print(1)\n', venv: { 'pyvenv.cfg': '', lib: many(4000) } }),
      unzipHere,
    );
    expect(paths(loaded)).toEqual(['main.py']);
  });

  it('still refuses more files than the page takes', async () => {
    expect(paths(await load(drop('big', many(PAGE_LIMITS.files + 1)), unzipHere))).toBe('too-many');
  });

  it('says a folder is too big to look through, kept files or not', async () => {
    expect(paths(await load(drop('disk', { a: many(WALK_LIMIT + 1) }), unzipHere))).toBe(
      'too-many-to-walk',
    );
  });

  it('lets go of the files it asked for once it gives up, whether they come or fail', async () => {
    const unhandled: unknown[] = [];
    const note = (reason: unknown) => unhandled.push(reason);
    process.on('unhandledRejection', note);
    try {
      const gone = new Gone();
      const loaded = await load(drop('disk', { 'a.js': gone, b: many(WALK_LIMIT + 1) }), unzipHere);
      expect(paths(loaded)).toBe('too-many-to-walk');
      gone.fail();
      await new Promise((done) => setTimeout(done, 20));
      expect(unhandled).toEqual([]);
    } finally {
      process.off('unhandledRejection', note);
    }
  });

  it('says a file it cannot read is unreadable', async () => {
    const gone = new Gone();
    const loading = load(drop('shop', { 'a.js': gone, 'b.js': 'x' }), unzipHere);
    await new Promise((done) => setTimeout(done, 20));
    gone.fail();
    expect(paths(await loading)).toBe('unreadable');
  });
});
