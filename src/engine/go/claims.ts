/**
 * The sign that code is Go, read without the parser, so that looking for it costs nothing: its
 * first word after comments is `package` and a name, which every Go file starts with and no
 * other language the page reads does. Code without it is not tried as Go at all; the engine
 * would refuse it anyway, as it needs the package clause.
 */

/** White space and comments at the start, then `package name`. */
const SIGN = /^\uFEFF?(?:\s|\/\/[^\n]*|\/\*[\s\S]*?\*\/)*package[ \t]+[\p{L}_][\p{L}\p{Nd}_]*/u;

/** Whether the code starts as a Go file does. */
export function claimsGo(source: string): boolean {
  return SIGN.test(source);
}
