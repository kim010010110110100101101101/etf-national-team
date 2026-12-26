import { initNavigation, saveDashboardURL } from './navigation.js?v=20261226-10';
import { initMonitor } from './monitor.js?v=20261226-10';
import { makeView } from './history.js?v=20261226-10';
import { initMargin } from './margin.js?v=20261226-10';
import { labTable, sourceLink } from './research.js?v=20261226-10';

const FREQ = ['day', 'week', 'month', 'quarter'];
const FNAME = { day: '日', week: '周', month: '月', quarter: '季' };
const FUNIT = { day: '个交易日', week: '周', month: '个月', quarter: '个季度' };
const METRIC = {
  raw: { unit: '亿份', digits: 2 },
  tr: { unit: '点', digits: 2 },
  v: { unit: '亿元', digits: 1 },
  s: { unit: '亿份', digits: 2 },
};
const state = { data: null, freq: 'month', metric: 's', chartType: 'line', etfSearch: '', dlg: null };
const byCode = new Map();
let maxWeight = 1;
let resizeTimer = null;

const $ = (id) => document.getElementById(id);
const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));

function fnum(v, d = 1) {
  if (v === null || v === undefined || Number.isNaN(Number(v))) return '—';
  return Number(v).toLocaleString('en-US', { minimumFractionDigits: d, maximumFractionDigits: d });
}
function signed(v, d = 1) {
  if (v === null || v === undefined || Number.isNaN(Number(v))) return '—';
  const a = Math.abs(v);
  return (v > 0 ? '+' : v < 0 ? '-' : '') + fnum(a, d);
}
function deltaClass(v) {
  return v > 0 ? 'delta-pos' : v < 0 ? 'delta-neg' : 'delta-zero';
}
function weekdayOf(s) {
  return '周' + '日一二三四五六'[new Date(s + 'T00:00:00Z').getUTCDay()];
}
function quarterEndFromLabel(q) {
  const y = Number(q.slice(0, 4));
  const n = Number(q.slice(-1));
  return new Date(Date.UTC(y, n * 3, 0)).toISOString().slice(0, 10);
}
function niceStep(span, target) {
  const raw = span / Math.max(1, target);
  const mag = 10 ** Math.floor(Math.log10(raw));
  const f = raw / mag;
  const n = f <= 1 ? 1 : f <= 2 ? 2 : f <= 5 ? 5 : 10;
  return n * mag;
}
function tickText(v, step) {
  return step >= 1 ? Number(v).toLocaleString('en-US') : Number(v).toFixed(2);
}

function showLoadError(message) {
  const el = $('loadError');
  if (el) { el.hidden = false; el.textContent = message; }
  document.documentElement.dataset.ready = 'error';
}

async function main() {
  try {
    if (window.__ETF_INLINE_DATA__) {
      state.data = window.__ETF_INLINE_DATA__.index;
    } else {
      const res = await fetch(new URL('./data/index.json', document.baseURI), { cache: 'no-store' });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      state.data = await res.json();
    }
  } catch (err) {
    console.error(err);
    showLoadError('数据加载失败。请通过 GitHub Pages 或本地预览（npm run preview）打开；读取 data/index.json 失败：' + String(err));
    return;
  }
  const raw = state.data.archive;
  applyQuery();
  bindEvents();
  const drawMargin = initMargin({ $, fnum, signed, deltaClass, niceStep });
  function selectAsOf(date) {
    const view = makeView(raw, date);
    state.data = view.out;
    state.series = view.series;
    state.actions = raw.actions;
    $('headerAsOf').classList.toggle('in-replay',date !== raw.daily.dates.at(-1));
    byCode.clear();
    for (const e of state.data.etfs) byCode.set(e.code, e);
    maxWeight = Math.max(1, ...state.data.etfs.map(e => e.weight));
    const ready = !!state.data.meta.h0Date;
    for (const opt of $$('#metricSelect option')) opt.disabled = !ready && ['v','tr'].includes(opt.value);
    if (!ready && ['v','tr'].includes(state.metric)) state.metric = 's';
    fillStatic();
    $('metricSelect').value = state.metric;
    return view;
  }
  const views = {
    trend: () => { renderOverview(); drawMargin(state.data.margin); },
    periods: renderOverview, etfs: renderEtfTable, snapshots: renderSnapshots,
    calibration: renderCalibration, constraints: renderConstraints, actions: renderActions,
  };
  const onView = initMonitor(raw, { $, $$, fnum, signed, deltaClass, selectAsOf, views });
  initNavigation({ $, $$, onView });
  document.documentElement.dataset.ready = 'true';
  window.__APP_READY__ = true;
  window.__APP_STATE__ = state;
}

function applyQuery() {
  const q = new URLSearchParams(location.search);
  const f = q.get('freq');
  if (FREQ.includes(f)) state.freq = f;
  const m = q.get('metric');
  if (Object.hasOwn(METRIC, m)) state.metric = m;
  const c = q.get('chart');
  if (c === 'line' || c === 'bar') state.chartType = c;
}

