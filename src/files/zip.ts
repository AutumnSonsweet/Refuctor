/**
 * Zip files in and out, for the page's project mode. A zip made from a folder holds the folder
 * as its one top folder: reading takes it off and says its name, and writing puts one back.
 *
 * Names a zip does not mark as UTF-8 are read as UTF-8 when they are valid UTF-8 and as GBK
 * otherwise, which covers zips made by tools on Chinese Windows. Unix modes, permissions and
 * symbolic links among them, are kept from a zip made on Unix and written back.
 *
 * Every file read is checked against the CRC-32 the zip has for it, so a damaged zip, or one
 * whose stated sizes cut a file short, is refused rather than read wrong.
 */
import { strFromU8, unzipSync, type Zippable, zipSync } from 'fflate';
import { GIT_INDEX, isGitignore, untrackedIgnored } from './gitignore.ts';
import {
  type Entry,
  environmentsIn,
  isInEnvironment,
  isSkipped,
  isSystemJunk,
  type LimitProblem,
  type Limits,
  tally,
  topFolder,
} from './project.ts';

export type ZipProblem = 'bad' | 'encrypted' | 'unsupported' | LimitProblem;

/** Stops reading a zip, for a reason the page can tell the user. */
class ZipError extends Error {
  override name = 'ZipError';
  readonly problem: ZipProblem;
  constructor(problem: ZipProblem) {
    super(`zip: ${problem}`);
    this.problem = problem;
  }
}

const UTF8_FLAG = 0x800;
const ENCRYPTED_FLAG = 0x1;
const UNIX = 3;
/** Stored and deflated, the two ways fflate reads; 7-Zip offers others. */
const METHODS = new Set([0, 8]);
const utf8 = new TextDecoder('utf-8', { fatal: true });
const gbk = new TextDecoder('gb18030');

interface Named {
  /** The name to use: decoded by its flag, or by guessing when it has none. */
  name: string;
  encrypted: boolean;
  /** Packed in a way fflate cannot unpack. */
  unsupported: boolean;
  /** Its Unix mode, when a Unix tool made the zip. */
  mode?: number;
  /** The CRC-32 of what went in, which what comes out must have. */
  crc: number;
}

/**
 * Every entry of the zip by the name fflate gives it, which is Latin-1 for a name without the
 * UTF-8 flag. Walks the central directory the way fflate does, zip64 included.
 */
function namesOf(bytes: Uint8Array): Map<string, Named> {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const u16 = (at: number) => view.getUint16(at, true);
  const u32 = (at: number) => view.getUint32(at, true);
  let end = bytes.length - 22;
  while (end >= 0 && u32(end) !== 0x06054b50) {
    if (bytes.length - end > 65558) throw new ZipError('bad');
    end--;
  }
  if (end < 0) throw new ZipError('bad');
  let count = u16(end + 8);
  let at = u32(end + 16);
  if (end >= 20 && u32(end - 20) === 0x07064b50) {
    const zip64 = u32(end - 12);
    if (zip64 + 56 <= bytes.length && u32(zip64) === 0x06064b50) {
      count = u32(zip64 + 32);
      at = u32(zip64 + 48);
    }
  }
  const names = new Map<string, Named>();
  for (let i = 0; i < count; i++) {
    if (at + 46 > bytes.length || u32(at) !== 0x02014b50) throw new ZipError('bad');
    const flags = u16(at + 8);
    const length = u16(at + 28);
    const raw = bytes.subarray(at + 46, at + 46 + length);
    const marked = (flags & UTF8_FLAG) !== 0;
    const mode = bytes[at + 5] === UNIX ? u32(at + 38) >>> 16 : 0;
    const key = strFromU8(raw, !marked);
    // A name the zip has twice, as a zip added to can: the first one counts, as for paths.
    if (names.has(key)) {
      at += 46 + length + u16(at + 30) + u16(at + 32);
      continue;
    }
    names.set(key, {
      name: marked ? strFromU8(raw) : guessName(raw),
      encrypted: (flags & ENCRYPTED_FLAG) !== 0,
      unsupported: !METHODS.has(u16(at + 10)),
      ...(mode ? { mode } : {}),
      crc: u32(at + 16),
    });
    at += 46 + length + u16(at + 30) + u16(at + 32);
  }
  return names;
}

/** CRC-32 as zips have it: the IEEE polynomial, bits reflected. */
const CRC_TABLE = Uint32Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});

function crc32(data: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < data.length; i++)
    c = (CRC_TABLE[(c ^ (data[i] as number)) & 0xff] as number) ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

/** Whether a file came out as the zip says it went in, not cut short or damaged. */
function intact(data: Uint8Array, named: Named): boolean {
  return crc32(data) === named.crc;
}

function guessName(raw: Uint8Array): string {
  try {
    return utf8.decode(raw);
  } catch {
    return gbk.decode(raw);
  }
}

const OUTSIDE = Symbol('outside');

/**
 * A project path from an entry name; nothing for a folder, and OUTSIDE for a file whose name
 * leads out of the zip, with `..`.
 */
