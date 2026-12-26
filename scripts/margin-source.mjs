import fs from 'node:fs';
import { marginMarkets } from '../docs/assets/margin.js';

// Yuan integers, per exchange. Keep partially reported sessions for the next refresh.
export function mergeMargin(old, records, dates) {
  const days = new Set(dates);
  const next = new Map();
  for (const row of records) {
    const date = row.DIM_DATE?.slice(0, 10);
    const code = row.SCDM;
    if (!days.has(date) || !Object.hasOwn(marginMarkets, code)) continue;
    const keys = ['RZYE', 'RQYE', 'RZMRE', 'RZCHE'];
    const amounts = keys.map(k => row[k]);
    if (!amounts.every(x => Number.isSafeInteger(x) && x >= 0) || !row.RZYE ||
        row.RZYE + row.RQYE !== row.RZRQYE || row.RZMRE - row.RZCHE !== row.RZJME) {
      throw Error('Inconsistent margin amounts ' + date + ' ' + code);
    }
    const key = date + code;
    if (next.has(key) && next.get(key).some((x, i) => x !== amounts[i]))
      throw Error('Conflicting margin records ' + date + ' ' + code);
    next.set(key, amounts);
  }
  if (!next.size) throw Error('No matching margin records');
  const byDate = {};
  for (const date of dates) {
    const session = {};
    for (const code of Object.keys(marginMarkets)) {
      const record = next.get(date + code) ?? old?.byDate?.[date]?.[code];
      if (record) session[code] = record;
    }
    if (Object.keys(session).length) byDate[date] = session;
  }
  return { source: '东方财富 RPTA_WEB_RZRQ_LSSH', unit: '元',
    fields: ['融资余额','融券余额','融资买入额','融资偿还额'], markets: marginMarkets, byDate };
}

export async function refreshMargin({file, dates, fetchJSON, ua}) {
  const old = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file,'utf8')) : null;
  // Recheck a month of revisions, extending back to the oldest unresolved gap.
  const gap = dates.find(d => Object.keys(marginMarkets).some(c => !old?.byDate?.[d]?.[c]));
  const start = [gap,dates.at(-25) || dates[0]].filter(Boolean).sort()[0];
  const end = dates.at(-1);
  const records = [];
  let pages = 1;
  for (let page = 1; page <= pages; page++) {
    const params = new URLSearchParams({
      reportName:'RPTA_WEB_RZRQ_LSSH', columns:'ALL', sortColumns:'DIM_DATE,SCDM', sortTypes:'-1,1',
      pageNumber:String(page), pageSize:'500', source:'WEB', client:'WEB',
      filter:`(DIM_DATE>='${start}')(DIM_DATE<='${end}')`,
    });
    const json = await fetchJSON('https://datacenter-web.eastmoney.com/api/data/v1/get?' + params,
      { headers:{Referer:'https://data.eastmoney.com/rzrq/', 'User-Agent':ua} });
    if (!json.success || !Array.isArray(json.result?.data) || !json.result.data.length)
      throw Error('No margin page ' + page);
    pages = Number(json.result.pages);
    if (!Number.isInteger(pages) || pages < page || pages > 100) throw Error('Unexpected page count');
    records.push(...json.result.data);
  }
  const archive = mergeMargin(old, records, dates);
  const last = dates.findLast(d => Object.keys(marginMarkets).every(c => archive.byDate[d]?.[c]));
  if (!last) throw Error('No complete market day');
  fs.writeFileSync(file, JSON.stringify(archive) + '\n');
  console.log('Margin records', records.length, 'through', end, 'last complete', last);
}
