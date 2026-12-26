// Pure functions shared by Node's static build, the browser and the offline edition.
// Amounts in the source archive are yuan. Flows and net assets below are in 100m yuan.
export const unusualRatio = 2;
export const total = xs => xs.every(Number.isFinite) ? xs.reduce((s, x) => s + x, 0) : null;
const mean = xs => xs.length && total(xs) != null ? total(xs) / xs.length : null;
const change = (a, b) => a > 0 && b > 0 ? (a / b - 1) * 100 : null;
const rateOf = (value, base) => value != null && base > 0 ? value / base * 100 : null;
export const families = {
  '沪深300': ['510300','510310','510330','159919'], '中证500': ['510500','512500','159922'],
  '中证1000': ['512100','159845','560010','159629'], '创业板': ['159915','159952','159977'],
  '科创50': ['588050','588080'], '上证50': ['510050','510100'],
  '国证芯片': ['159995','159813','159801'], '科创芯片': ['588200','588290'],
};
export const familyOf = code => Object.keys(families).find(k => families[k].includes(code)) || '其他';

export function measure({ code, shares, previous, nav, close, prevClose, amount, prior,
  factor = 1, priceFactor = 1, cash = 0, previousNav }) {
  const delta = shares > 0 && previous > 0 ? shares - previous * factor : null;
  const average = prior.length === 20 && prior.every(x => x > 0) ? mean(prior) : null;
  const ratio = amount > 0 && average > 0 ? amount / average : null;
  const flow = delta != null && nav > 0 ? delta * nav / 1e8 : null;
  const assets = previous > 0 && previousNav > 0 ? previous * previousNav / 1e8 : null;
  return {
    code, shares, delta, nav, close, flow, assets, rate: rateOf(flow, assets),
    // At the record date NAV has already been converted, while the close is still cum-rights.
    pricePct: change(close > 0 ? close + cash : null, prevClose / priceFactor),
    premium: change(close / factor, nav),
    turnover: amount > 0 ? amount / 1e8 : null, ratio,
    unusual: ratio == null ? null : ratio >= unusualRatio,
  };
}

export function leaders(rows, method = 'absolute') {
  const field = method === 'shares' ? 'delta' : 'flow';
  if (!rows.every(r => Number.isFinite(r[field]))) return null;
  const score = r => method === 'absolute' ? Math.abs(r.flow) : r[field];
  return rows.filter(r => score(r) > 0).sort((a, b) => score(b) - score(a) ||
    a.code.localeCompare(b.code)).slice(0, 3).map(r => r.code);
}
export function summarize(rows, method = 'absolute', fixed) {
  const complete = rows.every(r => r.delta != null);
  const top = method === 'fixed' ? fixed : leaders(rows, method);
  const rest = rows.filter(r => !top?.includes(r.code));
  const count = sign => complete ? rows.filter(r => Math.sign(r.delta) === sign).length : null;
  return {
    shares: total(rows.map(r => r.shares)), delta: total(rows.map(r => r.delta)),
    flow: total(rows.map(r => r.flow)), priced: rows.filter(r => r.flow != null).length,
    up: count(1), flat: count(0), down: count(-1), top,
    residual: top ? total(rest.map(r => r.flow)) : null,
    residualDelta: top ? total(rest.map(r => r.delta)) : null,
  };
}

// Factors map a raw share to units at the anchor, in either time direction.
export function unitFactor(events, date, anchor, key = 'date') {
  return events.reduce((f, e) => f * (date < e[key] ? e.factor : 1) / (anchor < e[key] ? e.factor : 1), 1);
}

export function tape(raw, end) {
  const { daily, research, actions } = raw;
  const dates = daily.dates.slice(0, end + 1);
  const funds = {};
  for (const [code, src] of Object.entries(research.funds)) {
    const shares = daily.shares[code] || src.shares;
    const prices = daily.prices[code] || src.close;
    const events = actions.splits.filter(e => e.code === code && e.date <= dates.at(-1));
    const dividends = actions.dividends.filter(e => e.code === code && e.ex <= dates.at(-1));
    const anchor = !daily.shares[code] || dates.at(-1) < raw.meta.h0_as_of ? dates.at(-1) : raw.meta.h0_as_of;
    let reinvest = 1, streak = 0;
    funds[code] = dates.map((date, i) => {
      const close = prices[i], cash = dividends.find(e => e.ex === date)?.cash || 0;
      const factor = events.find(e => e.date === date)?.factor || 1;
      const priceFactor = events.find(e => e.ex === date)?.factor || 1;
      const row = measure({
        code, shares: shares[i], previous: shares[i-1], nav: src.nav[i], previousNav: src.nav[i-1],
        close, prevClose: prices[i-1], amount: src.amount[i], prior: src.amount.slice(Math.max(i-20,0),i),
        factor, priceFactor, cash,
      });
      const sign = Math.sign(row.delta);
      streak = sign && sign === Math.sign(streak) ? streak + sign : sign;
      if (cash && close > 0) reinvest *= 1 + cash / close;
      const price = close > 0 ? close / unitFactor(events, date, anchor, 'ex') : null;
      return { ...row, date, factor, priceFactor, cash, price, wealth: price && price * reinvest,
        comparable: shares[i] > 0 ? shares[i] * unitFactor(events, date, anchor) : null,
        streak: row.delta == null ? null : streak, tail: src.tail?.[date] ?? null };
    });
  }
  return { funds, dates, research, end, broad: Object.keys(daily.shares), chips: raw.chips.map(r => r.code) };
}

