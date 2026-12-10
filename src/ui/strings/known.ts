/**
 * Words the engine and the command line pass along for what went wrong, such as `decorator` or
 * `outside-copy`, said as sentences in the page's and the command line's text.
 */

/** The sentence for `word`; undefined for a word there is none for, which the text names as it is. */
export function sentenceFor<Word extends string>(
  sentences: Readonly<Record<Word, string>>,
  word: string | undefined,
): string | undefined {
  return word !== undefined && Object.hasOwn(sentences, word) ? sentences[word as Word] : undefined;
}
