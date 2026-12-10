/**
 * A small TypeScript package as tsc builds it: sources in src/ that import each other with `.js`
 * specifiers, types imported with `import type`, a declaration file for a JavaScript module
 * beside it, a global one, and a package.json that names the build output in dist/.
 */
import type { ProjectFile } from '../../src/engine/types.ts';

export const LEDGER: readonly ProjectFile[] = [
  {
    path: 'package.json',
    code: `${JSON.stringify(
      { name: 'ledger', type: 'module', main: 'dist/index.js', types: 'dist/index.d.ts' },
      null,
      2,
    )}\n`,
  },
  {
    path: 'tsconfig.json',
    code: `{
  // Builds src/ into dist/.
  "compilerOptions": {
    "strict": true,
    "target": "es2022",
    "module": "nodenext",
    "isolatedModules": true,
    "outDir": "dist",
    "declaration": true,
  },
}
`,
  },
  {
    path: 'src/index.ts',
    code: `import { average, total } from './math/stats.js';
import type { Entry, Summary } from './types.js';
import { formatMoney } from './format.js';
import { legacyRound } from './legacy.js';

export type { Entry, Summary } from './types.js';
export { printReport } from './report.js';

export function summarize(entries: Entry[], currency: string): Summary {
  const amounts = entries.map((entry) => entry.amount);
  const sum = total(amounts);
  if (globalThis.LEDGER_DEBUG) console.log('summing', amounts.length);
  return {
    count: entries.length,
    total: formatMoney(legacyRound(sum), currency),
    average: formatMoney(legacyRound(average(amounts)), currency),
  };
}
`,
  },
  {
    path: 'src/types.ts',
    code: `export interface Entry {
  label: string;
  amount: number;
}

export interface Summary {
  count: number;
  total: string;
  average: string;
}

export type Currency = 'EUR' | 'USD';
`,
  },
  {
    path: 'src/math/stats.ts',
    code: `export function total(values: readonly number[]): number {
  let sum = 0;
  for (const value of values) sum += value;
  return sum;
}

export function average(values: readonly number[]): number {
  if (values.length === 0) return 0;
  return total(values) / values.length;
}
`,
  },
  {
    path: 'src/format.ts',
    code: `import type { Currency } from './types.js';

const SYMBOLS: Record<Currency, string> = { EUR: '€', USD: '$' };

function isCurrency(code: string): code is Currency {
  return code in SYMBOLS;
}

export function formatMoney(value: number, currency: string): string {
  const symbol = isCurrency(currency) ? SYMBOLS[currency] : currency + ' ';
  return symbol + value.toFixed(2);
}
`,
  },
  {
    path: 'src/report.ts',
    code: `import { average, total } from './math/stats.js';
import { type Entry } from './types.js';
import { formatMoney } from './format.js';

export function printReport(entries: Entry[], currency: string): string[] {
  const lines: string[] = [];
  for (const entry of entries) lines.push(entry.label + ': ' + formatMoney(entry.amount, currency));
  const amounts = entries.map((entry) => entry.amount);
  lines.push('total ' + formatMoney(total(amounts), currency));
  lines.push('average ' + formatMoney(average(amounts), currency));
  return lines;
}
`,
  },
  {
    path: 'src/legacy.js',
    code: `export function legacyRound(value) {
  return Math.round(value * 100) / 100;
}
`,
  },
  {
    path: 'src/legacy.d.ts',
    code: `export declare function legacyRound(value: number): number;
`,
  },
  {
    path: 'src/env.d.ts',
    code: `declare var LEDGER_DEBUG: boolean | undefined;
`,
  },
];
