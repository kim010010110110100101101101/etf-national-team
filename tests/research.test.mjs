import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { makeView } from '../docs/assets/history.js';
import { basket, eventStudy, exclude, matchedPeer, penetration, risk, total } from '../docs/assets/finance.js';
import { alignArchive, closeAuction, disclosures } from '../scripts/research-source.mjs';

const raw = JSON.parse(fs.readFileSync('docs/data/index.json','utf8')).archive;
const at = date => makeView(raw,date);
const last = at('2026-12-25');
const near = (x,y,tol=1e-6) => assert.ok(Number.isFinite(x) && Math.abs(x-y)<tol, x+' vs '+y);
const broad = raw.etfSrc.etfs.map(e=>e.code);
const chips = raw.chips.map(e=>e.code);

test('conversion at registration, ex-right price and dividends are independent', () => {
  const d = at('2024-09-20');
  const row = d.t.funds['510310'].at(-1);
  near(row.delta/1e8,14.424013);
  near(row.flow,14.42401309931412*3.2021);
  near(d.out.monitor.broad.days.at(-1).delta/1e8,55.987013);
  near(row.premium,(1.599/.49977589/3.2021-1)*100);
  const ex = at('2024-09-23').t.funds['510310'].at(-1);
  near(ex.pricePct,.424010917);
  const dividend = at('2024-12-02').t.funds['159922'].at(-1);
  near(dividend.pricePct,((2.374+.1292)*2.5/6.159-1)*100);
  const month = last.series('510310').month.find(r => r.l === '2024-08');
  near(month.s, month.raw*.49977589, .011);
  near(month.adjustedClose,month.close/.49977589,.0001);
  const mark = last.series('510310').month.find(r => r.l === '2024-09');
  assert.ok(mark.events[0].includes('合并'));
  assert.ok(last.out.periods.month.at(-1).tr > last.out.periods.month.at(-1).v /
    last.out.periods.month[0].v * last.out.periods.month[0].tr);
});

test('sensitivity depends on selection rule, while the unfiltered total is invariant', () => {
  const list = last.out.monitor.broad.days.slice(-5);
  const expected = {absolute:51.0208781,positive:-32.7177559,shares:-1.7861683,fixed:217.3540463};
  for (const [method,amount] of Object.entries(expected)) {
    const result = exclude(list,method);
    near(total(result.map(d=>d.residual)),amount);
    near(total(result.map(d=>d.flow)),675.9897335);
    if (method === 'fixed') for (const d of result) assert.deepEqual(d.top,result[0].top);
  }
  const b = basket(last.t,broad,5);
  near(b.rate,5.56960287);
  near(b.hhi,.15726141);
  near(b.cr3,62.5789587);
  near(b.median,4.094897);
  near(basket(last.t,chips,5).rate,1.08858461);
  assert.equal(basket(at('2024-05-13').t,chips,20).rate,null);
  assert.equal(basket(at('2024-01-02').t,broad,5),null);
});

test('selected day cuts off all windows, the comparison base and per-ETF details', () => {
  const {t,out,series} = at('2026-12-22');
  near(basket(t,broad,5).flow,619.271333);
  const list = out.monitor.broad.days.slice(-5);
  near(total(exclude(list,'shares').map(d=>d.residual)),63.47848,.0001);
  for (const f of Object.keys(out.windows)) {
    assert.equal(out.periods[f].at(-1).t,'2026-12-22');
    assert.equal(series('510300')[f].at(-1).t,'2026-12-22');
  }
  assert.equal(out.monitor.indices[0].closes.at(-1),raw.research.indices['000300'][t.end]);
  assert.equal(out.monitor.baseDate,t.dates.at(-61));
  assert.equal(out.monitor.chips.days.at(-1).date,'2026-12-22');
});

