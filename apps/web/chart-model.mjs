import {chartPreferences,INTERVALS} from './chart-format.mjs';

export const modes={area:'Area',line:'Line',candles:'Candles',ohlc:'OHLC',bars:'Bars',heikin:'Heikin-Ashi'};
export const palettes={
  Neon:['#000000','#27ff86','#13df85','#ff5068','#99acaa','#137c45'],
  Terminal:['#080d13','#74e2bf','#24b792','#fa6074','#9db0bd','#115c55'],
  Ember:['#0e0907','#ff962e','#ffc14e','#ef5450','#cabda8','#9a3e09'],
  Glass:['#111928','#9be0ff','#65ebcf','#ff91ae','#bacde2','#254b82'],
  Minimal:['#fafafa','#127254','#17845f','#d12846','#485566','#90d2ad'],
  Cyberpunk:['#10071e','#25ecff','#00ecc5','#ff409d','#ccade3','#7429c8'],
  Institutional:['#0b1728','#579bff','#12c3a6','#f54b66','#b6c5dc','#144570']
};
export const colorKeys=['Background','Line','Bull','Bear','Axis','Gradient'];
export const periods={'7D':7,'30D':30,'90D':90,'1Y':365,ALL:0};
export const studyNames={ma:'SMA',ema:'EMA',bands:'Bollinger bands',vwap:'VWAP',rsi:'RSI',macd:'MACD',profile:'Volume profile',levels:'Support / resistance',volMA:'Volume SMA'};
const colors=['#ffc44b','#8eafff','#36bcff','#ff78ad','#b594ff','#46d9cb','#779bff','#efbc63','#dedc89'];
export const fields={
  vwapPeriod:[2,500,100],fastPeriod:[2,100,12],slowPeriod:[3,200,26],signalPeriod:[2,80,9],bandPeriod:[2,200,20],deviations:[1,5,2],
  rsiPeriod:[2,100,14],maPeriod:[2,200,7],emaPeriod:[2,200,20],volPeriod:[2,200,14],bins:[4,80,24],lookback:[2,500,50],
  thickness:[1,4,2],fontSize:[9,18,11],grid:[0,100,10],gap:[2,36,8],crossOpacity:[0,100,54],height:[320,960,470]
};
export function preferences(raw={}){
  const obj=raw||{},p=chartPreferences(obj);
  p.theme=typeof obj.theme==='string'&&Object.hasOwn(palettes,obj.theme)?obj.theme:'Neon';
  const hex=(key,d)=>typeof obj[key]==='string'&&/^#[0-9a-f]{6}$/i.test(obj[key])?obj[key]:d;
  colorKeys.forEach((k,i)=>p[k]=hex(k,palettes[p.theme][i]));
  p.cross=hex('cross','#c2e4d5');
  for(const [k,[min,max,d]] of Object.entries(fields))p[k]=Number.isInteger(obj[k])&&obj[k]>=min&&obj[k]<=max?obj[k]:d;
  for(const [i,k] of Object.keys(studyNames).entries()){
    p[k]=obj[k]===true||obj.oscillator===k;
    p[k+'Color']=hex(k+'Color',colors[i]);
    const opacity=obj[k+'Alpha'];
    p[k+'Alpha']=Number.isInteger(opacity)&&opacity>=0&&opacity<=100?opacity:85;
  }
  p.oscillator='off';
  for(const k of ['dots','wicks','tip','crosshair'])p[k]=obj[k]!==false;
  for(const k of ['volume','split','hollow','compact'])p[k]=obj[k]===true;
  p.range=typeof obj.range==='string'&&Object.hasOwn(periods,obj.range)?obj.range:'';
  return p;
}
export function dateWindow(days,created,now=Math.floor(Date.now()/1000)){
  const start=days?now-days*86400:Number(created)||0;
  const span=now-start;
  const interval=[...INTERVALS.map(a=>a[0]),604800,2592000].find(n=>n>=60&&span/n<499)??2592000;
  return {start,interval:days===0&&interval<86400?86400:interval};
}
export function heikin(data){
  let previous;
  return data.map(b=>{
    if(b.close==null)return {time:b.time};
    const close=(b.open+b.high+b.low+b.close)/4;
    const open=previous?(previous.open+previous.close)/2:(b.open+b.close)/2;
    return previous={time:b.time,open,close,high:Math.max(b.high,open),low:Math.min(b.low,open)};
  });
}
export function moving(values,n){
  let sum=0;
  return values.map((v,i)=>{sum+=v;if(i>=n)sum-=values[i-n];return i>=n-1?sum/n:null;});
}
// Append live candles or revise the current one. A backfill, scale change or sliding
// window is replaced atomically without rebuilding the chart or losing its viewport.
const previous=new WeakMap();
export function syncSeries(series,rows){
  const old=previous.get(series);
  const same=(a,b)=>Object.keys(a).length===Object.keys(b).length&&Object.keys(a).every(k=>a[k]===b[k]);
  if(old?.length&&rows.length>=old.length&&old.at(-1).time===rows[old.length-1].time&&
     old.every((r,i)=>i===old.length-1||same(r,rows[i]))){
    for(let i=old.length-1;i<rows.length;i++)if(!old[i]||!same(old[i],rows[i]))series.update(rows[i]);
  }else series.setData(rows);
  previous.set(series,rows);
}
export function chartCsv(view,factor,unit){
  const rows=view.bars.map(b=>[new Date(b.timestamp*1000).toISOString(),...[b.open,b.high,b.low,b.close].map(v=>Number(v)*factor),
    b.volume,b.buy,b.sell,b.trades]);
  return [['Time UTC',...['Open','High','Low','Close'].map(k=>k+' '+unit+' USD'),'Volume USD','Buys USD','Sells USD','Trades'],...rows].map(r=>r.join(',')).join('\n');
}