function syncURL() {
  const u = new URL(location.href);
  u.searchParams.set('freq', state.freq);
  u.searchParams.set('metric', state.metric);
  u.searchParams.set('chart', state.chartType);
  saveDashboardURL(u);
}

function syncChartTypeControls() {
  for (const b of $$('#chartTypeTabs button, #dlgChartTypeTabs button')) {
    b.setAttribute('aria-pressed', String(b.dataset.chart === state.chartType));
  }
}

function fillStatic() {
  const m = state.data.meta;
  $('headerAsOf').textContent = $('headerAsOf').classList.contains('in-replay') ? '复盘' : '截至';
  document.documentElement.dataset.asOf = m.asOf;
  $('statH0Value').textContent = fnum(m.h0Value, 1);
  $('statH0ValueSub').textContent = `${(m.h0Value / 10000).toFixed(2)} 万亿元 · 截至 ${m.asOf}`;
  $('statShare').textContent = fnum(m.listedShare, 2);
  $('statShareSub').textContent = `交易所上市份额 · ${m.asOf}`;
  $('statH0').textContent = fnum(m.h0Total, 2);
  $('statH0Sub').textContent = `汇金系 · 占2025末上市份额 ${fnum(m.h0RatioOfListed, 1)}%`;
  if (!m.h0Date) {
    $('statH0ValueSub').textContent = $('statH0Sub').textContent = '截至当日，年报尚未全部披露';
  }
  $('statCal').textContent = '—';
  $('statCalSub').textContent = '待披露';
  const lr = m.latestReport;
  if (lr) {
    $('statCal').textContent = lr.quarter;
    $('statCalSub').textContent = `已校准 · 季报 ${fnum(lr.reportTotal, 2)} 亿份 · 差 ${signed(lr.diff, 2)} 亿份`;
  }
  $('rangeChip').textContent = `${state.data.windows.month.start} → ${m.asOf}`;
  $('methodRange').textContent = `${m.displayStart} 至 ${m.asOf}，共 ${m.observations} 个共同交易日（${m.baselineDate} 为期初基准）`;
  for (const el of $$('[data-meta]')) {
    const k = el.dataset.meta;
    if (k === 'h0Total') el.textContent = fnum(m.h0Total, 2);
    if (k === 'h0Ratio') el.textContent = fnum(m.h0RatioOfListed, 1);
  }
  try {
    $('buildStamp').textContent = new Intl.DateTimeFormat('zh-CN', {
      timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false,
    }).format(new Date(m.generatedAt));
  } catch (_) { $('buildStamp').textContent = m.generatedAt; }
}

function bindEvents() {
  $('periodFreq').innerHTML = $('freqTabs').innerHTML;
  for (const tabs of [$('freqTabs'), $('periodFreq')]) tabs.addEventListener('click', (ev) => {
    const b = ev.target.closest('button[data-freq]');
    if (!b || state.freq === b.dataset.freq) return;
    state.freq = b.dataset.freq;
    syncURL();
    renderOverview();
  });
  $('metricSelect').addEventListener('change', (ev) => {
    const value = ev.target.value;
    if (!Object.hasOwn(METRIC, value)) return;
    state.metric = value;
    syncURL();
    renderOverview();
  });
  $('chartTypeTabs').addEventListener('click', (ev) => {
    const b = ev.target.closest('button[data-chart]');
    if (!b || state.chartType === b.dataset.chart) return;
    state.chartType = b.dataset.chart;
    syncURL();
    renderOverview();
  });
  $('etfSearch').addEventListener('input', (ev) => {
    state.etfSearch = ev.target.value;
    renderEtfTable();
  });
  $('etfBody').addEventListener('click', (ev) => {
    const tr = ev.target.closest('tr[data-code]');
    if (tr) openEtf(tr.dataset.code);
  });
  $('etfBody').addEventListener('keydown', (ev) => {
    const tr = ev.target.closest('tr[data-code]');
    if (tr && (ev.key === 'Enter' || ev.key === ' ')) { ev.preventDefault(); openEtf(tr.dataset.code); }
  });
  const dlg = $('etfDialog');
  $('dlgClose').addEventListener('click', () => dlg.close());
  dlg.addEventListener('click', (ev) => { if (ev.target === dlg) dlg.close(); });
  dlg.addEventListener('close', () => { state.dlg = null; });
  $('dlgFreqTabs').addEventListener('click', (ev) => {
    const b = ev.target.closest('button[data-freq]');
    if (!b || !state.dlg) return;
    state.dlg.freq = b.dataset.freq;
    renderDialog();
  });
  $('dlgChartTypeTabs').addEventListener('click', (ev) => {
    const b = ev.target.closest('button[data-chart]');
    if (!b || !state.dlg || state.chartType === b.dataset.chart) return;
    state.chartType = b.dataset.chart;
    syncURL();
    renderOverview();
    renderDialog();
  });
  window.addEventListener('resize', () => {
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(() => {
      if (!$('trend').hidden && state.data) renderOverview();
      if (state.dlg) renderDialog();
    }, 130);
  });
}

