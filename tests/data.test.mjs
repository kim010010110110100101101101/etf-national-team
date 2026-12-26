import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (p) => JSON.parse(fs.readFileSync(path.join(ROOT, p), 'utf8'));
const index = read('docs/data/index.json');
const sourceDaily = read('data/source/daily.json');
const sourceReports = read('data/source/reports.json');
const count = sourceDaily.dates.length;
const sourceEtfs = read('data/source/etfs.json').etfs;

test('22 broad-based ETFs and 3-year source coverage', () => {
  assert.equal(sourceEtfs.length, 22);
  assert.equal(index.etfs.length, 22);
  assert.equal(count, index.meta.observations);
  assert.ok(count > 500);
  assert.equal(sourceDaily.dates[0], '2023-12-29');
  assert.equal(sourceDaily.dates[1], '2024-01-02');
  assert.equal(sourceDaily.dates.at(-1), index.meta.asOf);
  assert.deepEqual(sourceDaily.dates, sourceDaily.dates.toSorted());
  assert.equal(new Set(sourceDaily.dates).size, sourceDaily.dates.length);
  for (const e of sourceEtfs) {
    assert.equal(sourceDaily.shares[e.code].length, count);
    assert.equal(sourceDaily.prices[e.code].length, count);
    assert.ok(sourceDaily.shares[e.code].every((x) => x > 0));
    assert.ok(sourceDaily.prices[e.code].every((x) => x > 0));
  }
});

test('window sizes follow the product rule: day 3m / week 1y / month+quarter 3y', () => {
  const limits = { day: [45, 70], week: [48, 54], month: [35, 37], quarter: [12, 13] };
  for (const [freq, [min, max]] of Object.entries(limits)) {
    const w = index.windows[freq], pts = index.periods[freq];
    assert.ok(pts.length >= min && pts.length <= max);
    assert.equal(w.count, pts.length);
    assert.equal(w.start, pts[0].a);
    assert.equal(w.end, index.meta.asOf);
    assert.equal(pts.at(-1).t, index.meta.asOf);
    assert.ok(pts.every(p => p.t >= w.cutoff));
  }
  assert.equal(index.periods.quarter.at(-2).partial, false);
});

test('aggregate H0 fixed value and market weight reconcile', () => {
  const meta = index.meta;
  assert.equal(meta.h0Total.toFixed(2), '3747.89');
  const rawSum = fn => sourceEtfs.reduce((sum, e) => sum + fn(e), 0) / 1e8;
  const currentUnits = e => index.archive.actions.splits.filter(x => x.code === e.code &&
    x.ex > meta.h0AsOf && x.ex <= meta.asOf).reduce((n,x) => n*x.factor,e.h0);
  assert.equal(meta.h0Value, Math.round(rawSum(e => currentUnits(e) * sourceDaily.prices[e.code].at(-1)) * 10) / 10);
  assert.equal(meta.listedShare, Math.round(rawSum(e => sourceDaily.shares[e.code].at(-1)) * 100) / 100);
  assert.ok(Math.abs(meta.h0RatioOfListed - 74) < 0.02);
  const sumH0 = index.etfs.reduce((a, e) => a + e.h0, 0);
  const sumValue = index.etfs.reduce((a, e) => a + e.h0Value, 0);
  const sumShare = index.etfs.reduce((a, e) => a + e.latestShare, 0);
  assert.ok(Math.abs(sumH0 - meta.h0Total) < 0.05);
  assert.ok(Math.abs(sumValue - meta.h0Value) <= 1.16);
  assert.ok(Math.abs(sumShare - meta.listedShare) <= 0.116);
  assert.ok(Math.abs(index.etfs.reduce((a, e) => a + e.weight, 0) - 100) < 0.1);
  assert.ok(index.etfs.every((e, i, a) => i === 0 || a[i-1].h0Value >= e.h0Value));
});

test('periods reconcile to raw and separately converted shares and prices', () => {
  for (const f of ['day', 'week', 'month', 'quarter']) {
    const pts = index.periods[f];
    assert.ok(pts.every((p, i) => i === 0 || p.t > pts[i - 1].t));
    assert.ok(pts.every((p) => Number.isFinite(p.s) && Number.isFinite(p.v)));
    for (let i = 1; i < pts.length; i++) {
      const a = sourceDaily.dates.indexOf(pts[i-1].t), b = sourceDaily.dates.indexOf(pts[i].t);
      const ds = sourceEtfs.reduce((t, e) => t + sourceDaily.shares[e.code][b] - sourceDaily.shares[e.code][a], 0);
      const at = (i, key) => sourceEtfs.reduce((t,e) => {
        const factor = index.archive.actions.splits.filter(x => x.code === e.code).reduce((f,x) =>
          f * (sourceDaily.dates[i] < x[key] ? x.factor : 1) / (x[key] > '2025-12-31' ? x.factor : 1), 1);
        return t + (key === 'date' ? sourceDaily.shares[e.code][i]*factor : e.h0*sourceDaily.prices[e.code][i]/factor);
      },0);
      const dv = at(b,'ex') - at(a,'ex');
      assert.ok(Math.abs(pts[i].draw - ds / 1e8) <= 0.005000001);
      assert.ok(Math.abs(pts[i].ds - (at(b,'date')-at(a,'date')) / 1e8) <= 0.005000001);
      assert.ok(Math.abs(pts[i].dv - dv / 1e8) <= 0.050000001);
    }
  }
});

