#!/usr/bin/env node
// Optional browser smoke check. Requires Google Chrome and the preview server.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const CHROME = process.env.CHROME || (process.platform === 'win32'
  ? path.join(process.env.LOCALAPPDATA, 'Google/Chrome/Application/chrome.exe')
  : process.platform === 'darwin' ? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' : 'google-chrome');
const URL = process.env.URL || 'http://127.0.0.1:4173/';
const PORT = 9223;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'etf-national-team-smoke-'));
const chrome = spawn(CHROME, [
  '--headless=new', '--disable-gpu', '--hide-scrollbars', '--no-first-run', '--no-default-browser-check',
  `--remote-debugging-port=${PORT}`, `--user-data-dir=${profile}`, '--window-size=1440,1500', URL,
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


async function navigate(id) {
  const link = 'a[href="#' + id + '"]';
  const primary = await evaluate("!!document.querySelector('.top-nav " + link + "')");
  const selector = (primary ? '.top-nav ' : '.sub-nav:not([hidden]) ') + link;
  await click(selector);
  await waitFor("document.documentElement.dataset.view === '" + id + "'");
  assert(await evaluate(`document.querySelector('#${id}').offsetHeight > 0 &&
    document.querySelectorAll('main > section:not([hidden])').length === ${id === 'trend' ? 2 : 1} &&
    document.querySelectorAll('.top-nav [aria-current="page"]').length === 1 &&
    document.querySelector('.sub-nav:not([hidden]) [aria-current="page"]').hash === '#${id}'`),
    'active view and navigation: ' + id);
}

async function canvasHash(selector) {
  const sel = JSON.stringify(selector);
  return evaluate("(() => { const c = document.querySelector(" + sel + "); const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data; let h = 2166136261; for (let i = 0; i < d.length; i += 97) h = Math.imul(h ^ d[i], 16777619); return h >>> 0; })()");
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
  assert(await evaluate("document.querySelectorAll('main > section:not([hidden])').length === 2 && !document.querySelector('#eventTable table') && !document.querySelector('#tradeRows tr')"), 'home renders the two main charts and defers research and trades');
  const base = await evaluate(`({
    ready: document.documentElement.dataset.ready, asOf: document.documentElement.dataset.asOf,
    freq: window.__APP_STATE__.freq, metric: window.__APP_STATE__.metric, chartType: window.__APP_STATE__.chartType,
    title: document.getElementById('chartTitle').textContent,
    chartValue: document.getElementById('chartValue').textContent,
    chartValueUnit: document.getElementById('chartValueUnit').textContent,
    windowLabel: document.getElementById('windowLabel').textContent,
    canvas: { w: document.getElementById('trendChart').width, h: document.getElementById('trendChart').height }
  })`);
  const exp = await evaluate(`(() => {
    const {windows,meta,calibrations,periods} = window.__APP_STATE__.data;
    return {windows, share: meta.listedShare.toLocaleString('en-US', {minimumFractionDigits:2}),
      cal: calibrations.length, pending: periods.quarter.filter(p=>!p.cal).length};
  })()`);
  const w = exp.windows;
  assert(await evaluate("document.querySelector('main > :first-child')?.id === 'trend' && document.querySelector('.top-nav a')?.hash === '#trend'"), 'trend leads page and navigation');
  assert(await evaluate("document.querySelector('#trend + #margin') && document.querySelector('#marginTabs [aria-pressed=true]').dataset.freq === 'day' && document.querySelectorAll('#marginMarkets tbody tr').length === 3"), 'independent daily margin chart follows trend and includes three markets');
  for (const freq of ['day', 'week', 'month', 'quarter']) {
    await click('#marginTabs [data-freq=' + freq + ']');
    const matches = await evaluate(`(() => {
      const rows = window.__APP_STATE__.data.margin.periods['${freq}'];
      return window.__APP_STATE__.freq === 'month' && document.querySelectorAll('#marginRows tr').length === rows.length &&
        document.querySelector('#marginPoint').textContent.includes(rows.at(-1).date) &&
        document.querySelector('#marginPlot path.balance').getAttribute('d').startsWith('M');
    })()`);
    assert(matches, 'margin period, chart and detail table agree for ' + freq);
  }
  await click('#marginMode [data-mode=compare]');
  assert(await evaluate("!!document.querySelector('#marginPlot path.wide') && location.search.includes('marginView=compare')"), 'margin overlay and URL reflect comparison mode');
  await click('#marginSummary');
  await click('#marginRows tr:nth-child(2) button');
  assert(await evaluate("!document.querySelector('#marginReset').hidden && document.querySelector('#marginPoint').textContent.includes(window.__APP_STATE__.data.margin.periods.quarter.at(-2).date)"), 'margin detail row pins the corresponding point');
  await click('#marginReset');
  await click('#marginSummary');
  await click('#marginMode [data-mode=level]');
  await click('#marginTabs [data-freq=day]');
  await navigate('monitor');
  assert(await evaluate("!document.querySelector('#scopeTabs, [data-scope], #periodSummary table') && document.querySelector('#periodSummary').textContent.includes('22 只宽基') && !/半导体|芯片/.test(document.querySelector('#monitor').innerText)"), 'monitor only shows broad fund data');
  await navigate('trade');
  assert(await evaluate("document.querySelectorAll('#tradeRows tr').length === 22"), '22 broad funds in trade detail');
  await navigate('monitor');
  await click('#spanTabs [data-span="60"]');
  assert(await evaluate("document.querySelectorAll('#flowDays tr').length") === 60, '60 flow days');
  const priorDate = await evaluate('window.__APP_STATE__.data.monitor.broad.days.at(-2).date');
  await click('#flowDays tr:nth-child(2) button');
  await navigate('trade');
  assert(await evaluate("document.getElementById('tradeTitle').innerText.includes(" + JSON.stringify(priorDate) + ")"), 'day switching updates trades');
  assert(await evaluate("window.__APP_STATE__.data.meta.asOf === document.getElementById('monitorDay').value && window.__APP_STATE__.data.windows.month.end === document.getElementById('monitorDay').value"), 'as-of date also drives trend');
  await click('#latestDay');
  await navigate('monitor');
  await navigate('research');
  assert(await evaluate("!document.querySelector('#exposure, a[href=\"#exposure\"]') && document.querySelectorAll('.sub-nav:not([hidden]) a').length === 4 && document.querySelector('#filters').hidden"), 'four research views without sector tabs or exposure page');
  assert(await evaluate("document.querySelectorAll('#rateTable tbody tr').length === 4 && document.querySelector('#research').textContent.includes('22 只宽基')"), 'broad research includes four rate horizons');
  await navigate('alarms');
  assert(await evaluate("document.querySelectorAll('#alarmTable tbody tr').length === 22 && [...document.querySelectorAll('#alarmTable tbody tr')].every(r => r.cells[0].textContent.slice(0,6) in window.__APP_STATE__.data.monitor.broad.names)"), 'alarms cover all 22 broad funds only');
  await navigate('monitor');
  assert(await evaluate("!location.search.includes('scope=') && document.querySelector('#compareIndex').value === '0' && document.querySelector('#compareIndex').options[0].text.includes('22 只')"), 'industry research cannot change monitor scope');
  await navigate('trade');
  assert(await evaluate("document.querySelectorAll('#tradeRows tr').length === 22 && [...document.querySelectorAll('#tradeRows tr')].every(r => r.dataset.code in window.__APP_STATE__.data.monitor.broad.names)"), 'industry selection cannot leak into trade detail');
  await navigate('research');
  await navigate('peers');
  assert(await evaluate("document.querySelectorAll('#groupTable tbody tr').length === 6 && !document.querySelector('#filters').hidden"), 'six broad peer groups retain the period selector');
  await navigate('events');
  assert(await evaluate("document.querySelectorAll('#eventTable tbody tr').length === 4"), 'four event study horizons');
  await evaluate("(() => { const s=document.getElementById('monitorDay'); s.value='2026-03-30'; s.dispatchEvent(new Event('change')); })()");
  await navigate('trend');
  assert(await evaluate("document.querySelector('#marginAsOf').textContent.includes('2026-03-27') && document.querySelector('#marginStatus').textContent.includes('前一交易日')"), 'Monday replay stops at prior Friday margin balances');
  await navigate('snapshots');
  await navigate('constraints');
  assert(await evaluate("document.querySelector('#metricSelect option[value=v]').disabled && document.querySelectorAll('#snapshotGrid .snap-card').length === 3 && !document.querySelector('#constraintBody tr')"), 'hide unpublished H0 and constraints');
  await click('#latestDay');
  await navigate('snapshots');
  base.snapshotCards = await evaluate("document.querySelectorAll('#snapshotGrid .snap-card').length");
  await navigate('calibration');
  base.calRows = await evaluate("document.querySelectorAll('#calibrationBody tr').length");
  await navigate('constraints');
  base.constraintRows = await evaluate("document.querySelectorAll('#constraintBody tr').length");
  await navigate('method');
  await navigate('sources');
  await navigate('actions');
  await navigate('trend');
  await navigate('periods');
  base.periodRows = await evaluate("document.querySelectorAll('#periodBody tr').length");
  await navigate('etfs');
  base.etfRows = await evaluate("document.querySelectorAll('#etfBody tr').length");
  await navigate('trend');
  console.log(base);
  assert(base.ready === 'true', 'app ready');
  assert(base.freq === 'month' && base.metric === 's' && base.chartType === 'line', 'initial state month/share/line');
  assert(base.periodRows === w.month.count && base.windowLabel.includes('最近3年'), 'monthly window has matching periods');
  assert(base.etfRows === 22, '22 ETF rows');
  assert(base.calRows === exp.cal, 'calibration rows');
  assert(base.snapshotCards === 4, '4 disclosed H0 snapshots');
  assert(base.constraintRows === 3, '3 constraint rows');
  assert(base.chartValue === exp.share && base.chartValueUnit === '亿份', 'chart latest shares');
  assert(base.canvas.w > 500 && base.canvas.h > 200, 'canvas rendered at visible size');

  const hover = await evaluate(`(() => {
    const c = document.getElementById('trendChart');
    const r = c.getBoundingClientRect();
    c.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, clientX: r.left + r.width * 0.62, clientY: r.top + r.height * 0.45 }));
    const h = document.getElementById('trendHover');
    const d = h.getContext('2d').getImageData(0, 0, h.width, h.height).data;
    let painted = 0;
    for (let i = 3; i < d.length; i += 4) if (d[i]) painted++;
    return { index: h.dataset.index, label: h.dataset.label, painted, tip: document.getElementById('chartTooltip').style.display, tipText: document.getElementById('chartTooltip').innerText };
  })()`);
  console.log(hover);
  const hoverShot = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
  fs.writeFileSync(path.join(os.tmpdir(), 'etf_hover_shot.png'), Buffer.from(hoverShot.data, 'base64'));
  assert(hover.index != null && hover.label && hover.painted > 100 && hover.tip === 'block', 'hover shows vertical guide and date badge');
  assert(hover.tipText.includes(hover.label), 'hover date badge matches tooltip date');
  assert(hover.tipText.includes('上市份额') && !hover.tipText.includes('H0基准市值'), 'share tooltip shows only the selected share metric');
  const hoverCleared = await evaluate(`(() => {
    const c = document.getElementById('trendChart');
    c.dispatchEvent(new PointerEvent('pointerleave'));
    const h = document.getElementById('trendHover');
    const d = h.getContext('2d').getImageData(0, 0, h.width, h.height).data;
    let painted = 0;
    for (let i = 3; i < d.length; i += 4) if (d[i]) painted++;
    return { index: h.dataset.index || null, painted, tip: document.getElementById('chartTooltip').style.display };
  })()`);
  console.log(hoverCleared);
  assert(hoverCleared.painted === 0 && !hoverCleared.index && hoverCleared.tip === 'none', 'hover guide clears on pointer leave');

  const lineHash = await canvasHash('#trendChart');
  await click('#chartTypeTabs button[data-chart="bar"]');
  await sleep(150);
  const barView = await evaluate(`({type: window.__APP_STATE__.chartType, pressedLine: document.querySelector('#chartTypeTabs button[data-chart="line"]').getAttribute('aria-pressed'), pressedBar: document.querySelector('#chartTypeTabs button[data-chart="bar"]').getAttribute('aria-pressed'), aria: document.getElementById('trendChart').getAttribute('aria-label'), query: location.search})`);
  console.log(barView);
  assert(barView.type === 'bar' && barView.pressedLine === 'false' && barView.pressedBar === 'true', 'chart type switch -> bar state');
  assert(barView.aria.includes('柱状图'), 'chart type switch updates canvas aria-label');
  assert(/[?&]chart=bar(&|$)/.test(barView.query), 'chart type is written to URL');
  const barHash = await canvasHash('#trendChart');
  assert(lineHash !== barHash, 'bar mode re-renders the canvas');

  await click('#freqTabs button[data-freq="week"]');
  await navigate('periods');
  const week = await evaluate(`({freq: window.__APP_STATE__.freq, rows: document.querySelectorAll('#periodBody tr').length, window: document.getElementById('windowLabel').textContent, title: document.getElementById('chartTitle').textContent})`);
  console.log(week);
  assert(week.freq === 'week' && week.rows === w.week.count && /最近1年/.test(week.window), 'week switch -> weekly rows');
  await click('#periodFreq button[data-freq="month"]');
  assert(await evaluate("document.querySelectorAll('#periodBody tr').length") === w.month.count, 'month switch -> monthly rows');
  await click('#periodFreq button[data-freq="quarter"]');
  const quarter = await evaluate(`({freq: window.__APP_STATE__.freq, rows: document.querySelectorAll('#periodBody tr').length, cal: document.querySelectorAll('#periodBody .tag-ok').length, pending: document.querySelectorAll('#periodBody .tag-pending').length})`);
  console.log(quarter);
  assert(quarter.freq === 'quarter' && quarter.rows === w.quarter.count, 'quarter switch -> quarterly rows');
  assert(quarter.cal + quarter.pending === w.quarter.count && quarter.pending === exp.pending, 'calibrated and pending quarters');
  await navigate('trend');
  assert(await evaluate("document.querySelector('#freqTabs [aria-pressed=true]').dataset.freq === 'quarter'"), 'period table frequency carries over to the main chart');
  await evaluate("(() => { const s=document.getElementById('metricSelect'); s.value='s'; s.dispatchEvent(new Event('change',{bubbles:true})); return true; })()");
  await sleep(120);
  const sValue = await evaluate("document.getElementById('chartTitle').textContent + '|' + document.getElementById('chartValue').textContent + '|' + document.getElementById('chartValueUnit').textContent");
  console.log(sValue);
  assert(sValue.startsWith('上市份额') && sValue.includes(exp.share) && sValue.endsWith('亿份'), 'metric switch -> listed share');

  await evaluate("(() => { const s=document.getElementById('metricSelect'); s.value='v'; s.dispatchEvent(new Event('change',{bubbles:true})); return true; })()");
  const vHover = await evaluate(`(() => {
    const c = document.getElementById('trendChart'); const r = c.getBoundingClientRect();
    c.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, clientX: r.left + r.width * 0.5, clientY: r.top + r.height * 0.5 }));
    const t = document.getElementById('chartTooltip').innerText;
    c.dispatchEvent(new PointerEvent('pointerleave'));
    return t;
  })()`);
  console.log(vHover);
  assert(vHover.includes('H0基准市值') && !vHover.includes('上市份额'), 'H0 tooltip shows only the selected H0 metric');
  await navigate('etfs');
  await evaluate("(() => { const e=document.getElementById('etfSearch'); e.value='510300'; e.dispatchEvent(new Event('input',{bubbles:true})); return true; })()");
  assert(await evaluate("document.querySelectorAll('#etfBody tr[data-code]').length") === 1, 'ETF search -> 1 result');
  await evaluate("(() => { const e=document.getElementById('etfSearch'); e.value=''; e.dispatchEvent(new Event('input',{bubbles:true})); return true; })()");
  await click('#etfBody tr[data-code="510300"]');
  await waitFor("window.__APP_STATE__.dlg && window.__APP_STATE__.dlg.data", 8000);
  const dialog = await evaluate(`({open: document.getElementById('etfDialog').open, title: document.getElementById('dlgTitle').textContent, stats: document.querySelectorAll('#dialogStats .mini-stat').length, rows: document.querySelectorAll('#dlgTableBody tr').length, freq: window.__APP_STATE__.dlg.freq, dlgValue: document.getElementById('dlgValue').textContent})`);
  console.log(dialog);
  assert(dialog.open && dialog.title === '沪深300ETF华泰柏瑞', 'ETF dialog opened');
  assert(dialog.stats === 5 && dialog.rows === w.quarter.count, 'dialog stats and quarterly rows');
  const dialogHover = await evaluate(`(() => {
    const c = document.getElementById('dlgChart');
    const r = c.getBoundingClientRect();
    c.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, clientX: r.left + r.width * 0.35, clientY: r.top + r.height * 0.5 }));
    const h = document.getElementById('dlgHover');
    const d = h.getContext('2d').getImageData(0, 0, h.width, h.height).data;
    let painted = 0;
    for (let i = 3; i < d.length; i += 4) if (d[i]) painted++;
    const out = { index: h.dataset.index, label: h.dataset.label, painted, tip: document.getElementById('dlgTooltip').style.display, tipText: document.getElementById('dlgTooltip').innerText };
    c.dispatchEvent(new PointerEvent('pointerleave'));
    return out;
  })()`);
  console.log(dialogHover);
  assert(dialogHover.index != null && dialogHover.label && dialogHover.painted > 100 && dialogHover.tip === 'block', 'dialog chart hover shows guide and date badge');
  assert(dialogHover.tipText.includes('H0基准市值') && !dialogHover.tipText.includes('上市份额') && !dialogHover.tipText.includes('季报'), 'dialog tooltip follows selected H0 metric only');
  const dlgType = await evaluate("({type: window.__APP_STATE__.chartType, pressedLine: document.querySelector('#dlgChartTypeTabs [data-chart=line]').getAttribute('aria-pressed'), pressedBar: document.querySelector('#dlgChartTypeTabs [data-chart=bar]').getAttribute('aria-pressed')})");
  console.log(dlgType);
  assert(dlgType.type === 'bar' && dlgType.pressedBar === 'true' && dlgType.pressedLine === 'false', 'dialog inherits shared bar chart type');
  await click('#dlgFreqTabs button[data-freq="month"]');
  assert(await evaluate("document.querySelectorAll('#dlgTableBody tr').length") === w.month.count, 'dialog month switch -> monthly rows');
  const dlgBarHash = await canvasHash('#dlgChart');
  await click('#dlgChartTypeTabs button[data-chart="line"]');
  await sleep(150);
  const dlgAfter = await evaluate(`({type: window.__APP_STATE__.chartType, dlgLine: document.querySelector('#dlgChartTypeTabs [data-chart=line]').getAttribute('aria-pressed'), mainLine: document.querySelector('#chartTypeTabs [data-chart=line]').getAttribute('aria-pressed'), query: location.search})`);
  console.log(dlgAfter);
  assert(dlgAfter.type === 'line' && dlgAfter.dlgLine === 'true' && dlgAfter.mainLine === 'true', 'dialog chart type toggle updates both controls');
  assert(/[?&]chart=line(&|$)/.test(dlgAfter.query), 'dialog chart type is written to URL');
  const dlgLineHash = await canvasHash('#dlgChart');
  assert(dlgBarHash !== dlgLineHash, 'dialog chart type switch re-renders the canvas');
  const shot = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
  fs.writeFileSync(path.join(os.tmpdir(), 'etf_dialog_shot.png'), Buffer.from(shot.data, 'base64'));
  await click('#dlgClose');
  assert(await evaluate("!document.getElementById('etfDialog').open && !window.__APP_STATE__.dlg"), 'dialog closed and state cleared');
  const reloadUrl = new globalThis.URL(URL);
  reloadUrl.searchParams.set('freq', 'day');
  reloadUrl.searchParams.set('metric', 's');
  reloadUrl.searchParams.set('chart', 'bar');
  reloadUrl.searchParams.set('marginFreq', 'week');
  reloadUrl.searchParams.set('marginMetric', 'lending');
  reloadUrl.searchParams.set('marginView', 'compare');
  await send('Page.navigate', { url: reloadUrl.href });
  await sleep(200);
  await waitFor("window.__APP_STATE__ && window.__APP_STATE__.chartType === 'bar' && document.getElementById('chartTitle').textContent.startsWith('上市份额')");
  await navigate('periods');
  const reloaded = await evaluate(`({type: window.__APP_STATE__.chartType, metric: window.__APP_STATE__.metric, barPressed: document.querySelector('#chartTypeTabs [data-chart=bar]').getAttribute('aria-pressed'), rows: document.querySelectorAll('#periodBody tr').length})`);
  console.log(reloaded);
  assert(reloaded.type === 'bar' && reloaded.metric === 's' && reloaded.barPressed === 'true' && reloaded.rows === w.day.count, 'URL query restores chart type and metric');
  await navigate('trend');
  assert(await evaluate("document.querySelector('#marginTabs [aria-pressed=true]').dataset.freq === 'week' && document.querySelector('#marginMetric').value === 'lending' && !!document.querySelector('#marginPlot path.wide')"), 'URL restores independent margin settings');
  await send('Emulation.setDeviceMetricsOverride', { width: 320, height: 720, deviceScaleFactor: 1, mobile: true });
  await sleep(250);
  assert(await evaluate("document.querySelector('.top-nav').offsetHeight > 0 && document.documentElement.scrollWidth <= innerWidth"), 'mobile navigation remains available');
  await click('.margin-foot a');
  await waitFor("document.getElementById('marginMethod').open && document.documentElement.dataset.view === 'method'");
  const legacyUrl = new globalThis.URL(URL);
  legacyUrl.search = '?scope=chips&group=980017&date=2026-12-22&span=20';
  legacyUrl.hash = 'exposure';
  await send('Page.navigate', { url: legacyUrl.href });
  await waitFor("document.documentElement.dataset.ready === 'true' && document.documentElement.dataset.view === 'research'");
  assert(await evaluate("location.hash === '#research' && !/[?&](scope|group)=/.test(location.search) && document.querySelector('#monitorDay').value === '2026-12-22' && document.querySelectorAll('#bubblePlot circle').length === 22"), 'legacy industry bookmark opens broad research and keeps replay date');
  legacyUrl.hash = 'monitor';
  await send('Page.navigate', { url: legacyUrl.href });
  await waitFor("document.documentElement.dataset.ready === 'true' && document.documentElement.dataset.view === 'monitor'");
  assert(await evaluate("document.querySelector('#monitorDay').value === '2026-12-22' && document.querySelectorAll('#flowDays tr').length === 20 && !/[?&](scope|group)=/.test(location.search) && document.querySelector('#compareKey').textContent.includes('沪深300')"), 'legacy monitor URL retains date and window and resets industry filters');
  await navigate('trade');
  await click('#latestDay');
  await evaluate('history.back()');
  await waitFor("document.documentElement.dataset.view === 'monitor'");
  assert(await evaluate("!location.search.includes('date=') && document.querySelector('#latestDay').disabled && !document.querySelector('#scopeTabs')"), 'browser back keeps date and URL in sync');
  await evaluate('history.forward()');
  await waitFor("document.documentElement.dataset.view === 'trade'");
  assert(await evaluate("document.querySelectorAll('#tradeRows tr').length === 22 && document.documentElement.scrollWidth <= innerWidth"), 'browser forward shows the broad sample on mobile');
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
