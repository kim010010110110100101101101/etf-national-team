import { tape, monitorAt } from './finance.js?v=20261226-6';
import { marginHistory } from './margin.js?v=20261226-10';
const r1 = (x) => Math.round(x * 10) / 10;
const r2 = (x) => Math.round(x * 100) / 100;
const r4 = (x) => Math.round(x * 10000) / 10000;
const sum = (a) => a.reduce((x, y) => x + y, 0);


export function makeView(raw, asOf) {
  const { meta, daily, etfSrc, reports, snapSrc, constraintsSrc, research, actions } = raw;
  const end = daily.dates.indexOf(asOf);
  if (end < 1) throw Error('Invalid as-of date');
  const t = tape(raw, end);
  const etfs = etfSrc.etfs.map((e) => ({ ...e, h0_yi: e.h0 / 1e8 }));
  const codes = etfs.map((e) => e.code);
  const dates = t.dates;
  const nd = dates.length;
  const latest = dates[nd - 1];
  const at = new Map(dates.map((d, i) => [d, i]));
  if (new Set(dates).size !== nd) throw new Error('duplicate dates');
  for (const c of codes) {
    if (daily.shares[c].length < nd || daily.prices[c].length < nd) throw new Error('series length ' + c);
    if (daily.shares[c].some((x) => !(x > 0)) || daily.prices[c].some((x) => !(x > 0))) throw new Error('bad value ' + c);
  }
  const shareYi = {}; const price = {};
  for (const c of codes) {
    shareYi[c] = daily.shares[c].map((x) => x / 1e8);
    price[c] = daily.prices[c];
  }
  const adjusted = new Array(nd).fill(0), wealth = new Array(nd).fill(0);
  const S = new Array(nd).fill(0), V = new Array(nd).fill(0);
  for (const e of etfs) for (let i = 0; i < nd; i++) {
    S[i] += shareYi[e.code][i];
    const row = t.funds[e.code][i];
    adjusted[i] += row.comparable / 1e8;
    V[i] += e.h0_yi * row.price;
    wealth[i] += e.h0_yi * row.wealth;
  }

  function upperBound(arr, v) { let lo = 0, hi = arr.length; while (lo < hi) { const m = (lo + hi) >> 1; if (arr[m] <= v) lo = m + 1; else hi = m; } return lo; }
  function addMonths(dateStr, n) {
    const [y, m, d] = dateStr.split('-').map(Number);
    const dt = new Date(Date.UTC(y, m - 1 + n, 1));
    const lastDay = new Date(Date.UTC(y, m + n, 0)).getUTCDate();
    dt.setUTCDate(Math.min(d, lastDay));
    return dt.toISOString().slice(0, 10);
  }
  function endOfMonth(ym) {
    const [y, m] = ym.split('-').map(Number);
    return new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
  }
  function isoWeek(dateStr) {
    const d = new Date(dateStr + 'T00:00:00Z');
    const day = (d.getUTCDay() + 6) % 7;
    d.setUTCDate(d.getUTCDate() - day + 3);
    const y = d.getUTCFullYear();
    const jan1 = new Date(Date.UTC(y, 0, 1));
    const w = Math.ceil((((d - jan1) / 86400000) + 1) / 7);
    return `${y}-W${String(w).padStart(2, '0')}`;
  }
  function quarterOf(dateStr) { const [y, m] = dateStr.split('-').map(Number); return `${y}Q${Math.floor((m - 1) / 3) + 1}`; }
  function quarterEndKey(q) { const y = Number(q.slice(0, 4)); const no = Number(q.slice(5)); const m = no * 3; return endOfMonth(`${y}-${String(m).padStart(2, '0')}`); }

  // contiguous groups of common trading dates
  function makeGroups(keyFn, labelFn, partialFn) {
    const out = []; let cur = null;
    for (let i = 0; i < nd; i++) {
      const k = keyFn(dates[i]);
      if (!cur || cur.key !== k) { cur = { key: k, i0: i, i1: i, n: 0 }; out.push(cur); }
      cur.i1 = i; cur.n++;
    }
    return out.map((g) => {
      const h = { ...g, start: dates[g.i0], end: dates[g.i1], label: labelFn(g) };
      h.partial = partialFn ? partialFn(h) : false;
      return h;
    });
  }
  const gday = makeGroups((d) => d, (g) => g.key.slice(5));
  const gweek = makeGroups(isoWeek, (g) => g.key);
  const gmonth = makeGroups((d) => d.slice(0, 7), (g) => g.key, (g) => g.i1 === nd - 1 && g.end < endOfMonth(g.key));
  const gquarter = makeGroups(quarterOf, (g) => g.key, (g) => g.i1 === nd - 1 && g.end < quarterEndKey(g.key));

  // report calibration: match the last common trading date <= report date
  const reportDates = [...new Set(reports.dates)].sort();
  function published(date, key = 'quarter', list = codes) {
    const dates = list.map(c => research.reports[c]?.[date]?.[key]?.[0]);
    return dates.every(Boolean) ? dates.sort().at(-1) : null;
  }
  const h0Date = published(meta.h0_as_of, 'holders');
  const visible = !!h0Date && h0Date <= latest;
  const calByMatch = new Map();
  const calibrationRows = [];
  for (const qd of reportDates) {
    // Do not attach a report whose quarter-end is far beyond the latest traded date.
    const release = published(qd);
    if (!release || release > latest || qd > latest) continue;
    const i = upperBound(dates, qd) - 1;
    const md = dates[i];
    const rep = reports.by_date[qd];
    if (!rep || codes.some((c) => !rep[c])) continue;
    const reportTotal = sum(codes.map((c) => rep[c][0]));
    const listedTotal = S[i];
    const diffs = {};
    for (const c of codes) {
      const dd = r2(rep[c][0] - shareYi[c][i]);
      if (Math.abs(dd) >= 0.01) diffs[c] = dd;
    }
    const row = {
      quarter: quarterOf(qd), reportDate: qd, matchDate: md,
      reportTotal: r2(reportTotal), listedTotal: r2(listedTotal),
      diff: r2(reportTotal - listedTotal), diffPct: r4((reportTotal - listedTotal) / listedTotal * 100),
      published: release, status: 'calibrated', fundDiffs: diffs,
    };
    calibrationRows.push(row);
    calByMatch.set(md, row);
  }

  // attach calibration to any period ending at a report match date (esp. quarter)
  function attachCal(g, code) {
    const c = calByMatch.get(g.end);
    if (!c) return null;
    if (code) {
      const rep = reports.by_date[c.reportDate][code];
      const listed = shareYi[code][g.i1];
      if (!rep) return null;
      return { report: r2(rep[0]), listed: r2(listed), diff: r2(rep[0] - listed), date: c.reportDate, matchDate: c.matchDate };
    }
    return { report: c.reportTotal, listed: c.listedTotal, diff: c.diff, date: c.reportDate, matchDate: c.matchDate };
  }

  function buildSeries(code = null) {
    const getS = i => code ? t.funds[code][i].comparable / 1e8 : adjusted[i];
    const getRaw = i => code ? shareYi[code][i] : S[i];
    const h0 = etfs.find(e => e.code === code)?.h0_yi;
    const getV = i => code ? h0 * t.funds[code][i].price : V[i];
    const getWealth = i => code ? h0 * t.funds[code][i].wealth : wealth[i];
    const tr = i => getWealth(i)/getWealth(0)*100;
    const events = actions.splits.filter(e => code ? e.code === code : codes.includes(e.code));
    const dividends = actions.dividends.filter(e => code ? e.code === code : codes.includes(e.code));
    const out = {};
    for (const [f, groups] of [['day', gday], ['week', gweek], ['month', gmonth], ['quarter', gquarter]]) {
      const arr = groups.map((g) => {
        const s = r2(getS(g.i1));
        const v = r1(getV(g.i1));
        const o = { t: g.end, a: g.start, l: g.label, s, raw: r2(getRaw(g.i1)),
          v: visible ? v : null, tr: visible ? r2(tr(g.i1)) : null, n: g.n };
        if (code) {
          o.close = price[code][g.i1];
          o.adjustedClose = r4(t.funds[code][g.i1].price);
        }
        const inside = date => date >= g.start && date <= g.end;
        const marks = events.filter(e => inside(e.date) || inside(e.ex)).map(e => e.code + (e.factor > 1 ? ' 拆分' : ' 合并') + ' ×' + e.factor);
        const cash = dividends.filter(e => inside(e.ex));
        if (cash.length) marks.push(code ? '每份派息 ' + r4(sum(cash.map(e => e.cash))) + ' 元' : cash.length + ' 次派息');
        if (marks.length) o.events = marks;
        if (f === 'week' || f === 'month' || f === 'quarter') { if (g.start !== g.end) o.a = g.start; }
        if (f === 'month' || f === 'quarter') o.partial = !!g.partial;
        if (f === 'quarter') {
          const cal = attachCal(g, code);
          if (cal) o.cal = cal;
        }
        return o;
      });
      for (let i = 0; i < arr.length; i++) {
        if (i === 0) { arr[i].ds = null; arr[i].dv = null; arr[i].dp = null; }
        else {
          const a = groups[i - 1].i1, b = groups[i].i1;
          const dv = getV(b) - getV(a);
          // Round share deltas in integer units first, including half-cent values.
          const ds = Math.round(getS(b) * 1e8) - Math.round(getS(a) * 1e8);
          arr[i].ds = Math.sign(ds) * Math.round(Math.abs(ds) / 1e6) / 100;
          arr[i].draw = r2(getRaw(b) - getRaw(a));
          arr[i].dtr = visible ? r2(tr(b) - tr(a)) : null;
          arr[i].dv = visible ? r1(dv) : null;
          arr[i].dp = visible && getV(a) ? r2(dv / getV(a) * 100) : null;
        }
      }
      out[f] = arr;
    }
    return out;
  }
  const aggSeriesAll = buildSeries();

  function windowStart(end) {
    const longStart = [meta.display_start, addMonths(end, -36)].sort().pop();
    return { day:addMonths(end,-3), week:addMonths(end,-12), month:longStart, quarter:longStart };
  }
  const cut = windowStart(latest);
  const windows = {};
  const periods = {};
  for (const f of ['day', 'week', 'month', 'quarter']) {
    const src = aggSeriesAll[f];
    const arr = src.filter((p) => p.t >= cut[f] && p.t >= meta.display_start);
    if (!arr.length) throw Error('No observations for ' + f);
    windows[f] = {
      label: f === 'day' ? '最近3个月' : f === 'week' ? '最近1年' : '最近3年',
      cutoff: cut[f], start: arr[0].a, end: arr[arr.length - 1].t, count: arr.length,
      firstPeriod: arr[0].l, lastPeriod: arr[arr.length - 1].l,
    };
    periods[f] = arr;
  }
  // A new quarter can start before the previous report is available.
  for (const q of periods.quarter.filter(p => !p.cal)) {
    calibrationRows.push({ quarter: q.l, reportDate: quarterEndKey(q.l), matchDate: q.t, reportTotal: null, listedTotal: q.raw, diff: null, diffPct: null, status: 'pending', fundDiffs: {} });
  }
  calibrationRows.sort((a, b) => a.reportDate.localeCompare(b.reportDate));

  // snapshots of disclosed H0 (top holders snapshots; all 22 have data on these 4 dates)
  const snapshots = snapSrc.dates.filter(sd => {
    const release = published(sd, 'holders');
    return release && release <= latest;
  }).map((sd) => {
    const i = upperBound(dates, sd) - 1; const md = dates[i];
    const h0 = sum(codes.map((c) => snapSrc.h0_by_date[sd][c] / 1e8));
    const val = sum(codes.map((c) => snapSrc.h0_by_date[sd][c] / 1e8 * price[c][i]));
    return { date: sd, published: published(sd, "holders"), matchDate: md, h0: r2(h0), value: r1(val), listedShare: r2(S[i]), ratioPct: r2(h0 / S[i] * 100) };
  });

  const last = nd - 1;
  const h0Total = sum(etfs.map((e) => e.h0_yi));
  const lastReport = calibrationRows.filter((r) => r.status === 'calibrated').slice(-1)[0] || null;

  // latest per-ETF snapshot, sorted by H0 value
  const etfList = etfs.map((e) => {
    const i = last;
    const hv = e.h0_yi * t.funds[e.code][i].price;
    return {
      code: e.code, name: e.name, shortName: e.short_name, exchange: e.exchange,
      h0: visible ? r2(e.h0_yi) : null, h0Ratio: visible ? e.h0_ratio : null, nAccounts: visible ? e.n_accounts : null,
      h0Value: visible ? r1(hv) : null, weight: visible ? r2(hv / V[i] * 100) : null,
      latestPrice: price[e.code][i], latestShare: r2(shareYi[e.code][i]),
      h0ToLatestPct: visible ? r2(hv / price[e.code][i] / shareYi[e.code][i] * 100) : null,
      dayDs: r2(t.funds[e.code][i].delta/1e8),
    };
  }).sort((a, b) => b.h0Value - a.h0Value);

  // constraints: numeric cast
  function numify(o) { const out = {}; for (const [k, v] of Object.entries(o)) out[k] = (v !== '' && !Number.isNaN(Number(v))) ? Number(v) : v; return out; }
  const qrows = constraintsSrc.quarters.flatMap(r => {
    const q = numify(r), date = q.report_date;
    const release = published(date, 'quarter', constraintsSrc.sample_codes);
    if (!visible || !release || release > latest) return [];
    const extra = constraintsSrc.extra;
    const rows = constraintsSrc.sample_codes.map(code => {
      const e = etfs.find(x => x.code === code);
      const h = e?.h0_yi ?? extra.h0, n = e?.n_accounts ?? extra.accounts;
      const listed = d => e ? t.funds[code][at.get(d)].comparable/1e8 : extra.listed[d];
      const base = listed(meta.h0_as_of), final = listed(date);
      const report = reports.by_date[date]?.[code]?.[0] ?? extra.reported[date];
      const cap = Math.min(h, n * .2 * report);
      return { code, cap, all: h + final - base, ratio: h * final / base, exception: code === '159629' };
    });
    const minimum13 = sum(rows.filter(r => !r.exception).map(r => etfs.find(e => e.code === r.code)?.h0_yi ?? extra.h0)) -
      sum(rows.filter(r => !r.exception).map(r => r.cap));
    return [{ ...q, rows, published: release, minimum13 }];
  });
  const drow = constraintsSrc.disclosures.filter(d => qrows.some(q => d.period === '2026' + q.quarter ||
    (q.quarter === 'Q2' && d.period === '2026H1'))).map(r => ({ ...r, end_shares:+r.end_shares, end_ratio_pct:+r.end_ratio_pct }));

  const out = {
    meta: {
      asOf: latest, h0Date: visible ? h0Date : null, generatedAt: raw.generatedAt, displayStart: meta.display_start, baselineDate: meta.baseline_date,
      h0AsOf: meta.h0_as_of, upstreamGeneratedAt: meta.upstream_generated_at, upstreamTradeDate: meta.upstream_trade_date,
      etfCount: etfs.length, h0Total: visible ? r2(h0Total) : null, h0Value: visible ? r1(V[last]) : null, listedShare: r2(S[last]),
      h0RatioOfListed: visible ? r2(h0Total / S[at.get(meta.h0_as_of)] * 100) : null,
      latestReport: lastReport, observations: nd, sourceNote: '22只宽基ETF；H0为2025年报汇金系合计（含专户）；日度为交易所/上市份额，季报为基金总份额（含场外）。'
    },
    windows, etfs: etfList, periods, calibrations: calibrationRows, snapshots,
    monitor: monitorAt(raw, t),
    margin: marginHistory({ archive:raw.margin, t, adjusted, windowStart, replay:end < daily.dates.length-1,
      groups:{ day:gday, week:gweek, month:gmonth, quarter:gquarter } }),
    constraints: { asOf: qrows.at(-1)?.report_date || null, sampleSize: constraintsSrc.sample_size, h0_14: visible ? constraintsSrc.h0_14 : null, quarters: qrows, disclosures: drow, sampleCodes: constraintsSrc.sample_codes },
  };

  const series = code => Object.fromEntries(Object.entries(buildSeries(code)).map(([f, arr]) =>
    [f, arr.filter(p => p.t >= cut[f] && p.t >= meta.display_start)]));
  return { out, series, t };
}
