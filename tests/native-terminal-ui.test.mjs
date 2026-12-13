import test from 'node:test';
import assert from 'node:assert/strict';
import {setImmediate as tick} from 'node:timers/promises';
import './helpers/browser-modules.mjs';
import {installFakeDom} from './helpers/fake-dom.mjs';
import {terminalChart} from '../apps/web/terminal-chart.mjs';

const dom=installFakeDom();
const token={name:'Orbit',symbol:'ORB',address:'0x'+'a'.repeat(40),creator:'creator',network:'base-mainnet',
  spotPrice:10,supply:1000,quoteDecimals:2,usdReference:{usd:2},volume24h:10,reserve:30,trades24h:42};
const button=(root,label)=>root.querySelectorAll('button').find(b=>b.textContent===label);
const control=(root,label)=>root.all().find(n=>n.getAttribute('aria-label')===label);
function change(root,label,value){
  const input=control(root,label);
  assert.ok(input,label);
  if(typeof value==='boolean')input.checked=value;
  else input.value=String(value);
  input.dispatchEvent(new Event('change'));
}
function send(node,type,props){
  for(const fn of node.listeners[type]??[])fn({preventDefault(){},stopPropagation(){},...props});
}

// Keep the real application controls, transformations and chart lifecycle. Record
// what the chart library would draw instead of depending on a browser canvas.
function chartDouble(options){
  const axis={range:{from:0,to:40},width:()=>400,getVisibleLogicalRange:()=>axis.range,
    setVisibleLogicalRange:r=>{axis.range=r;axis.onRange();},fitContent:()=>{axis.range={from:0,to:40};},
    subscribeVisibleLogicalRangeChange:fn=>{axis.onRange=fn;},applyOptions:o=>Object.assign(axis,o),
    coordinateToLogical:x=>x/10,timeToCoordinate:time=>chart.series[0].data.findIndex(row=>row.time===time)*10};
  const chart={options,series:[],axis,timeScale:()=>axis,priceScale:()=>({applyOptions:o=>{chart.scale=o;}}),
    applyOptions:o=>{chart.style=o;},subscribeCrosshairMove:fn=>{chart.hover=fn;},
    remove:()=>{chart.removed=true;},removeSeries:s=>chart.series.splice(chart.series.indexOf(s),1),
    paneSize:()=>({width:400,height:240}),panes:()=>[...new Set(chart.series.map(s=>s.pane))].map(()=>({setStretchFactor(){}})),
    takeScreenshot:()=>({toBlob:fn=>fn(new Blob(['chart'],{type:'image/png'}))}),
    addSeries(kind,opts,pane=0){
      const series={kind,pane,lines:[],options:()=>opts,applyOptions:o=>Object.assign(opts,o),
        setData:rows=>{series.data=rows;},update:row=>{series.data=[...series.data.filter(r=>r.time!==row.time),row];},
        createPriceLine:o=>series.lines.push(o.price),priceToCoordinate:p=>240-p,coordinateToPrice:y=>240-y,
        attachPrimitive(p){chart.overlay=p;p.attached({requestUpdate(){}});},
        detachPrimitive(p){p.detached();chart.overlay=null;}};
      chart.series.push(series);
      return series;
    }};
  return chart;
}
async function setup(t){
  t.mock.timers.enable({apis:['setInterval','setTimeout']});
  const storage=new Map(),charts=[],requests=[],copies=[];
  const lib={LineStyle:{},LineType:{},CrosshairMode:{},PriceScaleMode:{Logarithmic:1,Normal:0},
    CandlestickSeries:'candles',AreaSeries:'area',LineSeries:'line',HistogramSeries:'hist',BarSeries:'bar',
    createChart(plot,opts){const chart=chartDouble(opts);charts.push(chart);return chart;},
    createSeriesMarkers:()=>({setMarkers:rows=>{charts.at(-1).markers=rows;},detach(){}})};
  const globals={window:{LightweightCharts:lib},LightweightCharts:lib,
    getComputedStyle:()=>({getPropertyValue:()=>''}),MutationObserver:class {observe(){} disconnect(){}},
    location:{origin:'https://example.test',hash:''},localStorage:{getItem:k=>storage.get(k)??null,setItem:(k,v)=>storage.set(k,v)},
    navigator:{clipboard:{writeText:text=>copies.push(text),write:items=>copies.push(...items)}},
    ClipboardItem:class {constructor(data){this.data=data;}}};
  for(const [name,value] of Object.entries(globals)){
    const old=Object.getOwnPropertyDescriptor(globalThis,name);
    Object.defineProperty(globalThis,name,{value,configurable:true});
    t.after(()=>{if(old)Object.defineProperty(globalThis,name,old);else delete globalThis[name];});
  }
  const create=dom.createElement;
  t.mock.method(dom,'createElement',tag=>{
    const node=create(tag);
    node.style.setProperty=(key,value)=>{node.style[key]=value;};
    node.getBoundingClientRect=()=>({left:0,top:0,width:400,height:240});
    node.setPointerCapture=node.releasePointerCapture=()=>{};
    Object.defineProperty(node.dataset,'value',{get:()=>node.getAttribute('data-value')});
    node.clientWidth=640;node.offsetTop=0;
    node.validity={valid:true};
    Object.defineProperty(node,'parentElement',{get:()=>node.parent});
    const query=node.querySelector.bind(node);
    node.querySelector=selector=>{
      const name=selector.match(/^input\[aria-label="(.+)"\]$/)?.[1];
      return name?control(node,name):query(selector);
    };
    return node;
  });
  t.after(()=>dom.body.replaceChildren());
  const state={close:10};
  const start=Math.floor(Date.now()/900000)*900-40*900;
  const ctx={mode:'testnet',wallet:{address:'owner'},currentChain:()=>token.network,
    networkByKey:()=>({name:'Base'}),allTokens:()=>[token,{...token,name:'Hidden',hidden:true}],
    api:async path=>{
      requests.push(path);
      if(path.includes('/trades?'))return ['creator','owner'].map((account,i)=>({account,timestamp:start+900*i,side:i?'sell':'buy'}));
      if(state.error)throw Error('offline');
      if(state.empty)return [];
      return Array.from({length:40},(_,i)=>({timestamp:start+i*900,open:9,high:15,low:7,close:i===39?state.close:9+i%3,
        trades:2,quoteVolumeRaw:'500',buyQuoteRaw:'300',sellQuoteRaw:'200',tokenVolumeRaw:'2'}));
    }};
  const panel=terminalChart(ctx,token,'ETH');
  dom.body.replaceChildren(panel);
  await tick();
  assert.equal(panel.debug().bars,40,panel.textContent);
  assert.doesNotMatch(panel.textContent,/Chart unavailable/);
  const click=label=>{const target=button(panel,label);assert.ok(target,label);target.click();};
  return {panel,chart:charts[0],click,state,charts,requests,copies,start,storage};
}

