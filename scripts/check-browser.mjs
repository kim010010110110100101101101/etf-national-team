#!/usr/bin/env node
// Optional browser smoke check. Requires Google Chrome and the preview server.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const CHROME = process.env.CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const URL = process.env.URL || 'http://127.0.0.1:4173/';
const PORT = 9223;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'etf-national-team-smoke-'));
const chrome = spawn(CHROME, [
  '--headless=new', '--disable-gpu', '--hide-scrollbars', '--no-first-run', '--no-default-browser-check',
  `--remote-debugging-port=${PORT}`, `--user-data-dir=${profile}`, '--window-size=1440,1100', URL,
], { stdio: 'ignore' });
let ws;
let id = 0;
const pending = new Map();
const runtimeErrors = [];
let ok = false;

function send(method, params = {}) {
  return new Promise((resolve, reject) => {
    const my = ++id;
    pending.set(my, { resolve, reject });
    ws.send(JSON.stringify({ id: my, method, params }));
  });
}
async function evaluate(expression) {
  const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
  if (r.exceptionDetails) throw new Error('evaluate failed: ' + JSON.stringify(r.exceptionDetails));
  return r.result?.value;
}
function assert(cond, msg) { if (!cond) throw new Error('ASSERT: ' + msg); console.log('ok  ' + msg); }
async function waitFor(expr, timeout = 10000) {
  const start = Date.now();
  while (Date.now() - start < timeout) {
    try { if (await evaluate(expr)) return true; } catch (_) {}
    await sleep(100);
  }
  throw new Error('timeout waiting for: ' + expr);
}
async function click(selector) {
  const res = await evaluate(`(() => { const e=document.querySelector(${JSON.stringify(selector)}); if(!e) return false; e.click(); return true; })()`);
  if (!res) throw new Error('click target missing: ' + selector);
  await sleep(120);
}