function renderOverview() {
  const d = state.data;
  const f = state.freq;
  const w = d.windows[f];
  const pts = d.periods[f];
  const last = pts[pts.length - 1];
  const metric = state.metric;
  const mcfg = METRIC[metric];
  for (const b of $$('#freqTabs button, #periodFreq button')) b.setAttribute('aria-pressed', String(b.dataset.freq === f));
  syncChartTypeControls();
  $('metricSelect').value = metric;
  $('windowLabel').textContent = `${FNAME[f]} · ${w.label} · ${w.start} → ${w.end} · ${w.count} ${FUNIT[f]}`;
  $('chartTitle').textContent = metric === 'v' ? 'H0固定基准市值 · 22只宽基合计' : '上市份额 · 22只宽基合计';
  if (metric === 'raw') $('chartTitle').textContent = '原始上市份额 · 22只宽基合计';
  if (metric === 'tr') $('chartTitle').textContent = 'H0 含息指数 · 22只宽基合计';
  $('chartSub').textContent = {
    s: '已调整拆分与合并。份额反映全部持有人，无法单独确认汇金买卖。',
    raw: '保留交易所原始单位，拆分或合并可能造成跳变。请切换可比口径核对。',
    v: '按 2025 年报 H0 × 可比收盘价回算，不含现金分红。披露前为事后假设。',
    tr: '以 2023 年末为 100，按 H0 固定组合回算，分红按除息日收盘价再投资。披露前为事后假设。',
  }[metric];
  const value = last[metric];
  const delta = last['d'+metric];
  const prev = value - (delta || 0);
  const pct = delta == null || !prev ? null : delta / prev * 100;
  $('chartValue').textContent = fnum(value, mcfg.digits);
  $('chartMeasure').textContent = last.partial ? '本期截至 '+last.t : '期末值';
  $('chartValueUnit').textContent = mcfg.unit;
  if (delta == null) {
    $('chartDelta').textContent = '—';
  } else {
    const pctText = pct == null ? '' : `（${pct > 0 ? '+' : ''}${pct.toFixed(2)}%）`;
    $('chartDelta').innerHTML = `较上期 <b class="${deltaClass(delta)}">${signed(delta, mcfg.digits)} ${mcfg.unit}</b>${pctText}`;
  }
  const converted = pts.some(p => p.events?.some(e => e.includes('×')));
  $('chartFoot').innerHTML = `<span class="short-window">${w.start} → ${w.end} · ${w.count} ${FUNIT[f]}</span>` +
    (converted ? '<span class="conversion-key">份额折算</span>' : '') + '<span>滑动查看详情</span>';
  $('trendChart').setAttribute('aria-label', `${state.freq === 'day' ? '日' : state.freq === 'week' ? '周' : state.freq === 'month' ? '月' : '季'}频度 ${$('chartTitle').textContent} · ${state.chartType === 'bar' ? '柱状图' : '折线图'}走势，${w.start} 至 ${w.end}`);
  drawChart($('trendChart'), pts, { metric, freq: f, chartType: state.chartType, tooltip: $('chartTooltip'), hoverCanvas: $('trendHover') });
  if (!$('periods').hidden) renderPeriodTable(pts);
}

function periodRowHTML(p, freq, isLatest) {
  let sub;
  if (freq === 'day') sub = weekdayOf(p.t);
  else if (freq === 'week') sub = `${p.a.slice(5)} → ${p.t.slice(5)}`;
  else if (freq === 'month') sub = `截至 ${p.t.slice(5)}`;
  else sub = `${p.a.slice(5)} → ${p.t.slice(5)}`;
  const partial = p.partial ? '<span class="pill">进行中</span>' : '';
  const ds = p.ds == null ? '<span class="muted">—</span>' : `<span class="${deltaClass(p.ds)}">${signed(p.ds, 2)}</span>`;
  const dv = p.dv == null ? '<span class="muted">—</span>' : `<span class="${deltaClass(p.dv)}">${signed(p.dv, 1)}</span>`;
  let cal = '';
  if (freq === 'quarter') {
    if (p.cal) {
      cal = `<div class="cal-cell"><span class="tag tag-ok">已校准</span><small>季报 ${fnum(p.cal.report, 2)} · 差 ${signed(p.cal.diff, 2)}</small></div>`;
    } else {
      cal = `<div class="cal-cell"><span class="tag tag-pending">待季报</span><small>报告日 ${quarterEndFromLabel(p.l)}</small></div>`;
    }
  }
  return `<tr class="${isLatest ? 'is-latest' : ''}" data-date="${p.t}">` +
    `<td><div class="period-name">${p.l}${partial}</div>${p.events ? '<small>' + p.events.join(' · ') + '</small>' : ''}<div class="period-sub">${sub}</div></td>` +
    `<td class="num">${fnum(p.s, 2)}<div class="period-sub">原始 ${fnum(p.raw, 2)}</div></td><td class="num">${ds}</td>` +
    `<td class="num">${fnum(p.v, 1)}</td><td class="num">${dv}</td><td>${cal}</td></tr>`;
}

