/** The JavaScript examples, with the calls their tests make. */
import type { Example } from './types.ts';

const cart: Example = {
  id: 'cart',
  title: { zh: '购物车结算', en: 'Shopping cart' },
  code: `export function subtotal(items) {
  let sum = 0;
  for (const item of items) {
    sum += item.price * item.qty;
  }
  return sum;
}

export function discount(total, coupon) {
  if (!coupon) return 0;
  if (coupon.type === 'percent') return (total * coupon.value) / 100;
  if (coupon.type === 'fixed') return Math.min(coupon.value, total);
  return 0;
}

export function shipping(total, country) {
  if (total >= 99) return 0;
  if (country === 'CN') return 8;
  return 25;
}

export function checkout(items, coupon, country) {
  const base = subtotal(items);
  const off = discount(base, coupon);
  const ship = shipping(base - off, country);
  return { base, off, ship, total: base - off + ship };
}
`,
  cases: [
    { call: 'subtotal', args: [[]], expect: { returns: 0 } },
    {
      call: 'subtotal',
      args: [
        [
          { price: 10, qty: 3 },
          { price: 2.5, qty: 2 },
        ],
      ],
      expect: { returns: 35 },
    },
    { call: 'discount', args: [200, null], expect: { returns: 0 } },
    { call: 'discount', args: [200, { type: 'percent', value: 15 }], expect: { returns: 30 } },
    { call: 'discount', args: [20, { type: 'fixed', value: 50 }], expect: { returns: 20 } },
    { call: 'discount', args: [20, { type: 'gift', value: 5 }], expect: { returns: 0 } },
    { call: 'shipping', args: [120, 'US'], expect: { returns: 0 } },
    { call: 'shipping', args: [50, 'CN'], expect: { returns: 8 } },
    { call: 'shipping', args: [50, 'US'], expect: { returns: 25 } },
    {
      call: 'checkout',
      args: [[{ price: 40, qty: 2 }], { type: 'fixed', value: 10 }, 'CN'],
      expect: { returns: { base: 80, off: 10, ship: 8, total: 78 } },
    },
    { call: 'subtotal', args: [null], expect: { throws: 'TypeError' } },
  ],
};

const fizzBuzz: Example = {
  id: 'fizzbuzz',
  title: { zh: 'FizzBuzz', en: 'FizzBuzz' },
  code: `export function fizzBuzz(n) {
  const out = [];
  for (let i = 1; i <= n; i++) {
    if (i % 15 === 0) out.push('FizzBuzz');
    else if (i % 3 === 0) out.push('Fizz');
    else if (i % 5 === 0) out.push('Buzz');
    else out.push(String(i));
  }
  return out;
}
`,
  cases: [
    { call: 'fizzBuzz', args: [0], expect: { returns: [] } },
    {
      call: 'fizzBuzz',
      args: [15],
      expect: {
        returns: [
          '1',
          '2',
          'Fizz',
          '4',
          'Buzz',
          'Fizz',
          '7',
          '8',
          'Fizz',
          'Buzz',
          '11',
          'Fizz',
          '13',
          '14',
          'FizzBuzz',
        ],
      },
    },
  ],
};

const helloWorld: Example = {
  id: 'hello',
  title: { zh: 'Hello, World!', en: 'Hello, World!' },
  code: `function greet(name) {
  return 'Hello, ' + name + '!';
}

console.log(greet('World'));
`,
  logs: ['Hello, World!'],
  cases: [
    { call: 'greet', args: ['World'], expect: { returns: 'Hello, World!' } },
    { call: 'greet', args: [''], expect: { returns: 'Hello, !' } },
  ],
};

const password: Example = {
  id: 'password',
  title: { zh: '密码强度', en: 'Password strength' },
  code: `export function passwordStrength(password) {
  if (typeof password !== 'string') return 'invalid';
  let score = 0;
  if (password.length >= 8) score++;
  if (/[A-Z]/.test(password)) score++;
  if (/[a-z]/.test(password)) score++;
  if (/\\d/.test(password)) score++;
  if (/[^A-Za-z0-9]/.test(password)) score++;
  if (score <= 2) return 'weak';
  if (score <= 4) return 'medium';
  return 'strong';
}
`,
  cases: [
    { call: 'passwordStrength', args: [42], expect: { returns: 'invalid' } },
    { call: 'passwordStrength', args: ['abc'], expect: { returns: 'weak' } },
    { call: 'passwordStrength', args: ['abcdefG1'], expect: { returns: 'medium' } },
    { call: 'passwordStrength', args: ['Abcdef1!'], expect: { returns: 'strong' } },
  ],
};