test('native terminal opts into study panes, preserves OHLC and removes volume dependencies',async t=>{
  const {panel,chart,click,storage}=await setup(t);
  assert.equal(panel.debug().series,1);
  assert.equal(chart.series.length,4);
  assert.ok(chart.series.every(s=>s.pane===0));
  click('Indicators');
  assert.equal(chart.series.length,4);
  change(panel,'Volume bars',true);
  assert.equal(chart.series[4].data[0].value,10);
  change(panel,'Buy / sell volume',true);
  assert.deepEqual(chart.series.slice(4).map(s=>s.data[0].value),[6,-4]);
  change(panel,'Volume SMA',true);
  assert.equal(chart.series[6].data.at(-1).value,10);
  change(panel,'Volume bars',false);
  assert.equal(chart.series.length,4);
  for(const key of ['Volume SMA','Buy / sell volume'])assert.equal(control(panel,key).checked,false);
  change(panel,'Volume SMA',true);
  assert.equal(control(panel,'Volume bars').checked,true);
  for(const key of ['SMA','EMA','VWAP','Bollinger bands','Support / resistance','RSI','MACD'])change(panel,key,true);
  const rsi=chart.series.find(s=>s.pane===2);
  assert.deepEqual(rsi.lines,[30,70]);
  assert.deepEqual(rsi.options().autoscaleInfoProvider().priceRange,{minValue:0,maxValue:100});
  assert.equal(chart.series.filter(s=>s.pane===3).length,3);
  assert.ok(chart.series.find(s=>s.kind==='hist').options().priceFormat.formatter(10));
  assert.match(panel.querySelector('.chart-note').textContent,/RSI/);
  change(panel,'Chart type','heikin');
  assert.equal(chart.series[0].data[0].close/10**panel.debug().magnitude,20);
  chart.hover({time:chart.series[0].data[0].time,point:{x:20,y:20}});
  assert.equal(panel.debug().tip,true);
  assert.match(panel.querySelector('.chart-tip').textContent,/C18/);
  chart.hover(null);
  assert.equal(panel.debug().tip,false);
  assert.equal(JSON.parse([...storage.values()][0]).mode,'heikin');
});

