/**
 * TypeScript's tokens: JavaScript's, with the words TypeScript adds as keywords wherever they
 * cannot be names.
 */
import { JAVASCRIPT_KEYWORDS, scannerWith } from './javascript.ts';

const TYPESCRIPT_KEYWORDS = (
  'abstract any asserts boolean declare enum implements infer interface is keyof namespace never ' +
  'number override private protected public readonly satisfies string type unique unknown'
).split(' ');

export const scanTypeScript = scannerWith(
  new Set(JAVASCRIPT_KEYWORDS),
  new Set(TYPESCRIPT_KEYWORDS),
);