export function basket(t, codes, n, end = t.end) {
  if (end < n || n < 1 || !codes.length) return null;
  const rows = codes.map(code => {
    const list = t.funds[code].slice(end-n+1,end+1);
    const flow = total(list.map(r => r.flow));
    const turnover = total(list.map(r => r.turnover));
    const assets = list[0].assets;
    const pct = list.every(r => r.pricePct != null) ?
      (list.reduce((v, r) => v * (1 + r.pricePct / 100), 1) - 1) * 100 : null;
    return { code, flow, assets, rate: rateOf(flow, assets), turnover, pct };
  });
  const flow = total(rows.map(r => r.flow)), assets = total(rows.map(r => r.assets));
  const turnover = total(rows.map(r => r.turnover));
  const pos = rows.filter(r => r.flow > 0).map(r => r.flow).sort((a,b) => b-a);
  const gross = total(pos), rates = rows.map(r => r.rate).sort((a,b) => a-b);
  const complete = flow != null;
  const half = rows.length / 2;
  return { rows, assets, flow, turnover, rate: rateOf(flow, assets),
    intensity: rateOf(flow, turnover), up: complete ? pos.length : null,
    median: rates.every(Number.isFinite) ? mean([rates[Math.ceil(half)-1], rates[Math.floor(half)]]) : null,
    cr3: complete && gross ? total(pos.slice(0,3)) / gross * 100 : null,
    hhi: complete && gross ? total(pos.map(v => (v/gross)**2)) : null };
}

export function exclude(days, method) {
  const period = days[0].rows.map((r,j) => ({code: r.code, flow: total(days.map(d => d.rows[j].flow))}));
  const fixed = leaders(period, 'positive');
  return days.map(d => ({ ...d, ...summarize(d.rows, method, fixed) }));
}

const rank = (x, xs) => Number.isFinite(x) && xs.length === 250 && xs.every(Number.isFinite) ?
  xs.filter(v => v <= x).length / xs.length * 100 : null;
export function risk(list) {
  const r = list.at(-1), history = list.slice(-251,-1);
  const amounts = history.map(x => x.turnover);
  const volumeRank = rank(r.turnover, amounts);
  const redemption = r.flow < 0 ? rank(-r.flow, history.map(x => x.flow == null ? null : -x.flow)) : null;
  const discount = r.premium < 0 ? rank(-r.premium, history.map(x => x.premium == null ? null : -x.premium)) : null;
  const logs = amounts.map(Math.log), avg = mean(logs);
  const sd = avg == null ? null : Math.sqrt(mean(logs.map(x => (x-avg)**2)));
  const z = volumeRank != null && sd > 0 ? (Math.log(r.turnover)-avg)/sd : null;
  const prior = history.slice(-20).map(x => x.tail);
  const tailMean = prior.length === 20 ? mean(prior) : null;
  return { volumeRank, z, discount, redemption,
    tailDiff: r.tail != null && tailMean != null ? r.tail - tailMean : null,
    alert: r.unusual && r.flow < 0 && r.premium < 0 };
}

export function penetration(t, codes, stock, n) {
  let amount = 0, known = 0, funds = 0, oldest = null, latest = null;
  if (t.end < n) return null;
  for (const c of codes) {
    const disclosures = Object.entries(t.research.reports[c] || {}).sort(([a],[b]) => b.localeCompare(a));
    let seen = false;
    for (const r of t.funds[c].slice(-n)) {
      const item = disclosures.find(([,v]) => v.quarter?.[0] <= r.date);
      const weight = item?.[1].weights?.[stock];
      if (weight == null || r.flow == null) continue;
      amount += r.flow * weight / 100;
      known++; seen = true;
      if (!oldest || item[0] < oldest) oldest = item[0];
      if (!latest || item[1].quarter[0] > latest) latest = item[1].quarter[0];
    }
    if (seen) funds++;
  }
  return { amount: known ? amount : null, known, possible: n*codes.length, funds, oldest, latest };
}

