#!/usr/bin/env node
// Refresh exchange series, market observations, fund NAVs and quarterly reports.
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { updateResearch } from './research-source.mjs';
import { updateMarket } from './market-source.mjs';
import { refreshMargin } from './margin-source.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SRC = path.join(ROOT, 'data/source');
const RAW = 'https://raw.githubusercontent.com/H-Jett/etf-radar/main/docs/data';
const UA = 'etf-national-team-static-refresh';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function fetchText(url, opts = {}, attempts = 3) {
  let lastErr;
  for (let a = 0; a < attempts; a++) {
    try {
      const res = await fetch(url, { headers: { 'User-Agent': UA, ...(opts.headers || {}) }, signal: AbortSignal.timeout(20000) });
      if (!res.ok) throw new Error(`HTTP ${res.status} ${url}`);
      return await res.text();
    } catch (err) { lastErr = err; if (a + 1 < attempts) await sleep(700 * (a + 1)); }
  }
  throw lastErr;
}
async function fetchJSON(url, opts = {}) { return JSON.parse(await fetchText(url, opts)); }
async function mapLimit(items, limit, fn) {
  const out = new Array(items.length); let next = 0;
  async function worker() { while (true) { const i = next++; if (i >= items.length) return; out[i] = await fn(items[i], i); } }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return out;
}

const qDate = (d) => d.endsWith('-03-31') || d.endsWith('-06-30') || d.endsWith('-09-30') || d.endsWith('-12-31');
const BROWSER_UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/159 Safari/537.36';
const nextDate = (d) => { const x = new Date(d + 'T00:00:00Z'); x.setUTCDate(x.getUTCDate() + 1); return x.toISOString().slice(0, 10); };
const todayCN = () => new Date(Date.now() + 8 * 3600 * 1000).toISOString().slice(0, 10);

async function fetchSseShares(date) {
  const url = 'https://query.sse.com.cn/commonQuery.do?isPagination=true&pageHelp.pageSize=10000&pageHelp.pageNo=1&pageHelp.beginPage=1&pageHelp.cacheSize=1&pageHelp.endPage=1&sqlId=COMMON_SSE_ZQPZ_ETFZL_XXPL_ETFGM_SEARCH_L&STAT_DATE=' + date;
  const j = await fetchJSON(url, { headers: { 'User-Agent': BROWSER_UA, Referer: 'https://www.sse.com.cn/', Accept: 'application/json, text/javascript, */*; q=0.01' } });
  const rows = j?.pageHelp?.data;
  if (!Array.isArray(rows) || !rows.length || (rows[0].STAT_DATE && rows[0].STAT_DATE !== date)) return null;
  const out = new Map();
  for (const r of rows) {
    const c = String(r.SEC_CODE || '').trim();
    const v = Number(String(r.TOT_VOL || '').replace(/,/g, ''));
    if (c && r.STAT_DATE === date && Number.isFinite(v) && v > 0) out.set(c, Math.round(v * 10000));
  }
  return out;
}

async function fetchSzseShareHistory(code, start, end) {
  const out = new Map();
  let page = 1, pageCount = 1;
  while (page <= pageCount) {
    const u = new URL('https://fund.szse.cn/api/report/ShowReport/data');
    for (const [k, v] of Object.entries({ SHOWTYPE: 'JSON', CATALOGID: 'fund_jjgm', TABKEY: 'tab1', txtDm: code, txtStart: start, txtEnd: end, PAGENO: String(page) })) u.searchParams.set(k, v);
    const j = await fetchJSON(u, { headers: { 'User-Agent': BROWSER_UA, Referer: 'https://fund.szse.cn/', Accept: 'application/json, text/javascript, */*; q=0.01' } });
    const blk = Array.isArray(j) ? j[0] : null;
    if (!blk) throw new Error('SZSE fund_jjgm changed format: ' + code);
    if (page === 1) pageCount = Number(blk.metadata?.pagecount || 1);
    for (const r of blk.data || []) {
      const d = r.size_date; const v = Number(String(r.current_size || '').replace(/,/g, ''));
      if (String(r.fund_code).trim() === code && d && Number.isFinite(v) && v > 0) out.set(d, Math.round(v * 10000));
    }
    page++;
  }
  return out;
}