test('search, style, zoom, markers, links and ranges operate on the visible market',async t=>{
  const {panel,chart,click,copies,requests,charts,start}=await setup(t);
  const search=panel.querySelector('.nt-search').querySelector('input');
  const results=panel.querySelector('.nt-results');
  for(const term of ['orb','Base',token.address]){
    search.value=term;search.dispatchEvent(new Event('input'));
    assert.equal(results.children.length,1);
    assert.match(results.textContent,/Orbit/);
  }
  search.value='hidden';search.dispatchEvent(new Event('input'));
  assert.match(results.textContent,/No listed tokens/);
  send(search,'keydown',{key:'Escape'});
  assert.equal(results.children.length,0);
  click('Trades');
  assert.equal(chart.markers.length,2);
  assert.equal(chart.markers[1].shape,'circle');
  click('Log');assert.equal(chart.scale.mode,1);
  click('MCap');
  assert.equal(panel.debug().basis,'cap');
  assert.match(panel.querySelector('.chart-legend').textContent,/MCap/);
  click('Time');assert.equal(panel.debug().spacing,'time');
  click('Fit');click('+');assert.ok(chart.axis.range.to<40);
  click('−');click('Reset');
  click('Style');
  change(panel,'Theme','Cyberpunk');
  change(panel,'Line','#123456');
  assert.equal(chart.series[3].options().lineColor,'#123456');
  change(panel,'Bar spacing',12);
  assert.equal(chart.axis.barSpacing,12);
  change(panel,'Chart height',510);
  assert.equal(panel.querySelector('.chart-stage').style['--nt-height'],'510px');
  assert.ok(chart.options.timeScale.tickMarkFormatter(start,1));
  assert.ok(chart.options.localization.timeFormatter(start));
  assert.equal(chart.series[0].options().priceFormat.formatter(-1),'');
  click('Export');click('Copy chart URL');await tick();
  const settings=JSON.parse(new URLSearchParams(copies[0].split('?')[1]).get('chart'));
  assert.equal(settings.basis,'cap');
  assert.equal(settings.Line,'#123456');
  click('Copy image');await tick();
  assert.equal((await copies[1].data['image/png']).type,'image/png');
  click('7D');await tick();
  assert.equal(button(panel,'7D').getAttribute('aria-pressed'),'true');
  click('Dates');click('Apply dates');
  assert.match(panel.textContent,/Choose valid dates/);
  control(panel,'From date').value='2025-01-01';
  control(panel,'Through date').value='2025-01-07';
  click('Apply dates');await tick();
  assert.ok(requests.some(url=>url.includes('&until=')&&url.includes('&since=')));
  assert.equal(chart.removed,true);
  assert.ok(charts.length>1);
});

