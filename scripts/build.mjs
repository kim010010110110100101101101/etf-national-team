#!/usr/bin/env node
// Build static JSON data for GitHub Pages. No server, no SQLite.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { alignArchive } from './research-source.mjs';
import { makeView } from '../docs/assets/history.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SRC = path.join(ROOT, 'data/source');
const DOC = path.join(ROOT, 'docs/data');
const read = (f) => JSON.parse(fs.readFileSync(path.join(SRC, f), 'utf8'));
const meta = read('meta.json');
const etfSrc = read('etfs.json');
const daily = read('daily.json');
const market = read('market.json');
const reports = read('reports.json');
const snapSrc = read('h0_snapshots.json');
const constraintsSrc = read('constraints.json');
const research = alignArchive(read('research.json'), daily, market);
const actions = read('corporate_actions.json');
const raw = { generatedAt: new Date().toISOString(), meta, daily, etfSrc, reports, snapSrc, constraintsSrc, research, actions,
  chips: market.chips, indices: market.indices, margin: read('margin.json') };
if (new Set(research.dates).size !== research.dates.length) throw Error('Duplicate trading date');
for (const [code, fund] of Object.entries(research.funds)) {
  for (const [key, values] of Object.entries(fund)) {
    if (Array.isArray(values) && values.length !== daily.dates.length) throw Error(code + ' length ' + key);
  }
  // Reject a split-like jump until both corporate action dates have been audited.
  const price = daily.prices[code] || fund.close;
  for (let i = 1; i < price.length; i++) {
    const conversion = actions.splits.find(e => e.code === code && e.date === daily.dates[i])?.factor || 1;
    if (fund.nav[i] && fund.nav[i-1] && Math.abs(fund.nav[i]*conversion/fund.nav[i-1]-1) > 0.30)
      throw Error('Review NAV conversion for ' + code + ' ' + daily.dates[i]);
    const factor = actions.splits.find(e => e.code === code && e.ex === daily.dates[i])?.factor || 1;
    if (price[i] && price[i-1] && Math.abs(price[i]*factor/price[i-1]-1) > 0.35)
      throw Error('Review unadjusted price for ' + code + ' ' + daily.dates[i]);
  }
}
const { out, series } = makeView(raw, daily.dates.at(-1));
const { windows, etfs, calibrations: calibrationRows } = out;
out.archive = raw;
fs.mkdirSync(DOC, { recursive: true });
fs.mkdirSync(path.join(DOC, 'etf'), { recursive: true });
fs.writeFileSync(path.join(DOC, 'index.json'), JSON.stringify(out));
for (const e of etfs) {
  const fout = series(e.code);
  fs.writeFileSync(path.join(DOC, 'etf', e.code + '.json'), JSON.stringify({ code: e.code, name: e.name, series: fout }));
}

console.log('built', { windows: Object.fromEntries(Object.entries(windows).map(([k, v]) => [k, v.count])), h0Total: out.meta.h0Total, h0Value: out.meta.h0Value, listedShare: out.meta.listedShare, h0Ratio: out.meta.h0RatioOfListed });
console.log('calibrations', calibrationRows.map((r) => `${r.quarter}:${r.status}:${r.diff ?? ''}`).join(' '));
console.log('files', fs.readdirSync(DOC).sort());
