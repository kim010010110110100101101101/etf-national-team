import { saveDashboardURL } from './navigation.js?v=20261226-10';

export const marginMarkets = { '007':'沪市', '001':'深市', '002':'北交所' };

const marginCodes = Object.keys(marginMarkets);
const marginFields = { balance:'两融余额', financing:'融资余额', lending:'融券余额' };
const marginUnits = { day:'日', week:'周', month:'月', quarter:'季' };

function validMarket(row) {
  return Array.isArray(row) && row.length === 4 && row[0] > 0 &&
    row.every(v => Number.isSafeInteger(v) && v >= 0);
}

function marketTotals(session) {
  if (!marginCodes.every(code => validMarket(session?.[code]))) return null;
  const [financing, lending, buy, repay] = [0,1,2,3].map(i =>
    marginCodes.reduce((s,c) => s + session[c][i], 0));
  return { financing, lending, balance:financing+lending, buy, repay };
}

function marginCorr(points) {
  if (points.length < 2) return null;
  const mx = points.reduce((s,[x]) => s+x,0)/points.length;
  const my = points.reduce((s,[,y]) => s+y,0)/points.length;
  let xy = 0, xx = 0, yy = 0;
  for (const [x,y] of points) {
    xy += (x-mx)*(y-my);
    xx += (x-mx)**2;
    yy += (y-my)**2;
  }
  return xx && yy ? xy / Math.sqrt(xx*yy) : null;
}

// Balances are stocks. Only purchases, repayments and creations are summed over a period.
// Boundaries come from the ETF calendar, so a missing exchange can never shift the baseline.
export function marginHistory({ archive, t, adjusted, groups, windowStart, replay }) {
  const dates = t.dates;
  const byDate = archive?.byDate || {};
  // No vintage timestamps in the historical archive. During replay withhold the selected day.
  const lastAllowed = dates.length - (replay ? 2 : 1);
  const sessions = dates.map((date,i) => i <= lastAllowed ? marketTotals(byDate[date]) : null);
  const last = sessions.findLastIndex(Boolean);
  const expected = dates[lastAllowed];
  const missing = marginCodes.filter(c => !validMarket(byDate[expected]?.[c])).map(c => marginMarkets[c]);
  const result = { asOf:dates[last] ?? null, expected, replay, missing, periods:{}, bases:{} };
  if (last < 1) return result;
  const cutoff = windowStart(dates[last]);
  const flows = dates.slice(0,last+1).map((_,i) => {
    const values = t.broad.map(c => t.funds[c][i].flow);
    return values.every(Number.isFinite) ? values.reduce((s,x) => s+x,0) : null;
  });
  for (const [freq, buckets] of Object.entries(groups)) {
    const points = [];
    for (const group of buckets) {
      const start = group.i0, i = Math.min(group.i1,last);
      if (start > last) break;
      if (start === 0 || dates[i] < cutoff[freq]) continue;
      const prev = sessions[start-1], current = sessions[i];
      if (!points.length) {
        result.bases[freq] = { shares:adjusted[start-1] };
        for (const field of Object.keys(marginFields))
          result.bases[freq][field] = prev ? prev[field]/1e8 : null;
      }
      const complete = sessions.slice(start,i+1).every(Boolean);
      const values = flows.slice(start,i+1);
      const change = field => prev && current ? (current[field]-prev[field])/1e8 : null;
      const periodSum = field => complete ?
        sessions.slice(start,i+1).reduce((s,row) => s + row[field],0)/1e8 : null;
      const partial = i < group.i1 || group.partial ||
        (freq === 'week' && i === dates.length-1 && new Date(dates[i]).getUTCDay() < 5);
      const pct = code => {
        const prices = t.research.indices[code];
        return prices?.[i] > 0 && prices[start-1] > 0 ? (prices[i]/prices[start-1]-1)*100 : null;
      };
      const row = {
        label:freq === 'day' ? dates[i] : group.label, date:dates[i], start:dates[start],
        base:dates[start-1], days:i-start+1, partial:!!partial, complete,
        pending:i < Math.min(group.i1,lastAllowed),
        shares:adjusted[i], ds:adjusted[i]-adjusted[start-1],
        flow:values.every(Number.isFinite) ? values.reduce((s,x) => s+x,0) : null,
        buy:periodSum('buy'), repay:periodSum('repay'), hs300:pct('000300'), chip:pct('980017'),
      };
      for (const field of Object.keys(marginFields)) {
        row[field] = current ? current[field]/1e8 : null;
        row['d'+field] = change(field);
        row['p'+field] = prev?.[field] && current ? (current[field]/prev[field]-1)*100 : null;
      }
      points.push(row);
    }
    result.periods[freq] = points;
  }
  const recent = [];
  for (let i=Math.max(1,last-59); i<=last; i++) {
    if (sessions[i] && sessions[i-1]) recent.push([adjusted[i]-adjusted[i-1],sessions[i].balance-sessions[i-1].balance]);
  }
  result.correlation = recent.length === 60 ? marginCorr(recent) : null;
  result.markets = marginCodes.map(code => {
    const [financing, lending] = byDate[dates[last]][code];
    return { name:marginMarkets[code], financing:financing/1e8, lending:lending/1e8, balance:(financing+lending)/1e8 };
  });
  return result;
}

