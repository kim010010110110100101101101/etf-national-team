#!/usr/bin/env node
// Build static JSON data for GitHub Pages. No server, no SQLite.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildMonitor } from './monitor.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SRC = path.join(ROOT, 'data/source');
const DOC = path.join(ROOT, 'docs/data');
const read = (f) => JSON.parse(fs.readFileSync(path.join(SRC, f), 'utf8'));
const r1 = (x) => Math.round(x * 10) / 10;
const r2 = (x) => Math.round(x * 100) / 100;
const r4 = (x) => Math.round(x * 10000) / 10000;
const sum = (a) => a.reduce((x, y) => x + y, 0);

const meta = read('meta.json');
const etfSrc = read('etfs.json');
const daily = read('daily.json');
const market = read('market.json');
const reports = read('reports.json');
const snapSrc = read('h0_snapshots.json');
const constraintsSrc = read('constraints.json');
const etfs = etfSrc.etfs.map((e) => ({ ...e, h0_yi: e.h0 / 1e8 }));
const codes = etfs.map((e) => e.code);
const dates = daily.dates;
const nd = dates.length;
const latest = dates[nd - 1];
const at = new Map(dates.map((d, i) => [d, i]));
if (new Set(dates).size !== nd) throw new Error('duplicate dates');
for (const c of codes) {
  if (daily.shares[c].length !== nd || daily.prices[c].length !== nd) throw new Error('series length ' + c);
  if (daily.shares[c].some((x) => !(x > 0)) || daily.prices[c].some((x) => !(x > 0))) throw new Error('bad value ' + c);
}
const shareYi = {}; const price = {};
for (const c of codes) {
  shareYi[c] = daily.shares[c].map((x) => x / 1e8);
  price[c] = daily.prices[c];
}
const S = new Array(nd).fill(0), V = new Array(nd).fill(0);
for (const e of etfs) for (let i = 0; i < nd; i++) {
  S[i] += shareYi[e.code][i];
  V[i] += e.h0_yi * price[e.code][i];
}

function upperBound(arr, v) { let lo = 0, hi = arr.length; while (lo < hi) { const m = (lo + hi) >> 1; if (arr[m] <= v) lo = m + 1; else hi = m; } return lo; }
function addMonths(dateStr, n) {
  const [y, m, d] = dateStr.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1 + n, 1));
  const lastDay = new Date(Date.UTC(y, m + n, 0)).getUTCDate();
  dt.setUTCDate(Math.min(d, lastDay));
  return dt.toISOString().slice(0, 10);
}
function endOfWeek(dateStr) {
  const d = new Date(dateStr + 'T00:00:00Z');
  const wd = (d.getUTCDay() + 6) % 7; // Mon=0 ... Sun=6
  d.setUTCDate(d.getUTCDate() + (6 - wd));
  return d.toISOString().slice(0, 10);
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
const calByMatch = new Map();
const calibrationRows = [];
for (const qd of reportDates) {
  // Do not attach a report whose quarter-end is far beyond the latest traded date.
  if ((Date.parse(qd) - Date.parse(latest)) / 86400000 > 7) continue;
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
    status: 'calibrated', fundDiffs: diffs,
  };
  calibrationRows.push(row);
  calByMatch.set(md, row);
}

