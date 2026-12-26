import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import { sessionTargets, indexTargets, refreshDaily, fundNames, previousCloseShares } from '../scripts/daily-source.mjs';
import { assess } from '../scripts/health.mjs';
import { conversion } from '../scripts/market-source.mjs';
import { intraday, quoteReader } from '../scripts/quotes.mjs';
import { closeAuction } from '../scripts/research-source.mjs';

const days = [23,24,25,26,27,28,29].map(n=>'2026-12-'+n);
const rows = days.map((jyrq,i)=>({jyrq,jybz:i===3||i===4?'0':'1'}));
const target = date=>sessionTargets(rows,new Date(date+'+08:00'));
test('CN calendar excludes live bars and permits normal T+1 disclosure lag across weekends',()=>{
  for (const when of ['2026-12-25T22:13','2026-12-27T12:35','2026-12-28T09:35']) {
    const t=target(when);
    assert.deepEqual([t.expected,t.marginDue], [days[2],days[1]]);
  }
  const noon=target('2026-12-28T12:35'), close=target('2026-12-28T22:13');
  assert.deepEqual([noon.expected,noon.marginDue],[days[2],days[2]]);
  assert.deepEqual([close.expected,close.marginDue],[days[5],days[2]]);
  assert.throws(()=>sessionTargets([],new Date()),/calendar/);
});

test('index calendar fallback rejects stale or conflicting feeds and excludes the live session',()=>{
  const history = [8,9,10,11,14,15,16,17,18,21,22,23,24,25].map(n=>'2026-12-'+String(n).padStart(2,'0'));
  const now = new Date('2026-12-27T12:35+08:00');
  assert.equal(indexTargets(history,history,now).expected,days[2]);
  const live = [...history,days[5]];
  const noon = indexTargets(live,live,new Date('2026-12-28T12:35+08:00'));
  assert.equal(noon.expected,days[2]);
  assert.equal(noon.marginDue,days[2]);
  assert.throws(()=>indexTargets(history,history.slice(1),now));
  assert.throws(()=>indexTargets(history,history,new Date('2026-12-31T12:35+08:00')));
});

const old={end:days[2],dates:days.slice(0,3),shares:{a:[5,5,5],b:[6,6,6]},prices:{a:[2,2,2],b:[3,3,3]}};
const requests = {
  old, etfs:[{code:'a',exchange:'sh'},{code:'b',exchange:'sz'}],target:target('2026-12-29T22:13'),
  fetchSseShares:async ()=>new Map([['a',5]]),fetchSzseShareHistory:async()=>new Map(days.map(d=>[d,6])),
  fetchCloses:async c=>new Map(days.map(d=>[d,c==='a'?2:3])),
  warn:()=>{},mapLimit:async(items,n,fn)=>Promise.all(items.map(fn)),
};
test('official feeds can advance all days without the mirror, incomplete days cannot be bridged',async()=>{
  let calls=0;
  const fetchJSON=async()=>{ calls++; throw Error('offline'); };
  const updated=await refreshDaily({...requests,fetchJSON});
  assert.deepEqual(updated.dates,requests.target.sessions);
  assert.equal(calls,0);
  const missing=async d=>new Map(d===days[5]?[]:[['a',5]]);
  assert.deepEqual(await refreshDaily({...requests,fetchSseShares:missing,fetchJSON}),old);
  assert.equal(calls,1);
  const filled=await refreshDaily({...requests,fetchSseShares:missing,fetchJSON:async()=>({shares:[[days[5],7]],prices:[]})});
  assert.deepEqual(filled.shares.a,[5,5,5,7,5]);
  assert.equal(old.dates.length,3);
});

test('a late single-instrument retry fills gaps before consulting the mirror',async()=>{
  const calls=[], coverage={};
  const result=await refreshDaily({...requests,coverage,
    fetchSzseShareHistory:async (code,start,end,retry)=>{
      calls.push([code,retry]);
      return retry ? new Map([[end,6]]) : new Map(days.slice(0,-1).map(d=>[d,6]));
    },
    fetchJSON:async()=>{throw Error('unnecessary backup')},
  });
  assert.deepEqual(calls,[['b',false],['b',true]]);
  assert.equal(result.end,days.at(-1));
  assert.equal(coverage.direct,2);
  assert.equal(coverage.mirror,0);
});

