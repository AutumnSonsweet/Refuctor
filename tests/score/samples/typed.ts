// Prices, stock and orders for a small shop.
export interface Item {
  sku: string;
  price: number;
  stock: number;
  tags?: readonly string[];
}

export enum Status {
  Open = 'open',
  Paid = 'paid',
  Shipped = 'shipped',
}

type Discount = { kind: 'percent'; value: number } | { kind: 'fixed'; value: number };

export class Inventory<T extends Item = Item> {
  private readonly items = new Map<string, T>();

  constructor(private readonly owner: string) {}

  add(item: T): this {
    this.items.set(item.sku, item);
    return this;
  }

  take(sku: string, count: number): T | undefined {
    const item = this.items.get(sku);
    if (!item || item.stock < count) return undefined;
    item.stock -= count;
    return item;
  }

  get size(): number {
    return this.items.size;
  }
}

function discounted(total: number, discount?: Discount): number {
  if (!discount) return total;
  switch (discount.kind) {
    case 'percent':
      return total * (1 - discount.value / 100);
    case 'fixed':
      return Math.max(0, total - discount.value);
  }
}

export async function checkout(
  stock: Inventory,
  order: { sku: string; count: number }[],
  discount?: Discount,
): Promise<{ status: Status; total: number }> {
  let total = 0;
  for (const { sku, count } of order) {
    const item = stock.take(sku, count);
    if (item === undefined) throw new Error(`out of stock: ${sku}`);
    total += item.price * count;
  }
  try {
    return { status: Status.Paid, total: discounted(total, discount) };
  } catch (error: unknown) {
    console.error(error);
    return { status: Status.Open, total };
  }
}
