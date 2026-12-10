/** Splitting identifiers into words and putting them back together. */

export interface SplitName {
  /** Leading underscores and dollar signs, kept as they were. */
  prefix: string;
  words: string[];
  /** Whether the original used underscores between words. */
  snake: boolean;
}

const WORD = /[A-Z]+(?![a-z])|[A-Z]?[a-z]+|\d+|[^A-Za-z\d_$]+/g;

export function splitName(name: string): SplitName {
  const prefix = /^[_$]*/.exec(name)?.[0] ?? '';
  const body = name.slice(prefix.length);
  const words = body
    .split('_')
    .filter(Boolean)
    .flatMap((part) => part.match(WORD) ?? []);
  return { prefix, words, snake: body.includes('_') };
}

function capitalize(word: string): string {
  return word.charAt(0).toUpperCase() + word.slice(1).toLowerCase();
}

export function upperFirst(word: string): string {
  return word.charAt(0).toUpperCase() + word.slice(1);
}

export function lowerFirst(word: string): string {
  return word.charAt(0).toLowerCase() + word.slice(1);
}

/**
 * A name built from a pattern of the pools (`NamePools`): `%s` is the name as it is, `%S` the
 * name with a capital. `old_%s` of total is old_total, `real%S` realTotal.
 */
export function fillName(pattern: string, name: string): string {
  return pattern.replace('%S', () => upperFirst(name)).replace('%s', () => name);
}

/**
 * A pattern of the pools filled in snake_case, whatever case it is written in, with the name as
 * it is: `real%S` of total is real_total, `%sOld` total_old, `old_%s` old_total, `%s2` total2.
 */
export function fillSnake(pattern: string, name: string): string {
  const [before = '', after = ''] = pattern.split(/%[sS]/);
  const head = /[\p{L}\p{N}]$/u.test(before) ? `${before.toLowerCase()}_` : before;
  const tail = /^\p{L}/u.test(after) ? `_${after.toLowerCase()}` : after;
  return head + name + tail;
}

/** A name in snake_case, without the underscores it started with: callCount is call_count. */
export const snakeCase = (name: string) => joinSnake('', splitName(name).words);

/** Copies the case shape of `like` (all lower, Capitalized or UPPER) onto `word`. */
export function matchCase(word: string, like: string): string {
  if (like.length > 1 && like === like.toUpperCase() && /[A-Z]/.test(like)) {
    return word.toUpperCase();
  }
  if (/^[A-Z]/.test(like)) return capitalize(word);
  return word.toLowerCase();
}

/** Joins words as camelCase. The first word keeps its case; later ones get a capital. */
export function joinCamel(prefix: string, words: readonly string[]): string {
  return prefix + words.map((w, i) => (i === 0 ? w : upperFirst(w))).join('');
}

export function joinSnake(prefix: string, words: readonly string[]): string {
  return prefix + words.map((w) => w.toLowerCase()).join('_');
}

/** Rebuilds a name in the style it came in. */
export function joinLike(split: SplitName, words: readonly string[]): string {
  return split.snake ? joinSnake(split.prefix, words) : joinCamel(split.prefix, words);
}
