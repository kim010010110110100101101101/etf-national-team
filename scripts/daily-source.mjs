// End-of-day observations only. A noon retry must never archive a live close.
export function sessionTargets(rows, now = new Date()) {
  const cn = new Date(+now + 8 * 3600000).toISOString();
  const today = cn.slice(0,10), hour = +cn.slice(11,13);
  const days = [...new Set(rows.filter(r => r.jybz === '1' && r.jyrq <= today).map(r => r.jyrq))].sort();
  if (!rows.some(r => r.jyrq === today && ['0','1'].includes(r.jybz)) || days.length < 3)
    throw Error('Incomplete exchange calendar');
  const open = days.at(-1) === today;
  const sessions = days.filter(d => d !== today || hour >= 20);
  // Friday balances are due on the following trading day, including after long holidays.
  const marginDue = open && hour >= 11 ? days.at(-2) : sessions.at(-2);
  return { expected:sessions.at(-1), marginDue, sessions, quoteSessions:days, calendar:'深交所' };
}

// Independent fallback for an unavailable exchange clock. Only accept identical
// recent sessions from two index providers. Never infer a workday from its weekday.
export function indexTargets(shanghai, shenzhen, now) {
  const cn = new Date(+now + 8 * 3600000), today = cn.toISOString().slice(0,10);
  const normalized = list => [...new Set(list)].filter(d=>/^\d{4}-\d{2}-\d{2}$/.test(d) && d<=today).sort().slice(-40);
  const days = normalized(shanghai), other = normalized(shenzhen);
  if (days.length<10 || days.join()!==other.join() || Date.parse(today)-Date.parse(days.at(-1))>3*86400000)
    throw Error('Stale or divergent index calendars');
  const rows = days.map(jyrq=>({jyrq,jybz:'1'}));
  if (days.at(-1)!==today) rows.push({jyrq:today,jybz:'0'});
  return {...sessionTargets(rows,now),calendar:'上证指数与深证成指交叉核对'};
}

export async function calendar({ fetchJSON, fetchText, ua, warn, now = new Date() }) {
  const cn = new Date(+now + 8 * 3600000), today = cn.toISOString().slice(0,10);
  try {
    const months = [0,1].map(i => new Date(Date.UTC(cn.getUTCFullYear(),cn.getUTCMonth()-i,1)).toISOString().slice(0,7));
    const data = await Promise.all(months.map(m => fetchJSON(
      'https://www.szse.cn/api/report/exchange/onepersistenthour/monthList?month='+m,
      {headers:{'User-Agent':ua,Referer:'https://www.szse.cn/'}})));
    return sessionTargets(data.flatMap(j=>j.data),now);
  } catch (err) { warn('深交所日历 '+(err.cause?.code ?? err.message.match(/HTTP \d+/)?.[0] ?? err.name),err); }
  const shanghai = () => fetchJSON('https://money.finance.sina.com.cn/quotes_service/api/json_v2.php/CN_MarketData.getKLineData?symbol=sh000001&scale=240&ma=no&datalen=90',
    {headers:{'User-Agent':ua,Referer:'https://finance.sina.com.cn/'}});
  let officialTarget;
  try {
    const js = await fetchText('https://www.sse.com.cn/js/common/systemDate_global.js',{headers:{'User-Agent':ua}});
    if (!js.includes('"'+today+'"')) throw Error('Stale calendar');
    const open = /whetherTradeDate_global\s*=\s*true/.test(js);
    const prev = js.match(/lastTradeDate_global\s*=\s*"([\d-]+)"/)?.[1];
    if (!prev || prev >= today) throw Error('Missing previous session');
    const expected = open && cn.getUTCHours() >= 20 ? today : prev;
    // The SSE clock alone cannot identify gaps. Verify the sequence against the index.
    officialTarget = expected;
    const rows = await shanghai();
    const sessions = rows.map(r=>r.day).filter(d=>d<=expected).sort();
    if (sessions.at(-1)!==expected || sessions.length<3) throw Error('Index calendar not current');
    return { expected, sessions, quoteSessions:open && expected < today ? [...sessions,today] : sessions,
      marginDue:open && cn.getUTCHours() >= 11 ? prev : sessions.at(-2), calendar:'上交所与上证指数' };
  } catch (err) { warn('上交所日历',err); }
  try {
    const [sh,sz] = await Promise.all([shanghai(),fetchJSON(
      'https://web.ifzq.gtimg.cn/appstock/app/fqkline/get?param=sz399001,day,,,90,',
      {headers:{'User-Agent':ua,Referer:'https://gu.qq.com/'}})]);
    const target = indexTargets(sh.map(r=>r.day),sz.data.sz399001.day.map(r=>r[0]),now);
    if (officialTarget && target.expected!==officialTarget) throw Error('Market close disagrees with exchange');
    return target;
  } catch (err) { warn('沪深指数日历',err); }
  return { expected:null, marginDue:null, calendar:null };
}

