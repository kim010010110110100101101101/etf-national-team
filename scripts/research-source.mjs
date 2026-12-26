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

export function disclosures(reports, portfolios) {
  const result = {};
  for (const [title, published, id] of reports) {
    if (!/^AN\d+$/.test(id) || !/^\d{4}-\d\d-\d\d$/.test(published)) continue;
    const q = +title.match(/第([1-4])季度报告/)?.[1];
    const period = q || (title.includes('中期报告') ? 2 : title.includes('年度报告') ? 4 : 0);
    if (!period) continue;
    const year = +published.slice(0, 4) - (period === 4 ? 1 : 0);
    const date = year + ['','-03-31','-06-30','-09-30','-12-31'][period];
    if (date >= published || date < '2024-01-01') continue;
    const item = result[date] ??= {};
    const key = q ? 'quarter' : 'holders';
    if (!item[key] || item[key][0] > published) item[key] = [published, id];
    const list = portfolios[date]?.slice(0, 10);
    if (list?.length === 10 && list.every(([code, v]) => /^\d{6}$/.test(code) && v >= 0 && v <= 100))
      item.weights = Object.fromEntries(list);
  }
  return result;
}

export function stockWeights(text) {
  return Object.fromEntries(text.split("截止至：<font class='px12'>").slice(1).map(b => [
    b.slice(0,10), Array.from(b.split('</tbody>')[0].matchAll(/<tr><td>\d+<\/td>.*?>(\d{6})<\/a>.*?<td class='tor'>([\d.]+)%<\/td>/g), m => [m[1], +m[2]])
  ]));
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

export async function updateResearch({ archive, actions, daily, market, request, fetchSzseShareHistory, mapLimit }) {
  const { funds, dates, controls, reports } = alignArchive(archive, daily, market);
  const end = dates.at(-1);
  const at = new Map(dates.map((d,i) => [d,i]));
  const put = (col,d,v) => { if (at.has(d) && Number.isFinite(v) && v > 0) col[at.get(d)] = v; };
  const jobs = [];
  const add = (name, job) => jobs.push(async () => {
    try { await job(); } catch (err) { console.warn('supplement', name, err.message); }
  });
  const from = dates.at(-60) || dates[0];
  const dividends = new Map(actions.dividends.map(e => [e.code + e.ex, e]));
  for (const [code,fund] of Object.entries(funds)) {
    const ref = 'https://fundf10.eastmoney.com/ccmx_'+code+'.html';
    const control = !!controls[code];
    if (control) {
      add(code+' size', async () => {
        for (const [date,v] of await fetchSzseShareHistory(code,from,end)) put(fund.shares,date,v);
      });
      add(code+' liquidity', async () => {
        const rows = JSON.parse(await request('https://money.finance.sina.com.cn/quotes_service/api/json_v2.php/CN_MarketData.getKLineData?symbol=sz'+code+'&scale=240&ma=no&datalen=80','https://finance.sina.com.cn/'));
        for (const r of rows) {
          put(fund.close, r.day, +r.close);
          put(fund.amount, r.day, +(+r.volume*r.close).toFixed(2));
        }
      });
      add(code+' NAV', async () => {
        const text = await request('https://fund.eastmoney.com/pingzhongdata/'+code+'.js',ref);
        const nav = JSON.parse(text.match(/Data_netWorthTrend\s*=\s*(\[.*?\]);/)[1]);
        for (const r of nav.slice(-90)) put(fund.nav,new Date(r.x+28800000).toISOString().slice(0,10),+r.y);
      });
    }
    for (const k of [fund.tail && 5, fund.open && 101].filter(Boolean)) {
      add(code+' K'+k, async () => {
        const query = new URLSearchParams({
          secid: (code.startsWith('1') ? '0.' : '1.')+code, fields1:'f1,f2,f3', fields2:'f51,f52,f53,f57',
          klt:k, fqt:0, beg:from.replaceAll('-',''), end:end.replaceAll('-',''), lmt:1000000,
        });
        const data = JSON.parse(await request('https://push2his.eastmoney.com/api/qt/stock/kline/get?'+query,'https://quote.eastmoney.com/')).data;
        if (data?.code !== code) throw Error('Unexpected K line');
        const rows = data.klines.map(r => r.split(','));
        if (k === 101) for (const r of rows) put(fund.open,r[0],+r[1]);
        else for (const [date,pct] of Object.entries(closeAuction(rows))) {
          if (at.has(date)) fund.tail[date] = pct;
        }
      });
    }
    add(code+' dividends', async () => {
      const html = await request('https://fundf10.eastmoney.com/fhsp_'+code+'.html','https://fundf10.eastmoney.com/');
      const regex = /<tr><td>\d{4}年<\/td><td>([0-9-]+)<\/td><td>([0-9-]+)<\/td><td>每10份派现金([.\d]+)元/g;
      for (const [,record,ex,value] of html.matchAll(regex)) {
        if (ex >= dates[0] && /^\d{4}-\d\d-\d\d$/.test(record) && /^\d{4}-\d\d-\d\d$/.test(ex) && +value > 0)
          dividends.set(code+ex,{code,record,ex,cash: +(+value/10).toFixed(6)});
      }
    });
    if (control) continue;
    add(code+' reports', async () => {
      const list = JSON.parse(await request('https://api.fund.eastmoney.com/f10/JJGG?fundcode='+code+'&pageIndex=1&pageSize=40&type=3',ref)).Data;
      const announcements = list.map(r => [r.TITLE,r.PUBLISHDATEDesc,r.ID]);
      const recent = disclosures(announcements,{});
      const byDate = reports[code];
      const need = new Set();
      for (const [d,v] of Object.entries(recent)) {
        const row = byDate[d] ??= {};
        Object.assign(row,v);
        if (row.quarter && !row.weights) need.add(d.slice(0,4));
      }
      for (const year of need) {
        const text = await request('https://fundf10.eastmoney.com/FundArchivesDatas.aspx?type=jjcc&code='+code+'&topline=10&year='+year+'&month=',ref);
        const parsed = disclosures(announcements,stockWeights(text));
        for (const [d,r] of Object.entries(parsed)) if (r.weights) byDate[d].weights = r.weights;
      }
    });
  }
  await mapLimit(jobs,4,job => job());
  actions.dividends = [...dividends.values()].sort((a,b) => a.ex.localeCompare(b.ex) || a.code.localeCompare(b.code));
  return {archive, actions};
}
