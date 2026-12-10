/** The examples the page offers, by language. */
import type { LanguageId } from '../languages.ts';
import { GO_EXAMPLES } from './go.ts';
import { JAVASCRIPT_EXAMPLES } from './javascript.ts';
import { PYTHON_EXAMPLES } from './python.ts';
import type { Example } from './types.ts';
import { TYPESCRIPT_EXAMPLES } from './typescript.ts';

export type { Example } from './types.ts';

export const EXAMPLES: Readonly<Record<LanguageId, readonly Example[]>> = {
  javascript: JAVASCRIPT_EXAMPLES,
  typescript: TYPESCRIPT_EXAMPLES,
  python: PYTHON_EXAMPLES,
  go: GO_EXAMPLES,
};
