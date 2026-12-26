#!/usr/bin/env node
// Refresh exchange series, market observations, fund NAVs and quarterly reports.
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { updateResearch } from './research-source.mjs';
import { updateMarket } from './market-source.mjs';
import { calendar, fundNames, refreshDaily } from './daily-source.mjs';
import { quoteReader } from './quotes.mjs';
import { assess, reportHealth } from './health.mjs';
import { refreshMargin } from './margin-source.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SRC = path.join(ROOT, 'data/source');
const UA = 'etf-national-team-static-refresh';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function fetchText(url, opts = {}, attempts = 2) {
  let lastErr;
  for (let a = 0; a < attempts; a++) {
    try {
      const res = await fetch(url, { headers: { 'User-Agent': UA, ...(opts.headers || {}) }, signal: AbortSignal.timeout(opts.timeout ?? 10000) });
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

async function fetchSzseShareHistory(code, start, end, retry) {
  const errors = [];
  const merged = new Map();
  // Both exchange sites publish the same dated history. Avoid the undated, pre-open list.
  const sites = ['https://www.szse.cn','https://fund.szse.cn'];
  for (const origin of retry ? sites.reverse() : sites) {
    try {
      const rows = await szseHistory(origin, code, start, end, retry);
      for (const [date,value] of rows) if (!merged.has(date)) merged.set(date,value);
      if (merged.has(end)) return merged;
      errors.push(origin+' 未报 '+end);
    } catch (err) {
      const reason = err.cause?.code ?? err.message.match(/HTTP \d+/)?.[0] ?? err.name;
      errors.push(origin+' '+reason);
    }
  }
  if (errors.length) {
    console.warn('SZSE',code,...errors);
  }
  return merged;
}

async function szseHistory(origin, code, start, end, retry) {
  const out = new Map();
  let page = 1, pageCount = 1;
  while (page <= pageCount) {
    const u = new URL('/api/report/ShowReport/data',origin);
    for (const [k, v] of Object.entries({ SHOWTYPE: 'JSON', CATALOGID: 'fund_jjgm', TABKEY: 'tab1', txtDm: code, txtStart: start, txtEnd: end, PAGENO: String(page) })) u.searchParams.set(k, v);
    const j = JSON.parse(await fetchText(u, { timeout:retry ? 18000 : 10000, headers: { 'User-Agent': BROWSER_UA, Referer: origin+'/', Accept: 'application/json, text/javascript, */*; q=0.01' } },1));
    const blk = Array.isArray(j) ? j[0] : null;
    if (!blk) throw new Error('SZSE fund_jjgm changed format: ' + code);
    if (page === 1) pageCount = Number(blk.metadata?.pagecount || 1);
    if (!Number.isInteger(pageCount) || pageCount > 100) throw Error('Unexpected SZSE page count');
    for (const r of blk.data || []) {
      const d = r.size_date; const v = Number(String(r.current_size || '').replace(/,/g, ''));
      if (String(r.fund_code).trim() === code && d && Number.isFinite(v) && v > 0) out.set(d, Math.round(v * 10000));
    }
    page++;
  }
  return out;
}

const file = name => path.join(SRC,name+'.json');
const read = name => JSON.parse(fs.readFileSync(file(name),'utf8'));
const save = (name,data,pretty=0) => fs.writeFileSync(file(name),JSON.stringify(data,null,pretty)+'\n');
const issues = [];
function warn(label, err) {
  issues.push(label);
  console.warn(label, err?.message ?? '');
}

async function refreshReports(codes) {
  const oldReports = read('reports');
  const reportDates = new Set();
  const reportRows = {};
  await mapLimit(codes, 2, async (code) => {
    await sleep(350);
    try {
      const url = `https://fundf10.eastmoney.com/FundArchivesDatas.aspx?type=gmbd&mode=0&code=${code}`;
      const txt = await fetchText(url, { headers: { Referer: `https://fundf10.eastmoney.com/gmbd_${code}.html` } });
      const re = /<tr><td>(\d{4}-\d{2}-\d{2})<\/td><td[^>]*>([^<]*)<\/td><td[^>]*>([^<]*)<\/td><td[^>]*>([^<]*)<\/td><td[^>]*>([^<]*)<\/td>/g;
      let m, count = 0;
      while ((m = re.exec(txt)) !== null) {
        const d = m[1]; if (d < '2024-03-31' || !qDate(d)) continue;
        const total = Number(m[4].replace(/,/g, ''));
        const nav = Number(m[5].replace(/,/g, ''));
        if (!(total > 0 && nav > 0)) continue;
        count++;
        reportDates.add(d);
        (reportRows[d] ||= {})[code] = [Math.round(total*100)/100, Math.round(nav*100)/100];
      }
      if (!count) throw Error('No quarterly reports');
    } catch (err) { warn('季报份额 '+code,err); }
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
  save('reports', reports);
}

async function main() {
  const checkedAt = new Date().toISOString();
  const previous = fs.existsSync(file('status')) ? read('status') : {};
  const target = await calendar({fetchJSON,fetchText,ua:BROWSER_UA,warn});
  console.log('Session targets',target.calendar,target.expected,target.marginDue);
  let daily = read('daily');
  const marginOnly = process.argv.includes('--margin-only') && target.expected === daily.end &&
    !previous.alerts?.length && !!previous.fullAt;
  const coverage = marginOnly ? previous.coverage : {};
  if (!marginOnly) {
    const cohort = read('etfs');
    try {
      cohort.etfs = fundNames(cohort.etfs,await fetchText('https://fund.eastmoney.com/js/fundcode_search.js'));
      save('etfs',cohort,2);
    } catch (err) { warn('基金简称',err); }
    const {etfs} = cohort;
    const fallback = new Set();
    const quotes = quoteReader({start:daily.dates.at(-80),end:target.expected || daily.end,fallback,
      request:(url,referer)=>fetchText(url,{headers:{'User-Agent':BROWSER_UA,Referer:referer}},1)});
    const fetchCloses = async (code,exchange) => {
      const {rows} = await quotes({code,exchange});
      return new Map(rows.map(([date,,price])=>[date,Number(price)]));
    };
    const fetchPreOpen = codes => fetchText('https://qt.gtimg.cn/q='+codes.map(c=>'sz'+c).join(','),
      {headers:{'User-Agent':BROWSER_UA,Referer:'https://gu.qq.com/'}});
    daily = await refreshDaily({old:daily,etfs,target,fetchSseShares,fetchSzseShareHistory,
      fetchCloses,fetchJSON,fetchPreOpen,mapLimit,warn,coverage});
    console.log('Daily through',daily.end, 'target',target.expected);
    const actions = read('corporate_actions');
    await updateMarket({daily, etfs, file:file('market'), fetchJSON, mapLimit, ua:BROWSER_UA, actions, warn, quotes});
    const { archive } = await updateResearch({
      archive:read('research'), actions, daily, market:read('market'), mapLimit, warn, quotes,
      request:(url,referer)=>fetchText(url,{headers:{'User-Agent':BROWSER_UA,Referer:referer}}),
    });
    if (fallback.size) warn('行情已启用备用来源 · '+[...fallback].sort().join('、'));
    save('research',archive);
    save('corporate_actions',actions,2);
    save('daily',daily);
    save('meta',{...read('meta'),as_of:daily.end},2);
    await refreshReports(etfs.map(e=>e.code));
  } else {
    issues.push(...(previous.issues || []).filter(s=>!/^沪深京两融|^深交所日历|^上交所日历/.test(s)));
  }
  try { await refreshMargin({file:file('margin'),dates:daily.dates,fetchJSON,ua:BROWSER_UA}); }
  catch (err) { warn('沪深京两融',err); }
  const health = assess({daily,research:read('research'),margin:read('margin'),reports:read('reports'),
    target,coverage,issues,checkedAt,fullAt:marginOnly ? previous.fullAt : checkedAt});
  save('status',health,2);
  reportHealth(health);
  if (!process.argv.includes('--source-only')) {
    for (const script of ['build','build-standalone']) {
      execFileSync(process.execPath,[path.join(ROOT,'scripts',script+'.mjs')],{cwd:ROOT,stdio:'inherit'});
    }
    if (health.alerts.length) process.exitCode = 1;
  }
}

main().catch(err => { console.error('refresh failed:', err); process.exitCode = 1; });
