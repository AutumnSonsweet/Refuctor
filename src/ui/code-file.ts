/** A file dropped on the file mode, read as text for its editor, or why it cannot be. */
import { readText } from '../files/project.ts';

export type CodeFile =
  | { ok: true; code: string }
  /** `unreadable`: the browser could not read it, moved or taken away since it was dropped. */
  | { ok: false; problem: 'not-text' | 'too-long' | 'unreadable' };

/** No character of a JavaScript string takes more than three bytes of UTF-8. */
const MAX_BYTES_PER_CHAR = 3;

/**
 * The text of a file in UTF-16 with its byte order mark, as Windows tools can save code; or
 * nothing. Only the editor takes it: it shows the text, and a copy of the result is text again.
 */
function utf16Text(bytes: Uint8Array): string | undefined {
  const order =
    bytes[0] === 0xff && bytes[1] === 0xfe
      ? 'utf-16le'
      : bytes[0] === 0xfe && bytes[1] === 0xff
        ? 'utf-16be'
        : undefined;
  if (!order) return undefined;
  try {
    // The decoder leaves the byte order mark out.
    const code = new TextDecoder(order, { fatal: true }).decode(bytes);
    return code.includes('\0') ? undefined : code;
  } catch {
    return undefined;
  }
}

/**
 * The file's text with plain line breaks, if it is UTF-8 text, or UTF-16 with a byte order mark,
 * of at most `maxChars`.
 */
export async function readCodeFile(file: File, maxChars: number): Promise<CodeFile> {
  // Too long whatever it holds: no need to read it.
  if (file.size > maxChars * MAX_BYTES_PER_CHAR) return { ok: false, problem: 'too-long' };
  let bytes: ArrayBuffer;
  try {
    bytes = await file.arrayBuffer();
  } catch {
    return { ok: false, problem: 'unreadable' };
  }
  const data = new Uint8Array(bytes);
  const text = readText(data)?.code ?? utf16Text(data);
  if (text === undefined) return { ok: false, problem: 'not-text' };
  const code = text.replace(/\r\n?/g, '\n');
  return code.length > maxChars ? { ok: false, problem: 'too-long' } : { ok: true, code };
}
