import {chartStudies,ema,priceText} from './chart-format.mjs';
import {moving,syncSeries} from './chart-model.mjs';

export function vwap(bars,limit){
  let tokens=0,weighted=0;
  const totals=bars.map(b=>{
    const n=Number(b.tokenVolumeRaw??0),value=n*(Number(b.high)+Number(b.low)+Number(b.close))/3;
    return [n,value];
  });
  return totals.map(([n,value],i)=>{
    tokens+=n;weighted+=value;
    if(i>=limit){tokens-=totals[i-limit][0];weighted-=totals[i-limit][1];}
    return tokens>0?weighted/tokens:null;
  });
}
export function studyTools(p){
  let chart,lib,structure;
  const series=new Map();
  function detach(){chart=null;structure=null;series.clear();}
  function update(view,primary,factor){
    const {bars}=view;
    const id=JSON.stringify([p.volume,p.split,p.rsi,p.macd,p.ma,p.ema,p.bands,p.volMA,p.levels,p.vwap]);
    const rebuild=id!==structure;
    if(rebuild){
      for(const s of [...series.values()].reverse())chart.removeSeries(s);
      series.clear();structure=id;
    }
    const studyColor=k=>p[k+'Color']+Math.round(2.55*p[k+'Alpha']).toString(16).padStart(2,'0');
    const add=(key,data,color,pane=0,hist=false,multiplier=factor)=>{
      const opts={color:hist?p.Bull:color,priceLineVisible:false,lastValueVisible:false,crosshairMarkerVisible:false,lineWidth:2,
        priceFormat:pane?{type:'custom',formatter:v=>priceText(v),minMove:1e-9}:primary.options().priceFormat};
      let s=series.get(key);
      if(!s){
        s=chart.addSeries(hist?lib.HistogramSeries:lib.LineSeries,opts,pane);series.set(key,s);
      }else s.applyOptions(opts);
      syncSeries(s,data.map((v,i)=>{
        const time=bars[i].timestamp;
        if(v==null||!Number.isFinite(v)||(!pane&&p.log&&v<=0))return {time};
        return {time,value:v*multiplier,...(hist?{color:color(i,v)}:{})};
      }));
      return s;
    };
    const closes=bars.map(b=>+b.close),summary=[];
    const values=chartStudies(bars,p);
    if(p.ma)add('sma',moving(closes,p.maPeriod),studyColor('ma'));
    if(p.ema)add('ema',ema(closes,p.emaPeriod),studyColor('ema'));
    if(p.bands)for(const key of ['upper','middle','lower'])add(key,values.map(v=>v[key]),studyColor('bands'));
    if(p.vwap)add('vwap',vwap(bars,p.vwapPeriod),studyColor('vwap'));
    if(p.levels){
      const span=bars.slice(-p.lookback);
      for(const k of ['high','low']){
        const level=Math[k==='high'?'max':'min'](...span.map(b=>+b[k]));
        add(k,bars.map((_,i)=>i<bars.length-span.length?null:level),studyColor('levels'));
      }
    }
    let pane=1;
    if(p.volume){
      const split=p.split&&bars.every(b=>b.buy!=null&&b.sell!=null);
      const volume=bars.map(b=>b.volume);
      const direction=i=>+bars[i].close>=+bars[i].open?p.Bull:p.Bear;
      add('volume',split?bars.map(b=>b.buy):volume,i=>(split?p.Bull:direction(i))+'aa',pane,true,1);
      if(split)add('sell',bars.map(b=>-b.sell),()=>p.Bear+'bb',pane,true,1);
      if(p.volMA)add('volMA',moving(volume,p.volPeriod),studyColor('volMA'),pane,false,1);
      pane++;
    }
    if(p.rsi){
      const s=add('rsi',values.map(v=>v.rsi),studyColor('rsi'),pane++,false,1);
      s.applyOptions({autoscaleInfoProvider:()=>({priceRange:{minValue:0,maxValue:100}})});
      if(rebuild)for(const price of [30,70])s.createPriceLine({price,lineStyle:2,color:'#8787ac',axisLabelVisible:false});
      summary.push('RSI '+(values.at(-1)?.rsi?.toFixed(1)??'warming up'));
    }
    if(p.macd){
      add('histogram',values.map(v=>v.histogram),(_,v)=>(v>=0?p.Bull:p.Bear)+'80',pane,true,view.usdScale);
      for(const key of ['macd','signal'])add(key,values.map(v=>v[key]),key==='macd'?studyColor('macd'):p.Bear,pane,false,view.usdScale);
      if(values.at(-1)?.signal==null)summary.push('MACD warming up');
    }
    if(rebuild)chart.panes().forEach((panel,i)=>panel.setStretchFactor(i===0?5:i===1&&p.volume?1.25:2));
    return summary.join(' · ');
  }
  return {detach,attach(instance,library){chart=instance;lib=library;},update};
}