// Keep the fixed cohort for comparability, but refresh its display names automatically.
export function fundNames(etfs, text) {
  const list = JSON.parse(text.slice(text.indexOf('['), text.lastIndexOf(']')+1));
  const names = new Map(list.map(row => [row[0], row[2]]));
  return etfs.map(({code,exchange}) => {
    const name = names.get(code);
    if (!name || !/^[\p{L}\p{N}（）()· .\-]{1,60}$/u.test(name)) throw Error('Invalid fund name '+code);
    return {code,name,short_name:name,exchange};
  });
}

// SZSE's current_size is truncated to 0.01 ten thousand units. The pre-open
// float on trading day T is the previous session's post-close stock of shares.
// Never assign that float to T, or infer an earlier session from calendar days.
export function previousCloseShares(text, codes, sessions) {
  const out = new Map();
  for (const line of text.split('\n')) {
    const code = line.match(/^v_sz(\d{6})="/)?.[1];
    if (!codes.includes(code)) continue;
    const q = line.split('~');
    if (q[2] !== code || q[61] !== 'ETF' || !/^\d{14}$/.test(q[30])) continue;
    const date = q[30].slice(0,8).replace(/^(\d{4})(\d{2})(\d{2})$/,'$1-$2-$3');
    const i = sessions.indexOf(date);
    const shares = Number(q[72]);
    if (i < 1 || !Number.isSafeInteger(shares) || shares < 100 ||
        shares !== Number(q[73]) || shares !== Number(q[76])) continue;
    out.set(code, { date:sessions[i-1], shares:Math.trunc(shares/100)*100 });
  }
  return out;
}

export async function refreshDaily({ old, etfs, target, fetchSseShares, fetchSzseShareHistory,
  fetchCloses, fetchJSON, fetchPreOpen, mapLimit, warn, coverage = {} }) {
  const end = target.expected, start = old.dates.at(-3);
  if (!target.sessions?.includes(old.end)) {
    warn('缺少与上次收盘日重叠的交易日历');
    return old;
  }
  const wanted = target.sessions.filter(d => d >= start && d <= end);
  const shares = {}, prices = {};
  coverage.date = end;
  coverage.total = etfs.length;
  const safe = async (label, fn) => {
    try { return await fn(); } catch (e) { warn(label,e); return new Map(); }
  };
  // Both exchanges are queried independently. Neither requires a working ETF Radar mirror.
  for (const e of etfs) shares[e.code] = new Map();
  if (end) {
    await mapLimit(wanted, 2, async d => {
      const rows = await safe('上交所份额 '+d, () => fetchSseShares(d));
      for (const {code,exchange} of etfs)
        if (exchange === 'sh' && rows?.get(code)>0) shares[code].set(d,rows.get(code));
    });
    const szCodes = etfs.filter(e=>e.exchange==='sz');
    const loadSzse = async ({code},retry=false) => {
      const rows = await safe('深交所份额 '+code, () => fetchSzseShareHistory(code,start,end,retry));
      for (const [d,v] of rows) if (v>0) shares[code].set(d,v);
    };
    await mapLimit(szCodes,3,e=>loadSzse(e));
    await mapLimit(etfs, 4, async ({code,exchange}) => {
      prices[code] = await safe('收盘价 '+code, () => fetchCloses(code,exchange));
    });
    // Repeat only the missing requests after the unrelated quote work. Runners
    // sometimes time out on the first batch while subsequent requests succeed.
    const retry = szCodes.filter(e=>wanted.some(d=>!shares[e.code].has(d)));
    if (retry.length) {
      console.log('Delayed SZSE retry',retry.map(e=>e.code));
      await mapLimit(retry,2,e=>loadSzse(e,true));
      const recovered = retry.filter(e=>shares[e.code].has(end)).length;
      console.log('SZSE coverage after retry',recovered,'of',retry.length);
      if (recovered<retry.length) warn('深交所历史份额接口部分不可用');
    }
  }
  const valid = x => Number.isFinite(x) && x > 0;
  const complete = (c,d) => valid(shares[c].get(d)) && valid(prices[c]?.get(d));
  const base = 'https://raw.githubusercontent.com/H-Jett/etf-radar/main/docs/data';
  coverage.direct = etfs.filter(e=>complete(e.code,end)).length;
  const missing = etfs.filter(({code}) => wanted.some(d => !complete(code,d)));
  if (missing.length) {
    warn('已请求 ETF Radar 备份 · '+missing.length+' 只');
    console.log('Trying backup for',missing.length,'instruments');
    const years = [...new Set(wanted.map(d=>d.slice(0,4)))];
    await mapLimit(missing,4,async ({code}) => {
      prices[code] ??= new Map();
      for (const year of years) {
        await safe('ETF Radar '+code,async () => {
          const data = await fetchJSON(`${base}/series/${code}/${year}.json`);
          for (const [column,rows] of [[shares[code],data.shares],[prices[code],data.prices]]) {
            for (const [d,v] of rows) if (wanted.includes(d) && !valid(column.get(d)) && valid(v)) column.set(d,v);
          }
        });
      }
    });
  }
  coverage.mirror = etfs.filter(e=>complete(e.code,end)).length - coverage.direct;
  const sz = missing.filter(e=>e.exchange==='sz').map(e=>e.code);
  if (sz.length && fetchPreOpen) {
    const rows = await safe('腾讯盘前份额',async () =>
      previousCloseShares(await fetchPreOpen(sz),sz,target.quoteSessions || target.sessions));
    const used = [];
    for (const [code,row] of rows) {
      if (!wanted.includes(row.date) || shares[code].has(row.date)) continue;
      const i = old.dates.indexOf(row.date);
      if (i >= 0 && old.shares[code][i] !== row.shares) {
        warn('盘前份额与归档不符，保留原值 '+code+' '+row.date);
        continue;
      }
      shares[code].set(row.date,row.shares);
      used.push(code);
    }
    if (used.length) warn('腾讯次日盘前份额核对 · '+used.length+' 只');
  }
  const result = structuredClone(old);
  const verified = etfs.filter(e=>complete(e.code,end)).length;
  coverage.preOpen = verified - coverage.mirror - coverage.direct;
  coverage.verified = verified;
  console.log('Current share and price coverage',coverage);
  for (const d of wanted) {
    const missing = etfs.filter(e => !complete(e.code,d)).map(e => e.code);
    const i = old.dates.indexOf(d);
    if (missing.length) {
      if (i<0 || d===end) warn(d+(i<0?' 份额或收盘价缺失 ':' 沿用已核实归档 ')+missing.join('、'));
      if (i < 0) break; // Never bridge an incomplete session and mislabel a multi-day move.
      continue;
    }
    if (i < 0 && (d <= result.dates.at(-1))) {
      warn('交易日不连续，暂缓纳入 '+d);
      break;
    }
    const j = i < 0 ? result.dates.push(d)-1 : i;
    for (const {code} of etfs) {
      result.shares[code][j] = Math.round(shares[code].get(d));
      result.prices[code][j] = prices[code].get(d);
    }
  }
  result.end = result.dates.at(-1);
  return result;
}