try {
  let info = null;
  for (let i = 0; i < 80; i++) {
    try { info = await (await fetch(`http://127.0.0.1:${PORT}/json`)).json(); if (info.length) break; } catch (_) {}
    await sleep(250);
  }
  if (!info || !info.length) throw new Error('Chrome remote debug did not come up');
  const target = info.find((t) => t.type === 'page') || info[0];
  ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((res, rej) => { ws.addEventListener('open', res, { once: true }); ws.addEventListener('error', rej, { once: true }); });
  ws.addEventListener('message', (ev) => {
    const m = JSON.parse(ev.data);
    if (m.id && pending.has(m.id)) { const p = pending.get(m.id); pending.delete(m.id); m.error ? p.reject(new Error(JSON.stringify(m.error))) : p.resolve(m.result); }
    else if (m.method === 'Runtime.exceptionThrown') runtimeErrors.push(JSON.stringify(m.params.exceptionDetails).slice(0, 600));
  });
  await send('Runtime.enable');
  await send('Page.enable');
  await waitFor("document.documentElement.dataset.ready === 'true'");
  const base = await evaluate(`({
    ready: document.documentElement.dataset.ready, asOf: document.documentElement.dataset.asOf,
    freq: window.__APP_STATE__.freq, metric: window.__APP_STATE__.metric,
    title: document.getElementById('chartTitle').textContent,
    chartValue: document.getElementById('chartValue').textContent,
    chartValueUnit: document.getElementById('chartValueUnit').textContent,
    dayRows: document.querySelectorAll('#periodBody tr').length,
    etfRows: document.querySelectorAll('#etfBody tr').length,
    calRows: document.querySelectorAll('#calibrationBody tr').length,
    snapshotCards: document.querySelectorAll('#snapshotGrid .snap-card').length,
    constraintRows: document.querySelectorAll('#constraintBody tr').length,
    canvas: { w: document.getElementById('trendChart').width, h: document.getElementById('trendChart').height }
  })`);
  console.log(base);
  assert(base.ready === 'true', 'app ready');
  assert(base.freq === 'day' && base.metric === 'v', 'initial state day/value');
  assert(base.dayRows === 60, 'daily window has 60 trading days');
  assert(base.etfRows === 22, '22 ETF rows');
  assert(base.calRows === 12, '12 calibration rows');
  assert(base.snapshotCards === 4, '4 disclosed H0 snapshots');
  assert(base.constraintRows === 3, '3 constraint rows');
  assert(base.chartValue === '13,278.5', 'chart latest value 13,278.5');
  assert(base.canvas.w > 500 && base.canvas.h > 200, 'canvas rendered at visible size');

  await click('#freqTabs button[data-freq="week"]');
  const week = await evaluate(`({freq: window.__APP_STATE__.freq, rows: document.querySelectorAll('#periodBody tr').length, window: document.getElementById('windowLabel').textContent, title: document.getElementById('chartTitle').textContent})`);
  console.log(week);
  assert(week.freq === 'week' && week.rows === 52 && /最近1年/.test(week.window), 'week switch -> 52 rows');
  await click('#freqTabs button[data-freq="month"]');
  assert(await evaluate("document.querySelectorAll('#periodBody tr').length") === 36, 'month switch -> 36 rows');
  await click('#freqTabs button[data-freq="quarter"]');
  const quarter = await evaluate(`({freq: window.__APP_STATE__.freq, rows: document.querySelectorAll('#periodBody tr').length, q1: document.querySelector('#periodBody tr[data-date="2024-03-29"] td:nth-child(1)').innerText, cal: document.querySelectorAll('#periodBody .tag-ok').length, pending: document.querySelectorAll('#periodBody .tag-pending').length})`);
  console.log(quarter);
  assert(quarter.freq === 'quarter' && quarter.rows === 12, 'quarter switch -> 12 rows');
  assert(quarter.cal === 11 && quarter.pending === 1, '11 calibrated quarters + 1 pending');
  await evaluate("(() => { const s=document.getElementById('metricSelect'); s.value='s'; s.dispatchEvent(new Event('change',{bubbles:true})); return true; })()");
  await sleep(120);
  const sValue = await evaluate("document.getElementById('chartTitle').textContent + '|' + document.getElementById('chartValue').textContent + '|' + document.getElementById('chartValueUnit').textContent");
  console.log(sValue);
  assert(sValue.startsWith('上市份额') && sValue.includes('4,117.24') && sValue.endsWith('亿份'), 'metric switch -> listed share (Q4 partial)');

  await evaluate("(() => { const s=document.getElementById('metricSelect'); s.value='v'; s.dispatchEvent(new Event('change',{bubbles:true})); return true; })()");
  await evaluate("(() => { const e=document.getElementById('etfSearch'); e.value='510300'; e.dispatchEvent(new Event('input',{bubbles:true})); return true; })()");
  assert(await evaluate("document.querySelectorAll('#etfBody tr[data-code]').length") === 1, 'ETF search -> 1 result');
  await evaluate("(() => { const e=document.getElementById('etfSearch'); e.value=''; e.dispatchEvent(new Event('input',{bubbles:true})); return true; })()");
  await click('#etfBody tr[data-code="510300"]');
  await waitFor("window.__APP_STATE__.dlg && window.__APP_STATE__.dlg.data", 8000);
  const dialog = await evaluate(`({open: document.getElementById('etfDialog').open, title: document.getElementById('dlgTitle').textContent, stats: document.querySelectorAll('#dialogStats .mini-stat').length, rows: document.querySelectorAll('#dlgTableBody tr').length, freq: window.__APP_STATE__.dlg.freq, dlgValue: document.getElementById('dlgValue').textContent})`);
  console.log(dialog);
  assert(dialog.open && dialog.title === '沪深300ETF华泰柏瑞', 'ETF dialog opened');
  assert(dialog.stats === 5 && dialog.rows === 12, 'dialog stats and quarterly rows');
  await click('#dlgFreqTabs button[data-freq="month"]');
  assert(await evaluate("document.querySelectorAll('#dlgTableBody tr').length") === 36, 'dialog month switch -> 36 rows');
  const shot = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
  fs.writeFileSync('/tmp/etf_dialog_shot.png', Buffer.from(shot.data, 'base64'));
  await click('#dlgClose');
  assert(await evaluate("!document.getElementById('etfDialog').open && !window.__APP_STATE__.dlg"), 'dialog closed and state cleared');
  assert(runtimeErrors.length === 0, 'no runtime exceptions: ' + runtimeErrors.slice(0,3).join(' || '));
  ok = true;
} catch (err) {
  console.error('BROWSER CHECK FAILED:', err.stack || err);
  process.exitCode = 1;
} finally {
  try { ws?.close(); } catch (_) {}
  chrome.kill('SIGTERM');
  await sleep(300);
  try { fs.rmSync(profile, { recursive: true, force: true }); } catch (_) {}
  if (ok) console.log('BROWSER CHECK PASSED');
}
