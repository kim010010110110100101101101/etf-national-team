// Share daily requests between the close, turnover and event-study jobs.
export function quoteReader({request, start, end, fallback}) {
  const cache = new Map();
  const compact = s => s.replaceAll('-','');
  const minuteCache = new Map();
  function minutes(symbol) {
    if (!minuteCache.has(symbol)) minuteCache.set(symbol,
      request('https://web.ifzq.gtimg.cn/appstock/app/day/query?code='+symbol,'https://gu.qq.com/')
        .then(text=>JSON.parse(text).data[symbol].data.flatMap(intraday)));
    return minuteCache.get(symbol);
  }
  const read = async ({code,exchange}, k) => {
    const symbol = exchange + code;
    const params = new URLSearchParams({
      secid:(exchange === 'sh' ? '1.' : '0.')+code, fields1:'f1,f2,f3',fields2:'f51,f52,f53,f57',
      klt:k,fqt:0,beg:compact(start),end:compact(end),lmt:1000000,
    });
    try {
      const {data} = JSON.parse(await request('https://push2his.eastmoney.com/api/qt/stock/kline/get?'+params,'https://quote.eastmoney.com/'));
      if (data?.code !== code || !data.klines?.length) throw Error('Missing bars '+code);
      const rows = data.klines.map(line=>line.split(','));
      if (rows.at(-1)[0].slice(0,10) < end) throw Error('Stale bars '+code);
      return {rows,primary:true};
    } catch (err) {
      if (k === 5) {
        fallback.add('腾讯分时');
        const rows = await minutes(symbol);
        if (!rows.length) throw Error('No complete minute bars '+code);
        return {rows,primary:false};
      }
      fallback.add('新浪日线');
      const url = 'https://money.finance.sina.com.cn/quotes_service/api/json_v2.php/CN_MarketData.getKLineData?symbol='+symbol+'&scale=240&ma=no&datalen=120';
      const result = JSON.parse(await request(url,'https://finance.sina.com.cn/'));
      if (!result.length) throw Error('No index records '+code);
      const amounts = new Map();
      if (/^[15]/.test(code)) {
        fallback.add('腾讯分时');
        try {
          for (const [stamp,,,amount] of await minutes(symbol)) {
            const d = stamp.slice(0,10);
            amounts.set(d,(amounts.get(d) ?? 0)+amount);
          }
        } catch { /* Daily prices are still usable. The minute job reports its error. */ }
      }
      return {rows:result.map(r=>[r.day,r.open,r.close,amounts.get(r.day)]),primary:false};
    }
  };
  return (instrument,k=101) => {
    const key = instrument.exchange+instrument.code+'-'+k;
    if (!cache.has(key)) cache.set(key,read(instrument,k));
    return cache.get(key);
  };
}

// Convert cumulative intraday amounts to the 48 regular-session five-minute bars.
// Exclude any after-hours prints. Incomplete or decreasing cumulative totals are unusable.
export function intraday({date,data}) {
  if (!/^\d{8}$/.test(date) || !Array.isArray(data)) return [];
  const d = date.replace(/^(\d{4})(\d{2})(\d{2})$/,'$1-$2-$3');
  const amounts = new Map(data.map(line=>{
    const [time,,,value] = line.split(' ');
    return [time,Number(value)];
  }));
  const bars = [];
  let last = 0;
  for (let i=0; i<48; i++) {
    const t = (i<24 ? 570 : 660)+(i+1)*5;
    const hh = String(Math.floor(t/60)).padStart(2,'0'), mm = String(t%60).padStart(2,'0');
    const cumulative = amounts.get(hh+mm);
    if (!Number.isFinite(cumulative) || cumulative<last) return [];
    bars.push([d+' '+hh+':'+mm,null,null,cumulative-last]);
    last = cumulative;
  }
  return bars;
}
