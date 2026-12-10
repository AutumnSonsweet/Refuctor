/** A small project to try the project mode on: a shop's checkout, with its tests. */

export const EXAMPLE_PROJECT_NAME = 'tiny-shop';

export const EXAMPLE_PROJECT: Readonly<Record<string, string>> = {
  'package.json': `{
  "name": "tiny-shop",
  "version": "1.0.0",
  "type": "module",
  "main": "src/index.js",
  "scripts": {
    "test": "node test/checkout.test.js"
  }
}
`,
  '.gitignore': `node_modules/
dist/
`,
  'README.md': `# tiny-shop

Adds up a basket, applies a discount code and prints a receipt.

    npm test
`,
  'src/index.js': `import { addItem, emptyCart, subtotal } from './cart.js';
import { applyCode } from './discounts.js';
import { receipt } from './format.js';

export function checkout(items, code) {
  let cart = emptyCart();
  for (const item of items) cart = addItem(cart, item);
  const total = applyCode(subtotal(cart), code);
  return receipt(cart, total);
}
`,
  'src/cart.js': `export function emptyCart() {
  return { lines: [] };
}

export function addItem(cart, { name, price, count = 1 }) {
  if (price < 0 || count < 1) throw new RangeError(\`Bad item: \${name}\`);
  const lines = cart.lines.filter((line) => line.name !== name);
  const old = cart.lines.find((line) => line.name === name);
  lines.push({ name, price, count: count + (old ? old.count : 0) });
  return { lines };
}

export function subtotal(cart) {
  let sum = 0;
  for (const line of cart.lines) sum += line.price * line.count;
  return sum;
}
`,
  'src/discounts.js': `import { round } from './money.js';

const CODES = {
  HALF: (total) => total / 2,
  TENOFF: (total) => Math.max(0, total - 10),
};

export function applyCode(total, code) {
  const rule = CODES[code];
  return round(rule ? rule(total) : total);
}
`,
  'src/money.js': `export function round(amount) {
  return Math.round(amount * 100) / 100;
}

export function formatPrice(amount) {
  return \`$\${round(amount).toFixed(2)}\`;
}
`,
  'src/format.js': `import { formatPrice } from './money.js';

export function receipt(cart, total) {
  const lines = cart.lines.map(
    (line) => \`\${line.count} x \${line.name}  \${formatPrice(line.price * line.count)}\`,
  );
  lines.push(\`Total  \${formatPrice(total)}\`);
  return lines.join('\\n');
}
`,
  'test/checkout.test.js': `import assert from 'node:assert/strict';
import { checkout } from '../src/index.js';

const basket = [
  { name: 'tea', price: 4.5, count: 2 },
  { name: 'cake', price: 3 },
  { name: 'tea', price: 4.5 },
];

assert.equal(checkout(basket).split('\\n').at(-1), 'Total  $16.50');
assert.equal(checkout(basket, 'HALF').split('\\n').at(-1), 'Total  $8.25');
assert.equal(checkout(basket, 'TENOFF').split('\\n').at(-1), 'Total  $6.50');
assert.throws(() => checkout([{ name: 'gift', price: -1 }]), RangeError);
console.log('all tests pass');
`,
};
