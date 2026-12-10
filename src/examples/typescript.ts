/** The TypeScript examples, with the calls their tests make. */
import type { Example } from './types.ts';

const greeting: Example = {
  id: 'greeting',
  title: { zh: '打招呼', en: 'Greetings' },
  code: `type Guest = { name: string; excited?: boolean };

function greet(guest: Guest): string {
  const mark = guest.excited ? '!' : '.';
  return \`Hello, \${guest.name}\${mark}\`;
}

const guests: Guest[] = [{ name: 'Ada', excited: true }, { name: 'Linus' }];

for (const guest of guests) {
  console.log(greet(guest));
}
`,
  logs: ['Hello, Ada!', 'Hello, Linus.'],
  cases: [
    {
      call: 'greet',
      args: [{ name: 'World', excited: true }],
      expect: { returns: 'Hello, World!' },
    },
    { call: 'greet', args: [{ name: '' }], expect: { returns: 'Hello, .' } },
  ],
};

const cart: Example = {
  id: 'cart',
  title: { zh: '优惠券结算', en: 'Checkout with coupons' },
  code: `export interface CartItem {
  name: string;
  price: number;
  qty: number;
}

export type Coupon = { kind: 'percent'; value: number } | { kind: 'fixed'; value: number };

export function subtotal(items: CartItem[]): number {
  return items.reduce((sum, item) => sum + item.price * item.qty, 0);
}

export function applyCoupon(total: number, coupon?: Coupon): number {
  if (!coupon) return total;
  if (coupon.kind === 'percent') return total - (total * coupon.value) / 100;
  return Math.max(0, total - coupon.value);
}

export function checkout(items: CartItem[], coupon?: Coupon): number {
  const total = applyCoupon(subtotal(items), coupon);
  return Math.round(total * 100) / 100;
}
`,
  cases: [
    { call: 'subtotal', args: [[]], expect: { returns: 0 } },
    {
      call: 'subtotal',
      args: [
        [
          { name: 'tea', price: 12, qty: 2 },
          { name: 'cup', price: 3.5, qty: 1 },
        ],
      ],
      expect: { returns: 27.5 },
    },
    { call: 'applyCoupon', args: [80, { kind: 'percent', value: 25 }], expect: { returns: 60 } },
    { call: 'applyCoupon', args: [8, { kind: 'fixed', value: 10 }], expect: { returns: 0 } },
    { call: 'applyCoupon', args: [8], expect: { returns: 8 } },
    {
      call: 'checkout',
      args: [[{ name: 'pen', price: 1.99, qty: 3 }], { kind: 'percent', value: 10 }],
      expect: { returns: 5.37 },
    },
  ],
};

const orders: Example = {
  id: 'orders',
  title: { zh: '订单流转', en: 'Order workflow' },
  code: `export enum Status {
  Pending,
  Paid,
  Shipped,
  Cancelled,
}

const NEXT: Record<Status, Status[]> = {
  [Status.Pending]: [Status.Paid, Status.Cancelled],
  [Status.Paid]: [Status.Shipped, Status.Cancelled],
  [Status.Shipped]: [],
  [Status.Cancelled]: [],
};

export function canMove(from: Status, to: Status): boolean {
  return NEXT[from].includes(to);
}

export function describe(status: Status): string {
  return Status[status].toLowerCase();
}
`,
  cases: [
    { call: 'canMove', args: [0, 1], expect: { returns: true } },
    { call: 'canMove', args: [2, 3], expect: { returns: false } },
    { call: 'describe', args: [2], expect: { returns: 'shipped' } },
    { call: 'describe', args: [9], expect: { throws: 'TypeError' } },
  ],
};

const cache: Example = {
  id: 'lru-cache',
  title: { zh: 'LRU 缓存', en: 'LRU cache' },
  code: `export class LruCache<K, V> {
  private readonly entries = new Map<K, V>();

  constructor(private readonly capacity: number) {}

  get(key: K): V | undefined {
    const value = this.entries.get(key);
    if (value === undefined) return undefined;
    this.entries.delete(key);
    this.entries.set(key, value);
    return value;
  }

  set(key: K, value: V): void {
    this.entries.delete(key);
    this.entries.set(key, value);
    if (this.entries.size > this.capacity) {
      const oldest = this.entries.keys().next().value as K;
      this.entries.delete(oldest);
    }
  }

  keys(): K[] {
    return [...this.entries.keys()];
  }
}

export function visit(capacity: number, pages: string[]): string[] {
  const cache = new LruCache<string, number>(capacity);
  pages.forEach((page, i) => {
    if (cache.get(page) === undefined) cache.set(page, i);
  });
  return cache.keys();
}
`,
  cases: [
    { call: 'visit', args: [2, ['a', 'b', 'c']], expect: { returns: ['b', 'c'] } },
    { call: 'visit', args: [2, ['a', 'b', 'a', 'c']], expect: { returns: ['a', 'c'] } },
    { call: 'visit', args: [3, []], expect: { returns: [] } },
  ],
};

/** In menu order. */
export const TYPESCRIPT_EXAMPLES: readonly Example[] = [greeting, cart, orders, cache];
