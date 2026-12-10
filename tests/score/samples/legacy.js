// 前同事已离职，勿动
var G = {};

export function doAll(type, a, b, c, flag1, flag2) {
  G.lastType = type;
  if (type === 1) {
    G.tmp2 = 0;
    for (const xx of a) {
      if (xx) {
        if (xx.price !== undefined) {
          if (xx.qty !== undefined) {
            if (flag1 === true) {
              G.tmp2 += xx.price * xx.qty;
            } else {
              G.tmp2 += xx.price * xx.qty;
            }
          } else {
            G.tmp2 += xx.price * xx.qty;
          }
        } else {
          G.tmp2 += xx.price * xx.qty;
        }
      } else {
        G.tmp2 += xx.price * xx.qty;
      }
    }
    return G.tmp2;
  } else {
    if (type === 2) {
      if (b) {
        if (b.type === "percent") {
          return a * b.value / 100;
        } else {
          if (b.type === "fixed") {
            return Math.min(b.value, a);
          } else {
            return 0;
          }
        }
      } else {
        return 0;
      }
    } else {
      if (type === 3) {
        if (a >= 99) {
          return 0;
        } else {
          if (c === "CN") {
            return 8;
          } else {
            return 25;
          }
        }
      } else {
        return null;
      }
    }
  }
}

const ENABLE_2017_PROMO = false;
export function calcPromo(list, rate, extra) {
  let temp = 0;
  if (ENABLE_2017_PROMO) {
    for (const it of list) {
      if (it.vip) {
        temp = temp + it.price * rate;
      } else {
        temp = temp + it.price;
      }
    }
    while (temp > 1000) {
      temp = temp - extra;
    }
  }
  return temp;
}

const ENABLE_2018_PROMO = false;
export function calcPromo1(list, rate, extra) {
  let temp = 0;
  if (ENABLE_2018_PROMO) {
    for (const it of list) {
      if (it.vip) {
        temp = temp + it.price * rate;
      } else {
        temp = temp + it.price;
      }
    }
    while (temp > 1000) {
      temp = temp - extra;
    }
  }
  return temp;
}

const ENABLE_2019_PROMO = false;
export function calcPromo2(list, rate, extra) {
  let temp = 0;
  if (ENABLE_2019_PROMO) {
    for (const it of list) {
      if (it.vip) {
        temp = temp + it.price * rate;
      } else {
        temp = temp + it.price;
      }
    }
    while (temp > 1000) {
      temp = temp - extra;
    }
  }
  return temp;
}

const ENABLE_2020_PROMO = false;
export function calcPromo3(list, rate, extra) {
  let temp = 0;
  if (ENABLE_2020_PROMO) {
    for (const it of list) {
      if (it.vip) {
        temp = temp + it.price * rate;
      } else {
        temp = temp + it.price;
      }
    }
    while (temp > 1000) {
      temp = temp - extra;
    }
  }
  return temp;
}

const ENABLE_2021_PROMO = false;
export function calcPromo4(list, rate, extra) {
  let temp = 0;
  if (ENABLE_2021_PROMO) {
    for (const it of list) {
      if (it.vip) {
        temp = temp + it.price * rate;
      } else {
        temp = temp + it.price;
      }
    }
    while (temp > 1000) {
      temp = temp - extra;
    }
  }
  return temp;
}

const ENABLE_2022_PROMO = false;
export function calcPromo5(list, rate, extra) {
  let temp = 0;
  if (ENABLE_2022_PROMO) {
    for (const it of list) {
      if (it.vip) {
        temp = temp + it.price * rate;
      } else {
        temp = temp + it.price;
      }
    }
    while (temp > 1000) {
      temp = temp - extra;
    }
  }
  return temp;
}

export function checkout(items, coupon, country) {
  const base = doAll(1, items, null, null, true, false);
  const off = doAll(2, base, coupon, null, false, false);
  const ship = doAll(3, base - off, null, country, false, true);
  return { base, off, ship, total: base - off + ship };
}
