// Raw shares are integers, NAV and close are yuan, turnover is yuan.
// Round only for rendering. An incomplete basket must never look like a zero flow.
const total = values => values.every(Number.isFinite) ? values.reduce((s, x) => s + x, 0) : null;
const change = (a, b) => a > 0 && b > 0 ? (a / b - 1) * 100 : null;
export const unusualRatio = 2;

export function measure({ code, shares, previous, nav, close, prevClose, amount, prior }) {
  const delta = shares > 0 && previous > 0 ? shares - previous : null;
  const mean = prior.length === 20 && prior.every(x => x > 0) ? total(prior) / 20 : null;
  const ratio = amount > 0 && mean > 0 ? amount / mean : null;
  return {
    code, shares, delta, nav, close,
    flow: delta != null && nav > 0 ? delta * nav / 1e8 : null,
    pricePct: change(close, prevClose), premium: change(close, nav),
    turnover: amount > 0 ? amount / 1e8 : null, ratio,
    unusual: ratio == null ? null : ratio >= unusualRatio,
  };
}

export function summarize(rows) {
  const complete = rows.every(r => r.delta != null);
  const leaders = complete ? rows.filter(r => r.delta > 0)
    .sort((a, b) => b.delta - a.delta || a.code.localeCompare(b.code)).slice(0, 3) : [];
  const rest = rows.filter(r => !leaders.includes(r));
  const count = sign => complete ? rows.filter(r => Math.sign(r.delta) === sign).length : null;
  return {
    shares: total(rows.map(r => r.shares)), delta: total(rows.map(r => r.delta)),
    flow: total(rows.map(r => r.flow)), priced: rows.filter(r => r.flow != null).length,
    up: count(1), flat: count(0), down: count(-1),
    top: complete ? leaders.map(r => r.code) : null,
    residual: complete ? total(rest.map(r => r.flow)) : null,
    residualDelta: complete ? total(rest.map(r => r.delta)) : null,
  };
}

export function buildMonitor(daily, etfs, market) {
  const dates = daily.dates.slice(-80);
  const offset = daily.dates.length - dates.length;
  const at = new Map(market.dates.map((d, i) => [d, i]));
  const get = (field, code, i) => market[field][code]?.[at.get(dates[i])] ?? null;
  const samples = (list, broad) => {
    const share = (c, i) => broad ? daily.shares[c][offset + i] : get('shares', c, i);
    const close = (c, i) => broad ? daily.prices[c][offset + i] : get('prices', c, i);
    const days = dates.slice(20).map((date, n) => {
      const i = n + 20;
      const rows = list.map(({ code }) => measure({
        code, shares: share(code, i), previous: share(code, i - 1),
        nav: get('nav', code, i), close: close(code, i), prevClose: close(code, i - 1),
        amount: get('amount', code, i),
        prior: Array.from({ length: 20 }, (_, k) => get('amount', code, n + k)),
      }));
      return { date, ...summarize(rows), rows };
    });
    return {
      names: Object.fromEntries(list.map(e => [e.code, e.name])),
      base: Object.fromEntries(list.map(e => [e.code, share(e.code, 19)])), days,
    };
  };
  return {
    baseDate: dates[19], unusualRatio,
    indices: market.indices.map(({ code, name }) => ({
      code, name, closes: dates.slice(19).map((_, n) => get('prices', code, n + 19)),
    })),
    broad: samples(etfs, true), chips: samples(market.chips, false),
  };
}
