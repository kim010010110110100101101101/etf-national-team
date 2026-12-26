import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { makeView } from '../docs/assets/history.js';
import { mergeMargin } from '../scripts/margin-source.mjs';

const read = path => JSON.parse(fs.readFileSync(new URL('../'+path, import.meta.url),'utf8'));
const { archive, margin } = read('docs/data/index.json');
const raw = read('data/source/margin.json');
const codes = ['007','001','002'];
const near = (actual, expected) => assert.ok(Number.isFinite(actual) && Math.abs(actual-expected)<1e-7,
  String(actual)+' != '+String(expected));

// Simulate Friday with Shanghai alone, even after the other two exchanges have published.
const fri = '2026-12-25', thu = '2026-12-24';
const snapshot = {
  ...archive,
  daily: { ...archive.daily, dates:archive.daily.dates.filter(d=>d<=fri) },
  margin: { ...raw, byDate:{ ...raw.byDate, [fri]:{'007':raw.byDate[fri]['007']} } }
};
const sample = makeView(snapshot,fri).out.margin;

test('published margin views reconcile with three exchanges, using endpoint balances and summed turnover', () => {
  assert.deepEqual(archive.margin,raw);
  assert.equal(raw.unit,'元');
  const dates = archive.daily.dates;
  const sum = (day,k) => codes.reduce((s,c)=>s+raw.byDate[day][c][k],0)/1e8;
  const complete = day => codes.every(c=>raw.byDate[day]?.[c]);
  for (const session of Object.values(raw.byDate)) {
    for (const row of Object.values(session)) {
      assert.equal(row.length,4);
      assert.ok(row.every(x=>Number.isSafeInteger(x) && x>=0));
      assert.ok(row[0]>0);
    }
  }
  assert.equal(margin.asOf,dates.findLast(complete));
  for (const rows of Object.values(margin.periods)) {
    assert.equal(rows.at(-1).date,margin.asOf);
    for (const p of rows) {
      const days = dates.filter(d=>d>p.base && d<=p.date);
      assert.equal(days.length,p.days);
      if (complete(p.date)) {
        near(p.financing,sum(p.date,0));
        near(p.lending,sum(p.date,1));
        near(p.balance,p.financing+p.lending);
      } else assert.equal(p.balance,null);
      if (complete(p.date) && complete(p.base)) {
        const base = sum(p.base,0)+sum(p.base,1);
        near(p.dbalance,p.balance-base);
        near(p.pbalance,100*(p.balance/base-1));
      } else assert.equal(p.dbalance,null);
      if (days.every(complete)) {
        near(p.buy,days.reduce((n,d)=>n+sum(d,2),0));
        near(p.repay,days.reduce((n,d)=>n+sum(d,3),0));
      } else assert.deepEqual([p.buy,p.repay],[null,null]);
    }
  }
});

test('incomplete Friday excludes Friday ETFs and indices from all four margin frequencies', () => {
  assert.equal(sample.asOf,thu);
  assert.deepEqual(sample.missing,['深市','北交所']);
  assert.equal(sample.replay,false);
  for (const [freq,count,base,days,change] of [
    ['day',60,'2026-12-23',1,-5.33398957],
    ['week',52,'2026-12-18',4,-122.96641996],
    ['month',36,'2026-11-30',18,122.29111935],
    ['quarter',12,'2026-09-30',56,-3561.08609246],
  ]) {
    const rows = sample.periods[freq], last = rows.at(-1);
    assert.equal(rows.length,count);
    assert.equal(last.pending,freq!=='day');
    const start = sample.bases[freq];
    near(start.balance,rows[0].balance-rows[0].dbalance);
    near(start.shares,rows[0].shares-rows[0].ds);
    assert.deepEqual([last.base,last.date,last.days,last.partial],[base,thu,days,freq!=='day']);
    near(last.balance,22137.4402222);
    near(last.dbalance,change);
    near(last.financing,21845.52759094);
    near(last.lending,291.91263126);
  }
  const week = sample.periods.week.at(-1);
  near(week.buy,5175.14600694);
  near(week.repay,5304.46024904);
  near(week.dfinancing,-129.3142421);
  near(week.dlending,6.34782214);
  near(week.ds,215.443);
  near(week.flow,549.15703);
  near(week.hs300,-1.53356554);
  near(week.chip,-7.10576740);
  near(sample.correlation,-0.5012557077);
  near(sample.markets.reduce((s,row)=>s+row.balance,0),week.balance);
});

test('replay withholds same-day balances, including early dates without prior history', () => {
  const prev = makeView(snapshot,'2026-03-30').out.margin;
  assert.equal(prev.replay,true);
  assert.equal(prev.asOf,'2026-03-27');
  assert.ok(Object.values(prev.periods).every(rows => rows.at(-1).date === prev.asOf));
  const first = makeView(snapshot,'2024-01-02').out.margin;
  assert.deepEqual(first.periods,{});
  assert.equal(first.correlation,undefined);
  const next = makeView(snapshot,'2024-01-03').out.margin;
  assert.equal(next.periods.day.length,1);
  assert.equal(next.correlation,null);
});

test('missing market breaks daily changes, turnover and correlation without hiding known endpoints', () => {
  const data = structuredClone(snapshot);
  delete data.margin.byDate['2026-12-23']['002'];
  const m = makeView(data,fri).out.margin;
  assert.equal(m.periods.day.at(-2).balance,null);
  assert.equal(m.periods.day.at(-1).dbalance,null);
  assert.equal(m.correlation,null);
  const w = m.periods.week.at(-1);
  assert.equal(w.complete,false);
  assert.deepEqual([w.buy,w.repay],[null,null]);
  near(w.dbalance,-122.96641996);
  near(w.flow,549.15703);
  delete data.margin.byDate['2026-12-18']['001'];
  assert.equal(makeView(data,fri).out.margin.periods.week.at(-1).dbalance,null);
  delete data.margin.byDate[sample.periods.day[0].date]['001'];
  const gap = makeView(data,fri).out.margin;
  assert.equal(gap.periods.day[0].balance,null);
  assert.equal(gap.bases.day.balance,sample.bases.day.balance);
});

test('incremental merge preserves partial markets and rejects conflicting or invalid source amounts', () => {
  const row = { DIM_DATE:fri+' 00:00:00', SCDM:'001', RZYE:900, RQYE:2, RZRQYE:902,
    RZMRE:40, RZCHE:50, RZJME:-10 };
  const merge = rows => mergeMargin(snapshot.margin,rows,[thu,fri]);
  const newer = merge([row,row,{...row,SCDM:'002'}]);
  assert.deepEqual(newer.byDate[thu],raw.byDate[thu]);
  assert.deepEqual(newer.byDate[fri]['007'],raw.byDate[fri]['007']);
  assert.deepEqual(newer.byDate[fri]['001'],[900,2,40,50]);
  assert.throws(()=>merge([row,{...row,RZYE:901,RZRQYE:903}]),/Conflicting/);
  for (const patch of [{RZRQYE:901},{RZJME:0},{RQYE:-1,RZRQYE:899},{RZYE:null},{RZYE:900.5,RZRQYE:902.5}])
    assert.throws(()=>merge([{...row,...patch}]),/Inconsistent/);
  assert.throws(()=>merge([{...row,SCDM:'999'}]),/No matching/);
});