test('native chart keeps last candles through RPC errors and clears them for an empty market',async t=>{
  const {panel,state,chart,click}=await setup(t);
  const refresh=async()=>{panel.refresh();t.mock.timers.tick(251);await tick();};
  state.error=true;await refresh();
  assert.match(panel.textContent,/Updates delayed/);
  assert.equal(panel.debug().bars,40);
  state.error=false;await refresh();
  assert.doesNotMatch(panel.textContent,/Updates delayed/);
  state.close=13;await refresh();
  assert.match(panel.querySelector('.chart-legend').textContent,/26/);
  panel.updateMarket({...token,usdReference:{usd:3}});
  t.mock.timers.tick(251);await tick();
  assert.match(panel.querySelector('.chart-legend').textContent,/39/);
  state.empty=true;await refresh();
  assert.match(panel.textContent,/No trades yet/);
  assert.equal(chart.removed,true);
  state.empty=false;state.error=true;await refresh();
  assert.match(panel.textContent,/Chart unavailable/);
  state.error=false;click('Retry');await tick();
  assert.match(panel.textContent,/Indexed trades/);
  panel.remove();t.mock.timers.tick(15000);
  assert.equal(panel.screenshot(),null);
});

test('drawings follow chart coordinates, clear on request and trigger alerts only once',async t=>{
  const {panel,chart,click,state}=await setup(t);
  const plot=panel.querySelector('.terminal-chart');
  const pointer=(kind,x,y)=>send(plot,'pointer'+kind,{button:0,pointerId:1,clientX:x,clientY:y});
  function paint(){
    const lines=[],texts=[],rects=[];
    const context={save(){},restore(){},beginPath(){},rect(){},clip(){},moveTo(){},stroke(){},
      createLinearGradient:()=>({addColorStop(){}}),lineTo:(x,y)=>lines.push([x,y]),
      fillText:text=>texts.push(text),fillRect:(...args)=>rects.push(args)};
    for(const pane of chart.overlay.paneViews()){
      pane.renderer().draw({useMediaCoordinateSpace:fn=>fn({context,mediaSize:chart.paneSize()})});
    }
    return {lines,texts,rects};
  }
  click('Draw');
  const draw=(mode,x,y,endX=x,endY=y)=>{
    change(panel,'Drawing tool',mode);
    pointer('down',x,y);pointer('move',endX,endY);pointer('up',endX,endY);
  };
  const background=paint().lines;
  draw('trend',10,40,90,100);
  assert.deepEqual(paint().lines.at(-1),[90,100]);
  draw('edit',90,100,110,120);
  assert.deepEqual(paint().lines.at(-1),[110,120]);
  click('Delete');
  assert.deepEqual(paint().lines,background);
  draw('measure',20,140,80,90);
  assert.match(paint().texts[0],/50.00%/);
  draw('fib',20,30,140,180);
  assert.ok(paint().texts.includes('0.618'));
  draw('zone',30,60,70,100);
  assert.deepEqual(paint().rects.at(-1),[0,60,400,40]);
  click('Clear');
  assert.deepEqual(paint().texts,[]);
  draw('alert',50,10);
  const alarm=panel.querySelector('.nt-alarm');
  assert.equal(alarm.hidden,true);
  const update=async close=>{state.close=close;panel.refresh();t.mock.timers.tick(251);await tick();};
  await update(13);
  assert.equal(alarm.hidden,false);
  assert.match(alarm.textContent,/Crossed price \$23/);
  click('Dismiss');
  await update(9);
  assert.equal(alarm.hidden,true);
  change(panel,'Drawing tool','rect');
  send(panel,'keydown',{key:'Escape'});
  assert.equal(control(panel,'Drawing tool').value,'cursor');
});