export function initMargin({ $, fnum, signed, deltaClass, niceStep }) {
  const params = new URLSearchParams(location.search);
  const pick = (param, allowed, fallback) => Object.hasOwn(allowed,params.get(param)) ? params.get(param) : fallback;
  let freq = pick('marginFreq',marginUnits,'day');
  let field = pick('marginMetric',marginFields,'balance');
  let compare = params.get('marginView') === 'compare';
  let data, points = [], pinned = null, focus = 0;
  const plot = $('marginPlot'), select = $('marginMetric');
  const fmt = (n,d=2) => fnum(n,d);
  const pct = v => v == null ? '—' : signed(v,Math.abs(v) < .005 && v !== 0 ? 3 : 2)+'%';
  const money = v => v == null ? '—' : fmt(v)+' 亿元';
  const change = (v,unit='') => v == null ? '—' :
    `<b class="${deltaClass(v)}">${unit === '%' ? pct(v) : signed(v,2)+unit}</b>`;
  const period = p => p.start === p.date ? p.date : p.start+' 至 '+p.date;
  const progress = p => p.pending ? '待补齐' : p.partial ? '进行中' : '';
  const segment = (id,key,value) => {
    for (const b of $(id).querySelectorAll('button')) b.setAttribute('aria-pressed', String(b.dataset[key] === value));
  };

  function describe(i) {
    const p = points[i];
    if (!p) return;
    focus = i;
    plot.setAttribute('aria-valuenow',i+1);
    plot.setAttribute('aria-valuetext',period(p)+' '+marginFields[field]+' '+money(p[field]));
    $('marginReset').hidden = pinned == null;
    $('marginRange').textContent = p.label;
    $('marginPoint').innerHTML = `<strong>${period(p)}</strong>${p.partial?` <span class="tag tag-pending">${progress(p)}</span>`:''}` +
      `<span>${marginFields[field]} ${money(p[field])}</span><span>较上期 ${change(p['d'+field],' 亿元')} ${change(p['p'+field],'%')}</span>` +
      (compare ? `<span>累计 ${pct(p.relative)}　宽基 ${pct(p.relativeShares)}</span>` : '');
    const cell = (title, value, note) => `<div><div class="stat-label">${title}</div>` +
      `<strong>${value}</strong><small>亿元</small><div class="monitor-caption">${note}</div></div>`;
    $('marginMetrics').innerHTML =
      cell('融资余额',fmt(p.financing),'较上期 '+change(p.dfinancing)) +
      cell('融券余额',fmt(p.lending),'较上期 '+change(p.dlending)) +
      cell('融资买入额',fmt(p.buy),'融资偿还 '+fmt(p.repay)) +
      cell('宽基净申赎估算',signed(p.flow,2),'份额 '+change(p.ds,' 亿份'));
    const direction = v => v == null ? '待补' : v > 0 ? '增加' : v < 0 ? '减少' : '持平';
    $('marginDirection').textContent = '宽基份额'+direction(p.ds)+' · '+marginFields[field]+direction(p['d'+field]);
    $('marginContext').innerHTML = `沪深300 ${change(p.hs300,'%')}　国证芯片 ${change(p.chip,'%')}`;
  }

  function detailTable() {
    $('marginSummary').textContent = `${marginUnits[freq]}度明细 · ${points.length} 期及分市场余额（亿元）`;
    $('marginRows').innerHTML = points.map((p,i) => {
      const cols = [fmt(p.balance),change(p.dbalance),fmt(p.financing),change(p.dfinancing),fmt(p.lending),
        change(p.dlending),fmt(p.buy),fmt(p.repay),change(p.ds),change(p.flow),change(p.hs300,'%'),change(p.chip,'%')];
      return `<tr data-point="${i}"><td><button type="button">${p.date}</button>` +
        (p.partial ? ' <small>'+progress(p)+'</small>' : '') + (!p.complete ? ' <small>缺数</small>' : '') +
        '</td>' + cols.map(v => `<td class="num">${v}</td>`).join('')+'</tr>';
    }).reverse().join('');
    $('marginMarkets').innerHTML = `<h3>三市余额 · ${data.asOf}（亿元）</h3>` +
      '<div class="table-wrap"><table class="data-table" aria-label="最新分市场余额"><thead><tr><th>市场</th>' +
      '<th class="num">融资余额</th><th class="num">融券余额</th><th class="num">两融合计</th></tr></thead><tbody>'+
      data.markets.map(r => `<tr><td>${r.name}</td><td class="num">${fmt(r.financing)}</td>` +
        `<td class="num">${fmt(r.lending, r.lending < .01 ? 4 : 2)}</td><td class="num">${fmt(r.balance)}</td></tr>`).join('') +
      '</tbody></table></div>';
  }

  function chart() {
    const width = plot.clientWidth, n = points.length;
    if (!width || !n) return;
    const left = width < 460 ? 56 : 70, right = width-12, step = (right-left)/n;
    const x = i => left+(i+.5)*step;
    const levels = points.map(p => compare ? p.relative : p[field]);
    const overlay = compare ? points.map(p => p.relativeShares) : [];
    const deltas = points.map(p => p['d'+field]);
    const vals = [...levels,...overlay].filter(Number.isFinite);
    if (compare) vals.push(0);
    const lo = Math.min(...vals), hi = Math.max(...vals);
    const tick = niceStep(hi-lo || Math.max(1,hi*.01),4);
    const low = Math.floor(lo/tick)*tick-(lo === hi ? tick : 0);
    const high = Math.ceil(hi/tick)*tick+(lo === hi ? tick : 0);
    const y = v => 14+(high-v)/(high-low)*173;
    const peak = Math.max(.001,...deltas.filter(Number.isFinite).map(Math.abs));
    const zero = 269, bar = Math.min(35,step*.63);
    const label = (v, fraction) => fmt(v,fraction)+(compare?'%':'');
    const line = (x1,y1,x2,y2,cls) => `<line class="${cls}" x1="${x1}" x2="${x2}" y1="${y1}" y2="${y2}"/>`;
    const text = (xx,yy,s,anchor='end') => `<text x="${xx}" y="${yy}" text-anchor="${anchor}">${s}</text>`;
    let svg = '<defs><linearGradient id="marginFade" x2="0" y2="1"><stop stop-color="#2474c6" stop-opacity=".17"/>'+
      '<stop offset="100%" stop-color="#2474c6" stop-opacity=".01"/></linearGradient></defs>';
    const digits = tick >= 1 ? 0 : tick >= .1 ? 1 : tick >= .01 ? 2 : 3;
    for (let k=0; k<=Math.round((high-low)/tick); k++) {
      const v = low+k*tick;
      svg += line(left,y(v),right,y(v),Math.abs(v)<1e-9?'axis':'grid')+text(left-7,y(v)+4,label(v,digits));
    }
    function curve(values,cls) {
      let d = '';
      for (let i=0;i<n;i++) {
        if (values[i] == null) continue;
        d += (values[i-1]==null?'M':'L')+x(i)+','+y(values[i]);
      }
      if (!compare && values.every(Number.isFinite) && n>1)
        svg += `<path fill="url(#marginFade)" d="${d} L${x(n-1)},187 L${x(0)},187 Z"/>`;
      svg += `<path class="${cls}" d="${d}"/>`;
      values.forEach((v,i) => {
        if (v != null && (n < 17 || i === n-1 || (values[i-1]==null && values[i+1]==null)))
          svg += `<circle class="${cls} dot" cx="${x(i)}" cy="${y(v)}" r="3"/>`;
      });
    }
    curve(levels,'balance');
    if (compare) curve(overlay,'wide');
    svg += text(left,215,marginFields[field]+'增减（亿元）','start')+line(left,zero,right,zero,'axis');
    for (const k of [-1,0,1]) svg += text(left-7,zero-40*k+4,fmt(k*peak,k && peak<10?2:0));
    deltas.forEach((d,i) => {
      if (d == null) return;
      const h = Math.abs(d)/peak*40;
      svg += `<rect class="${d>0?'plus':'minus'}" x="${x(i)-bar/2}" y="${zero-(d>0?h:0)}" width="${bar}" height="${h}" rx="1.5"/>`;
    });
    const ticks = Math.min(n,Math.max(2,Math.floor((right-left)/(freq==='week'?95:79))));
    for (let k=0;k<ticks;k++) {
      const i = ticks===1?0:Math.round(k*(n-1)/(ticks-1));
      const label = freq==='day' ? points[i].date.slice(5) : points[i].label;
      svg += text(x(i),334,label,ticks===1?'middle':k===0?'start':k===ticks-1?'end':'middle');
    }
    plot.innerHTML = `<svg width="100%" height="344" aria-hidden="true">${svg}<g></g></svg>`;
    const guide = plot.querySelector('g');
    function show(i) {
      const marker = (v,cls) => v==null ? '' : `<circle class="${cls} dot" cx="${x(i)}" cy="${y(v)}" r="5"/>`;
      guide.innerHTML = line(x(i),6,x(i),313,'guide')+marker(levels[i],'balance')+marker(overlay[i],'wide');
      describe(i);
    }
    const near = e => Math.max(0,Math.min(n-1,Math.floor((e.clientX-plot.getBoundingClientRect().left-left)/step)));
    const pin = i => { pinned = i; show(pinned ?? n-1); };
    plot.onpointermove = e => { if (pinned == null && e.pointerType !== 'touch') show(near(e)); };
    plot.onpointerleave = () => show(pinned ?? n-1);
    plot.onclick = e => pin(pinned===near(e)?null:near(e));
    plot.onkeydown = e => {
      const keys = {ArrowLeft:focus-1,ArrowDown:focus-1,ArrowRight:focus+1,ArrowUp:focus+1,Home:0,End:n-1};
      if (e.key==='Escape') pin(null);
      if (Object.hasOwn(keys,e.key)) { e.preventDefault(); pin(Math.max(0,Math.min(n-1,keys[e.key]))); }
    };
    $('marginRows').onclick = e => {
      const row = e.target.closest('tr[data-point]');
      if (row) { pin(+row.dataset.point); plot.focus({preventScroll:true}); plot.scrollIntoView({block:'center'}); }
    };
    $('marginReset').onclick = () => pin(null);
    show(pinned ?? n-1);
  }

  function render() {
    pinned = null;
    const rows = data.periods[freq] || [];
    const last = rows.at(-1), first = rows[0];
    $('marginContent').hidden = $('marginHeadline').hidden = !last;
    $('marginAsOf').textContent = last ? '三市完整数据截至 '+data.asOf : '所选日期暂无完整两融数据';
    const notes = [];
    if (data.replay) notes.push('复盘按前一交易日截止');
    if (data.expected && data.missing.length) notes.push(data.expected+' '+data.missing.join('、')+'待更新');
    $('marginStatus').hidden = !notes.length;
    $('marginStatus').textContent = notes.join(' · ');
    if (!last) { points = []; return; }
    const base = data.bases[freq][field];
    const baseShares = data.bases[freq].shares;
    points = rows.map(p => ({...p,
      relative:p[field]!=null && base>0 ? (p[field]/base-1)*100 : null,
      relativeShares:(p.shares/baseShares-1)*100,
    }));
    segment('marginTabs','freq',freq);
    segment('marginMode','mode',compare?'compare':'level');
    select.value = field;
    $('marginMeasure').textContent = (last.partial?'截至 '+last.date:'期末')+' · '+marginFields[field];
    $('marginValue').textContent = fmt(last[field]);
    $('marginDelta').innerHTML = '较上期 '+change(last['d'+field],' 亿元')+'　'+change(last['p'+field],'%');
    $('marginWindow').textContent = first.start+' → '+last.date+' · '+rows.length+' 期';
    $('marginKey').innerHTML = `<span class="margin-line">${marginFields[field]}${compare?'':'（亿元）'}</span>` +
      (compare ? `<span class="margin-line wide">22 只宽基可比份额</span><span>相对 ${first.base} 累计变化率（%）${base>0?'':' · 余额基期缺数'}</span>` : '') +
      '<span class="margin-sign"><i></i>增加　<i></i>减少</span>';
    $('marginCorrelation').textContent = '截至 '+data.asOf+' · 近 60 日两融余额与宽基份额日增减相关系数 '+
      (data.correlation == null ? '暂无完整样本' : signed(data.correlation,2));
    plot.setAttribute('aria-valuemax',rows.length);
    detailTable();
    chart();
  }
  function update() {
    const url = new URL(location.href);
    url.searchParams.set('marginFreq',freq);
    url.searchParams.set('marginMetric',field);
    url.searchParams.set('marginView',compare?'compare':'level');
    saveDashboardURL(url);
    render();
  }
  $('marginTabs').onclick = e => { if (e.target.dataset.freq) { freq = e.target.dataset.freq; update(); } };
  $('marginMode').onclick = e => { if (e.target.dataset.mode) { compare = e.target.dataset.mode==='compare'; update(); } };
  select.onchange = () => { field = select.value; update(); };
  new ResizeObserver(chart).observe(plot);
  return next => {
    if (data === next) { chart(); return; }
    data = next;
    render();
  };
}
