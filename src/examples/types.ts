import type { Locale } from '../engine/types.ts';

/** What a call should do: return a value (compared structurally) or throw an error by name. */
type Expectation = { returns: unknown } | { throws: string };

interface TestCase {
  /** Export name (module) or top-level function name (script). */
  call: string;
  args: unknown[];
  expect: Expectation;
}

/** What the example menu shows of an example. */
export interface ExampleTitle {
  id: string;
  title: Record<Locale, string>;
}

export interface Example extends ExampleTitle {
  code: string;
  /** Console output while the code loads, for examples that print at the top level. */
  logs?: string[];
  cases: TestCase[];
}

/**
 * A language's examples as the page has them: the menu's entries at once, and the examples
 * themselves either in the page's own script or loaded the first time one is picked.
 */
export interface ExampleSet {
  menu: readonly ExampleTitle[];
  examples: readonly Example[] | (() => Promise<readonly Example[]>);
}
