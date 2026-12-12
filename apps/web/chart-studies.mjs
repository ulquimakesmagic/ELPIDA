import {h} from './ui.mjs';
import {chartStudies,priceText} from './chart-format.mjs';

export function studyTools(pref,save) {
  let chart,lib,primary,view,factor,tool,anchor,temporary;
  const studies=[],drawings=[],rendered=[];
  const lineOptions={lastValueVisible:false,priceLineVisible:false,crosshairMarkerVisible:false,lineWidth:1};
  const button=(text,action)=>h('button.chart-seg-btn',{type:'button',on:{click:action}},text);
  const hint=h('span.chart-study-hint',{role:'status'});
  const readout=h('span.chart-study-values');
  const undo=button('Undo',()=>{cancel();drawings.pop();renderDrawings();});
  const trend=button('Trend',()=>select('trend'));
  const level=button('Level',()=>select('level'));
  const bands=button('BB 20',()=>{pref.bands=!pref.bands;save();refresh();});
  bands.title='Bollinger Bands · 20 closes · 2 standard deviations';
  const oscillator=h('select.chart-oscillator',{'aria-label':'Lower indicator',on:{change:e=>{
    pref.oscillator=e.target.value;save();refresh();
  }}},...Object.entries({off:'No oscillator',rsi:'RSI 14',macd:'MACD 12/26/9'}).map(([value,title])=>h('option',{value},title)));
  oscillator.value=pref.oscillator;
  const tools=h('div.chart-study-controls',bands,oscillator,trend,level,undo);
  const toggle=button('Tools',()=>{
    tools.hidden=!tools.hidden;
    toggle.setAttribute('aria-expanded',String(!tools.hidden));
    if(tools.hidden)cancel();
  });
  tools.hidden=true;toggle.setAttribute('aria-expanded','false');
  const root=h('div.chart-studies',toggle,tools,readout,hint);
  function select(mode) {
    if(temporary){primary.removePriceLine(temporary);temporary=null;}
    anchor=null;
    tool=tool===mode?null:mode;
    trend.setAttribute('aria-pressed',String(tool==='trend'));
    level.setAttribute('aria-pressed',String(tool==='level'));
    hint.textContent=tool==='trend'?'Choose two points on different candles.':tool?'Choose a price on the main chart.':'';
  }
  function cancel(){select(null);}
  let start;
  function pointerDown(e){
    start=tool&&e.isPrimary&&e.button===0?e:null;
  }
  function pointerUp(e){
    const first=start;start=null;
    if(!tool||!first||first.pointerId!==e.pointerId||Math.hypot(e.clientX-first.clientX,e.clientY-first.clientY)>6)return;
    const box=chart.chartElement().getBoundingClientRect();
    const {width,height}=chart.paneSize(0);
    const x=e.clientX-box.left,y=e.clientY-box.top;
    if(x<0||y<0||x>=width||y>=height)return;
    drawPoint({time:chart.timeScale().coordinateToTime(x),point:{x,y}});
  }
  function drawPoint(event){
    if(!view?.byTime.has(event.time))return;
    const value=primary.coordinateToPrice(event.point.y)/factor;
    if(!Number.isFinite(value)||value<=0)return;
    const point={time:event.time,value};
    if(tool==='trend'&&!anchor){
      anchor=point;
      temporary=primary.createPriceLine({price:value*factor,color:'#f6b755',lineStyle:2,lineWidth:1,axisLabelVisible:false});
      hint.textContent='Choose the second point on a different candle.';
      return;
    }
    if(anchor?.time===event.time)return;
    if(drawings.length>=20)drawings.shift();
    drawings.push(anchor?[anchor,point].sort((a,b)=>a.time-b.time):[point]);
    cancel();renderDrawings();
  }
  function renderDrawings(){
    undo.disabled=!drawings.length;
    if(!chart||!view)return;
    for(const remove of rendered.splice(0))remove();
    for(const points of drawings){
      if(points.length===1){
        const owner=primary;
        const level=owner.createPriceLine({price:points[0].value*factor,color:'#f6b755',lineWidth:1,lineStyle:2,axisLabelVisible:true});
        rendered.push(()=>owner.removePriceLine(level));
      }else if(points.every(p=>view.byTime.has(p.time))){
        const series=chart.addSeries(lib.LineSeries,{...lineOptions,color:'#f6b755',lineWidth:2,
          pointMarkersVisible:true,pointMarkersRadius:3,autoscaleInfoProvider:()=>null});
        series.setData(points.map(p=>({time:p.time,value:p.value*factor})));
        rendered.push(()=>chart.removeSeries(series));
      }
    }
  }
  function refresh(){
    bands.setAttribute('aria-pressed',String(pref.bands));
    if(!chart||!view)return;
    for(const s of studies.splice(0))chart.removeSeries(s);
    readout.textContent='';
    if(!pref.bands && pref.oscillator==='off')return;
    const rows=chartStudies(view.bars);
    const summary=[];
    const add=(field,color,pane=0,multiplier=factor)=>{
      const histogram=field==='histogram';
      const format=v=>field==='rsi'?v.toFixed(1):priceText(v);
      const series=chart.addSeries(histogram?lib.HistogramSeries:lib.LineSeries,{
        ...lineOptions,color,priceFormat:pane?{type:'custom',formatter:format,minMove:0.00000001}:primary.options().priceFormat
      },pane);
      studies.push(series);
      series.setData(rows.map(row=>{
        const value=row[field];
        if(value===null||(!pane&&pref.log&&value<=0))return {time:row.time};
        return {time:row.time,value:value*multiplier,...(histogram?{color:value>=0?'#23c48399':'#f54d6499'}:{})};
      }));
      return series;
    };
    if(pref.bands){
      if(rows.length<20)summary.push('BB needs 20 active candles');
      else {
        add('upper','#529dff');add('middle','#ecaa42');add('lower','#529dff');
        summary.push('BB 20 · ±2σ');
      }
    }
    if(pref.oscillator==='rsi'){
      if(rows.length<15)summary.push('RSI needs 15 active candles');
      else{
        const series=add('rsi','#b184ff',1,1);
        series.applyOptions({autoscaleInfoProvider:()=>({priceRange:{minValue:0,maxValue:100}})});
        for(const price of [30,70])series.createPriceLine({price,lineStyle:2,color:'#8787ac',axisLabelVisible:false});
        summary.push('RSI 14 · '+rows.at(-1).rsi.toFixed(1));
      }
    }else if(pref.oscillator==='macd'){
      if(rows.length<34)summary.push('MACD needs 34 active candles');
      else{
        add('histogram','#23c483',1,view.usdScale);
        add('macd','#529dff',1,view.usdScale);
        add('signal','#ecaa42',1,view.usdScale);
        summary.push('MACD 12/26/9 · '+priceText(rows.at(-1).macd*view.usdScale));
      }
    }
    if(chart.panes().length>1){
      chart.panes()[0].setStretchFactor(3);
      chart.panes()[1].setStretchFactor(1);
    }
    readout.textContent=summary.join(' · ');
  }
  function detach(){
    cancel();
    chart?.chartElement().removeEventListener('pointerdown',pointerDown,true);
    chart?.chartElement().removeEventListener('pointerup',pointerUp,true);
    start=null;chart=null;primary=null;view=null;
    studies.length=rendered.length=drawings.length=0;
    undo.disabled=true;readout.textContent='';
  }
  detach();refresh();
  return {root,detach,cancel,
    attach(instance,library){
      chart=instance;lib=library;
      // Measure taps on the main plot independently of the library's double-click window.
      chart.chartElement().addEventListener('pointerdown',pointerDown,true);
      chart.chartElement().addEventListener('pointerup',pointerUp,true);
    },
    update(next,source,multiplier){
      if(primary!==source)cancel();
      primary=source;factor=multiplier;view=next;
      refresh();renderDrawings();
    }
  };
}
