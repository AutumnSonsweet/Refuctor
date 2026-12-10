import type { Locale } from '../types.ts';
import { EN } from './en.ts';
import type { Pools } from './types.ts';
import { ZH } from './zh.ts';

/** The words and names every engine's transforms take, by the locale of the page. */
export const POOLS: Record<Locale, Pools> = { zh: ZH, en: EN };
