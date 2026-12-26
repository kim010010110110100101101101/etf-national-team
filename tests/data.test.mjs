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
const sourceEtfs = read('data/source/etfs.json').etfs;

test('22 broad-based ETFs and 3-year source coverage', () => {
  assert.equal(sourceEtfs.length, 22);
  assert.equal(index.etfs.length, 22);
  assert.equal(sourceDaily.dates.length, 724);
  assert.equal(sourceDaily.dates[0], '2023-12-29');
  assert.equal(sourceDaily.dates[1], '2024-01-02');
  assert.equal(sourceDaily.dates.at(-1), '2026-12-25');
  assert.deepEqual(sourceDaily.dates.slice(-8), ['2026-12-16', '2026-12-17', '2026-12-18', '2026-12-21', '2026-12-22', '2026-12-23', '2026-12-24', '2026-12-25']);
  assert.equal(new Set(sourceDaily.dates).size, sourceDaily.dates.length);
  for (const e of sourceEtfs) {
    assert.equal(sourceDaily.shares[e.code].length, 724);
    assert.equal(sourceDaily.prices[e.code].length, 724);
    assert.ok(sourceDaily.shares[e.code].every((x) => x > 0));
    assert.ok(sourceDaily.prices[e.code].every((x) => x > 0));
  }
});

test('window sizes follow the product rule: day 3m / week 1y / month+quarter 3y', () => {
  assert.equal(index.periods.day.length, 60);
  assert.equal(index.periods.week.length, 52);
  assert.equal(index.periods.month.length, 36);
  assert.equal(index.periods.quarter.length, 12);
  assert.equal(index.windows.day.start, '2026-09-28');
  assert.equal(index.windows.day.end, '2026-12-25');
  assert.equal(index.windows.week.start, '2025-12-22');
  assert.equal(index.windows.month.start, '2024-01-02');
  assert.equal(index.windows.quarter.start, '2024-01-02');
  assert.equal(index.periods.day.at(-1).t, index.meta.asOf);
  assert.equal(index.periods.week.at(-1).t, index.meta.asOf);
  assert.equal(index.periods.month.at(-1).t, index.meta.asOf);
  assert.equal(index.periods.quarter.at(-1).t, index.meta.asOf);
  assert.equal(index.periods.quarter.at(-1).partial, true);
  assert.equal(index.periods.quarter.at(-2).partial, false);
});

test('aggregate H0 fixed value and market weight reconcile', () => {
  const meta = index.meta;
  assert.equal(meta.h0Total.toFixed(2), '3747.89');
  assert.equal(Number(meta.h0Value.toFixed(1)), 12920.8);
  assert.equal(Number(meta.listedShare.toFixed(2)), 4452.98);
  assert.ok(Math.abs(meta.h0RatioOfListed - 74) < 0.02);
  const sumH0 = index.etfs.reduce((a, e) => a + e.h0, 0);
  const sumValue = index.etfs.reduce((a, e) => a + e.h0Value, 0);
  const sumShare = index.etfs.reduce((a, e) => a + e.latestShare, 0);
  assert.ok(Math.abs(sumH0 - meta.h0Total) < 0.05);
  assert.ok(Math.abs(sumValue - meta.h0Value) < 0.3);
  assert.ok(Math.abs(sumShare - meta.listedShare) < 0.05);
  assert.ok(Math.abs(index.etfs.reduce((a, e) => a + e.weight, 0) - 100) < 0.1);
  assert.equal(index.etfs[0].code, '510300');
  assert.equal(index.etfs[0].name, '沪深300ETF华泰柏瑞');
});

test('periods are monotonic and changes agree with adjacent endpoints', () => {
  for (const f of ['day', 'week', 'month', 'quarter']) {
    const pts = index.periods[f];
    assert.ok(pts.every((p, i) => i === 0 || p.t > pts[i - 1].t));
    assert.ok(pts.every((p) => Number.isFinite(p.s) && Number.isFinite(p.v)));
    for (let i = 1; i < pts.length; i++) {
      assert.ok(Math.abs(pts[i].ds - (pts[i].s - pts[i - 1].s)) < 0.011, f + ' ds ' + i);
      assert.ok(Math.abs(pts[i].dv - (pts[i].v - pts[i - 1].v)) < 0.11, f + ' dv ' + i);
    }
  }
});

test('quarterly report calibration: 11 calibrated quarters + 1 pending', () => {
  assert.equal(index.calibrations.length, 12);
  assert.equal(index.calibrations.filter((r) => r.status === 'calibrated').length, 11);
  assert.equal(index.calibrations.at(-1).quarter, '2026Q4');
  assert.equal(index.calibrations.at(-1).status, 'pending');
  const q1 = index.periods.quarter.find((p) => p.l === '2024Q1');
  assert.equal(q1.cal.report, 4078.93);
  assert.equal(q1.cal.listed, 4071.12);
  assert.equal(q1.cal.diff, 7.81);
  const q3 = index.calibrations.find((c) => c.quarter === '2026Q3');
  assert.equal(q3.reportTotal, 1586.13);
  assert.equal(q3.listedTotal, 1585.6);
  assert.equal(q3.diff, 0.53);
  assert.equal(q3.fundDiffs['510310'], 0.44);
  const q1c = index.calibrations.find((c) => c.quarter === '2024Q1');
  assert.equal(q1c.fundDiffs['510310'], 7.73);
});

test('report JSON is complete for every calibration date and code', () => {
  assert.equal(sourceReports.dates.length, 11);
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
    assert.equal(f.series.day.length, 60);
    assert.equal(f.series.week.length, 52);
    assert.equal(f.series.month.length, 36);
    assert.equal(f.series.quarter.length, 12);
    sumS += f.series.day.at(-1).s;
    sumV += f.series.day.at(-1).v;
  }
  assert.ok(Math.abs(sumS - index.meta.listedShare) < 0.05);
  assert.ok(Math.abs(sumV - index.meta.h0Value) < 0.3);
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
  assert.equal(payload.etfs['510300'].series.day.length, 60);
  const q3 = payload.etfs['510300'].series.quarter.find((x) => x.l === '2026Q3');
  assert.ok(q3.cal && q3.cal.diff === 0);
  assert.equal(payload.etfs['510300'].series.quarter.at(-1).partial, true);
});
