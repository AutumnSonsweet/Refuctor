/**
 * The Python examples as the menu lists them, in its order. Their code is in python.ts, which the
 * page loads the first time one is picked.
 */
import type { ExampleTitle } from './types.ts';

export const PYTHON_MENU = [
  { id: 'report-card', title: { zh: '成绩单', en: 'Report card' } },
  { id: 'cart', title: { zh: '包邮结算', en: 'Checkout with shipping' } },
  { id: 'word-count', title: { zh: '词频统计', en: 'Word count' } },
  { id: 'fizzbuzz', title: { zh: 'FizzBuzz 列表', en: 'FizzBuzz list' } },
  { id: 'temperature', title: { zh: '天气预报', en: 'Weather forecast' } },
  { id: 'hello', title: { zh: 'Hello, Python!', en: 'Hello, Python!' } },
] as const satisfies readonly ExampleTitle[];

/** The ids of the Python examples, each of which has its code in python.ts. */
export type PythonExampleId = (typeof PYTHON_MENU)[number]['id'];