function periodRowsHTML(points, freq) {
  return points.slice().reverse().map((p, i) => periodRowHTML(p, freq, i === 0)).join('');
}

function renderPeriodTable(pts) {
  const f = state.freq;
  const w = state.data.windows[f];
  $('periodTable').classList.toggle('hide-cal', f !== 'quarter');
  $('periodsSub').textContent = `${FNAME[f]}频度 · ${w.label} · ${w.start} → ${w.end} · ${pts.length} ${FUNIT[f]}`;
  $('periodBody').innerHTML = periodRowsHTML(pts, f);
}

function renderEtfTable() {
  const q = state.etfSearch.trim().toLowerCase();
  const arr = state.data.etfs.filter((e) => {
    if (!q) return true;
    return e.code.includes(q) || e.name.toLowerCase().includes(q) || e.shortName.toLowerCase().includes(q);
  });
  if (!arr.length) {
    $('etfBody').innerHTML = '<tr><td colspan="6" class="empty-row">没有匹配的 ETF</td></tr>';
    return;
  }
  $('etfBody').innerHTML = arr.map((e) => {
    const bw = e.weight == null ? 0 : Math.max(1.5, e.weight / maxWeight * 100).toFixed(1);
    return `<tr class="etf-row" data-code="${e.code}" tabindex="0" aria-label="查看 ${e.name} 的单只走势">` +
      `<td><div class="etf-main"><span class="etf-code">${e.code}</span><span class="etf-name">${e.name}<small>${e.exchange.toUpperCase()}</small></span></div></td>` +
      `<td class="num">${fnum(e.h0, 2)}</td>` +
      `<td class="num">${fnum(e.h0Value, 1)}</td>` +
      `<td class="weight-cell"><span class="weight-val">${fnum(e.weight, 1)}%</span><div class="weight-track"><i style="width:${bw}%"></i></div></td>` +
      `<td class="num">${fnum(e.latestShare, 2)}</td>` +
      `<td class="num">${fnum(e.h0Ratio, 2)}%</td>` +
      '</tr>';
  }).join('');
}

async function openEtf(code) {
  const e = byCode.get(code);
  if (!e) return;
  const dlg = $('etfDialog');
  if (!dlg.open) dlg.showModal();
  state.dlg = { code, e, data: null, freq: state.freq };
  $('dlgTitle').textContent = e.name;
  $('dlgKicker').textContent = `单只ETF / ${e.code} / ${e.exchange.toUpperCase()}`;
  $('dlgSub').textContent = '载入中…';
  $('dialogStats').innerHTML = '';
  $('dlgTableBody').innerHTML = '';
  $('dlgWindow').textContent = '载入中…';
  try {
    state.dlg.data = { series: state.series(code) };
    fillDialogHead();
    renderDialog();
  } catch (err) {
    console.error(err);
    if (state.dlg && state.dlg.code === code) $('dlgSub').textContent = '单只数据加载失败：' + String(err);
  }
}

function fillDialogHead() {
  const { e } = state.dlg;
  $('dlgSub').textContent = `H0 = ${fnum(e.h0, 2)} 亿份 · 占2025年末上市份额 ${fnum(e.h0Ratio, 2)}% · ${e.nAccounts} 个汇金账户`;
  if (e.h0 == null) $('dlgSub').textContent = '截至当日，年报尚未全部披露';
  const stats = [
    ['H0 份额', fnum(e.h0, 2), '亿份'],
    ['H0 基准市值', fnum(e.h0Value, 1), '亿元'],
    ['最新收盘价', fnum(e.latestPrice, 3), '元'],
    ['最新上市份额', fnum(e.latestShare, 2), '亿份'],
    ['2025 年末披露占比', fnum(e.h0Ratio, 2), '%'],
  ];
  $('dialogStats').innerHTML = stats.map(([label, value, unit]) =>
    `<div class="mini-stat"><small>${label}</small><b>${value}<span>${unit}</span></b></div>`).join('');
}