const paginate: Example = {
  id: 'paginate',
  title: { zh: '分页', en: 'Pagination' },
  code: `export function paginate(items, page, pageSize = 10) {
  if (!Array.isArray(items)) throw new TypeError('items must be an array');
  const totalPages = Math.max(1, Math.ceil(items.length / pageSize));
  const current = Math.min(Math.max(1, page), totalPages);
  const start = (current - 1) * pageSize;
  return {
    page: current,
    totalPages,
    items: items.slice(start, start + pageSize),
    hasPrev: current > 1,
    hasNext: current < totalPages,
  };
}
`,
  cases: [
    {
      call: 'paginate',
      args: [[1, 2, 3, 4, 5], 2, 2],
      expect: { returns: { page: 2, totalPages: 3, items: [3, 4], hasPrev: true, hasNext: true } },
    },
    {
      call: 'paginate',
      args: [[], 5],
      expect: { returns: { page: 1, totalPages: 1, items: [], hasPrev: false, hasNext: false } },
    },
    { call: 'paginate', args: ['oops', 1], expect: { throws: 'TypeError' } },
  ],
};

const duration: Example = {
  id: 'duration',
  title: { zh: '时长格式化', en: 'Duration format' },
  code: `export function formatDuration(seconds) {
  if (!Number.isFinite(seconds) || seconds < 0) return '--';
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const s = Math.floor(seconds % 60);
  const pad = (n) => String(n).padStart(2, '0');
  if (h > 0) return h + 'h ' + pad(m) + 'm ' + pad(s) + 's';
  if (m > 0) return m + 'm ' + pad(s) + 's';
  return s + 's';
}
`,
  cases: [
    { call: 'formatDuration', args: [-1], expect: { returns: '--' } },
    { call: 'formatDuration', args: [9], expect: { returns: '9s' } },
    { call: 'formatDuration', args: [125], expect: { returns: '2m 05s' } },
    { call: 'formatDuration', args: [3723], expect: { returns: '1h 02m 03s' } },
  ],
};

const orders: Example = {
  id: 'orders',
  title: { zh: '订单状态', en: 'Order status' },
  code: `const transitions = {
  pending: ['paid', 'cancelled'],
  paid: ['shipped', 'refunded'],
  shipped: ['delivered'],
  delivered: [],
  cancelled: [],
  refunded: [],
};

export function nextStatus(current, action) {
  const allowed = transitions[current];
  if (!allowed) throw new Error('Unknown status: ' + current);
  if (!allowed.includes(action)) return current;
  return action;
}

export function canCancel(status) {
  return status === 'pending';
}
`,
  cases: [
    { call: 'nextStatus', args: ['pending', 'paid'], expect: { returns: 'paid' } },
    { call: 'nextStatus', args: ['paid', 'delivered'], expect: { returns: 'paid' } },
    { call: 'nextStatus', args: ['lost', 'paid'], expect: { throws: 'Error' } },
    { call: 'canCancel', args: ['pending'], expect: { returns: true } },
    { call: 'canCancel', args: ['shipped'], expect: { returns: false } },
  ],
};

const temperature: Example = {
  id: 'temperature',
  title: { zh: '温度换算', en: 'Temperature' },
  code: `function celsiusToFahrenheit(celsius) {
  return (celsius * 9) / 5 + 32;
}

function describeTemperature(celsius) {
  if (celsius <= 0) return 'freezing';
  if (celsius < 15) return 'cold';
  if (celsius < 25) return 'mild';
  return 'hot';
}
`,
  cases: [
    { call: 'celsiusToFahrenheit', args: [100], expect: { returns: 212 } },
    { call: 'celsiusToFahrenheit', args: [-40], expect: { returns: -40 } },
    { call: 'describeTemperature', args: [-3], expect: { returns: 'freezing' } },
    { call: 'describeTemperature', args: [20], expect: { returns: 'mild' } },
    { call: 'describeTemperature', args: [31], expect: { returns: 'hot' } },
  ],
};

const binarySearch: Example = {
  id: 'binary-search',
  title: { zh: '二分查找', en: 'Binary search' },
  code: `export function binarySearch(sorted, target) {
  let lo = 0;
  let hi = sorted.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (sorted[mid] === target) return mid;
    if (sorted[mid] < target) lo = mid + 1;
    else hi = mid - 1;
  }
  return -1;
}
`,
  cases: [
    { call: 'binarySearch', args: [[1, 3, 5, 7, 9], 7], expect: { returns: 3 } },
    { call: 'binarySearch', args: [[1, 3, 5, 7, 9], 4], expect: { returns: -1 } },
    { call: 'binarySearch', args: [[], 1], expect: { returns: -1 } },
  ],
};

/** In menu order. Hello World first: everyone knows it. */
export const JAVASCRIPT_EXAMPLES: readonly Example[] = [
  helloWorld,
  cart,
  fizzBuzz,
  password,
  paginate,
  duration,
  orders,
  temperature,
  binarySearch,
];
