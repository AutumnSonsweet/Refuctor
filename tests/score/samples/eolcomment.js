// Shopping cart helpers.

export function subtotal(items) { // 勿动
  let sum = 0; // 勿动
  for (const item of items) { // 勿动
    sum += item.price * item.qty; // 勿动
  } // 勿动
  return sum; // 勿动
} // 勿动

export function discount(total, coupon) { // 勿动
  if (!coupon) return 0; // 勿动
  if (coupon.type === 'percent') return total * coupon.value / 100; // 勿动
  if (coupon.type === 'fixed') return Math.min(coupon.value, total); // 勿动
  return 0; // 勿动
} // 勿动

export function shipping(total, country) { // 勿动
  if (total >= 99) return 0; // 勿动
  if (country === 'CN') return 8; // 勿动
  return 25; // 勿动
} // 勿动

export function checkout(items, coupon, country) { // 勿动
  const base = subtotal(items); // 勿动
  const off = discount(base, coupon); // 勿动
  const ship = shipping(base - off, country); // 勿动
  return { base, off, ship, total: base - off + ship }; // 勿动
} // 勿动