function renderDialog() {
  const d = state.dlg;
  if (!d || !d.data) return;
  const f = d.freq;
  const w = state.data.windows[f];
  const pts = d.data.series[f];
  for (const b of $$('#dlgFreqTabs button')) b.setAttribute('aria-pressed', String(b.dataset.freq === f));
  syncChartTypeControls();
  $('dlgWindow').textContent = `${FNAME[f]} · ${w.label} · ${w.start} → ${w.end} · ${w.count} ${FUNIT[f]}`;
  const last = pts[pts.length - 1];
  $('dlgValue').textContent = `H0基准市值 ${fnum(last.v, 1)} 亿元 · 可比 ${fnum(last.s, 2)} / 原始 ${fnum(last.raw, 2)} 亿份`;
  $('dlgTable').classList.toggle('hide-cal', f !== 'quarter');
  $('dlgTableBody').innerHTML = periodRowsHTML(pts, f);
  $('dlgChart').setAttribute('aria-label', `${d.e.name} ${FNAME[f]}频度 · ${state.chartType === 'bar' ? '柱状图' : '折线图'}走势`);
  drawChart($('dlgChart'), pts, { metric: state.metric, freq: f, chartType: state.chartType, tooltip: $('dlgTooltip'), hoverCanvas: $('dlgHover') });
}

function renderCalibration() {
  const rows = state.data.calibrations;
  const latest = rows.filter((r) => r.status === 'calibrated').slice(-1)[0];
  $('calLatest').hidden = !latest;
  if (latest) {
    $('calBadge').textContent = '已校准';
    $('calQuarter').textContent = `${latest.quarter} · 报告日 ${latest.reportDate}`;
    $('calLatestTitle').textContent = `季报 ${fnum(latest.reportTotal, 2)} 亿份`;
    $('calLatestDetail').textContent = `日度 ${fnum(latest.listedTotal, 2)} · 差 ${signed(latest.diff, 2)} 亿份 · ${latest.diffPct.toFixed(3)}%`;
  }
  $('calibrationBody').innerHTML = rows.slice().reverse().map((r) => {
    const pending = r.status !== 'calibrated';
    const diff = pending ? '—' : `<span class="${deltaClass(r.diff)}">${signed(r.diff, 2)}</span>`;
    const pct = pending ? '—' : `${r.diffPct.toFixed(3)}%`;
    const statusTag = pending ? '<span class="tag tag-pending">待披露</span>' : '<span class="tag tag-ok">已校准</span>';
    const fd = Object.entries(r.fundDiffs || {}).sort((a, b) => Math.abs(b[1]) - Math.abs(a[1]))[0];
    const note = (!pending && fd) ? `<br><small>主要差 ${fd[0]} ${signed(fd[1], 2)}</small>` : '';
    const match = (!pending && r.matchDate !== r.reportDate) ? `<br><small>对齐 ${r.matchDate}</small>` : '';
    const title = (!pending && r.fundDiffs) ? Object.entries(r.fundDiffs).map(([c, v]) => `${c}: ${signed(v,2)}`).join('; ') : '';
    return `<tr class="${pending ? 'pending-row' : ''}" title="${title}"><td><strong>${r.quarter}</strong></td><td>${r.reportDate}${match}${r.published ? '<br><small>齐备 ' + r.published + '</small>' : ''}</td>` +
      `<td class="num">${pending ? '—' : fnum(r.reportTotal, 2)}</td><td class="num">${fnum(r.listedTotal, 2)}</td>` +
      `<td class="num">${diff}</td><td class="num">${pct}</td><td>${statusTag}${note}</td></tr>`;
  }).join('');
}

function renderSnapshots() {
  $('snapshotGrid').innerHTML = !state.data.snapshots.length ? '截至当日暂无完整快照' : state.data.snapshots.map((s) =>
    `<div class="snap-card"><div class="snap-date">${s.date} · 齐备 ${s.published}</div>` +
    `<div class="snap-h0">${fnum(s.h0, 2)}<span>亿份</span></div>` +
    `<div class="snap-meta">市值 ${fnum(s.value, 1)} 亿元 · ${(s.value / 10000).toFixed(2)} 万亿元</div>` +
    `<span class="snap-ratio">占上市总份额 ${s.ratioPct.toFixed(1)}%</span></div>`).join('');
}

function renderConstraints() {
  const {quarters} = state.data.constraints;
  $('constraintCallout').textContent = quarters.length ?
    '合计与逐只检查必须同时通过。逐只超限时，即使合计在上限内，也不能把全部净申赎归给汇金。' : '截至当日暂无可用的完整约束数据。';
  $('constraints').querySelector('.constraint-notes').hidden = !quarters.length;
  $('constraintTable').hidden = !quarters.length;
  $('constraints').querySelector('details').hidden = !quarters.length;
  $('constraintBody').innerHTML = quarters.map(q => {
    const cap = q.cap_account_13ex159629_yi;
    const min = q.minimum13;
    const over = q.allflow_S14_yi > q.cap_account_yi;
    const count = q.rows.filter(r => !r.exception && r.all > r.cap).length;
    const negative = q.rows.filter(r => !r.exception && r.all < 0).length;
    return `<tr><td>${q.quarter}<br><small>齐备 ${q.published}</small></td>
      <td class="num">${fnum(q.S14_report_yi,2)}</td><td class="num">${fnum(cap,2)}</td>
      <td class="num">${fnum(min,2)}</td><td class="num">${fnum(q.allflow_S14_yi,2)} / ${fnum(q.cap_account_yi,2)}<br>合计${over?'超限':'未超限'}</td>
      <td class="num">${q.viol_allflow_vs_capaccount_n}/14 · ${q.viol_ratio_vs_capaccount_n}/14<br><small>固定比例合计 ${fnum(q.ratio_S14_yi,2)} 亿份</small></td>
      <td><span class="tag tag-warn">全流量法 ${count}/13 超限</span><br><small>负值 ${negative} 只 · 固定比例 ${q.rows.filter(r=>!r.exception && r.ratio>r.cap).length}/13 超限</small></td></tr>`;
  }).join('');
  $('constraintAudit').innerHTML = labTable(['期间','基金','账户假设上限','全流量法','固定比例法','检查'], quarters.flatMap(q => q.rows.map(r => [
    q.quarter, r.code, r.exception ? '不适用' : fnum(r.cap,3), fnum(r.all,3), fnum(r.ratio,3),
    r.exception ? '匿名机构例外' : [r.all < 0 ? '负持仓' : r.all > r.cap ? '全流量超限' : '', r.ratio > r.cap ? '固定比例超限' : ''].filter(Boolean).join(' · ') || '未超限',
  ])));
}

