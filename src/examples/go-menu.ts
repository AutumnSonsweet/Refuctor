/**
 * The Go examples as the menu lists them, in its order. Their code is in go.ts, which the page
 * loads the first time one is picked.
 */
import type { ExampleTitle } from './types.ts';

export const GO_MENU = [
  { id: 'hello', title: { zh: '你好 Gopher', en: 'Hello, Gopher!' } },
  { id: 'config', title: { zh: '读配置', en: 'Reading a config' } },
  { id: 'rate-limit', title: { zh: '令牌桶限流', en: 'Token bucket' } },
  { id: 'word-count', title: { zh: '并发数词', en: 'Concurrent word count' } },
] as const satisfies readonly ExampleTitle[];

/** The ids of the Go examples, each of which has its code in go.ts. */
export type GoExampleId = (typeof GO_MENU)[number]['id'];
