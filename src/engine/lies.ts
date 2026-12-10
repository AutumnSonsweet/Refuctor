/**
 * Names that lie, for every language's rename-lying: a name turned into its opposite, in the
 * style it came in, or camelCase names for some other job entirely.
 */
import { joinLike, matchCase, splitName } from './identifiers.ts';
import type { NamePools } from './pools/types.ts';
import { ANTONYMS, BOOLEAN_PREFIXES, LIE_NOUNS, LIE_PREDICATES, LIE_VERBS } from './pools/words.ts';
import type { Rng } from './random.ts';

const OPPOSITE = new Map<string, string>();
for (const [a, b] of ANTONYMS) {
  if (!OPPOSITE.has(a)) OPPOSITE.set(a, b);
  if (!OPPOSITE.has(b)) OPPOSITE.set(b, a);
}

/**
 * The name with every word that has an opposite flipped (maxPrice -> minPrice), or, for a
 * boolean-looking name without one, a negation (isAdmin -> isNotAdmin).
 */
export function oppositeName(name: string): string | undefined {
  const split = splitName(name);
  let flipped = false;
  const words = split.words.map((word) => {
    const opposite = OPPOSITE.get(word.toLowerCase());
    if (!opposite) return word;
    flipped = true;
    return matchCase(opposite, word);
  });
  if (flipped) return joinLike(split, words);

  const [first, second] = split.words;
  if (first && second && (BOOLEAN_PREFIXES as readonly string[]).includes(first)) {
    const negation = first === 'has' ? 'No' : 'Not';
    if (second === 'Not' || second === 'No') return undefined;
    return joinLike(split, [first, negation, ...split.words.slice(1)]);
  }
  return undefined;
}

/** The words of names for some other job, English unless the page's pools are given. */
type LieWords = Pick<NamePools, 'lieVerbs' | 'lieNouns' | 'liePredicates'>;

const ENGLISH: LieWords = {
  lieVerbs: LIE_VERBS,
  lieNouns: LIE_NOUNS,
  liePredicates: LIE_PREDICATES,
};

/**
 * A few names for some unrelated job, none sharing a word with the real name, from
 * the page's words (`ctx.pools.names`), English if none are given.
 */
export function lies(name: string, rng: Rng, words: LieWords = ENGLISH): string[] {
  const own = new Set(splitName(name).words.map((w) => w.toLowerCase()));
  const unrelated = (candidate: string) =>
    splitName(candidate).words.every((w) => !own.has(w.toLowerCase()));
  const predicate = /^(is|has|can|should)[A-Z_]/.test(name);
  const out: string[] = [];
  for (let i = 0; i < 12 && out.length < 4; i++) {
    const candidate =
      !predicate && rng.chance(0.3)
        ? rng.pick(words.liePredicates)
        : rng.pick(words.lieVerbs) + rng.pick(words.lieNouns);
    if (unrelated(candidate) && !out.includes(candidate)) out.push(candidate);
  }
  return out;
}