function renderActions() {
  const date = state.data.meta.asOf, {splits, dividends} = state.actions;
  const events = splits.filter(e => e.date <= date).map(e => [e.date, e.code,
    (e.factor > 1 ? '拆分' : '合并') + ' ×' + e.factor, e.ex <= date ? e.ex : '待除权',
    e.ex <= date ? sourceLink(e.id) : '待公告']);
  for (const e of dividends.filter(e => e.ex <= date)) events.push([e.record,e.code,'每份派息 '+e.cash+' 元',e.ex,
    `<a href="https://fundf10.eastmoney.com/fhsp_${e.code}.html" target="_blank" rel="noreferrer">分红记录</a>`]);
  $('actionAudit').innerHTML = labTable(['登记日','基金','事项','除权除息日','来源'], events.sort((a,b)=>b[0].localeCompare(a[0])));
}

// ---- chart ----
function tooltipHTML(p, opts) {
  const f = opts.freq;
  let head = p.t;
  if (f === 'day') head = `${p.t} · ${weekdayOf(p.t)}`;
  else if (f === 'week') head = `${p.l} · ${p.a.slice(5)} → ${p.t.slice(5)}`;
  else if (f === 'month') head = `${p.l} · 截至 ${p.t}`;
  else head = `${p.l} · 截至 ${p.t}`;
  const pv = p.dv != null && (p.v - p.dv) ? (p.dv / (p.v - p.dv) * 100) : null;
  const ps = p.ds != null && (p.s - p.ds) ? (p.ds / (p.s - p.ds) * 100) : null;
  let s = `<strong>${head}${p.partial ? ' · 进行中' : ''}</strong>`;
  if (opts.metric === 'tr') {
    s += `<div>H0 含息指数 ${fnum(p.tr,2)} 点 · 较上期 ${signed(p.dtr,2)}</div>`;
  } else if (opts.metric === 'v') {
    s += `<div>H0基准市值 <span class="tt-main">${fnum(p.v, 1)} 亿元</span></div>`;
    s += `<div class="tt-sub">较上期 ${p.dv == null ? '—' : signed(p.dv, 1) + ' 亿元'}${pv != null ? `（${pv.toFixed(2)}%）` : ''}</div>`;
  } else {
    s += `<div>可比上市份额 <span class="tt-main">${fnum(p.s, 2)} 亿份</span></div>`;
    s += `<div class="tt-sub">较上期 ${p.ds == null ? '—' : signed(p.ds, 2) + ' 亿份'}${ps != null ? `（${ps.toFixed(2)}%）` : ''}</div>`;
    s += `<div class="tt-sub">原始上市份额 ${fnum(p.raw,2)} 亿份 · 变化 ${signed(p.draw,2)}</div>`;
    if (p.cal) s += `<div class="tt-sub">季报 ${fnum(p.cal.report, 2)} · 差 ${signed(p.cal.diff, 2)}</div>`;
  }
  if (opts.metric === 'raw') s = `<strong>${head}</strong><div>原始上市份额 <span class="tt-main">${fnum(p.raw,2)} 亿份</span></div><div class="tt-sub">变化 ${signed(p.draw,2)} 亿份 · 可比 ${fnum(p.s,2)} 亿份</div>`;
  if (p.close) s += `<div class="tt-sub">收盘 ${fnum(p.close,3)} · 可比 ${fnum(p.adjustedClose,4)} 元</div>`;
  if (p.events) s += '<div class="tt-sub">' + p.events.join(' · ') + '</div>';
  return s;
}

