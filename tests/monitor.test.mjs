import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { monitorAt, tape, measure, summarize } from '../scripts/monitor.mjs';

const load = file => JSON.parse(fs.readFileSync(new URL('../' + file, import.meta.url), 'utf8'));
const market = load('data/source/market.json');
const daily = load('data/source/daily.json');
const etfs = load('data/source/etfs.json').etfs;
const { monitor, archive } = load('docs/data/index.json');
function buildMonitor(daily, etfs, market) {
  const raw = {...archive, daily, chips:market.chips, etfSrc:{etfs}};
  return monitorAt(raw, tape(raw,daily.dates.length-1));
}
const approx = (a, b) => assert.ok(Number.isFinite(a) && Math.abs(a - b) < 1e-7, a + ' vs ' + b);
const sum = values => values.reduce((a, b) => a + b, 0);
const observation = { code: '510300', previous: 1e8, shares: 2e8, nav: 4, close: 3.96,
  prevClose: 4, amount: 2e8, prior: Array(20).fill(1e8) };

test('NAV in yuan, flow in 100m yuan, close premium and previous 20-day turnover', () => {
  const r = measure(observation);
  assert.equal(r.flow, 4);
  approx(r.pricePct, -1);
  approx(r.premium, -1);
  assert.equal(r.turnover, 2);
  assert.equal(r.ratio, 2);
  assert.equal(r.unusual, true);
  assert.equal(measure({ ...observation, amount: 199999999 }).unusual, false);
  assert.equal(measure({ ...observation, prior: observation.prior.slice(1) }).unusual, null);
  assert.equal(measure({ ...observation, prior: [...observation.prior.slice(1), null] }).ratio, null);
});

test('exclude only positive share leaders, use code for ties, retain all redemptions', () => {
  const rows = [5, 4, 3, 3, -4, 0].map((delta, i) =>
    ({ code: String(i), shares: 100 + delta, delta, flow: i === 3 ? 20 : delta }));
  const d = summarize(rows.toReversed(), 'shares');
  assert.deepEqual(summarize(rows).top, ['3','0','1']);
  assert.deepEqual(d.top, ['0', '1', '2']);
  assert.deepEqual([d.up, d.flat, d.down], [4, 1, 1]);
  assert.equal(d.residualDelta, -1);
  assert.equal(d.residual, 16);
  assert.equal(summarize(rows.slice(4),'shares').residual, -4);
  assert.deepEqual(summarize(rows.slice(3),'shares').top, ['3']);
});

test('missing NAV or shares cannot silently become a zero flow', () => {
  const noNav = measure({ ...observation, nav: null });
  assert.equal(noNav.flow, null);
  assert.equal(noNav.premium, null);
  assert.equal(summarize([noNav]).flow, null);
  const noShares = summarize([measure({ ...observation, shares: null })]);
  for (const key of ['delta','shares','flow','up','down','flat','top','residual']) assert.equal(noShares[key], null);
  assert.equal(summarize([measure({ ...observation, previous: 2e8 })]).flow, 0);
});

test('rolling daily observations, indices, inputs and independent samples reconcile', () => {
  assert.deepEqual(monitor, buildMonitor(daily, etfs, market));
  assert.equal(monitor.baseDate, daily.dates.at(-61));
  for (const [code,values] of Object.entries(market.amount)) values.forEach((value,i)=>{
    if (value != null) assert.equal(archive.research.funds[code].amount.at(i-80),value);
  });
  assert.equal(monitor.indices.length, 8);
  for (const i of monitor.indices) assert.equal(i.closes.length, 61);
  const combined = new Set([...Object.keys(monitor.broad.names), ...Object.keys(monitor.chips.names)]);
  assert.equal(combined.size, 29);
  for (const [set, n] of [[monitor.broad, 22], [monitor.chips, 7]]) {
    assert.deepEqual(set.days.map(d => d.date), daily.dates.slice(-60));
    const last = Object.fromEntries(Object.keys(set.base).map(code => [code,
      (daily.shares[code] || archive.research.funds[code].shares).at(-61)]));
    for (const d of set.days) {
      assert.equal(d.rows.length, n);
      if (d.top) {
        assert.equal(d.up + d.flat + d.down, n);
        const top = d.rows.filter(x => d.top.includes(x.code));
        approx(d.delta - d.residualDelta, sum(top.map(x => x.delta)));
        assert.equal(d.up, d.rows.filter(x => x.delta > 0).length);
        if (d.flow != null) approx(d.flow - d.residual, sum(top.map(x => x.flow)));
      }
      if (d.priced === n) approx(d.flow, sum(d.rows.map(x => (x.shares - last[x.code] * x.factor) * x.nav)) / 1e8);
      else assert.equal(d.flow, null);
      for (const r of d.rows) {
        if (r.premium != null) approx(r.premium, 100 * (r.close / r.factor - r.nav) / r.nav);
        if (r.ratio != null) {
          const i = market.dates.indexOf(d.date);
          const arr = archive.research.funds[r.code].amount.slice(-80);
          approx(r.ratio, arr[i] * 20 / sum(arr.slice(i - 20, i)));
        }
        last[r.code] = r.shares;
      }
    }
  }
});

test('new trading date with lagging supplements preserves broad shares and flags missing data', () => {
  const next = structuredClone(daily);
  const date = new Date(next.dates.at(-1));
  date.setUTCDate(date.getUTCDate() + 1);
  next.dates.push(date.toISOString().slice(0, 10));
  for (const field of ['shares', 'prices']) for (const a of Object.values(next[field])) a.push(a.at(-1));
  const m = buildMonitor(next, etfs, market);
  assert.equal(m.broad.days.at(-1).flat, 22);
  assert.equal(m.broad.days.at(-1).flow, null);
  assert.equal(m.chips.days.at(-1).shares, null);
  assert.equal(m.indices[0].closes.at(-1), null);
  assert.deepEqual(m.broad.days.at(-2), monitor.broad.days.at(-1));
});
