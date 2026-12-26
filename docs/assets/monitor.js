import { basket, exclude, risk } from './finance.js?v=20261226-6';
import { renderResearch } from './research.js?v=20261226-9';
import { saveDashboardURL } from './navigation.js?v=20261226-8';
// Separate from the long-term H0 view. All comparisons use a common trading date.
export function initMonitor(raw, { $, $$, fnum, signed, deltaClass, selectAsOf, views }) {
  let data, view, list;
  const dateInput = $('monitorDay'), benchmark = $('compareIndex'), sort = $('tradeSort');
  const money = v => v == null ? '待补' : signed(v, 2);
  const units = value => value == null ? null : value / 1e8;
  const color = (v, n = 2, suffix = '') => v == null ? '—' :
    '<span class="' + deltaClass(v) + '">' + signed(v, n) + suffix + '</span>';
  const breadth = r => r.up == null ? '待补' : [r.up, r.flat, r.down].join(' / ');
  const ratio = (v, start) => v > 0 && start > 0 ? (v / start - 1) * 100 : null;
  const total = list => list.every(Number.isFinite) ? list.reduce((a, b) => a + b, 0) : null;
  const params = new URLSearchParams(location.search);
  const dates = raw.daily.dates.slice(1);
  // The optional industry sample belongs only to the two research views.
  let researchScope = ['#research','#alarms'].includes(location.hash) && params.get('scope') === 'chips' ? 'chips' : 'broad';
  let span = [5, 20, 60].includes(+params.get('span')) ? +params.get('span') : 5;
  // Non-trading-day links resolve backward only, never to a later session.
  const requested = params.get('date');
  let selected = requested && /^\d{4}-\d{2}-\d{2}$/.test(requested) ?
    dates.findLast(date => date <= requested) ?? dates[0] : dates.at(-1);
  let options = [];
  const method = $('exclusion');
  const invalidDate = params.has('date') && !dates.includes(params.get('date'));
  if ([...method.options].some(o => o.value === params.get('exclude'))) method.value = params.get('exclude');
  const point = () => list.at(-1);
  function refreshView() {
    if (view?.out.meta.asOf === selected) return;
    view = selectAsOf(selected);
    data = view.out.monitor;
  }
  for (const date of dates.slice().reverse()) dateInput.add(new Option(date, date));

  function setBenchmarks() {
    // Only the comparison plot can be narrowed to a matching index family.
    const groups = [
      ['000300', '全部 22 只', null], ['000300', '沪深300 4 只', ['510300', '510310', '510330', '159919']],
      ['000688', '科创50 2 只', ['588050', '588080']], ['399006', '创业板 3 只', ['159915', '159952', '159977']],
      ['000852', '中证1000 4 只', ['512100', '159845', '560010', '159629']],
      ['000905', '中证500 3 只', ['510500', '512500', '159922']], ['000016', '上证50 2 只', ['510050', '510100']],
    ];
    options = groups.map(([code, name, codes]) => ({ name, codes, index: data.indices.find(x => x.code === code) }));
    benchmark.replaceChildren(...options.map((g, i) => new Option(g.codes ? g.name : g.name + ' / ' + g.index.name, i)));
  }

  function renderStats() {
    const d = point(), count = d.rows.length;
    const hot = d.rows.filter(r => r.unusual);
    const missing = d.rows.filter(r => r.unusual == null).length;
    const card = (label, value, unit, note) =>
      '<div><div class="stat-label">' + label + '</div><strong>' + value + '</strong><small>' +
      unit + '</small><div class="monitor-caption">' + note + '</div></div>';
    const warning = $('monitorWarning');
    const issues = [];
    const missingDays = list.filter(x => x.flow == null).length;
    if (missingDays) issues.push('窗口内 ' + missingDays + ' 日缺完整申赎数据');
    if (d.priced < count) issues.push('净申赎可计算 ' + d.priced + '/' + count + ' 只');
    if (missing) issues.push(missing + ' 只缺成交额或历史均值');
    if (d.rows.some(r => r.close == null || r.pricePct == null)) issues.push('部分行情待补');
    warning.hidden = !issues.length;
    warning.textContent = issues.join('，') + '。缺失项不按零计算。';
    $('flowStats').innerHTML =
      card('当日净申赎估算', money(d.flow), '亿元', '上市份额 ' + signed(units(d.delta), 3) + ' 亿份') +
      card('份额增 / 平 / 减', breadth(d), '只',
        d.top == null ? '数据待补' : d.top.length ? '剔除 ' + d.top.join(' · ') : '无符合条件的基金') +
      card('剔除后当日净额', money(d.residual), '亿元',
        d.top == null ? '数据待补' : '其余 ' + (count - d.top.length) + ' 只 ' + signed(units(d.residualDelta), 3) + ' 亿份') +
      card('异常放量 · ≥ ' + data.unusualRatio + ' 倍', missing === count ? '待补' : hot.length, '只',
        hot.length ? hot.map(r => r.code).join(' · ') : '相对此前 20 日均额');
  }

  function renderTrades() {
    $('tradeTitle').textContent = '宽基交易明细 · ' + selected;
    const d = point();
    const key = sort.value === 'redemptions' ? 'flow' : sort.value;
    const direction = ['premium', 'redemptions'].includes(sort.value) ? 1 : -1;
    const rows = d.rows.map(r => ({...r, absFlow: r.flow == null ? null : Math.abs(r.flow)})).sort((a, b) => {
      if (a[key] == null || b[key] == null) return Number(a[key] == null) - Number(b[key] == null);
      return direction * (a[key] - b[key]) || a.code.localeCompare(b.code);
    });
    $('tradeRows').innerHTML = rows.map(r => {
      const rank = d.top?.indexOf(r.code) ?? -1;
      const badge = rank < 0 ? '' : '<span class="tag tag-pending">剔除 ' + (rank + 1) + '</span>';
      const vol = r.ratio == null ? '—' : (r.unusual ? '<span class="tag tag-warn">放量</span> ' : '') + fnum(r.ratio, 2) + '×';
      const cols = [color(r.flow), color(units(r.delta), 3), color(r.rate, 2, '%'), color(r.pricePct, 2, '%'), color(r.premium, 3, '%'),
        fnum(r.turnover, 2), vol, fnum(r.close, 3), fnum(r.nav, 4), fnum(units(r.shares), 3)];
      return '<tr data-code="' + r.code + '"><td><b>' + data.broad.names[r.code] + '</b><div class="etf-code">' +
        r.code + ' ' + badge + '</div></td>' + cols.map(s => '<td class="num">' + s + '</td>').join('') + '</tr>';
    }).join('');
  }

  function renderDays() {
    $('flowDays').innerHTML = list.slice().reverse().map(d =>
      '<tr data-day="' + d.date + '" class="' + (selected === d.date ? 'is-latest' : '') + '">' +
      '<td><button type="button" aria-pressed="' + (selected === d.date) + '" aria-label="查看 ' + d.date + '">' +
      d.date.slice(5).replace('-', '/') + '</button></td><td class="num">' + color(d.flow) +
      '</td><td class="num">' + color(d.residual) + '</td><td class="num">' + breadth(d) + '</td></tr>').join('');
    $('flowTotal').textContent = '截至 ' + selected + ' · ' + list.length + ' 日合计 ' + money(total(list.map(r => r.flow))) +
      ' 亿元 · 剔除后合计 ' + money(total(list.map(r => r.residual))) + ' 亿元';
  }

  function renderPeriodSummary() {
    const n = list.length, t = view.t;
    const rate = basket(t, t.broad, n).rate;
    const prices = t.research.indices['000300'];
    const change = ratio(prices[t.end], prices[t.end-n]);
    const sign = Math.sign(point().flow);
    let days = 0, amount = 0;
    for (let i=n-1; sign && i>=0 && Math.sign(list[i].flow) === sign; i--) {
      days++;
      amount += list[i].flow;
    }
    const streak = days ? '期末连续 ' + days + ' 日净' + (sign > 0 ? '申购' : '赎回') +
      ' ' + color(amount) + ' 亿元' : point().flow == null ? '期末净额待补' : '期末净额为零';
    $('periodSummary').innerHTML = '<strong>22 只宽基 · 近 ' + n + ' 日</strong>' +
      '<span>净流入率 ' + color(rate,2,'%') + '</span><span>沪深300 ' + color(change,2,'%') + '</span>' +
      '<span>' + streak + '</span>';
  }

  function drawComparison() {
    const plot = $('comparePlot'), width = plot.clientWidth;
    if (!width) return;
    const choice = options[benchmark.selectedIndex], idx = choice.index;
    const codes = choice.codes || Object.keys(data.broad.names);
    const all = data.broad.days;
    const span = list.length;
    const first = all.length - span;
    const series = [data.broad.base, ...all.map(d => Object.fromEntries(d.rows.map(r => [r.code, r.comparable])))].slice(first);
    const shares = series.map(row => total(codes.map(c => row[c])));
    const closes = idx.closes.slice(first);
    const labels = [data.baseDate, ...all.map(d => d.date)].slice(first);
    const a = shares.map(v => ratio(v, shares[0])), b = closes.map(v => ratio(v, closes[0]));
    const values = [...a, ...b].filter(Number.isFinite);
    const hi = Math.max(...values, 0.05), lo = Math.min(...values, -0.05);
    const step = (hi - lo) * 0.09;
    const top = hi + step, bottom = lo - step;
    const left = width < 420 ? 48 : 56, right = width - 14;
    const x = i => left + (right - left) * i / span;
    const y = v => 12 + (top - v) * 164 / (top - bottom);
    const near = ev => Math.max(0, Math.min(span, Math.round((ev.clientX - plot.getBoundingClientRect().left - left) * span / (right - left))));
    const fmt = v => v == null ? '待补' : signed(v, 2) + '%';
    const mark = (i, v, cls) => v == null ? '' : '<circle class="' + cls + '" cx="' + x(i) + '" cy="' + y(v) + '" r="4"/>';
    const path = (vs, cls) => '<path class="' + cls + '" d="' + vs.map((v, i) =>
      v == null ? '' : (vs[i - 1] == null ? 'M' : 'L') + x(i) + ',' + y(v)).join(' ') + '"/>';
    let svg = '';
    const tick = (top - bottom) / 4;
    const magnitude = 10 ** Math.floor(Math.log10(tick));
    const grid = [1, 2, 2.5, 5, 10].find(n => n * magnitude >= tick) * magnitude;
    for (let i = Math.ceil(bottom / grid); i <= Math.floor(top / grid); i++) {
      const v = i * grid;
      svg += '<line x1="' + left + '" x2="' + right + '" y1="' + y(v) + '" y2="' + y(v) +
        '" class="' + (i ? 'grid' : 'zero') + '"/><text x="' + (left - 6) + '" y="' + (y(v) + 4) +
        '" text-anchor="end">' + +v.toFixed(3) + '%</text>';
    }
    const tickCount = Math.min(span, Math.max(2, Math.floor((right - left) / 59)));
    for (let j = 0; j <= tickCount; j++) {
      const i = Math.round(j * span / tickCount);
      svg += '<text y="201" x="' + x(i) + '" text-anchor="' + (j === tickCount ? 'end' : 'middle') + '">' +
        labels[i].slice(5).replace('-', '/') + '</text>';
    }
    plot.innerHTML = '<svg width="100%" height="210" role="img" aria-label="' + choice.name +
      '份额与' + idx.name + '累计变动">' + svg + path(a, 'shares') + path(b, 'index') + '<g></g></svg>';
    const focus = plot.querySelector('g');
    const current = labels.indexOf(selected);
    function show(i) {
      focus.innerHTML = '<line class="guide" x1="' + x(i) + '" x2="' + x(i) + '" y1="8" y2="180"/>' +
        mark(i, a[i], 'shares') + mark(i, b[i], 'index');
      $('compareKey').innerHTML = labels[i].slice(5) + ' <b>份额 ' + fmt(a[i]) + '</b> <b>' + idx.name + ' ' + fmt(b[i]) + '</b>';
    }
    show(current);
    plot.onpointermove = ev => show(near(ev));
    plot.onpointerleave = () => show(current);
    plot.onclick = ev => { const i = near(ev); if (i) selectDate(labels[i]); };
    $('compareNote').textContent = '相对 ' + labels[0] + ' 的累计变化 · ' +
      (values.length < 2 * labels.length ? '缺数处留空。' : '') +
      (choice.codes ? '仅本图筛选 ' + choice.codes.join('、') + '。' : '指数仅作市场参照。') + '点选交易日切换复盘日期。';
  }

  function render() {
    const page = document.documentElement.dataset.view;
    const scope = page === 'research' || page === 'alarms' ? researchScope : 'broad';
    // Drop obsolete sector filters from saved monitor/trade links, keeping date and window.
    const url = new URL(location.href);
    if (scope === 'chips') url.searchParams.set('scope',scope);
    else url.searchParams.delete('scope');
    if (url.searchParams.has('group') && !options[benchmark.selectedIndex].codes) url.searchParams.delete('group');
    if (url.href !== location.href) saveDashboardURL(url);
    const window = data.broad.days.slice(-span);
    list = exclude(window, method.value);
    $('latestDay').disabled = selected === dates.at(-1);
    const adjustedDate = invalidDate && new URLSearchParams(location.search).get('date') === requested;
    $('replayInfo').hidden = !adjustedDate && selected === dates.at(-1);
    $('replayInfo').textContent = (adjustedDate ? '链接日期无交易记录，已对齐至可用日期。' : '') +
      (list.length < span && !$('spanTabs').hidden ? '可用历史仅 ' + list.length + ' 日。' : '') +
      '复盘截至 ' + selected + '，仅计已公布报告。行情使用现有修订数据。';

    for (const b of $$('#scopeTabs button')) b.setAttribute('aria-pressed', String(b.dataset.scope === scope));
    for (const b of $$('#spanTabs button')) b.setAttribute('aria-pressed', String(+b.dataset.span === span));
    dateInput.value = selected;
    if (Object.hasOwn(views,page)) return views[page]();
    if (page === 'trade') return renderTrades();
    if (page !== 'monitor') return renderResearch(view.t, data[scope].names, span, { $, fnum, signed, deltaClass, risk, page });
    renderPeriodSummary();
    $('sensitivity').textContent = list.length + ' 日剔除后（亿元）　' +
      ['双向金额','正金额','正份额','全期固定'].map((label,i) =>
        label + ' ' + money(total(exclude(window, ['absolute','positive','shares','fixed'][i]).map(d => d.residual)))
      ).join('　');
    renderStats();
    renderDays();
    drawComparison();
    const row = $('flowDays').querySelector('.is-latest');
    const wrap = $('flowDays').closest('.table-wrap');
    if (row) wrap.scrollTop = row.offsetTop - 50;
  }
  function update() {
    const u = new URL(location.href);
    u.searchParams.set('metric', $('metricSelect').value);
    u.searchParams.set('exclude',method.value);
    u.searchParams.set('span', span);
    const group = options[benchmark.selectedIndex];
    if (group.codes) u.searchParams.set('group', group.index.code);
    else u.searchParams.delete('group');
    if (selected === dates.at(-1)) u.searchParams.delete('date');
    else u.searchParams.set('date', selected);
    saveDashboardURL(u);
    render();
  }
  function selectDate(d) {
    if (selected === d || !dates.includes(d)) return;
    selected = d;
    const group = benchmark.selectedIndex;
    refreshView();
    setBenchmarks();
    benchmark.selectedIndex = group;
    update();
  }
  $('latestDay').onclick = () => selectDate(dates.at(-1));
  method.onchange = update;
  $('scopeTabs').onclick = ev => {
    const key = ev.target.dataset.scope;
    if (!key || key === researchScope) return;
    researchScope = key;
    render();
  };
  $('spanTabs').onclick = ev => {
    if (!ev.target.dataset.span) return;
    span = +ev.target.dataset.span;
    update();
  };
  $('flowDays').onclick = ev => {
    const row = ev.target.closest('[data-day]');
    if (row) {
      const date = row.dataset.day;
      selectDate(date);
      $('flowDays').querySelector('.is-latest button')?.focus({ preventScroll: true });
    }
  };
  dateInput.onchange = () => selectDate(dateInput.value);
  sort.onchange = renderTrades;
  benchmark.onchange = update;
  refreshView();
  setBenchmarks();
  benchmark.selectedIndex = Math.max(0, options.findIndex(g => g.codes && g.index.code === params.get('group')));
  new ResizeObserver(drawComparison).observe($('comparePlot'));
  new ResizeObserver(() => {
    if (!$('research').hidden) $('bubbleSpan').onchange?.();
  }).observe($('bubblePlot'));
  return render;
}
