/**
 * Reads Python source the way the engine needs it: a tree that CPython would accept too, or the
 * first reason it would not.
 */
import { type Parsed, parse } from '../text/parse.ts';
import { readTree } from './tree.ts';
import { problemIn } from './validate.ts';

export type { Parsed };

/**
 * CPython reads CR LF and a lone CR as LF, inside strings too, and a file may start with a byte
 * order mark, so neither changes what the code does.
 */
export function normalize(source: string): string {
  return source.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
}

export function parsePython(input: string): Parsed {
  return parse(input, { normalize, readTree, problemIn });
}
