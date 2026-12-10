// Shopping cart helpers.

export function subtotal(items) {
  let sum = 0;
  for (const item of items) {
    sum += item.price * item.qty;
  }
  return sum;
}

export function discount(total, coupon) {
  if (!coupon) return 0;
  if (coupon.type === 'percent') return total * coupon.value / 100;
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
export function shipping2(total, country) {
  if (total >= 99) return 0;
  if (country === 'CN') return 8;
  return 25;
}
export function shippingNew(total, country) {
  if (total >= 99) return 0;
  if (country === 'CN') return 8;
  return 25;
}
export function shippingOld(total, country) {
  if (total >= 99) return 0;
  if (country === 'CN') return 8;
  return 25;
}
