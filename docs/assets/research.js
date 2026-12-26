import { basket, families, familyOf, eventStudy } from './finance.js?v=20261227-1';

export function labTable(headers, rows) {
  const tr = (values, tag) => '<tr>' + values.map((v,i) =>
    `<${tag} class="${i ? 'num' : ''}">${v ?? '—'}</${tag}>`).join('') + '</tr>';
  return '<div class="table-wrap"><table class="data-table"><thead>' + tr(headers,'th') +
    '</thead><tbody>' + rows.map(row => tr(row,'td')).join('') + '</tbody></table></div>';
}
export function renderResearch(t, names, span, { $, fnum, signed, deltaClass, risk, page }) {
  const date = t.dates.at(-1), codes = Object.keys(names);
  const num = (n,d=2) => fnum(n,d);
  const pct = n => n == null ? '—' : num(n) + '%';
  const colored = (n,unit='',digits=2) => n == null ? '—' :
    `<span class="${deltaClass(n)}">${signed(n,digits)}${unit}</span>`;
  const n = Math.min(span,t.end);

  // Each section is independent. Only calculate the visible study.
  if (page === 'research') {
    const colors = ['#2169b5','#b36810','#8b58b6','#128579','#b14d79','#72872a','#137ba8','#c26b16','#697d93'];
    const palette = name => colors[[...Object.keys(families),'其他'].indexOf(name)];

    $('rateTable').innerHTML = labTable(['交易日','净申赎（亿元）','净流入率','单只中位数','广度','CR3','HHI','强度'],
      [1,5,20,60].map(n => {
        const b = basket(t,codes,n);
        return [n+' 日',colored(b?.flow),colored(b?.rate,'%'),colored(b?.median,'%'),
          b?.up == null ? '—' : b.up + ' / ' + codes.length, pct(b?.cr3), num(b?.hhi,4),colored(b?.intensity,'%')];
      }));

    function bubbles() {
      const n = +$('bubbleSpan').value;
      const plot = $('bubblePlot'), w = Math.max(240,plot.clientWidth), h = 310;
      const rows = (basket(t,codes,n)?.rows || []).filter(r => r.rate != null && r.pct != null && r.turnover > 0)
        .sort((a,b) => b.turnover-a.turnover);
      $('bubbleName').textContent = '可用样本 ' + rows.length + '/' + codes.length;
      $('bubbleValues').textContent = $('bubbleLegend').textContent = '';
      if (!rows.length) { plot.textContent = '所选区间资料不足'; return; }
      const xMax = Math.max(.1,...rows.map(r => Math.abs(r.pct)))*1.15;
      const yMax = Math.max(.1,...rows.map(r => Math.abs(r.rate)))*1.22;
      const x = v => (w+28)/2 + (w-88)/2*v/xMax;
      const y = v => h/2 - (h-72)/2*v/yMax;
      let svg = `<svg width="100%" height="${h}" role="group" aria-label="含息涨跌幅与净流入率">`;
      for (const k of [-1,-.5,0,.5,1]) {
        const a = x(xMax*k), b = y(yMax*k);
        svg += `<g class="${k === 0 ? 'axis' : 'grid'}">
          <line x1="${a}" x2="${a}" y1="26" y2="${h-26}"/>
          <line x1="47" x2="${w-16}" y1="${b}" y2="${b}"/></g>
          <text x="43" y="${b+4}" text-anchor="end">${num(yMax*k,1)}%</text>
          <text x="${a}" y="${h-6}" text-anchor="middle">${num(xMax*k,1)}%</text>`;
      }
      svg += `<text x="48" y="14">跌价 · 净申购</text><text x="${w-12}" y="14" text-anchor="end">涨价 · 净申购</text>
        <text x="48" y="${h-21}">跌价 · 净赎回</text><text x="${w-12}" y="${h-21}" text-anchor="end">涨价 · 净赎回</text>`;
      rows.forEach((r,i) => {
        const radius = Math.max(4, Math.sqrt(r.turnover / rows[0].turnover) * (w < 420 ? 13 : 21));
        svg += `<circle tabindex="0" role="button" aria-label="${names[r.code]}" data-i="${i}" cx="${x(r.pct)}" cy="${y(r.rate)}" r="${radius}" fill="${palette(familyOf(r.code))}"/>`;
      });
      plot.innerHTML = svg + '</svg>';
      $('bubbleLegend').innerHTML = [...new Set(rows.map(r => familyOf(r.code)))].map(k =>
        `<span style="color:${palette(k)}">● ${k}</span>`).join(' ');
      const show = el => {
        if (!el?.hasAttribute('data-i')) return;
        const r = rows[+el.dataset.i];
        plot.querySelector('.active')?.classList.remove('active');
        el.classList.add('active');
        $('bubbleName').textContent = names[r.code] + ' · ' + r.code;
        $('bubbleValues').innerHTML = `${n} 日涨跌 ${colored(r.pct,'%')}<br>净流入率 ${colored(r.rate,'%')}<br>净申赎 ${colored(r.flow)} 亿元<br>成交额 ${num(r.turnover)} 亿元<br>可用 ${rows.length}/${codes.length} 只`;
      };
      plot.onpointerover = plot.onfocusin = plot.onclick = ev => show(ev.target);
      plot.onkeydown = ev => { if (ev.key === 'Enter' || ev.key === ' ') show(ev.target); };
      show(plot.querySelector('circle'));
    }
    $('bubbleSpan').onchange = bubbles;
    bubbles();
  }

  if (page === 'alarms') {
    const alarms = codes.map(code => ({ ...t.funds[code].at(-1), ...risk(t.funds[code]) }))
      .sort((a,b) => Number(!!b.alert) - Number(!!a.alert) || b.turnover - a.turnover);
    const flags = alarms.filter(r => r.alert).map(r => r.code);
    const eligible = alarms.filter(r => r.unusual != null && r.flow != null && r.premium != null).length;
    $('alarmSummary').textContent = `放量 ≥ 2 倍、折价且净赎回 · 可判断 ${eligible}/${codes.length} 只，触发 ${flags.length} 只 ${flags.join('、')}。尾盘数据覆盖 ${alarms.filter(r => r.tail != null).length}/${codes.length} 只。`;
    $('alarmTable').innerHTML = labTable(['基金','成交额分位','对数 Z 值','净赎回分位','折价分位','连续天数','尾盘占比','较均值（百分点）'],
      alarms.map(r => [r.code + (r.alert ? ' <span class="tag tag-warn">交叉</span>' : ''), pct(r.volumeRank),num(r.z),
        pct(r.redemption),pct(r.discount),colored(r.streak,'',0),pct(r.tail),colored(r.tailDiff)]));
  }

  if (page === 'peers') {
    $('groupDate').textContent = `${t.dates[t.end-n+1]} 至 ${date} · ${n} 日`;
    const peers = Object.entries(families).filter(([,group]) => group.every(c => codes.includes(c))).map(([name,group]) => {
      const b = basket(t,group,n);
      const same = b.flow ? b.rows.filter(r => Math.sign(r.flow) === Math.sign(b.flow)).length : null;
      return { name, b, same };
    });
    const complete = peers.filter(p => p.b.flow != null);
    $('groupNote').textContent = `六组多产品宽基指数中，${complete.filter(p=>p.b.flow > 0).length} 组净申购，${complete.filter(p=>p.b.flow < 0).length} 组净赎回，可计算 ${complete.length} 组。`;
    $('groupTable').innerHTML = labTable(['跟踪指数','净额（亿元）','净流入率','同向只数','成交额（亿元）','申赎强度','流入率中位数'],
      peers.map(({name,b,same}) => [name,colored(b.flow),colored(b.rate,'%'),same == null ? '—' : same+'/'+b.rows.length,
        num(b.turnover),colored(b.intensity,'%'),colored(b.median,'%')]));
  }

  if (page === 'events') {
    function study() {
      const result = eventStudy(t,{threshold:+$('threshold').value, percentile:+$('percentile').value,
        cost:+$('cost').value, lag:+$('lag').value, segment:$('segment').value});
      $('eventRange').textContent = t.dates[1] + ' 至 ' + date;
      $('eventSummary').textContent = `共 ${result.signals.length} 个独立信号。` +
        (result.results.at(-1).events.length < 30 ? '完整样本不足 30 次，胜率与均值不稳定，仅供复核。' : '');
      $('eventTable').innerHTML = labTable(['持有期','有效次数','平均净回报','平均超额','胜率','胜率 95% 区间','最不利收盘变动'],
        result.results.map(r => [r.n+' 日', r.events.length, colored(r.value,'%'),colored(r.excess,'%'),pct(r.win),
          r.ci ? r.ci.map(v=>pct(Math.max(0,Math.min(v,100)))).join(' – ') : '—',colored(r.adverse,'%')]));
      $('eventDetails').innerHTML = labTable(['信号日','入场日','退出日','持有期','净回报','超额','最不利变动'],
        result.signals.flatMap(date => result.results.map(r => {
          const e = r.events.find(e => e.date === date);
          return [date,e?.entry,e?.exit,r.n+' 日',e ? colored(e.value,'%') : '未纳入',colored(e?.excess,'%'),colored(e?.adverse,'%')];
        })));
    }
    for (const key of ['threshold','percentile','lag','cost','segment']) $(key).onchange = study;
    study();
  }
}
