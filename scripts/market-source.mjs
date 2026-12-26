import fs from 'node:fs';

const indices = [
  ['000300', '沪深300', 'sh'], ['000688', '科创50', 'sh'],
  ['399006', '创业板指', 'sz'], ['000852', '中证1000', 'sh'],
  ['000905', '中证500', 'sh'], ['000016', '上证50', 'sh'],
  ['980017', '国证芯片', 'sz'], ['000685', '科创芯片', 'sh'],
].map(([code, name, exchange]) => ({ code, name, exchange }));

// The dividend/split summary rounds ratios to four decimals. Use the NAV event
// instead, retaining the full ratio and keeping registration distinct from ex-date.
export function conversion(code, row, dates) {
  if (!['105','106'].includes(String(row.FHFCBZ)) && !/分拆|拆分|折算|合并/.test(row.FHSP)) return null;
  const factor = Number(row.FHFCZ), i = dates.indexOf(row.FSRQ);
  if (i < 0 || !Number.isFinite(factor) || factor <= 0) throw Error('Invalid conversion ' + code);
  return { code, date: row.FSRQ, ex: dates[i+1] ?? null, factor };
}

// Align every series by trade date. Preserve known observations when providers lag.
export async function updateMarket({ daily, etfs, file, fetchJSON, mapLimit, ua, actions, warn, quotes }) {
  const old = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : {};
  const dates = daily.dates.slice(-80); // 60 observations and 20 prior days for the turnover ratio
  const end = dates.at(-1);
  const funds = etfs;
  const splits = new Map(actions.splits.map(x => [x.code + x.date, x]));
  const index = new Map(dates.map((d, i) => [d, i]));
  const oldIndex = new Map(old.dates?.map((d, i) => [d, i]));
  const fields = (key, items) => Object.fromEntries(items.map(({ code }) => [
    code, dates.map(d => old[key]?.[code]?.[oldIndex.get(d)] ?? null),
  ]));
  const nav = fields('nav', funds);
  const amount = fields('amount', funds);
  const prices = fields('prices', indices);
  const put = (column, date, value) => {
    if (index.has(date) && Number.isFinite(value) && value > 0) column[index.get(date)] = value;
  };
  const firstNeeded = (col, start = 0) => dates.find((d, i) => i >= start && (col[i] == null || i >= dates.length - 3));
  const request = (url, referer) => fetchJSON(url, { headers: { 'User-Agent': ua, Referer: referer } });
  const work = [];
  function enqueue(label, task) {
    work.push(async () => {
      try { await task(); }
      catch (err) { warn(label, err); }
    });
  }
  for (const { code, exchange } of [...funds, ...indices]) {
    enqueue('日行情 ' + code, async () => {
      const isFund = !!amount[code];
      const {rows,primary} = await quotes({code,exchange});
      for (const [d,,close,turnover] of rows) {
        if (!index.has(d)) continue;
        const i = index.get(d);
        // Only fill gaps with a secondary feed. Preserve precise primary observations.
        if (prices[code] && (primary || prices[code][i] == null)) put(prices[code], d, Number(close));
        if (isFund && (primary || amount[code][i] == null)) put(amount[code], d, Number(turnover));
      }
    });
  }
  for (const { code } of funds) {
    enqueue('单位净值 ' + code, async () => {
      const start = firstNeeded(nav[code], 19);
      // The service caps each page at 20 rows, even when a larger size is requested.
      for (let page = 1; page <= 4; page++) {
        const params = new URLSearchParams({ fundCode: code, pageIndex: page, pageSize: 20, startDate: start, endDate: end });
        const j = await request('https://api.fund.eastmoney.com/f10/lsjz?' + params, 'https://fundf10.eastmoney.com/jjjz_' + code + '.html');
        const rows = j.Data.LSJZList;
        if (!Array.isArray(rows) || (!rows.length && page === 1)) throw Error('No NAV records');
        for (const r of rows) {
          if (!index.has(r.FSRQ)) continue;
          const split = conversion(code, r, daily.dates);
          if (split) splits.set(code + split.date, split);
          put(nav[code], r.FSRQ, Number(r.DWJZ));
        }
        if (rows.length < 20 || page * 20 >= Number(j.TotalCount)) break;
      }
    });
  }
  await mapLimit(work, 4, task => task());
  actions.splits = [...splits.values()].map(x => ({
    ...x, ex: daily.dates[daily.dates.indexOf(x.date) + 1] ?? null,
  })).sort((a,b) => a.date.localeCompare(b.date) || a.code.localeCompare(b.code));
  for (const [key, columns] of Object.entries({ nav, amount, prices })) {
    const start = key === 'amount' ? 0 : 19;
    const missing = Object.values(columns).flatMap(a => a.slice(start)).filter(v => v == null).length;
    console.log('market', key, 'missing', missing);
  }
  fs.writeFileSync(file, JSON.stringify({ dates, indices, nav, amount, prices }) + '\n');
}