test('release dates gate H0, reports, weights, peer eligibility and constraints', () => {
  const before = at('2026-03-30');
  assert.equal(before.out.meta.h0Total,null);
  assert.ok(before.out.periods.day.every(p=>p.v==null && p.tr==null));
  assert.equal(before.out.snapshots.length,3);
  assert.equal(matchedPeer(before.t,'沪深300',5),null);
  assert.equal(at('2026-03-31').out.snapshots.length,4);
  assert.equal(at('2026-04-01').out.constraints.quarters.length,0);
  const sept = at('2026-09-30');
  assert.equal(sept.out.meta.latestReport.quarter,'2026Q2');
  assert.equal(sept.out.constraints.quarters.length,2);
  assert.equal(sept.out.periods.quarter.at(-1).cal,undefined);
  const exp = penetration(sept.t,broad,'688256',5);
  assert.equal(exp.oldest,'2026-06-30');
  assert.ok(exp.latest <= '2026-09-30');
  assert.equal(penetration(sept.t,broad,'999999',5).amount,null);
  assert.ok(matchedPeer(last.t,'沪深300',5).sizeRatio > 0);
  const latest = penetration(last.t,broad,'688256',5);
  assert.equal(latest.known,30);
  near(latest.amount,13.0925303);
});

test('per-fund violations remain visible even when the aggregate passes', () => {
  const qs = last.out.constraints.quarters;
  assert.deepEqual(qs.map(q => q.rows.filter(r=>r.all>r.cap).length),[10,2,3]);
  assert.deepEqual(qs.map(q => q.rows.filter(r=>r.ratio>r.cap).length),[14,14,14]);
  assert.ok(qs[1].allflow_S14_yi < qs[1].cap_account_yi);
  for (const q of qs) {
    const eligible = q.rows.filter(r=>!r.exception);
    assert.equal(eligible.length,13);
    near(total(eligible.map(r=>r.cap)),q.cap_account_13ex159629_yi,.006);
  }
});

test('event study enters on a later open, debits both legs and censors unexpired positions', () => {
  const t = last.t, full = eventStudy(t);
  assert.equal(full.results.length,4);
  assert.ok(full.signals.length);
  for (let i=1; i<full.signals.length; i++)
    assert.ok(t.dates.indexOf(full.signals[i])-t.dates.indexOf(full.signals[i-1])>=20);
  const signal = full.signals[0], i = t.dates.indexOf(signal);
  const early = eventStudy(at(t.dates[i+1]).t);
  assert.equal(early.results[0].events[0].entry,t.dates[i+1]);
  assert.equal(early.results[1].events.length,0);
  near(early.results[0].value,(t.funds['510300'][i+1].close/t.research.funds['510300'].open[i+1]-1)*100-.1);
  const free = eventStudy(t,{cost:0});
  near(free.results[0].value-full.results[0].value,.1);
  assert.ok(full.results.every(r=>r.ci[0]<=r.win && r.ci[1]>=r.win && r.adverse<=0));
  assert.ok(eventStudy(t,{segment:'in',threshold:0,percentile:0}).results.every(r=>r.events.every(e=>e.exit<'2026-01-01')));
  assert.ok(eventStudy(t,{segment:'out',lag:2}).results.every(r=>r.events.every(e=>e.date>='2026-01-01' && e.exit<=t.dates.at(-1))));
});

test('risk ranks and closing activity require complete prior data', () => {
  const data = last.t.funds['510300'];
  assert.equal(risk(data.slice(0,250)).volumeRank,null);
  assert.ok(Number.isFinite(risk(data).z));
  assert.ok(Number.isFinite(risk(data).tailDiff));
  assert.equal(risk(data.slice(0,-12)).tailDiff,null);
  const bars = Array.from({length:48},(_,i)=>{
    const m = (i<24 ? 570 : 660) + (i+1)*5;
    return ['2026-12-25 '+String(Math.floor(m/60)).padStart(2,'0')+':'+String(m%60).padStart(2,'0'),0,0,10];
  });
  near(closeAuction(bars)['2026-12-25'],12.5);
  assert.deepEqual(closeAuction(bars.slice(1)),{});
});

test('archive merge retains historical observations and leaves late supplements null', () => {
  const archive = {dates:['a','b'],funds:{x:{nav:[1,2],tail:{a:4}}},indices:{y:[1,2]}};
  alignArchive(archive,{dates:['a','b','c']},{dates:['b','c'],nav:{x:[null,4]},prices:{y:[3,null]}});
  assert.deepEqual(archive.funds.x.nav,[1,2,4]);
  assert.deepEqual(archive.indices.y,[1,3,null]);
  const reports = disclosures([['二0二五年第4季度报告','2026-01-21','AN1'],['2025年年度报告','2026-03-31','AN2']],{});
  assert.deepEqual(reports['2025-12-31'],{quarter:['2026-01-21','AN1'],holders:['2026-03-31','AN2']});
});