// attach calibration to any period ending at a report match date (esp. quarter)
function attachCal(p, g, code) {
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

function buildSeries(getS, getV, code = null) {
  const out = {};
  for (const [f, groups] of [['day', gday], ['week', gweek], ['month', gmonth], ['quarter', gquarter]]) {
    const arr = groups.map((g) => {
      const s = r2(sum([getS(g.i1)].flat()));
      const v = r1(sum([getV(g.i1)].flat()));
      const o = { t: g.end, a: g.start, l: g.label, s, v, n: g.n };
      if (f === 'week' || f === 'month' || f === 'quarter') { if (g.start !== g.end) o.a = g.start; }
      if (f === 'month' || f === 'quarter') o.partial = !!g.partial;
      if (f === 'quarter') {
        const cal = attachCal(o, g, code);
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
        arr[i].dv = r1(dv);
        arr[i].dp = getV(a) ? r2(dv / getV(a) * 100) : null;
      }
    }
    out[f] = arr;
  }
  return out;
}
const aggSeriesAll = buildSeries((i) => S[i], (i) => V[i]);

const dayStart = addMonths(latest, -3);
const weekStart = addMonths(latest, -12);
const longStart = [meta.display_start, addMonths(latest, -36)].sort().pop();
const cut = { day: dayStart, week: weekStart, month: longStart, quarter: longStart };
const windows = {};
const periods = {};
for (const f of ['day', 'week', 'month', 'quarter']) {
  const src = aggSeriesAll[f];
  const arr = src.filter((p) => p.t >= cut[f]);
  windows[f] = {
    label: f === 'day' ? '最近3个月' : f === 'week' ? '最近1年' : '最近3年',
    cutoff: cut[f], start: arr[0].a, end: arr[arr.length - 1].t, count: arr.length,
    firstPeriod: arr[0].l, lastPeriod: arr[arr.length - 1].l,
  };
  periods[f] = arr;
}
// A new quarter can start before the previous report is available.
for (const q of periods.quarter.filter(p => !p.cal)) {
  calibrationRows.push({ quarter: q.l, reportDate: quarterEndKey(q.l), matchDate: q.t, reportTotal: null, listedTotal: q.s, diff: null, diffPct: null, status: 'pending', fundDiffs: {} });
}
calibrationRows.sort((a, b) => a.reportDate.localeCompare(b.reportDate));

// snapshots of disclosed H0 (top holders snapshots; all 22 have data on these 4 dates)
const snapshots = snapSrc.dates.map((sd) => {
  const i = upperBound(dates, sd) - 1; const md = dates[i];
  const h0 = sum(codes.map((c) => snapSrc.h0_by_date[sd][c] / 1e8));
  const val = sum(codes.map((c) => snapSrc.h0_by_date[sd][c] / 1e8 * price[c][i]));
  return { date: sd, matchDate: md, h0: r2(h0), value: r1(val), listedShare: r2(S[i]), ratioPct: r2(h0 / S[i] * 100) };
});

const last = nd - 1;
const h0Total = sum(etfs.map((e) => e.h0_yi));
const lastReport = calibrationRows.filter((r) => r.status === 'calibrated').slice(-1)[0] || null;

// latest per-ETF snapshot, sorted by H0 value
const etfList = etfs.map((e) => {
  const i = last;
  const hv = e.h0_yi * price[e.code][i];
  return {
    code: e.code, name: e.name, shortName: e.short_name, exchange: e.exchange,
    h0: r2(e.h0_yi), h0Ratio: e.h0_ratio, nAccounts: e.n_accounts,
    h0Value: r1(hv), weight: r2(hv / V[i] * 100),
    latestPrice: price[e.code][i], latestShare: r2(shareYi[e.code][i]),
    h0ToLatestPct: r2(e.h0_yi / shareYi[e.code][i] * 100),
    dayDs: r2(shareYi[e.code][i] - shareYi[e.code][i - 1]),
  };
}).sort((a, b) => b.h0Value - a.h0Value);

// constraints: numeric cast
function numify(o) { const out = {}; for (const [k, v] of Object.entries(o)) out[k] = (v !== '' && !Number.isNaN(Number(v))) ? Number(v) : v; return out; }
const qrows = constraintsSrc.quarters.map((r) => { const o = numify(r); return { ...o, quarter: r.quarter, report_date: r.report_date }; });
const drow = constraintsSrc.disclosures.map((r) => ({ ...r, code: String(r.code).padStart(6, '0'), end_shares: Number(r.end_shares), end_ratio_pct: Number(r.end_ratio_pct) }));

const out = {
  meta: {
    asOf: latest, generatedAt: new Date().toISOString(), displayStart: meta.display_start, baselineDate: meta.baseline_date,
    h0AsOf: meta.h0_as_of, upstreamGeneratedAt: meta.upstream_generated_at, upstreamTradeDate: meta.upstream_trade_date,
    etfCount: etfs.length, h0Total: r2(h0Total), h0Value: r1(V[last]), listedShare: r2(S[last]),
    h0RatioOfListed: r2(h0Total / S[at.get('2025-12-31')] * 100),
    latestReport: lastReport, observations: nd, sourceNote: '22只宽基ETF；H0为2025年报汇金系合计（含专户）；日度为交易所/上市份额，季报为基金总份额（含场外）。'
  },
  windows, etfs: etfList, periods, calibrations: calibrationRows, snapshots,
  monitor: buildMonitor(daily, etfs, market),
  constraints: { asOf: constraintsSrc.as_of, sampleSize: constraintsSrc.sample_size, h0_14: constraintsSrc.h0_14, quarters: qrows, disclosures: drow, sampleCodes: constraintsSrc.sample_codes },
};

fs.mkdirSync(DOC, { recursive: true });
fs.mkdirSync(path.join(DOC, 'etf'), { recursive: true });
fs.writeFileSync(path.join(DOC, 'index.json'), JSON.stringify(out));
for (const e of etfs) {
  const sers = buildSeries((i) => shareYi[e.code][i], (i) => e.h0_yi * price[e.code][i], e.code);
  const fout = {};
  for (const f of ['day', 'week', 'month', 'quarter']) fout[f] = sers[f].filter((p) => p.t >= cut[f]);
  fs.writeFileSync(path.join(DOC, 'etf', e.code + '.json'), JSON.stringify({ code: e.code, name: e.name, series: fout }));
}

console.log('built', { windows: Object.fromEntries(Object.entries(windows).map(([k, v]) => [k, v.count])), h0Total: r2(h0Total), h0Value: r1(V[last]), listedShare: r2(S[last]), h0Ratio: out.meta.h0RatioOfListed });
console.log('calibrations', calibrationRows.map((r) => `${r.quarter}:${r.status}:${r.diff ?? ''}`).join(' '));
console.log('files', fs.readdirSync(DOC).sort());
