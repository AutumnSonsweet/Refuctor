import type { ProjectFile } from '../../src/engine/index.ts';

/**
 * A small project: an entry that imports two siblings, a test file, files that are not
 * JavaScript and one file that does not parse.
 */
export const SHOP: readonly ProjectFile[] = [
  { path: 'package.json', code: '{ "name": "shop", "type": "module", "main": "src/index.js" }\n' },
  { path: 'README.md', code: '# Shop\n\nAdds up a basket.\n' },
  { path: 'src/style.css', code: 'body { margin: 0; }\n' },
  { path: 'src/data.json', code: '{ "codes": ["HALF", "TEN"] }\n' },
  {
    path: 'src/index.js',
    code: `import { discount, total } from './math.js';
import { label } from './text.js';

export function receipt(items, code) {
  if (!Array.isArray(items)) return label('nothing');
  const sum = total(items);
  return label(String(sum - discount(sum, code)));
}

export function count(items) {
  let n = 0;
  for (const item of items ?? []) {
    if (typeof item === 'number') n++;
  }
  return n;
}
`,
  },
  {
    path: 'src/math.js',
    code: `export function total(items) {
  let sum = 0;
  for (const item of items) {
    if (typeof item !== 'number') continue;
    sum += item;
  }
  return sum;
}

export function discount(sum, code) {
  if (code === 'HALF') return sum / 2;
  if (code === 'TEN' && sum > 10) return 10;
  return 0;
}
`,
  },
  {
    path: 'src/text.js',
    code: `const PREFIX = 'Total: ';

export function label(value) {
  if (value === '') return PREFIX + '0';
  return PREFIX + value;
}
`,
  },
  {
    path: 'test/math.test.js',
    code: `import { total } from '../src/math.js';

export function check() {
  return total([1, 2, 3]) === 6;
}
`,
  },
  { path: 'src/broken.js', code: 'const = 1;\n' },
];
