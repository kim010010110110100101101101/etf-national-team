import { conversion } from './market-source.mjs';

// Supplements are aligned on the exchange calendar, never by row position.
export function closeAuction(bars) {
  const sessions = new Map();
  for (const [stamp,,, amount] of bars) {
    const [date, time] = stamp.split(' ');
    if (!sessions.has(date)) sessions.set(date, new Map());
    sessions.get(date).set(time, Number(amount));
  }
  const out = {};
  for (const [date, minutes] of sessions) {
    const pairs = [...minutes].sort();
    if (pairs.length !== 48 || pairs.some(([time,amount],i) => {
      const minute = (i < 24 ? 570 : 660) + (i+1)*5;
      const expected = String(Math.floor(minute/60)).padStart(2,'0') + ':' + String(minute%60).padStart(2,'0');
      return time !== expected || !Number.isFinite(amount) || amount < 0;
    })) continue;
    const sum = rows => rows.reduce((s, [,v]) => s + v, 0);
    if (sum(pairs)) out[date] = +(sum(pairs.slice(-6)) / sum(pairs) * 100).toFixed(5);
  }
  return out;
}

export function disclosures(reports) {
  const result = {};
  for (const [title, published, id] of reports) {
    if (!/^AN\d+$/.test(id) || !/^\d{4}-\d\d-\d\d$/.test(published)) continue;
    const period = +title.match(/第([1-4])季度报告/)?.[1];
    if (!period) continue;
    const year = +published.slice(0, 4) - (period === 4 ? 1 : 0);
    const date = year + ['','-03-31','-06-30','-09-30','-12-31'][period];
    if (date >= published || date < '2024-01-01') continue;
    const item = result[date] ??= {};
    if (!item.quarter || item.quarter[0] > published) item.quarter = [published, id];
  }
  return result;
}

export function alignArchive(archive, daily, market) {
  const old = new Map(archive.dates.map((d,i) => [d,i]));
  if (old.size !== archive.dates.length) throw Error('Duplicate date in market archive');
  const current = new Map(market.dates.map((d,i) => [d,i]));
  const merge = (col, recent) => daily.dates.map(d => recent?.[current.get(d)] ?? col[old.get(d)] ?? null);
  for (const [code, fund] of Object.entries(archive.funds)) {
    for (const [key, column] of Object.entries(fund)) {
      if (Array.isArray(column)) fund[key] = merge(column, market[key === 'close' ? 'prices' : key]?.[code]);
    }
  }
  for (const [code, col] of Object.entries(archive.indices)) {
    archive.indices[code] = merge(col,market.prices[code]);
  }
  archive.dates = daily.dates;
  return archive;
}

export async function updateResearch({ archive, actions, daily, market, request, mapLimit, warn, quotes }) {
  const { funds, dates, reports } = alignArchive(archive, daily, market);
  const at = new Map(dates.map((d,i) => [d,i]));
  const put = (col,d,v) => { if (at.has(d) && Number.isFinite(v) && v > 0) col[at.get(d)] = v; };
  const jobs = [];
  const add = (name, job) => jobs.push(async () => {
    try { await job(); } catch (err) { warn(name, err); }
  });
  const dividends = new Map(actions.dividends.map(e => [e.code + e.ex, e]));
  for (const [code,fund] of Object.entries(funds)) {
    const ref = 'https://fundf10.eastmoney.com/ccmx_'+code+'.html';
    for (const k of [fund.tail && 5, fund.open && 101].filter(Boolean)) {
      add(code+(k===5?' 分时':' 开盘价'), async () => {
        const {rows,primary} = await quotes({code,exchange:code.startsWith('1') ? 'sz' : 'sh'},k);
        if (k === 101) {
          for (const r of rows) if (primary || fund.open[at.get(r[0])] == null) put(fund.open,r[0],+r[1]);
        }
        else for (const [date,pct] of Object.entries(closeAuction(rows))) {
          if (at.has(date) && (primary || fund.tail[date] == null)) fund.tail[date] = pct;
        }
      });
    }
    add(code+' 分红与折算', async () => {
      const html = await request('https://fundf10.eastmoney.com/fhsp_'+code+'.html','https://fundf10.eastmoney.com/');
      if (!html.includes('拆分详情')) throw Error('Missing corporate action table');
      // A late split event outside the normal NAV window can still be recovered.
      for (const [,date] of html.matchAll(/<tr><td>\d{4}年<\/td><td>([\d-]+)<\/td><td>[^<]+<\/td><td>1:[\d.]+<\/td>/g)) {
        if (!at.has(date) || actions.splits.some(e => e.code === code && e.date === date)) continue;
        const query = new URLSearchParams({fundCode:code,pageIndex:1,pageSize:20,startDate:date,endDate:date});
        const row = JSON.parse(await request('https://api.fund.eastmoney.com/f10/lsjz?' + query,ref)).Data.LSJZList[0];
        const split = row?.FSRQ === date && conversion(code,row,dates);
        if (split) actions.splits.push(split);
        else warn(code + ' 折算比例待补 ' + date);
      }
      const regex = /<tr><td>\d{4}年<\/td><td>([0-9-]+)<\/td><td>([0-9-]+)<\/td><td>每10份派现金([.\d]+)元/g;
      for (const [,record,ex,value] of html.matchAll(regex)) {
        if (ex >= dates[0] && /^\d{4}-\d\d-\d\d$/.test(record) && /^\d{4}-\d\d-\d\d$/.test(ex) && +value > 0)
          dividends.set(code+ex,{code,record,ex,cash: +(+value/10).toFixed(6)});
      }
    });
    add(code+' 季报公告', async () => {
      const list = JSON.parse(await request('https://api.fund.eastmoney.com/f10/JJGG?fundcode='+code+'&pageIndex=1&pageSize=40&type=3',ref)).Data;
      const announcements = list.map(r => [r.TITLE,r.PUBLISHDATEDesc,r.ID]);
      const recent = disclosures(announcements);
      if (!Object.keys(recent).length) throw Error('No report announcements');
      Object.assign(reports[code], recent);
    });
  }
  await mapLimit(jobs,2,async job => {
    await new Promise(resolve=>setTimeout(resolve,300));
    await job();
  });
  actions.splits.sort((a,b) => a.date.localeCompare(b.date) || a.code.localeCompare(b.code));
  actions.dividends = [...dividends.values()].sort((a,b) => a.ex.localeCompare(b.ex) || a.code.localeCompare(b.code));
  return {archive, actions};
}