function drawChart(canvas, points, opts) {
  if (!canvas || !points || !points.length) return;
  const ctx = canvas.getContext('2d');
  const w = canvas.clientWidth, h = canvas.clientHeight;
  if (w < 20 || h < 20) return;
  const dpr = window.devicePixelRatio || 1;
  canvas.width = Math.round(w * dpr);
  canvas.height = Math.round(h * dpr);
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, w, h);
  const hoverCanvas = opts.hoverCanvas || null;
  let hctx = null;
  if (hoverCanvas) {
    hoverCanvas.width = canvas.width;
    hoverCanvas.height = canvas.height;
    hctx = hoverCanvas.getContext('2d');
    hctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    hctx.clearRect(0, 0, w, h);
    delete hoverCanvas.dataset.index;
    delete hoverCanvas.dataset.label;
  }
  if (opts.tooltip) opts.tooltip.style.display = 'none';
  const metric = opts.metric;
  const isBar = opts.chartType === 'bar';
  const color = metric === 'v' ? '#2369bd' : '#cf7716';
  const rgb = metric === 'v' ? '35,105,189' : '207,119,22';
  const data = points.map((p) => p[metric]);
  let loData = isBar ? 0 : Math.min(...data);
  let hiData = Math.max(...data);
  if (loData === hiData) { hiData += 1; if (!isBar) loData -= 1; }
  const step = niceStep(hiData - loData, h < 340 ? 4 : 5);
  let lo = isBar ? 0 : Math.floor(loData / step) * step;
  let hi = Math.ceil(hiData / step) * step;
  if (hi <= lo) hi = lo + step;
  const compact = w < 600;
  const pad = { l: compact ? 46 : 62, r: 16, t: 26, b: 30 };
  const plotW = w - pad.l - pad.r;
  const plotH = h - pad.t - pad.b;
  const band = plotW / points.length;
  const xOf = isBar ? (i) => pad.l + (i + 0.5) * band : (i) => pad.l + (points.length === 1 ? plotW / 2 : (i / (points.length - 1)) * plotW);
  const yOf = (v) => pad.t + (hi - v) / (hi - lo) * plotH;
  ctx.save();
  ctx.font = '11px -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", sans-serif';
  ctx.textAlign = 'right';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = '#8b9caf';
  ctx.lineWidth = 1;
  for (let v = Math.ceil(lo / step) * step; v <= hi + step * 0.2; v += step) {
    const y = yOf(v);
    ctx.strokeStyle = '#e7eef6';
    ctx.beginPath(); ctx.moveTo(pad.l, y); ctx.lineTo(w - pad.r, y); ctx.stroke();
    ctx.fillText(tickText(v, step), pad.l - 8, y);
  }
  ctx.strokeStyle = '#cbd8e6';
  ctx.beginPath(); ctx.moveTo(pad.l, h - pad.b); ctx.lineTo(w - pad.r, h - pad.b); ctx.stroke();
  if (isBar) {
    const barW = Math.max(1.4, Math.min(34, band * 0.66));
    for (let i = 0; i < points.length; i++) {
      const x = xOf(i) - barW / 2;
      const bottom = h - pad.b;
      const bh = Math.max(0.6, bottom - yOf(data[i]));
      ctx.fillStyle = 'rgba(' + rgb + ', ' + (i === points.length - 1 ? 0.96 : 0.68) + ')';
      ctx.beginPath();
      if (typeof ctx.roundRect === 'function') {
        const r = Math.min(3, barW / 2);
        ctx.roundRect(x, bottom - bh, barW, bh, [r, r, 0, 0]);
      } else {
        ctx.rect(x, bottom - bh, barW, bh);
      }
      ctx.fill();
    }
  } else {
    if (points.length > 1) {
      const grad = ctx.createLinearGradient(0, pad.t, 0, h - pad.b);
      grad.addColorStop(0, 'rgba(' + rgb + ',0.19)');
      grad.addColorStop(1, 'rgba(' + rgb + ',0.01)');
      ctx.beginPath(); ctx.moveTo(xOf(0), h - pad.b);
      for (let i = 0; i < points.length; i++) ctx.lineTo(xOf(i), yOf(data[i]));
      ctx.lineTo(xOf(points.length - 1), h - pad.b); ctx.closePath();
      ctx.fillStyle = grad; ctx.fill();
    }
    ctx.beginPath();
    for (let i = 0; i < points.length; i++) { const x = xOf(i), y = yOf(data[i]); if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y); }
    ctx.strokeStyle = color; ctx.lineWidth = 2.5; ctx.lineJoin = 'round'; ctx.lineCap = 'round'; ctx.stroke();
    const showAll = points.length <= 24;
    for (let i = 0; i < points.length; i++) {
      const p = points[i]; const isLast = i === points.length - 1;
      if (!(showAll || isLast || (p.cal && opts.freq === 'quarter'))) continue;
      ctx.beginPath(); ctx.arc(xOf(i), yOf(data[i]), isLast ? 4.2 : 3, 0, Math.PI * 2);
      ctx.fillStyle = color; ctx.fill();
      if (p.cal && opts.freq === 'quarter') { ctx.strokeStyle = '#fff'; ctx.lineWidth = 1.5; ctx.stroke(); }
    }
  }
  points.forEach((p,i) => {
    if (!p.events?.some(e => e.includes('×'))) return;
    ctx.fillStyle = '#0c8277';
    ctx.beginPath(); ctx.arc(xOf(i),yOf(data[i]),5,0,Math.PI*2); ctx.fill();
    ctx.strokeStyle = '#fff'; ctx.lineWidth = 1.5; ctx.stroke();
  });
  const tickN = compact ? 3 : 5;
  const tickSet = new Set();
  for (let k = 0; k < tickN; k++) tickSet.add(Math.round(k * (points.length - 1) / (tickN - 1)));
  ctx.fillStyle = '#7b8fa3'; ctx.textBaseline = 'top'; ctx.font = '11px -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", sans-serif';
  for (const i of tickSet) {
    const p = points[i];
    let label;
    if (opts.freq === 'day') label = p.t.slice(5);
    else if (opts.freq === 'week') label = p.l;
    else label = p.l;
    ctx.textAlign = i === 0 ? 'left' : i === points.length - 1 ? 'right' : 'center';
    ctx.fillText(label, xOf(i), h - pad.b + 8);
  }
  const clearHoverGuide = () => {
    if (hctx) hctx.clearRect(0, 0, w, h);
    if (hoverCanvas) {
      delete hoverCanvas.dataset.index;
      delete hoverCanvas.dataset.label;
    }
  };
  const paintHoverGuide = (i) => {
    if (!hctx) return;
    hctx.clearRect(0, 0, w, h);
    const p = points[i];
    const x = xOf(i);
    hctx.save();
    hctx.strokeStyle = 'rgba(' + rgb + ',0.5)';
    hctx.lineWidth = 1.2;
    hctx.setLineDash([4, 4]);
    hctx.beginPath();
    hctx.moveTo(x, 4);
    hctx.lineTo(x, h - pad.b);
    hctx.stroke();
    hctx.setLineDash([]);
    if (!isBar) {
      const y = yOf(data[i]);
      hctx.beginPath(); hctx.arc(x, y, 8, 0, Math.PI * 2);
      hctx.fillStyle = 'rgba(' + rgb + ',0.2)'; hctx.fill();
      hctx.beginPath(); hctx.arc(x, y, 4.3, 0, Math.PI * 2);
      hctx.fillStyle = color; hctx.fill();
      hctx.strokeStyle = '#fff'; hctx.lineWidth = 1.6; hctx.stroke();
    }
    const label = opts.freq === 'day' ? p.t : p.l;
    hctx.font = '600 11px -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", sans-serif';
    const tw = hctx.measureText(label).width;
    const bw = tw + 14;
    const bh = 20;
    const bx = Math.max(pad.l, Math.min(w - pad.r - bw, x - bw / 2));
    const by = 3;
    hctx.beginPath();
    if (typeof hctx.roundRect === 'function') hctx.roundRect(bx, by, bw, bh, 10);
    else hctx.rect(bx, by, bw, bh);
    hctx.fillStyle = '#10283f'; hctx.fill();
    hctx.fillStyle = '#fff'; hctx.textAlign = 'center'; hctx.textBaseline = 'middle';
    hctx.fillText(label, bx + bw / 2, by + bh / 2 + 0.5);
    hoverCanvas.dataset.index = String(i);
    hoverCanvas.dataset.label = label;
    hctx.restore();
  };
  if (opts.tooltip) {
    const tooltip = opts.tooltip;
    const shell = tooltip.parentElement;
    const onMove = (ev) => {
      const rect = canvas.getBoundingClientRect();
      const mx = ev.clientX - rect.left;
      const rel = Math.min(1, Math.max(0, (mx - pad.l) / plotW));
      const i = isBar
        ? Math.min(points.length - 1, Math.floor(rel * points.length))
        : Math.max(0, Math.min(points.length - 1, Math.round(rel * (points.length - 1))));
      paintHoverGuide(i);
      tooltip.innerHTML = tooltipHTML(points[i], opts);
      tooltip.style.display = 'block';
      const sr = shell.getBoundingClientRect();
      const tw = tooltip.offsetWidth, th = tooltip.offsetHeight;
      let x = ev.clientX - sr.left + 16;
      if (x + tw > sr.width - 6) x = ev.clientX - sr.left - tw - 16;
      if (x < 6) x = 6;
      let y = ev.clientY - sr.top - th - 12;
      if (y < 4) y = ev.clientY - sr.top + 18;
      if (y + th > sr.height - 4) y = sr.height - th - 4;
      tooltip.style.left = x + 'px'; tooltip.style.top = y + 'px';
    };
    canvas.onpointermove = onMove;
    canvas.onpointerdown = onMove;
    canvas.onpointerleave = () => { clearHoverGuide(); tooltip.style.display = 'none'; };
  }
  ctx.restore();
}

if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', main);
else main();
