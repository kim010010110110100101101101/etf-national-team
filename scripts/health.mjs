import fs from 'node:fs';
import { marginMarkets } from '../docs/assets/margin.js';

export function assess({daily, research, margin, reports, target, coverage, issues = [], checkedAt, fullAt}) {
  const {dates, end} = daily;
  const codes = Object.keys(daily.shares);
  const alerts = [], rows = [];
  issues = [...issues];
  const check = (label, items, valid, due, required=true) => {
    const full = i => items.every(k=>valid(k,i));
    const last = dates.findLastIndex((_,i)=>full(i));
    const missing = items.filter(k=>!valid(k,dates.length-1));
    const gaps = dates.slice(-25).filter((d,i) => d <= due && !full(Math.max(0,dates.length-25)+i));
    const late = due && (last < 0 || !dates.includes(due) || dates[last] < due || gaps.length);
    const detail = missing.length ? '待补 '+missing.join('、') : gaps.length ? '缺 '+gaps.join('、') :
      label==='沪深京两融' ? '沪、深、京均已披露' : label==='对照指数' ? items.length+' 条指数' : items.length+' 只基金';
    const state = late ? '缺数' : missing.length ? '待补' : '齐备';
    if (late) {
      const text = label+' 未齐，目标日 '+due;
      if (required) alerts.push(text);
      else issues.push(text);
    }
    rows.push({label,asOf:dates[last] ?? null, state, detail});
  };
  if (!target.expected) alerts.push('交易日历不可用，无法确定最新交易日');
  if (target.expected && end < target.expected) alerts.push('宽基数据滞后，应更新至 '+target.expected);
  const due = target.expected || end;
  const verified = coverage?.date === due ? coverage.verified : null;
  const archived = verified != null && verified < codes.length;
  const unconfirmed = !target.expected || (coverage && verified == null);
  if (unconfirmed && target.expected) alerts.push('无法确认最新交易日与归档的连续性');
  if (verified === 0) alerts.push('本次未能重新取得任何一只基金的完整份额和价格');
  if (issues.includes('沪深京两融')) alerts.push('本次两融请求失败，沿用上次归档');
  const counts = verified == null ? codes.length+' 只宽基' :
    [`直接取得 ${coverage.direct} 只`,coverage.mirror && `备份 ${coverage.mirror} 只`,
      coverage.preOpen && `次日补录 ${coverage.preOpen} 只`,
      archived && `${end < due?'缺少':'沿用归档'} ${codes.length-verified} 只`].filter(Boolean).join(' · ');
  rows.push({label:'上市份额与收盘价',asOf:end,
    state:end < due ? '滞后' : unconfirmed ? '待核实' : archived ? '归档' : '齐备',detail:counts});
  check('单位净值',codes,(c,i)=>research.funds[c].nav[i]>0,due);
  check('成交额',codes,(c,i)=>research.funds[c].amount[i]>0,due);
  check('对照指数',Object.keys(research.indices),(c,i)=>research.indices[c][i]>0,due);
  check('事件研究开盘价',codes.filter(c=>research.funds[c].open),(c,i)=>research.funds[c].open[i]>0,due);
  check('尾盘成交占比',codes.filter(c=>research.funds[c].tail),(c,i)=>Number.isFinite(research.funds[c].tail[dates[i]]),due,false);
  const markets = Object.entries(marginMarkets);
  check('沪深京两融',markets.map(([,name])=>name),(name,i)=>!!margin.byDate[dates[i]]?.[markets.find(m=>m[1]===name)[0]],
    target.marginDue ?? dates.at(-2));
  const quarter = reports.dates.findLast(d=>codes.every(c=>research.reports[c]?.[d]?.quarter?.[0]<=end));
  const overdue = !quarter || Date.parse(end)-Date.parse(quarter)>135*86400000;
  rows.push({label:'季报校准',asOf:quarter ?? null,state:overdue?'滞后':'齐备',detail:'按完整披露季度'});
  if (overdue) alerts.push('季报超过 135 天未更新');
  return {checkedAt,fullAt,coverage,runner:process.env.GITHUB_ACTIONS==='true' ? 'GitHub Actions' : '本地',
    checkedOn:new Date(Date.parse(checkedAt)+8*3600000).toISOString().slice(0,10),
    expected:target.expected,marginDue:target.marginDue,calendar:target.calendar,
    rows,alerts,issues:[...new Set(issues)].sort()};
}

export function reportHealth(health) {
  const {expected,marginDue,rows,alerts,issues} = health;
  const lines = ['### 公开数据检查','', '宽基目标 '+(expected||'未知')+' · 两融目标 '+(marginDue||'上一交易日'),
    '', '|数据|最新完整日|状态|说明|','|---|---|---|---|',
    ...rows.map(r => [r.label,r.asOf||'—',r.state,r.detail].join(' | ')), '',...alerts.concat(issues).map(s=>'- '+s)];
  console.log(lines.join('\n'));
  if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY,lines.join('\n')+'\n');
  for (const a of alerts) console.log('::error::'+a);
  for (const issue of issues.slice(0,10)) console.log('::warning::'+issue);
  if (alerts.length && process.env.GITHUB_OUTPUT) fs.appendFileSync(process.env.GITHUB_OUTPUT,'overdue=true\n');
}
