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

test('market value is based on listed shares and same-unit prices only', () => {
  const {meta,etfs} = index;
  const last = sourceDaily.dates.length-1;
  const amount = sourceEtfs.reduce((s,{code}) => s + sourceDaily.shares[code][last] / 1e8,0);
  assert.equal(meta.listedShare,Math.round(amount*100)/100);
  assert.ok(Math.abs(etfs.reduce((a,e)=>a+e.weight,0)-100)<.12);
  assert.ok(etfs.every((e,i)=>!i || etfs[i-1].listedValue >= e.listedValue));
  assert.doesNotMatch(JSON.stringify(index),/"(?:h0[^"]*|n_accounts|nt_groups|snapshots|constraints|controls|snapSrc|constraintsSrc)"/i);
  assert.deepEqual(Object.keys(index.archive.research.funds).sort(),sourceEtfs.map(e=>e.code).sort());
});

test('periods reconcile to raw and separately converted shares and prices', () => {
  for (const f of ['day', 'week', 'month', 'quarter']) {
    const pts = index.periods[f];
    assert.ok(pts.every((p, i) => i === 0 || p.t > pts[i - 1].t));
    assert.ok(pts.every((p) => Number.isFinite(p.s) && Number.isFinite(p.v)));
    for (let i = 1; i < pts.length; i++) {
      const a = sourceDaily.dates.indexOf(pts[i-1].t), b = sourceDaily.dates.indexOf(pts[i].t);
      const ds = sourceEtfs.reduce((t, e) => t + sourceDaily.shares[e.code][b] - sourceDaily.shares[e.code][a], 0);
      const at = (i,key) => sourceEtfs.reduce((t,{code}) => {
        const splits = index.archive.actions.splits.filter(x=>x.code===code);
        const factor = splits.filter(x=>x.date>sourceDaily.dates[i]).reduce((v,x)=>v*x.factor,1);
        const registration = splits.find(x=>x.date===sourceDaily.dates[i])?.factor || 1;
        return t + sourceDaily.shares[code][i]*(key==='date'?factor:sourceDaily.prices[code][i]/registration);
      },0);
      const dv = at(b,'value')-at(a,'value');
      assert.ok(Math.abs(pts[i].v-at(b,'value')/1e8)<=.050000001);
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
  assert.ok(Math.abs(sumV - index.meta.listedValue) <= 1.16);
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
  assert.equal(payload.index.meta.listedValue, index.meta.listedValue);
  assert.equal(payload.index.etfs.length, 22);
  assert.equal(Object.keys(payload.etfs).length, 22);
  assert.deepEqual(payload.index.monitor, index.monitor);
  assert.equal(payload.etfs['510300'].series.day.length, index.windows.day.count);
  assert.ok(html.includes('function initMonitor('));
  assert.ok(!html.includes("from './monitor.js"));
});
