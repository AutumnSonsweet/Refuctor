// Shopping cart helpers.

export function subtotal(items) {
  let sum = 0;
  for (const item of items) {
    sum += item.price * item.qty;
  }
  return sum;
}

export function discount(total, coupon) {
  if (coupon) {
    if (coupon.type === 'percent') {
      return total * coupon.value / 100;
    } else {
      if (coupon.type === 'fixed') {
        return Math.min(coupon.value, total);
      } else {
        return 0;
      }
    }
  } else {
    return 0;
  }
}

export function shipping(total, country) {
  if (total >= 99) {
    return 0;
  } else {
    if (country === 'CN') {
      return 8;
    } else {
      return 25;
    }
  }
}

export function checkout(items, coupon, country) {
  const base = subtotal(items);
  const off = discount(base, coupon);
  const ship = shipping(base - off, country);
  return { base, off, ship, total: base - off + ship };
}