async function fetchEastmoneyCloses(code, exchange, beg) {
  const params = new URLSearchParams({ secid: (exchange === 'sh' ? '1.' : '0.') + code, fields1: 'f1,f2,f3', fields2: 'f51,f53', klt: '101', fqt: '0', beg, end: '20500101', lmt: '1000000' });
  const j = await fetchJSON('https://push2his.eastmoney.com/api/qt/stock/kline/get?' + params, { headers: { 'User-Agent': BROWSER_UA, Referer: 'https://quote.eastmoney.com/' } });
  if (!j?.data) throw new Error('Eastmoney kline empty: ' + code);
  const out = new Map();
  for (const row of j.data.klines || []) {
    const [d, p] = row.split(','); const price = Number(p);
    if (d && Number.isFinite(price)) out.set(d, price);
  }
  return out;
}

async function main() {
  const meta = JSON.parse(fs.readFileSync(path.join(SRC, 'meta.json'), 'utf8'));
  const etfFile = JSON.parse(fs.readFileSync(path.join(SRC, 'etfs.json'), 'utf8'));
  const oldDaily = JSON.parse(fs.readFileSync(path.join(SRC, 'daily.json'), 'utf8'));
  const margin = daily => refreshMargin({ file:path.join(SRC,'margin.json'), dates:daily.dates, fetchJSON, ua:BROWSER_UA });
  if (process.argv.includes('--margin-only')) return margin(oldDaily);
  const oldReports = JSON.parse(fs.readFileSync(path.join(SRC, 'reports.json'), 'utf8'));
  const market = async daily => {
    await updateMarket({
      daily, etfs: etfFile.etfs, file: path.join(SRC, 'market.json'),
      fetchJSON, fetchSseShares, fetchSzseShareHistory, mapLimit, ua: BROWSER_UA,
    });
    const read = name => JSON.parse(fs.readFileSync(path.join(SRC, name + '.json'), 'utf8'));
    const { archive, actions } = await updateResearch({
      archive: read('research'), actions: read('corporate_actions'), daily, market: read('market'),
      fetchSzseShareHistory, mapLimit,
      request: (url, referer) => fetchText(url, {headers:{'User-Agent': BROWSER_UA, Referer: referer}}, 1),
    });
    fs.writeFileSync(path.join(SRC, 'research.json'), JSON.stringify(archive) + '\n');
    fs.writeFileSync(path.join(SRC, 'corporate_actions.json'), JSON.stringify(actions,null,2) + '\n');
  };
  if (process.argv.includes('--market-only')) return market(oldDaily);
  const codes = etfFile.etfs.map((e) => e.code);
  const remoteMeta = await fetchJSON(`${RAW}/meta.json`);
  const years = [...new Set(remoteMeta.series_years || [])].filter((y) => y >= '2023').sort();
  console.log('upstream meta', remoteMeta.generated_at, remoteMeta.trade_date, 'years', years.join(','));

  // 1) daily series; all 22 funds must share a trading date to enter the aggregate.
  const byCode = {};
  await mapLimit(codes, 6, async (code) => {
    const sm = new Map(), pm = new Map();
    for (const y of years) {
      const j = await fetchJSON(`${RAW}/series/${code}/${y}.json`);
      for (const [d, v] of j.shares) sm.set(d, v);
      for (const [d, v] of j.prices) pm.set(d, v);
    }
    byCode[code] = { sm, pm };
  });
  // 1b) 上游份额或价格有滞后时，用交易所逐日份额与东方财富日线补齐。
  //     官方来源失败时只警告，不破坏 H-Jett 的已有数据。
  const latestCommon = (field, subset) => {
    if (!subset.length) return null;
    return [...byCode[subset[0]][field].keys()].filter((d) => subset.every((c) => byCode[c][field].has(d))).sort().pop() || null;
  };
  const szCodes = etfFile.etfs.filter((e) => e.exchange === 'sz').map((e) => e.code);
  const shCodes = etfFile.etfs.filter((e) => e.exchange === 'sh').map((e) => e.code);
  const today = todayCN();
  let officialShareAdds = 0, officialPriceAdds = 0;
  try {
    const lastSz = latestCommon('sm', szCodes);
    const lastSh = latestCommon('sm', shCodes);
    if (lastSz && lastSz < today) {
      const counts = await mapLimit(szCodes, 4, async (code) => {
        const hist = await fetchSzseShareHistory(code, nextDate(lastSz), today);
        let n = 0;
        for (const [d, v] of hist) if (d > lastSz && !byCode[code].sm.has(d)) { byCode[code].sm.set(d, v); n++; }
        return n;
      });
      officialShareAdds += counts.reduce((a, b) => a + b, 0);
    }
    if (lastSh && lastSh < today) {
      for (let d = nextDate(lastSh); d <= today; d = nextDate(d)) {
        const rows = await fetchSseShares(d);
        if (!rows) continue;
        for (const code of shCodes) if (rows.has(code) && !byCode[code].sm.has(d)) { byCode[code].sm.set(d, rows.get(code)); officialShareAdds++; }
      }
    }
    const lastPrice = latestCommon('pm', codes);
    if (lastPrice) {
      const shareDates = [...byCode[codes[0]].sm.keys()].filter((d) => codes.every((c) => byCode[c].sm.has(d)));
      const need = shareDates.filter((d) => d > lastPrice && !codes.every((c) => byCode[c].pm.has(d))).sort();
      if (need.length) {
        const beg = lastPrice.replace(/-/g, '');
        const prices = await mapLimit(etfFile.etfs, 4, async (e) => fetchEastmoneyCloses(e.code, e.exchange, beg));
        let checked = 0;
        etfFile.etfs.forEach((e, k) => {
          for (const d of need) {
            const p = prices[k].get(d);
            if (Number.isFinite(p) && p > 0 && !byCode[e.code].pm.has(d)) { byCode[e.code].pm.set(d, p); officialPriceAdds++; }
          }
          if (prices[k].has(lastPrice)) { checked++; if (prices[k].get(lastPrice) !== byCode[e.code].pm.get(lastPrice)) console.warn('Eastmoney overlap mismatch', e.code, lastPrice, prices[k].get(lastPrice), byCode[e.code].pm.get(lastPrice)); }
        });
        console.log('official price overlap checked', checked, 'of', codes.length);
      }
    }
    console.log('official supplement added', officialShareAdds, 'share points and', officialPriceAdds, 'price points');
  } catch (err) {
    console.warn('official supplement skipped after error:', err.message);
  }

  const remoteCommon = [...byCode[codes[0]].sm.keys()].filter((d) => {
    if (d < meta.baseline_date) return false;
    return codes.every((c) => byCode[c].sm.has(d) && byCode[c].pm.has(d));
  }).sort();
  const remoteSet = new Set(remoteCommon);
  const oldDates = oldDaily.dates;
  const oldAt = new Map(oldDates.map((d, i) => [d, i]));
  const missingFromRemote = oldDates.filter((d) => !remoteSet.has(d));
  const common = [...new Set([...oldDates, ...remoteCommon])].sort();
  if (missingFromRemote.length) console.log('keep old dates missing from remote:', missingFromRemote.slice(0,10), 'count', missingFromRemote.length);
  for (const d of common) {
    if (remoteSet.has(d)) continue;
    if (!oldAt.has(d)) throw new Error('No value for date ' + d);
  }
  const newly = common.filter((d) => d > oldDates[oldDates.length - 1]);
  if (newly.some((d) => !remoteSet.has(d))) throw new Error('New dates must be complete across all 22 codes');
  const pickS = (c, d) => remoteSet.has(d) ? Math.round(byCode[c].sm.get(d)) : oldDaily.shares[c][oldAt.get(d)];
  const pickP = (c, d) => remoteSet.has(d) ? byCode[c].pm.get(d) : oldDaily.prices[c][oldAt.get(d)];
  const daily = {
    start: common[0], end: common[common.length - 1], dates: common,
    shares: Object.fromEntries(codes.map((c) => [c, common.map((d) => pickS(c, d))])),
    prices: Object.fromEntries(codes.map((c) => [c, common.map((d) => pickP(c, d))])),
  };
  console.log('daily dates', common.length, 'new', newly.length, newly.slice(-5));

  // 2) quarterly fund total shares from Eastmoney FundArchivesDatas gmbd table.
  const reportDates = new Set();
  const reportRows = {};
  await mapLimit(codes, 4, async (code) => {
    const url = `https://fundf10.eastmoney.com/FundArchivesDatas.aspx?type=gmbd&mode=0&code=${code}`;
    const txt = await fetchText(url, { headers: { Referer: `https://fundf10.eastmoney.com/gmbd_${code}.html` } });
    const re = /<tr><td>(\d{4}-\d{2}-\d{2})<\/td><td[^>]*>([^<]*)<\/td><td[^>]*>([^<]*)<\/td><td[^>]*>([^<]*)<\/td><td[^>]*>([^<]*)<\/td>/g;
    let m;
    while ((m = re.exec(txt)) !== null) {
      const d = m[1]; if (d < '2024-03-31' || !qDate(d)) continue;
      const total = Number(m[4].replace(/,/g, ''));
      const nav = Number(m[5].replace(/,/g, ''));
      if (!Number.isFinite(total)) continue;
      reportDates.add(d);
      (reportRows[d] ||= {})[code] = [Number.isFinite(nav) ? Number(nav) : null, null];
      reportRows[d][code][0] = Math.round(total * 100) / 100;
      reportRows[d][code][1] = Number.isFinite(nav) ? Math.round(nav * 100) / 100 : null;
    }
  });
  // Reports arrive one fund at a time. Avoid blocking daily updates on a partial quarter.
  const dates = [...new Set([...oldReports.dates, ...reportDates])].sort().filter(d => {
    if (codes.every(c => reportRows[d]?.[c]?.[0] > 0)) return true;
    if (oldReports.by_date[d]) { reportRows[d] = oldReports.by_date[d]; return true; }
    console.log('quarter pending complete disclosure:', d);
    return false;
  });
  // Canonical field order regardless of which async request finished first.
  const sortedRows = {};
  for (const d of dates) {
    sortedRows[d] = Object.fromEntries(codes.map((c) => [c, reportRows[d][c]]));
  }
  const reports = { source: oldReports.source, dates, by_date: sortedRows };
  await market(daily);
  try { await margin(daily); }
  catch (err) { console.warn('Keeping prior margin archive:', err.message); }
  fs.writeFileSync(path.join(SRC, 'daily.json'), JSON.stringify(daily));
  fs.writeFileSync(path.join(SRC, 'reports.json'), JSON.stringify(reports));
  console.log('reports', dates.length, 'latest', dates[dates.length - 1]);

  meta.as_of = common[common.length - 1];
  meta.upstream_generated_at = remoteMeta.generated_at || meta.upstream_generated_at;
  meta.upstream_trade_date = remoteMeta.trade_date || meta.upstream_trade_date;
  meta.source = 'H-Jett/etf-radar + 上交所/深交所逐日份额 + 东方财富收盘价 + 天天基金季报披露';
  meta.official_supplement = 'H-Jett 深市份额滞后时用深交所 fund_jjgm 官方逐日接口补齐；H-Jett 尚未收录的新交易日：沪市份额补自上交所 ETF 规模接口，深市份额补自深交所 fund_jjgm，收盘价补自东方财富日K；重叠日已与 H-Jett 核对。';
  fs.writeFileSync(path.join(SRC, 'meta.json'), JSON.stringify(meta, null, 1));

  // 3) rebuild static docs/data.
  execFileSync(process.execPath, [path.join(ROOT, 'scripts/build.mjs')], { cwd: ROOT, stdio: 'inherit' });
  execFileSync(process.execPath, [path.join(ROOT, 'scripts/build-standalone.mjs')], { cwd: ROOT, stdio: 'inherit' });
}

main().catch((err) => { console.error('refresh failed:', err); process.exit(1); });
