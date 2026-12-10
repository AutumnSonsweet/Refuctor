/**
 * Which files git tracks, read from a repository's index (.git/index), for the page, which has no
 * git to ask. Reads versions 2 to 4 of the index. A split index keeps most of its entries in
 * another file, and a repository on SHA-256 lays its entries out differently: both read as
 * nothing, as does anything else that does not look like an index.
 */

const SIGNATURE = 0x44495243; // "DIRC"
const SPLIT = 0x6c696e6b; // "link": the entries are in a shared index file
const ENTRY_HEAD = 62;
const SHA1_LENGTH = 20;
const EXTENDED = 0x4000;
/** Kinds of entry that stand for a whole folder: a submodule, and a folder a sparse index folds. */
const FOLDER_KINDS = new Set([0o16, 0o04]);

const utf8 = new TextDecoder();

/** Whether git tracks a path, by its index; nothing when the index cannot be read. */
export function trackedBy(index: Uint8Array): ((path: string) => boolean) | undefined {
  try {
    return read(index);
  } catch {
    return undefined;
  }
}

function read(index: Uint8Array): ((path: string) => boolean) | undefined {
  const view = new DataView(index.buffer, index.byteOffset, index.byteLength);
  if (index.length < 12 || view.getUint32(0) !== SIGNATURE) return undefined;
  const version = view.getUint32(4);
  if (version < 2 || version > 4) return undefined;
  const count = view.getUint32(8);
  const files = new Set<string>();
  const folders: string[] = [];
  let at = 12;
  let previous: Uint8Array = new Uint8Array(0);
  for (let i = 0; i < count; i++) {
    const start = at;
    const kind = view.getUint32(start + 24) >>> 12;
    const flags = view.getUint16(start + 60);
    at += ENTRY_HEAD + (version >= 3 && flags & EXTENDED ? 2 : 0);
    let path: Uint8Array;
    if (version === 4) {
      // The previous path less some bytes at its end, then the rest of this one.
      let byte = index[at++] as number;
      let strip = byte & 0x7f;
      while (byte & 0x80) {
        byte = index[at++] as number;
        strip = ((strip + 1) << 7) | (byte & 0x7f);
      }
      const end = nul(index, at);
      path = concat(previous.subarray(0, previous.length - strip), index.subarray(at, end));
      at = end + 1;
    } else {
      const end = nul(index, at);
      path = index.subarray(at, end);
      // Each entry ends in one to eight NULs, which bring it to a multiple of eight bytes.
      at = start + ((end - start + 8) & ~7);
    }
    previous = path;
    const text = utf8.decode(path);
    if (FOLDER_KINDS.has(kind)) folders.push(text.endsWith('/') ? text : `${text}/`);
    else files.add(text);
  }
  // Extensions follow the entries, then a SHA-1 checksum. Anything misread runs past it.
  const end = index.length - SHA1_LENGTH;
  while (at + 8 <= end) {
    if (view.getUint32(at) === SPLIT) return undefined;
    at += 8 + view.getUint32(at + 4);
  }
  if (at !== end) return undefined;
  return (path) => files.has(path) || folders.some((folder) => path.startsWith(folder));
}

function nul(bytes: Uint8Array, from: number): number {
  const end = bytes.indexOf(0, from);
  if (end === -1) throw new Error('index entry runs past the end');
  return end;
}

function concat(a: Uint8Array, b: Uint8Array): Uint8Array {
  const out = new Uint8Array(a.length + b.length);
  out.set(a);
  out.set(b, a.length);
  return out;
}
