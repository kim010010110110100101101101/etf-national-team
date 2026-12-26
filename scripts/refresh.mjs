#!/usr/bin/env node
// Refresh source JSON from H-Jett/etf-radar (daily series) and Eastmoney (quarter total shares).
// No SQLite, no server. Only two small JSON source files are rewritten, then build.mjs runs.
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SRC = path.join(ROOT, 'data/source');
const RAW = 'https://raw.githubusercontent.com/H-Jett/etf-radar/main/docs/data';
const UA = 'etf-national-team-static-refresh';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function fetchText(url, opts = {}, attempts = 3) {
  let lastErr;
  for (let a = 0; a < attempts; a++) {
    try {
      const res = await fetch(url, { headers: { 'User-Agent': UA, ...(opts.headers || {}) } });
      if (!res.ok) throw new Error(`HTTP ${res.status} ${url}`);
      return await res.text();
    } catch (err) { lastErr = err; if (a + 1 < attempts) await sleep(700 * (a + 1)); }
  }
  throw lastErr;
}
async function fetchJSON(url) { return JSON.parse(await fetchText(url)); }
async function mapLimit(items, limit, fn) {
  const out = new Array(items.length); let next = 0;
  async function worker() { while (true) { const i = next++; if (i >= items.length) return; out[i] = await fn(items[i], i); } }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return out;
}

const qDate = (d) => d.endsWith('-03-31') || d.endsWith('-06-30') || d.endsWith('-09-30') || d.endsWith('-12-31');

async function main() {
  const meta = JSON.parse(fs.readFileSync(path.join(SRC, 'meta.json'), 'utf8'));
  const etfFile = JSON.parse(fs.readFileSync(path.join(SRC, 'etfs.json'), 'utf8'));
  const oldDaily = JSON.parse(fs.readFileSync(path.join(SRC, 'daily.json'), 'utf8'));
  const oldReports = JSON.parse(fs.readFileSync(path.join(SRC, 'reports.json'), 'utf8'));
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
  fs.writeFileSync(path.join(SRC, 'daily.json'), JSON.stringify(daily));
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
  const dates = [...reportDates].sort();
  for (const d of dates) {
    if (codes.some((c) => !reportRows[d][c])) throw new Error('Missing report share for ' + d);
  }
  if (dates.length < oldReports.dates.length) throw new Error('Refusing to shrink report dates');
  // Canonical field order regardless of which async request finished first.
  const sortedRows = {};
  for (const d of dates) {
    sortedRows[d] = Object.fromEntries(codes.map((c) => [c, reportRows[d][c]]));
  }
  const reports = { source: oldReports.source, dates, by_date: sortedRows };
  fs.writeFileSync(path.join(SRC, 'reports.json'), JSON.stringify(reports));
  console.log('reports', dates.length, 'latest', dates[dates.length - 1]);

  meta.as_of = common[common.length - 1];
  meta.upstream_generated_at = remoteMeta.generated_at || meta.upstream_generated_at;
  meta.upstream_trade_date = remoteMeta.trade_date || meta.upstream_trade_date;
  fs.writeFileSync(path.join(SRC, 'meta.json'), JSON.stringify(meta, null, 1));

  // 3) rebuild static docs/data.
  execFileSync(process.execPath, [path.join(ROOT, 'scripts/build.mjs')], { cwd: ROOT, stdio: 'inherit' });
  execFileSync(process.execPath, [path.join(ROOT, 'scripts/build-standalone.mjs')], { cwd: ROOT, stdio: 'inherit' });
}

main().catch((err) => { console.error('refresh failed:', err); process.exit(1); });
