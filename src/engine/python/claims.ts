/**
 * Signs that code is Python, read without the parser, so that looking for them costs nothing:
 * lines no other language the page reads would write. Code that has one is tried as Python before
 * JavaScript, which reads short Python such as `print("Hello")` too; code with none is not tried
 * as Python at all, so JavaScript with a syntax error never loads the Python engine.
 */

/** A line that ends a header with a colon, a trailing comment aside. */
const HEADER_END = String.raw`[^\n{};]*:[ \t]*(?:#[^\n]*)?$`;

const SIGNS = [
  // #!/usr/bin/env python3
  /^#![^\n]*\bpython/,
  new RegExp(String.raw`^[ \t]*(?:async[ \t]+)?def[ \t]+\w+[ \t]*\(${HEADER_END}`, 'm'),
  new RegExp(String.raw`^[ \t]*class[ \t]+\w+${HEADER_END}`, 'm'),
  new RegExp(String.raw`^[ \t]*(?:if|elif|while|for|with|except)\b${HEADER_END}`, 'm'),
  /^[ \t]*(?:else|try|finally)[ \t]*:[ \t]*(?:#[^\n]*)?$/m,
  /^[ \t]*import[ \t]+[\w.]+(?:[ \t]+as[ \t]+\w+)?(?:[ \t]*,[ \t]*[\w.]+(?:[ \t]+as[ \t]+\w+)?)*[ \t]*(?:#[^\n]*)?$/m,
  /^[ \t]*from[ \t]+\.*[\w.]*[ \t]+import\b/m,
  /^print\(/m,
];

/** Whether the code shows a sign of being Python. */
export function claimsPython(source: string): boolean {
  return SIGNS.some((sign) => sign.test(source));
}