// Signal is observed after close. The first eligible trade is the next session's open.
// The investable leg is 510300, with 510500 as a relative-return reference.
export function eventStudy(t, { threshold = 3, percentile = 95, cost = 5, segment = 'all', lag = 1 } = {}) {
  const codes = families['沪深300'];
  const volume = t.dates.map((_,i) => total(codes.map(c => t.funds[c][i].turnover)));
  const signals = [];
  let blocked = -1;
  const split = '2026-01-01';
  for (let i = 250; i <= t.end; i++) {
    if (i <= blocked || (segment === 'out' && t.dates[i] < split) || (segment === 'in' && t.dates[i] >= split)) continue;
    if (![i-2,i-1,i].every(j => total(codes.map(c => t.funds[c][j].flow)) < 0)) continue;
    const rate = basket(t,codes,3,i).rate, p = rank(volume[i], volume.slice(i-250,i));
    if (rate == null || rate >= -threshold || p == null || p < percentile) continue;
    signals.push(i);
    blocked = i + 19; // Entry lag is constant, so entries must be at least 20 sessions apart.
  }
  const leg = (code, start, n) => {
    const row = t.funds[code][start], open = t.research.funds[code].open[start];
    if (!(open > 0 && row.close > 0)) return null;
    let value = row.close/open;
    const path = [value];
    for (const r of t.funds[code].slice(start+1,start+n)) {
      if (r.pricePct == null) return null;
      value *= 1 + r.pricePct / 100; path.push(value);
    }
    return path;
  };
  const results = [1,5,10,20].map(n => {
    const events = [];
    for (const i of signals) {
      const start = i + lag, end = start + n - 1;
      if (end > t.end || (segment === 'in' && t.dates[end] >= split)) continue;
      const path = leg('510300',start,n), base = leg('510500',start,n);
      if (!path || !base) continue;
      const value = (path.at(-1)-1)*100 - 2*cost/100;
      events.push({ date:t.dates[i], entry:t.dates[start], exit:t.dates[end], value,
        excess: value - (base.at(-1)-1)*100, adverse: Math.min(0,(Math.min(...path)-1)*100) });
    }
    const size = events.length, win = size ? events.filter(e => e.value > 0).length/size : null;
    const a = size ? 1.96**2/size : 0;
    const ci = size ? [-1,1].map(s => 100*(win+a/2+s*Math.sqrt(a*win*(1-win)+a*a/4))/(1+a)) : null;
    return { n, events, win: size ? win * 100 : null, ci,
      value: mean(events.map(e => e.value)), excess: mean(events.map(e => e.excess)),
      adverse: size ? Math.min(...events.map(e => e.adverse)) : null };
  });
  return { signals: signals.map(i => t.dates[i]), results };
}

export function monitorAt(raw, t) {
  const first = Math.max(0,t.end-60);
  const samples = list => ({
    names: Object.fromEntries(list.map(e => [e.code, e.name])),
    base: Object.fromEntries(list.map(e => [e.code, t.funds[e.code][first].comparable])),
    days: t.dates.slice(first+1).map((date,i) => {
      const rows = list.map(e => t.funds[e.code][first+1+i]);
      return {date, ...summarize(rows), rows};
    }),
  });
  return {
    baseDate: t.dates[first], unusualRatio,
    indices: raw.indices.map(({code,name}) => ({code, name, closes: t.dates.slice(first).map((_,i) =>
      raw.research.indices[code]?.[first+i] ?? null)})),
    broad: samples(raw.etfSrc.etfs), chips: samples(raw.chips),
  };
}

// Match on information available BEFORE the comparison interval.
// Control liquidity is a proxy (daily volume × closing price) in the initial archive.
export function matchedPeer(t, name, n) {
  const start = t.end - n;
  if (start < 19) return null;
  const stats = code => {
    const r = t.funds[code][start];
    const size = r.shares * r.nav / 1e8;
    const amount = mean(t.funds[code].slice(start-19,start+1).map(d => d.turnover));
    return size > 0 && amount > 0 ? {code, size, amount} : null;
  };
  const group = families[name].map(stats);
  if (group.some(r => !r)) return null;
  const size = mean(group.map(r => r.size)), amount = mean(group.map(r => r.amount));
  const candidates = Object.entries(t.research.controls)
    .filter(([,c]) => c.group === name && c.report[0] <= t.dates[start])
    .map(([code]) => stats(code)).filter(Boolean);
  const distance = c => Math.hypot(Math.log(c.size/size),Math.log(c.amount/amount));
  const best = candidates.sort((a,b) => distance(a)-distance(b))[0];
  if (!best) return null;
  return {...best, sizeRatio: best.size/size, liquidityRatio: best.amount/amount,
    rate: basket(t,[best.code],n).rate};
}
