/**
 * Spelling accidents and clashing styles for names, for every language's rename-style: recieve,
 * lenght, getYongHuList, yhm, strName, handle_v2_final_最终版, camelCase and snake_case side by
 * side.
 */
import {
  joinCamel,
  joinLike,
  joinSnake,
  lowerFirst,
  matchCase,
  splitName,
  upperFirst,
} from './identifiers.ts';
import type { Pools } from './pools/types.ts';
import { MISSPELLINGS } from './pools/words.ts';
import type { Rng } from './random.ts';

type Edit = (name: string) => string | undefined;

function misspell(name: string): string | undefined {
  const split = splitName(name);
  const index = split.words.findIndex((w) => MISSPELLINGS.has(w.toLowerCase()));
  const word = split.words[index];
  if (word === undefined) return undefined;
  const words = [...split.words];
  words[index] = matchCase(MISSPELLINGS.get(word.toLowerCase()) as string, word);
  return joinLike(split, words);
}

/** Swaps one word for its locale variant, e.g. user -> YongHu, or username -> yhm. */
function localize(pools: Pools, rng: Rng): Edit {
  return (name) => {
    const local = pools.localWord;
    if (!local) return undefined;
    const split = splitName(name);
    const indexes = split.words.flatMap((w, i) => (local(w, false) ? [i] : []));
    if (indexes.length === 0) return undefined;
    const index = rng.pick(indexes);
    const abbreviate = rng.chance(0.3);
    const words = split.words.map((w, i) => {
      if (i !== index) return w;
      const swapped = local(w, abbreviate) as string;
      return i === 0 ? lowerFirst(swapped) : upperFirst(swapped);
    });
    return joinLike(split, words);
  };
}

function flipCase(name: string): string | undefined {
  const split = splitName(name);
  if (split.words.length < 2) return undefined;
  return split.snake ? joinCamel(split.prefix, split.words) : joinSnake(split.prefix, split.words);
}

function suffix(pools: Pools, rng: Rng): Edit {
  return (name) => `${name}${rng.pick(pools.suffixes)}`;
}

/** Hungarian-style prefix: count -> iCount, items -> arrItems. */
function prefix(pools: Pools, rng: Rng): Edit {
  return (name) =>
    pools.variablePrefixes.length ? rng.pick(pools.variablePrefixes) + upperFirst(name) : undefined;
}

export interface RestyleRules {
  /** Whether a Hungarian-style prefix suits the name: a variable's, not a function's or a class's. */
  prefixable: boolean;
  /** Whether the language lets the name be given at all. */
  usable: (name: string) => boolean;
}

/** Applies one or two random edits to a name and returns the first few distinct, usable results. */
export function restyleName(name: string, rules: RestyleRules, pools: Pools, rng: Rng): string[] {
  const out: string[] = [];
  for (let attempt = 0; attempt < 8 && out.length < 3; attempt++) {
    const edits: Edit[] = [misspell, localize(pools, rng), flipCase, suffix(pools, rng)];
    if (rules.prefixable) edits.push(prefix(pools, rng));
    let next: string | undefined = name;
    const count = rng.chance(0.35) ? 2 : 1;
    for (let i = 0; i < count && next; i++) next = rng.pick(edits)(next);
    if (next && next !== name && rules.usable(next) && !out.includes(next)) out.push(next);
  }
  return out;
}
