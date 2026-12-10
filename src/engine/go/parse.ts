/**
 * Reads Go source the way the engine needs it: a tree that the Go compiler would read too, or the
 * first reason it would not.
 */
import { type Parsed, parse } from '../text/parse.ts';
import { readTree } from './tree.ts';
import { problemIn } from './validate.ts';

export type { Parsed };

/**
 * The compiler skips a byte order mark at the start, and drops the CR of a CR LF everywhere it
 * could matter: raw strings lose every CR, and elsewhere a CR is only white space. A lone CR is
 * left as it is, since it does not end a comment the way a line break would.
 */
function normalize(source: string): string {
  return source.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n');
}

export function parseGo(input: string): Parsed {
  return parse(input, { normalize, readTree, problemIn });
}