test('coverage distinguishes late reporting, missing NAVs and an unavailable calendar',()=>{
  const raw=JSON.parse(fs.readFileSync('docs/data/index.json','utf8')).archive;
  const daily={...raw.daily,dates:raw.daily.dates.filter(d=>d<=days[2]),end:days[2]};
  const input={...raw,daily,checkedAt:'2026-12-27T10:00:00Z',target:target('2026-12-27T12:35')};
  delete raw.margin.byDate[days[2]]['001'];
  const status=assess(input);
  assert.equal(status.rows.find(r=>r.label==='沪深京两融').state,'待补');
  assert.deepEqual(status.alerts,[]);
  const coverage = {date:days[2],verified:14,direct:14,mirror:0,preOpen:0,total:22};
  const archived = assess({...input,coverage});
  assert.equal(archived.rows[0].state,'归档');
  assert.match(archived.rows[0].detail,/沿用归档 8 只/);
  assert.equal(assess({...input,coverage,target:target('2026-12-28T22:13')}).rows[0].state,'滞后');
  assert.ok(assess({...input,coverage:{...coverage,verified:0,direct:0}}).alerts.length);
  input.target=target('2026-12-28T12:35');
  assert.match(assess(input).alerts.join(),/两融/);
  raw.research.funds['510300'].nav[daily.dates.length-1]=null;
  assert.match(assess(input).alerts.join(),/净值/);
  assert.match(assess({...input,target:{}}).alerts.join(),/日历/);
});

test('automatic conversions preserve exact ratios and defer the ex-date until the next session',()=>{
  const row={FSRQ:days[2],FHFCBZ:'106',FHFCZ:'0.49977589'};
  assert.equal(conversion('510310',row,old.dates).ex,null);
  assert.deepEqual(conversion('510310',row,[...old.dates,days[5]]),
    {code:'510310',date:days[2],ex:days[5],factor:.49977589});
  assert.throws(()=>conversion('X',{...row,FHFCZ:'0'},days));
  assert.equal(conversion('X',{...row,FHFCBZ:'0'},days),null);
  assert.equal(fundNames([{code:'A',exchange:'sh'}],'var r = [["A","","新简称"]];')[0].name,'新简称');
  assert.throws(()=>fundNames([{code:'A'}],'[]'));
});

test('minute fallback excludes post-market trades and rejects broken cumulative series',async()=>{
  const data=Array.from({length:48},(_,i)=>{
    const m=(i<24?570:660)+(i+1)*5;
    const time=String(Math.floor(m/60)*100+m%60).padStart(4,'0');
    return time+' 2 3 '+(i+1)*100;
  });
  const day={data:[...data,'1530 2 3 99999'],date:'20261225'};
  assert.equal(closeAuction(intraday(day))[days[2]],12.5);
  assert.deepEqual(intraday({...day,data:data.slice(1)}),[]);
  assert.deepEqual(intraday({...day,data:[...data,'1500 2 3 100']}),[]);
  const reader=quoteReader({start:days[0],end:days[2],fallback:new Set(),request:async url=>{
    if (url.includes('eastmoney')) throw Error('offline');
    if (url.includes('sina')) return JSON.stringify([{day:days[2],open:2,close:3}]);
    return JSON.stringify({data:{sh510300:{data:[day]}}});
  }});
  assert.deepEqual((await reader({code:'510300',exchange:'sh'})).rows,[[days[2],2,3,4800]]);
});

test('SZ pre-open float strictly fills the prior session and requires consistent quote fields',()=>{
  const fields=Array(80).fill('');
  fields[0]='v_sz159919="1';
  fields[2]='159919';
  fields[30]='20261228103000';
  fields[61]='ETF';
  fields[72]=fields[73]=fields[76]='21285216676';
  const read=()=>previousCloseShares(fields.join('~'),['159919'],target('2026-12-28T12:35').quoteSessions);
  assert.deepEqual(read().get('159919'),{date:days[2],shares:21285216600});
  fields[30]='20261227103000';
  assert.equal(read().size,0);
  fields[30]='20261228103000';
  fields[76]='333';
  assert.equal(read().size,0);
});
