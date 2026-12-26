import fs from 'node:fs';

const chips = [
  ['512480', '半导体ETF国联安'], ['512760', '芯片ETF国泰'],
  ['588200', '科创芯片ETF嘉实'], ['588290', '科创芯片ETF华安'],
  ['159995', '芯片ETF华夏'], ['159813', '半导体ETF鹏华'], ['159801', '芯片ETF广发'],
].map(([code, name]) => ({ code, name, exchange: code.startsWith('1') ? 'sz' : 'sh' }));

const indices = [
  ['000300', '沪深300', 'sh'], ['000688', '科创50', 'sh'],
  ['399006', '创业板指', 'sz'], ['000852', '中证1000', 'sh'],
  ['000905', '中证500', 'sh'], ['000016', '上证50', 'sh'],
  ['980017', '国证芯片', 'sz'], ['000685', '科创芯片', 'sh'],
].map(([code, name, exchange]) => ({ code, name, exchange }));

// Align every series by trade date. Preserve known observations when providers lag.
export async function updateMarket({ daily, etfs, file, fetchJSON, fetchSseShares, fetchSzseShareHistory, mapLimit, ua }) {
  const old = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : {};
  const dates = daily.dates.slice(-80); // 60 observations and 20 prior days for the turnover ratio
  const end = dates.at(-1);
  const funds = [...etfs, ...chips];
  const index = new Map(dates.map((d, i) => [d, i]));
  const oldIndex = new Map(old.dates?.map((d, i) => [d, i]));
  const fields = (key, items) => Object.fromEntries(items.map(({ code }) => [
    code, dates.map(d => old[key]?.[code]?.[oldIndex.get(d)] ?? null),
  ]));
  const shares = fields('shares', chips);
  const nav = fields('nav', funds);
  const amount = fields('amount', funds);
  const prices = fields('prices', [...chips, ...indices]);
  const put = (column, date, value) => {
    if (index.has(date) && Number.isFinite(value) && value > 0) column[index.get(date)] = value;
  };
  const firstNeeded = (col, start = 0) => dates.find((d, i) => i >= start && (col[i] == null || i >= dates.length - 3));
  const request = (url, referer) => fetchJSON(url, { headers: { 'User-Agent': ua, Referer: referer } });
  const work = [];
  function enqueue(label, task) {
    work.push(async () => {
      try { await task(); }
      catch (err) { console.warn('market supplement', label, err.message); }
    });
  }
  const sh = chips.filter(x => x.exchange === 'sh');
  for (const d of dates.slice(19)) {
    if (d < dates.at(-3) && sh.every(x => shares[x.code][index.get(d)] != null)) continue;
    enqueue('SSE ' + d, async () => {
      const rows = await fetchSseShares(d);
      for (const { code } of sh) put(shares[code], d, rows?.get(code));
    });
  }
  for (const { code } of chips.filter(x => x.exchange === 'sz')) {
    enqueue('SZSE ' + code, async () => {
      const rows = await fetchSzseShareHistory(code, firstNeeded(shares[code], 19), end);
      for (const [d, v] of rows) put(shares[code], d, v);
    });
  }
  for (const { code, exchange } of [...funds, ...indices]) {
    enqueue('K ' + code, async () => {
      const isFund = !!amount[code];
      const from = [isFund && firstNeeded(amount[code]), prices[code] && firstNeeded(prices[code], 19)].filter(Boolean).sort()[0];
      const params = new URLSearchParams({
        secid: (exchange === 'sh' ? '1.' : '0.') + code, fields1: 'f1,f2,f3', fields2: 'f51,f53,f57',
        klt: '101', fqt: '0', beg: from.replaceAll('-', ''), end: end.replaceAll('-', ''), lmt: '1000000',
      });
      const j = await request('https://push2his.eastmoney.com/api/qt/stock/kline/get?' + params, 'https://quote.eastmoney.com/');
      if (j.data?.code !== code) throw new Error('missing or mismatched instrument');
      for (const line of j.data.klines) {
        const [d, close, turnover] = line.split(',');
        if (prices[code]) put(prices[code], d, Number(close));
        if (isFund) put(amount[code], d, Number(turnover));
      }
    });
  }
  for (const { code } of funds) {
    enqueue('NAV ' + code, async () => {
      const start = firstNeeded(nav[code], 20);
      // The service caps each page at 20 rows, even when a larger size is requested.
      for (let page = 1; page <= 4; page++) {
        const params = new URLSearchParams({ fundCode: code, pageIndex: page, pageSize: 20, startDate: start, endDate: end });
        const j = await request('https://api.fund.eastmoney.com/f10/lsjz?' + params, 'https://fundf10.eastmoney.com/jjjz_' + code + '.html');
        const rows = j.Data.LSJZList;
        for (const r of rows) put(nav[code], r.FSRQ, Number(r.DWJZ));
        if (rows.length < 20 || page * 20 >= Number(j.TotalCount)) break;
      }
    });
  }
  await mapLimit(work, 4, task => task());
  for (const [key, columns] of Object.entries({ shares, nav, amount, prices })) {
    const start = key === 'amount' ? 0 : key === 'nav' ? 20 : 19;
    const missing = Object.values(columns).flatMap(a => a.slice(start)).filter(v => v == null).length;
    console.log('market', key, 'missing', missing);
  }
  fs.writeFileSync(file, JSON.stringify({ dates, chips, indices, shares, nav, amount, prices }));
}
