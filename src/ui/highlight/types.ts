/** What a scanner gives the highlighter. Each kind has its colour in base.css, as `.tk-<kind>`. */
export type Kind =
  /** Keyword. */
  | 'kw'
  /** String. */
  | 'st'
  /** Comment. */
  | 'co'
  /** Number. */
  | 'nu'
  /** Literal value: true, null and the like. */
  | 'li'
  /** Name of a function being called. */
  | 'fn'
  /** Regular expression. */
  | 're';

/** A coloured stretch of the code. What lies between tokens is shown plain. */
export interface Token {
  start: number;
  end: number;
  kind: Kind;
}

/**
 * Reads the tokens of one language: in order, not overlapping, within the code. It is given any
 * text, half-typed code included, so it must never throw and should take time linear in the
 * length. A wrong guess only changes colours.
 */
export type Scanner = (code: string) => Token[];