test('quarterly report calibration matches complete reports and pending periods', () => {
  const complete = index.calibrations.filter(r => r.status === 'calibrated');
  const available = sourceReports.dates.filter(d => sourceEtfs.every(({code}) =>
    index.archive.research.reports[code]?.[d]?.quarter?.[0] <= index.meta.asOf));
  assert.deepEqual(complete.map(r => r.reportDate), available);
  for (const p of index.periods.quarter) {
    const r = index.calibrations.find(r => r.quarter === p.l);
    assert.equal(r.status, p.cal ? 'calibrated' : 'pending');
  }
  const q1 = index.calibrations.find(r => r.quarter === '2024Q1');
  assert.equal(q1.reportTotal, 4078.93);
  assert.equal(q1.listedTotal, 4071.12);
  assert.equal(q1.diff, 7.81);
  const q3 = index.calibrations.find((c) => c.quarter === '2026Q3');
  assert.equal(q3.reportTotal, 1586.13);
  assert.equal(q3.listedTotal, 1585.6);
  assert.equal(q3.diff, 0.53);
  assert.equal(q3.fundDiffs['510310'], 0.44);
  const q1c = index.calibrations.find((c) => c.quarter === '2024Q1');
  assert.equal(q1c.fundDiffs['510310'], 7.73);
});

test('report JSON is complete for every calibration date and code', () => {
  assert.ok(sourceReports.dates.length >= 11);
  for (const d of sourceReports.dates) {
    for (const e of sourceEtfs) assert.ok(Array.isArray(sourceReports.by_date[d][e.code]));
  }
  assert.equal(sourceReports.by_date['2026-09-30']['510300'][0], 241.2);
});

test('snapshots and 20% constraints are populated', () => {
  assert.equal(index.snapshots.length, 4);
  assert.equal(index.snapshots.at(-1).date, '2025-12-31');
  assert.equal(index.snapshots.at(-1).h0, 3747.89);
  assert.equal(index.constraints.quarters.length, 3);
  assert.equal(index.constraints.quarters[0].quarter, 'Q1');
  assert.ok(index.constraints.quarters[0].allflow_S14_yi > index.constraints.quarters[0].cap_account_yi);
  assert.equal(index.constraints.disclosures.length, 21);
  assert.ok(index.constraints.disclosures.some((r) => r.code === '159629' && r.category === '机构'));
  assert.ok(index.constraints.disclosures.some((r) => r.category === '联接基金'));
});

test('all 22 per-ETF files exist and match the aggregate at latest date', () => {
  let sumS = 0, sumV = 0;
  for (const e of index.etfs) {
    const f = read(`docs/data/etf/${e.code}.json`);
    for (const freq of Object.keys(index.windows)) {
      assert.deepEqual(f.series[freq].map(r => r.t), index.periods[freq].map(r => r.t));
    }
    sumS += f.series.day.at(-1).raw;
    sumV += f.series.day.at(-1).v;
  }
  assert.ok(Math.abs(sumS - index.meta.listedShare) <= 0.116);
  assert.ok(Math.abs(sumV - index.meta.h0Value) <= 1.16);
});

test('single-file offline page embeds the complete dashboard data', () => {
  const html = fs.readFileSync(path.join(ROOT, '国家队宽基ETF_展示页.html'), 'utf8');
  assert.ok(html.includes('<style>'));
  assert.ok(html.includes('window.__ETF_INLINE_DATA__'));
  assert.ok(!html.includes('src="./assets/app.js"'));
  assert.ok(!html.includes('href="./assets/style.css"'));
  const marker = 'window.__ETF_INLINE_DATA__ = ';
  const start = html.indexOf(marker);
  const end = html.indexOf(';</script>', start);
  assert.ok(start >= 0 && end > start);
  const payload = JSON.parse(html.slice(start + marker.length, end));
  assert.equal(payload.index.meta.asOf, index.meta.asOf);
  assert.equal(payload.index.meta.h0Value, index.meta.h0Value);
  assert.equal(payload.index.etfs.length, 22);
  assert.equal(Object.keys(payload.etfs).length, 22);
  assert.deepEqual(payload.index.monitor, index.monitor);
  assert.equal(payload.etfs['510300'].series.day.length, index.windows.day.count);
  assert.ok(html.includes('function initMonitor('));
  assert.ok(!html.includes("from './monitor.js"));
});
