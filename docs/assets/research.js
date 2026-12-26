import { basket, families, familyOf, penetration, matchedPeer, eventStudy } from './finance.js?v=20261226-6';

export function labTable(headers, rows) {
  const tr = (values, tag) => '<tr>' + values.map((v,i) =>
    `<${tag} class="${i ? 'num' : ''}">${v ?? '—'}</${tag}>`).join('') + '</tr>';
  return '<div class="table-wrap"><table class="data-table"><thead>' + tr(headers,'th') +
    '</thead><tbody>' + rows.map(row => tr(row,'td')).join('') + '</tbody></table></div>';
}
export function sourceLink(id, title = '基金公告') {
  return /^AN\d+$/.test(id) ? `<a target="_blank" rel="noreferrer" href="https://pdf.dfcfw.com/pdf/H2_${id}_1.pdf">${title}</a>` : '—';
}

export function renderResearch(t, names, span, { $, fnum, signed, deltaClass, risk, page }) {
  const date = t.dates.at(-1), codes = Object.keys(names);
  const num = (n,d=2) => fnum(n,d);
  const pct = n => n == null ? '—' : num(n) + '%';
  const colored = (n,unit='',digits=2) => n == null ? '—' :
    `<span class="${deltaClass(n)}">${signed(n,digits)}${unit}</span>`;
  const {broad:wideCodes, chips:chipCodes} = t;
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

  if (page === 'monitor') {
    const compareRows = [[wideCodes,'宽基 · 22 只','000300','沪深300'],[chipCodes,'半导体 · 7 只','980017','国证芯片']];
    $('periodSummary').innerHTML = labTable(['样本 · '+n+' 日','估算净额（亿元）','净流入率','参照指数','区间涨跌','最近连续同向','连续期净额（亿元）'],
      compareRows.map(([group,name,index,label]) => {
        const b = basket(t,group,n), closes = t.research.indices[index];
        const base = closes[t.end-n], latest = closes[t.end];
        const pct = base > 0 && latest > 0 ? (latest/base-1)*100 : null;
        let amount = 0, length = 0, sign;
        for (let i=t.end; i>t.end-n; i--) {
          const value = basket(t,group,1,i).flow;
          if (!value || (sign && sign !== Math.sign(value))) break;
          sign = Math.sign(value);
          amount += value;
          length++;
        }
        return [name,colored(b.flow),colored(b.rate,'%'),label,colored(pct,'%'),
          length ? length+' 日'+(sign>0?'净申购':'净赎回') : '—',length ? colored(amount) : '—'];
      }));
  }

  if (page === 'peers') {
    $('groupDate').textContent = `${t.dates[t.end-n+1]} 至 ${date} · ${n} 日`;
    const peers = Object.entries(families).filter(([,group]) => group.every(c => wideCodes.includes(c))).map(([name,group]) => {
      const b = basket(t,group,n), peer = matchedPeer(t,name,n);
      const same = b.flow ? b.rows.filter(r => Math.sign(r.flow) === Math.sign(b.flow)).length : null;
      return { name, b, peer, same };
    });
    const complete = peers.filter(p => p.b.flow != null);
    $('groupNote').textContent = `六组多产品宽基指数中，${complete.filter(p=>p.b.flow > 0).length} 组净申购，${complete.filter(p=>p.b.flow < 0).length} 组净赎回，可计算 ${complete.length} 组。对照差为样本净流入率减对照净流入率。`;
    $('groupTable').innerHTML = labTable(['跟踪指数','净额（亿元）','净流入率','同向只数','对照基金','相对规模','相对成交额','对照流入率','差（百分点）'],
      peers.map(({name,b,peer,same}) => [name,colored(b.flow),colored(b.rate,'%'),same == null ? '—' : same+'/'+b.rows.length,
        peer ? peer.code + (peer.sizeRatio < .25 || peer.sizeRatio > 4 || peer.liquidityRatio < .25 || peer.liquidityRatio > 4 ?
          ' <span class="tag tag-pending">差异大</span>' : '') : '—',peer ? num(peer.sizeRatio,3)+'×' : '—', peer ? num(peer.liquidityRatio,3)+'×' : '—',pct(peer?.rate),
        peer?.rate != null && b.rate != null ? colored(b.rate-peer.rate) : '—']));
    const sources = Object.entries(t.research.controls).filter(([,c]) => c.report[0] <= date);
    $('controlSources').innerHTML = '同指数内按期初规模及此前 20 日平均成交额的对数距离匹配。对照成交额用新浪日成交量 × 收盘价近似。规模或成交额低于样本平均的 1/4 或高于 4 倍时标记差异大。对照年报在区间开始前未公布、无同指数候选或缺行情时留空。' +
      sources.map(([code,c]) => sourceLink(c.report[1], code+' · '+c.report[0])).join('　');
  }

  if (page === 'exposure') {
    const stocks = {'688256':'寒武纪','688981':'中芯国际','688041':'海光信息','688012':'中微公司','688008':'澜起科技'};
    const exposures = Object.entries(stocks).map(([code,name]) => ({ code,name,
      wide:penetration(t,wideCodes,code,n), direct:penetration(t,chipCodes,code,n) }));
    const used = exposures.flatMap(x => [x.wide,x.direct]).filter(x => x.known);
    $('exposureNote').textContent = `截至 ${date} 的 ${n} 日 · ` + (used.length ?
      `使用的最早报告期 ${used.map(x=>x.oldest).sort()[0]}，最晚公告 ${used.map(x=>x.latest).sort().at(-1)}。` : '无可用权重或申赎数据。');
    $('exposureTable').innerHTML = labTable(['个股','7 只行业 ETF（亿元）','覆盖（只日）','22 只宽基（亿元）','覆盖（只日）'],
      exposures.map(({code,name,wide,direct}) => [name+' · '+code,colored(direct.amount,'',3),direct.known+'/'+direct.possible,
        colored(wide.amount,'',3),wide.known+'/'+wide.possible]));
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