function projectPath(name: string): string | undefined | typeof OUTSIDE {
  const parts = name.replace(/\\/g, '/').split('/');
  if (parts.at(-1) === '') return undefined;
  const kept = parts.filter((part) => part !== '' && part !== '.');
  if (kept.includes('..')) return OUTSIDE;
  return kept.length === 0 ? undefined : kept.join('/');
}

export type Unzipped =
  | {
      ok: true;
      folder?: string;
      entries: readonly Entry[];
      ignored: readonly string[];
      /** The names of files left out because they lead out of the zip. */
      outside: readonly string[];
    }
  | { ok: false; problem: ZipProblem };

/**
 * The project's files in a zip, without node_modules, .git, what the system leaves in zips and
 * what git leaves out (see `untrackedIgnored`); or why there are none: not a zip or a damaged
 * one, a zip with a password or packed in a way it cannot unpack, or one over the limits.
 */
export function unzip(bytes: Uint8Array, limits: Limits): Unzipped {
  try {
    return { ok: true, ...readZip(bytes, limits) };
  } catch (error) {
    return { ok: false, problem: error instanceof ZipError ? error.problem : 'bad' };
  }
}

interface Item {
  /** The name fflate knows the entry by. */
  name: string;
  path: string;
  named: Named;
}

function readZip(
  bytes: Uint8Array,
  limits: Limits,
): { folder?: string; entries: Entry[]; ignored: string[]; outside: string[] } {
  const names = namesOf(bytes);
  const all: Item[] = [];
  const outside: string[] = [];
  for (const [name, named] of names) {
    const path = projectPath(named.name);
    if (path === OUTSIDE) outside.push(named.name);
    else if (path !== undefined) all.push({ name, path, named });
  }
  const environments = environmentsIn(all.map((i) => i.path));
  const { folder, items } = topFolder(
    all.filter(
      (i) => !isSkipped(i.path) && !isSystemJunk(i.path) && !isInEnvironment(i.path, environments),
    ),
  );
  const indexName = all.find(
    (i) => i.path === (folder ? `${folder}/${GIT_INDEX}` : GIT_INDEX),
  )?.name;

  // First the few files that say what git leaves out, those it can unpack.
  const rules = items.filter((i) => isGitignore(i.path));
  const small = new Set([...rules.map((i) => i.name), ...(indexName ? [indexName] : [])]);
  const unpackable = (name: string) => {
    const named = names.get(name);
    return named !== undefined && !named.encrypted && !named.unsupported;
  };
  // Each name once: a name the zip has again is the first one's.
  const taken = new Set<string>();
  const smallFiles = small.size
    ? unzipSync(bytes, {
        filter: (f) => {
          if (taken.has(f.name) || !small.has(f.name) || !unpackable(f.name)) return false;
          taken.add(f.name);
          return true;
        },
      })
    : {};
  for (const [name, data] of Object.entries(smallFiles)) {
    const named = names.get(name);
    if (named && !intact(data, named)) throw new ZipError('bad');
  }
  const leftOut = untrackedIgnored(
    rules.flatMap((i) => {
      const data = smallFiles[i.name];
      return data ? [{ path: i.path, bytes: data }] : [];
    }),
    indexName === undefined ? undefined : smallFiles[indexName],
  );

  const byName = new Map(items.map((i) => [i.name, i]));
  const seen = new Set<string>();
  const ignored: string[] = [];
  const wanted: Item[] = [];
  const count = tally(limits);
  const files = unzipSync(bytes, {
    filter: ({ name, originalSize }) => {
      const item = byName.get(name);
      // Two names can come to one path, as a/./b.js and a/b.js do: the first one counts.
      if (!item || seen.has(item.path)) return false;
      seen.add(item.path);
      if (leftOut(item.path)) {
        ignored.push(item.path);
        return false;
      }
      if (item.named.encrypted) throw new ZipError('encrypted');
      if (item.named.unsupported) throw new ZipError('unsupported');
      const over = count(item.path, originalSize);
      if (over) throw new ZipError(over);
      wanted.push(item);
      return true;
    },
  });
  // The sizes a zip states can be wrong: count again what came out. A file cut short by a size
  // stated too small, or damaged, comes out other than it went in.
  const recount = tally(limits);
  const entries = wanted.map(({ name, path, named }) => {
    const data = files[name] as Uint8Array;
    const over = recount(path, data.length);
    if (over) throw new ZipError(over);
    if (!intact(data, named)) throw new ZipError('bad');
    return { path, bytes: data, ...(named.mode === undefined ? {} : { mode: named.mode }) };
  });
  return { folder, entries, ignored, outside };
}

/** A zip of the files, all in one folder, with their Unix modes when they came with one. */
export function zip(folder: string, entries: readonly Entry[]): Uint8Array {
  const files: Zippable = {};
  for (const { path, bytes, mode } of entries) {
    files[`${folder}/${path}`] =
      mode === undefined ? bytes : [bytes, { os: UNIX, attrs: mode * 0x10000 }];
  }
  return zipSync(files, { level: 6 });
}
