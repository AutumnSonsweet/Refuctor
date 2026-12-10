/**
 * The examples as the page has them. JavaScript and TypeScript come in the page's own script, as
 * the first example opens at once; Python's and Go's code comes the first time one of them is
 * picked, so a page that never shows them never fetches it.
 */
import type { LanguageId } from '../languages.ts';
import { GO_MENU } from './go-menu.ts';
import { JAVASCRIPT_EXAMPLES } from './javascript.ts';
import { PYTHON_MENU } from './python-menu.ts';
import type { Example, ExampleSet } from './types.ts';
import { TYPESCRIPT_EXAMPLES } from './typescript.ts';

const inScript = (examples: readonly Example[]): ExampleSet => ({ menu: examples, examples });

export const PAGE_EXAMPLES: Readonly<Record<LanguageId, ExampleSet>> = {
  javascript: inScript(JAVASCRIPT_EXAMPLES),
  typescript: inScript(TYPESCRIPT_EXAMPLES),
  python: {
    menu: PYTHON_MENU,
    examples: async () => (await import('./python.ts')).PYTHON_EXAMPLES,
  },
  go: {
    menu: GO_MENU,
    examples: async () => (await import('./go.ts')).GO_EXAMPLES,
  },
};
