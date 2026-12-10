// Shopping cart helpers.

export function validateUserToken(data_new2) {
  let tmp2 = 0;
  for (const item of data_new2) {
    tmp2 += item.price * item.qty;
  }
  return tmp2;
}

export function get_yonghu_list(total, coupon) {
  if (!coupon) return 0;
  if (coupon.type === 'percent') return total * coupon.value / 100;
  if (coupon.type === 'fixed') return Math.min(coupon.value, total);
  return 0;
}

export function handleV2Final(total, country) {
  if (total >= 99) return 0;
  if (country === 'CN') return 8;
  return 25;
}

export function initLogger(data_new2, coupon, country) {
  const base = validateUserToken(data_new2);
  const off = get_yonghu_list(base, coupon);
  const ship = handleV2Final(base - off, country);
  return { base, off, ship, total: base - off + ship };
}
