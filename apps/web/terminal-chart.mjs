import {preferences,periods,dateWindow,heikin,syncSeries} from './chart-model.mjs';
import {controls,marketHeader} from './chart-controls.mjs';
import {drawings} from './chart-draw.mjs';
import { studyTools } from './chart-studies.mjs';
import { ensureChartLibrary } from './vendor-loader.mjs';
import {h,icon,usdRate} from './ui.mjs';
import {axisLabel,priceText,pctText,tipPosition,INTERVALS,marketSeries,marketRange,tradeMarkers,spacedLabels} from './chart-format.mjs';

// Token page chart, the way trading terminals draw one: candles of executed trades with volume bars underneath,
// 1s to 1D candles, price or market cap, live updates (the token page calls refresh() when a trade of this token
// streams in) and markers on the candles where the creator or the reader traded.
const preferenceKey='elpida:native-chart:v2';
let sessionSettings;
function readSettings(){
  try{return preferences(JSON.parse(localStorage.getItem(preferenceKey)));}
  catch{return preferences(sessionSettings);}
}
const tone=(name,fallback)=>getComputedStyle(document.documentElement).getPropertyValue(name).trim()||fallback;
const alpha=(color,a)=>{
  const c=String(color).trim();
  const hex=c.match(/^#([0-9a-f]{6})/i);
  if(hex)return `#${hex[1]}${Math.round(a*255).toString(16).padStart(2,'0')}`;
  const rgb=c.match(/rgba?\(\s*(\d+)[ ,]+(\d+)[ ,]+(\d+)/i);
  return rgb?`rgba(${rgb[1]},${rgb[2]},${rgb[3]},${a})`:c;
};
// Axis ticks in local time: year, month, day, then hours and minutes (seconds on the finest scale).
function localTick(time,type){
  const d=new Date(Number(time)*1000);
  if(type===0)return String(d.getFullYear());
  if(type===1)return d.toLocaleDateString(undefined,{month:'short'});
  if(type===2)return d.toLocaleDateString(undefined,{day:'numeric',month:'short'});
  return d.toLocaleTimeString(undefined,{hour:'2-digit',minute:'2-digit',...(type===4?{second:'2-digit'}:{}),hour12:false});
}

export function terminalChart(ctx,token,q){
  const network=token.network??ctx.currentChain();
  const pref=readSettings();
  let custom,windowStart,interval=pref.interval;
  const query=new URLSearchParams(globalThis.location?.hash?.split('?')[1]);
  try{
    const shared=JSON.parse(query.get('chart'));
    if(shared&&typeof shared==='object'){
      Object.assign(pref,preferences(shared));
      if(Number.isSafeInteger(shared.from)&&Number.isSafeInteger(shared.until)&&shared.from>0&&shared.until>shared.from&&shared.until<1e10)custom={from:shared.from,until:shared.until};
    }
  }catch{/* Invalid shared settings use local preferences. */}
  function chooseInterval(){
    windowStart=undefined;interval=pref.interval;
    if(pref.range||custom){
      const end=custom?.until??Math.floor(Date.now()/1000);
      const created=Number(token.created)>1e12?Number(token.created)/1000:Number(token.created);
      const result=dateWindow(custom?(end-custom.from)/86400:periods[pref.range],created,end);
      windowStart=custom?.from??result.start;interval=result.interval;
    }
  }
  chooseInterval();
  function save(){
    sessionSettings=preferences(pref);
    try{localStorage.setItem(preferenceKey,JSON.stringify(sessionSettings));}catch{ /* session only */ }
  }
  const studies=studyTools(pref);

  const stage=h('div.chart-stage');
  const plot=h('div.terminal-chart',{'aria-label':'Price chart of executed trades',role:'img'});
  const legend=h('div.chart-legend',{'aria-hidden':'true'});
  const tip=h('div.chart-tip',{'aria-hidden':'true',hidden:true});
  const overlay=h('div.chart-overlay',{'aria-hidden':'true'});
  const toolbar=h('div.chart-toolbar'), tools=h('div.chart-strip');
  const status=h('p.chart-note',{role:'status'});
  stage.append(plot,legend,tip,overlay);
  const drawing=drawings(plot,pref),header=marketHeader(ctx,token);
  const ctl=controls(pref,{
    drawing:drawing.root,cancel:drawing.cancel,view:()=>current,
    change:key=>{
      save();
      if(key==='height')resize();
      if(chart&&current.bars.length){redraw(false);if(key==='gap')chart.timeScale().applyOptions({barSpacing:pref.gap});}
    },
    range(key,from,until){
      custom=from?{from,until}:null;pref.range=custom?'':key;
      chooseInterval();save();draw();ctl.reflect();load();
    },
    zoom(amount){
      if(!chart)return;
      const ts=chart.timeScale(),r=ts.getVisibleLogicalRange();
      if(!amount){ts.fitContent();setScale();return;}
      if(r){const x=(r.from+r.to)/2,span=(r.to-r.from)*amount/2;ts.setVisibleLogicalRange({from:x-span,to:x+span});}
    },
    image:()=>{if(!chart)throw Error('No chart to export');return chart.takeScreenshot();},
    url:()=>location.origin+'/#/token/'+token.address+'?'+new URLSearchParams({network,chart:JSON.stringify({...pref,...custom})})
  });
  function resize(){stage.style.setProperty('--nt-height',pref.height+'px');}
  const panel=h('div.price-history',header,toolbar,ctl.root,drawing.label,stage,ctl.ranges,tools,h('div.chart-meta',status,h('p.chart-credit',h('a',{href:'https://www.tradingview.com/',target:'_blank',rel:'noopener noreferrer'},'Charts by TradingView'),' · Lightweight Charts™ · Copyright © 2026 TradingView, Inc.')));

  let chart,candles,line,bars,area,primary,markers,rate,scale,revision=0,timer,lastSignature='',live=null;
  let current={bars:[],byTime:new Map()};
  let markRows=[],labelGap=0;
  let lastCrosshair=null;
  // A sub-cent token plots at 5e-7 and the library's tick generator fails on a span that small, so prices are drawn
  // in a scaled domain and divided back in the formatter.
  let magnitude=0;
  // Prices are never negative; the scale's bottom margin can still produce a tick below zero, which is left blank.
  const axisText=value=>Number(value)<0?'':axisLabel(Number(value)/10**magnitude);
  const me=()=>ctx.mode==='testnet'?ctx.wallet?.address:ctx.state?.wallet;

  function cleanup(){
    drawing.detach();studies.detach();markers?.detach();chart?.remove();chart=candles=line=area=bars=primary=markers=null;hideTip();
  }

  const lifecycle=new MutationObserver(()=>{if(!panel.isConnected){cleanup();clearInterval(timer);lifecycle.disconnect();}});

  /* ---------- toolbar: candle size and value basis ---------- */
  function segment(label,items,value,onPick){
    const pick=event=>{
      const button=event.currentTarget;
      if(button.getAttribute('aria-pressed')==='true')return;
      onPick(button.dataset.value);save();
      for(const sibling of button.parentElement.children)sibling.setAttribute('aria-pressed',String(sibling===button));
    };
    return h('div.chart-seg',{role:'group','aria-label':label},items.map(([v,text])=>
      h('button.chart-seg-btn',{type:'button','data-value':String(v),'aria-pressed':String(String(v)===String(value)),on:{click:pick}},text)));
  }
  function reset(){
    if(!chart || !current.slots?.length)return;
    chart.priceScale('right').applyOptions({autoScale:true});
    if(pref.range||custom){chart.timeScale().fitContent();return;}
    chart.timeScale().setVisibleLogicalRange(marketRange(current.slots.length,chart.timeScale().width()));
  }
  function draw(){
    const option=(key,text,title,action)=>h('button.chart-seg-btn',{
      type:'button',title,'aria-label':title,'aria-pressed':String(pref[key]),
      on:{click:e=>{
        pref[key]=!pref[key];save();
        e.currentTarget.setAttribute('aria-pressed',String(pref[key]));
        action();
      }}
    },text);
    toolbar.replaceChildren(
      segment('Candle size',INTERVALS,pref.range||custom?null:pref.interval,v=>{pref.interval=Number(v);pref.range='';custom=null;chooseInterval();ctl.reflect();load();}),
      segment('Chart value',[['price','Price'],['cap','MCap']],pref.basis,v=>{pref.basis=v;redraw(false);}));
    tools.replaceChildren(

      segment('Spacing',[['active','Active'],['time','Time']],pref.spacing,v=>{pref.spacing=v;redraw(true);}),
      h('div.chart-options-row',

        option('marks','Trades','Show creator and own trades',()=>{labelGap=0;applyMarkers();}),
        option('log','Log','Logarithmic scale',()=>{setScale();styleSeries();}),
        h('button.chart-seg-btn',{type:'button',title:'Reset chart zoom',on:{click:reset}},'Reset')));
  }
  function setScale(){
    if (!chart)return;
    const modes=window.LightweightCharts.PriceScaleMode;
    chart.priceScale('right').applyOptions({mode:pref.log?modes.Logarithmic:modes.Normal,autoScale:true});
  }
  let studySummary='',styleSignature,lastStatus='';
  function styleSeries(){
    if(!chart)return;
    const p=pref,lib=window.LightweightCharts;
    const signature=JSON.stringify(p)+(current.bars.length===1);
    const next=({area,line,ohlc:bars,bars,candles,heikin:candles})[p.mode];
    const trace=next===candles&&p.mode!=='heikin'&&p.spacing==='active'&&current.bars.length>=3&&current.bars.filter(b=>+b.high===+b.low).length>=current.bars.length/4;
    if(!primary||styleSignature!==signature+trace){
      styleSignature=signature+trace;
      const grid=alpha(p.Axis,p.grid/100),cross={visible:p.crosshair,color:alpha(p.cross,p.crossOpacity/100),labelVisible:p.crosshair,labelBackgroundColor:'#27342d'};
      chart.applyOptions({
        layout:{background:{type:'solid',color:p.Background},textColor:p.Axis,fontSize:p.fontSize,panes:{separatorColor:grid,enableResize:true}},
        grid:{vertLines:{color:grid},horzLines:{color:grid}},
        crosshair:{vertLine:cross,horzLine:cross}
      });
      stage.style.setProperty('--nt-bg',p.Background);stage.style.setProperty('--nt-axis',p.Axis);
      stage.style.setProperty('--nt-line',p.Line);stage.style.setProperty('--candle-up',p.Bull);stage.style.setProperty('--candle-down',p.Bear);
      const common={lineWidth:p.thickness,lineType:lib.LineType.Curved,crosshairMarkerRadius:5,pointMarkersVisible:current.bars.length===1};
      candles.applyOptions({visible:next===candles,upColor:p.hollow?'transparent':p.Bull,downColor:p.Bear,
        borderUpColor:p.Bull,borderDownColor:p.Bear,wickUpColor:p.Bull,wickDownColor:p.Bear,wickVisible:p.wicks});
      bars.applyOptions({visible:next===bars,upColor:p.Bull,downColor:p.Bear,openVisible:p.mode==='ohlc',thinBars:p.mode==='ohlc'});
      line.applyOptions({...common,visible:next===line||trace,color:trace?alpha(p.Axis,.65):p.Line,
        lineStyle:trace?2:0,lastValueVisible:!trace,priceLineVisible:!trace,crosshairMarkerVisible:!trace});
      area.applyOptions({...common,visible:next===area,lineColor:p.Line,topColor:alpha(p.Gradient,.68),bottomColor:alpha(p.Gradient,.015)});
    }
    if(next!==primary){
      markers?.detach();primary=next;
      markers=lib.createSeriesMarkers?.(primary,[]);
    }
    studySummary=studies.update(current,primary,scale*10**magnitude);
    drawing.update(current,primary,10**magnitude,!custom);
    labelGap=0;applyMarkers();showLegend(current.bars.at(-1));
  }

  /* ---------- chart ---------- */
  // Small dots for the reader's own trades, arrows for the creator's; the newest 60 only (30 on a phone). An arrow is
  // labelled "Dev buy"/"Dev sell" only when the nearest label on the same side is far enough away at the current zoom,
  // and never on a phone-width plot (the tooltip and the trades table still say who traded).
  function applyMarkers(){
    if(!markers||!chart)return;
    if(!pref.marks){markers.setMarkers([]);return;}
    const narrow=plot.clientWidth<480;
    const ts=chart.timeScale(),range=ts.getVisibleLogicalRange();
    const spacing=range&&range.to>range.from?ts.width()/(range.to-range.from):8;
    const gap=narrow?Infinity:Math.max(1,Math.ceil(60/spacing));
    if(gap===labelGap)return;
    labelGap=gap;
    const up=tone('--candle-up','#2fd47f'),down=tone('--candle-down','#f6465d');
    const dev=spacedLabels(markRows.filter(m=>m.who==='Dev'),current.bars.map(b=>b.timestamp),gap);
    const rows=[...dev,...markRows.filter(m=>m.who!=='Dev')].sort((a,b)=>a.time-b.time);
    markers.setMarkers(rows.map(m=>({time:m.time,position:m.position,shape:m.who==='Dev'?m.shape:'circle',size:m.who==='Dev'?(narrow?0.8:1):0.55,
      color:m.side==='buy'?up:down,text:m.labelled&&gap!==Infinity?`Dev ${m.side==='buy'?'buy':'sell'}`:''})));
  }
  function build(){
    cleanup();plot.replaceChildren();
    const lib=window.LightweightCharts;
    if(!lib)return false;
    const up=tone('--candle-up','#2fd47f'),down=tone('--candle-down','#f6465d');
    const grid=tone('--line-soft','rgba(255,255,255,.086)'),cross=tone('--line-strong','rgba(255,255,255,.22)'),label=tone('--surface-3','#222C25');
    resize();chart=lib.createChart(plot,{
      // The library follows the container's size itself (the stage is resized to fit the window).
      autoSize:true,
      layout:{background:{type:'solid',color:tone('--paper','#080B09')},textColor:tone('--ink-3','#9AAA9E'),fontFamily:getComputedStyle(document.body).fontFamily,fontSize:11,attributionLogo:false},
      grid:{vertLines:{color:grid,style:lib.LineStyle.Dotted},horzLines:{color:grid,style:lib.LineStyle.Dotted}},
      rightPriceScale:{borderVisible:false,entireTextOnly:true,minimumWidth:64,scaleMargins:{top:.12,bottom:.08}},
      timeScale:{borderVisible:false,lockVisibleTimeRangeOnResize:true,timeVisible:true,secondsVisible:interval<60,rightOffset:4,barSpacing:pref.gap,minBarSpacing:.3,maxBarSpacing:40,tickMarkFormatter:localTick},
      crosshair:{mode:lib.CrosshairMode.Normal,vertLine:{color:cross,style:lib.LineStyle.Dashed,labelBackgroundColor:label},horzLine:{color:cross,style:lib.LineStyle.Dashed,labelBackgroundColor:label}},
      // Times in the reader's own zone, like the tooltip (the library defaults to UTC).
      localization:{timeFormatter:t=>new Date(Number(t)*1000).toLocaleString(undefined,{day:'numeric',month:'short',hour:'2-digit',minute:'2-digit',...(interval<60?{second:'2-digit'}:{})})},
      handleScale:{axisPressedMouseMove:{time:true,price:true}},
    });
    candles=chart.addSeries(lib.CandlestickSeries,{
      upColor:up,downColor:down,borderUpColor:up,borderDownColor:down,wickUpColor:up,wickDownColor:down,
      priceLineVisible:true,lastValueVisible:true,priceLineStyle:lib.LineStyle.Dashed,
      priceFormat:{type:'custom',formatter:axisText,minMove:0.0001},
    });
    const priceFormat={type:'custom',formatter:axisText,minMove:0.0001};
    bars=chart.addSeries(lib.BarSeries,{priceFormat,visible:false});
    line=chart.addSeries(lib.LineSeries,{priceFormat,visible:false});
    area=chart.addSeries(lib.AreaSeries,{priceFormat,visible:false});
    setScale();
    // Re-space the labels as the reader zooms (bar spacing changes).
    chart.timeScale().subscribeVisibleLogicalRangeChange(()=>applyMarkers());
    studies.attach(chart,lib);drawing.attach(chart);
    chart.subscribeCrosshairMove(move=>{
      lastCrosshair=move?{time:move.time??null,point:move.point?{x:Math.round(move.point.x),y:Math.round(move.point.y)}:null}:null;
      const bar=move?.time!==undefined?current.byTime.get(move.time):null;
      showLegend(bar??current.bars.at(-1));
      if(!move?.point||!bar||!pref.tip){hideTip();return;}
      showTip(move.point,bar);
    });
    lifecycle.observe(document.body,{childList:true,subtree:true});
    return true;
  }

  const volumeText=bar=>{
    const v=quoteVolume(bar);
    if(v===null)return '—';
    return rate===null?`${priceText(v)} ${q}`:`$${priceText(v)}`;
  };
  // The legend above the candles: the hovered (or latest) candle's OHLC, change and volume.
  function showLegend(bar){
    if(!bar){legend.replaceChildren();return;}
    const s=Number(scale),change=pctText(Number(bar.open),Number(bar.close)),dir=Number(bar.close)>=Number(bar.open)?'up':'down';
    const cell=(k,v)=>h('span.chart-legend-cell',{'data-dir':dir},h('em',k),v);
    legend.replaceChildren(
      ...(pref.mode==='area'||pref.mode==='line'?[cell(pref.basis==='cap'?'MCap':'Price','$'+priceText(bar.close*s))]:[cell('O',axisLabel(Number(bar.open)*s)),cell('H',axisLabel(Number(bar.high)*s)),cell('L',axisLabel(Number(bar.low)*s)),cell('C',axisLabel(Number(bar.close)*s))]),
      change?h('span.chart-legend-chg',{'data-dir':dir},change):'',cell('Vol',volumeText(bar)),
      pref.ma?h('span.chart-ma','MA '+pref.maPeriod+' '+(current.averages.has(bar.timestamp)?axisLabel(current.averages.get(bar.timestamp)*s):'—')):'');
  }
  function showTip(point,bar){
    const s=Number(scale),cell=(k,v)=>h('span.chart-tip-cell',h('em',k),v),change=pctText(Number(bar.open),Number(bar.close));
    tip.replaceChildren(
      h('div.chart-tip-head',new Date(bar.timestamp*1000).toLocaleString(undefined,{month:'short',day:'numeric',hour:'2-digit',minute:'2-digit',...(interval<60?{second:'2-digit'}:{})}),change?h('span.chart-tip-chg',{'data-dir':Number(bar.close)>=Number(bar.open)?'up':'down'},change):null),
      pref.compact?cell('Close','$'+priceText(bar.close*s)):h('div.chart-tip-grid',cell('O',priceText(Number(bar.open)*s)),cell('H',priceText(Number(bar.high)*s)),cell('L',priceText(Number(bar.low)*s)),cell('C',priceText(Number(bar.close)*s))),
      h('div.chart-tip-foot',h('span',h('em','Volume '),volumeText(bar)),h('span',h('em','Trades '),String(bar.trades??0))));
    if(bar.buy!=null&&!pref.compact)tip.append(h('div.chart-tip-foot','Buy $'+priceText(bar.buy)+' · Sell $'+priceText(bar.sell)));
    tip.hidden=false;
    const box=stage.getBoundingClientRect();
    const at=tipPosition({x:point.x,y:point.y+plot.offsetTop},{width:tip.offsetWidth||190,height:tip.offsetHeight||96},{width:box.width,height:box.height});
    tip.style.setProperty('transform',`translate(${at.x}px, ${at.y}px)`);
  }
  function hideTip(){if(!tip.hidden)tip.hidden=true;}

  /* ---------- data ---------- */
  const quoteVolume=bar=>{
    if(bar?.quoteVolumeRaw==null)return null;
    const value=Number(bar.quoteVolumeRaw)/10**Number(token.quoteDecimals??(network.startsWith('solana')?9:18));
    return rate===null?value:value*rate;
  };
  function shape(view){
    const {bars,slots,averages}=view;
    rate=usdRate(token);scale=(pref.basis==='cap'?Number(token.supply??1e9):1)*(rate??1);
    const lows=bars.map(p=>Number(p.low)*scale).filter(v=>v>0);
    const smallest=lows.length?Math.min(...lows):0;
    magnitude=smallest>0?Math.max(0,Math.min(12,Math.ceil(-Math.log10(smallest))+2)):0;
    const f=scale*10**magnitude;
    const up=pref.Bull,down=pref.Bear;
    const data=project=>slots.map(p=>p.empty?{time:p.timestamp}:{time:p.timestamp,...project(p)});
    let previous;
    const priceData=data(p=>{
      const open=Number(p.open)*f, close=Number(p.close)*f;
      const bar={open,high:Number(p.high)*f,low:Number(p.low)*f,close};
      // Use the last trade to color a flat tick. Never change its actual high or low.
      if(open===close && previous!=null){
        bar.color=bar.borderColor=bar.wickColor=close<previous?down:up;
      }
      previous=close;
      return bar;
    });
    for(const b of bars){
      b.volume=quoteVolume(b);
      b.buy=quoteVolume({quoteVolumeRaw:b.buyQuoteRaw});
      b.sell=quoteVolume({quoteVolumeRaw:b.sellQuoteRaw});
    }
    const lineData=data(p=>({value:Number(p.close)*f}));
    return {...view,usdScale:scale,priceData,lineData,byTime:new Map(bars.map(b=>[b.timestamp,b]))};
  }
  function empty(message,sub){
    overlay.replaceChildren(h('div.chart-empty',icon('chart-candlestick','icon-lg'),h('strong',message),sub?h('span',sub):null));
    overlay.hidden=false;
  }
  const path=kind=>{
    const base=ctx.mode==='local'?`tokens/${token.address}`:`public/tokens/${token.address}`,net=ctx.mode==='local'?'':`network=${encodeURIComponent(network)}&`;
    return `${base}/${kind}?${net}`;
  };

  let seriesRows=[], trades=[], currentBasis;
  function redraw(fit,view=marketSeries(seriesRows,interval,pref.spacing==='time',pref.maPeriod)){
    if(!chart||chart.__interval!==interval)return;
    current=shape(view);
    hideTip();
    syncSeries(candles,pref.mode==='heikin'?heikin(current.priceData):current.priceData);
    syncSeries(bars,current.priceData);syncSeries(line,current.lineData);syncSeries(area,current.lineData);
    markRows=tradeMarkers(trades,interval,{creator:token.creator,me:me()})
      .filter(m=>current.byTime.has(m.time)).slice(plot.clientWidth<480?-30:-60);
    styleSeries();
    if(fit)reset();
    else if(currentBasis!==pref.basis)setScale();
    currentBasis=pref.basis;
    const label=INTERVALS.find(([s])=>s===interval)?.[1]??(interval===604800?'7D':'30D');
    const spacing=pref.spacing==='active'?'Idle intervals skipped':current.trimmed?'Time spacing · latest 1,500 intervals':'Time spacing';
    const basis=pref.basis==='cap'?'market cap':'price';
    plot.setAttribute('aria-label',token.symbol+' '+label+' '+basis+' in USD. '+spacing);
    lastStatus=status.textContent=[label,basis+' in USD',spacing,pref.mode==='heikin'?'Heikin-Ashi display · actual OHLC in tooltip':'',studySummary,custom?'Historical range':token.stale?'Delayed index':'Indexed trades','Current USD rate applied to history.'].filter(Boolean).join(' · ');
  }

  async function load({quiet=false,fit=true}={}){
    const request=++revision;
    if(!quiet){status.textContent='Loading executed trades…';plot.classList.add('is-loading');}
    try{
      if(pref.range)chooseInterval();
      const [rows,recent]=await Promise.all([ctx.api(`${path('candles')}interval=${interval}&limit=500${custom?'&until='+custom.until+'&since='+custom.from:''}`),ctx.api(`${path('trades')}limit=200`).catch(()=>[])]);
      if(request!==revision||!panel.isConnected)return;
      const signature=JSON.stringify([rows,interval,windowStart?Math.floor(windowStart/interval):0,token.supply,usdRate(token),recent[0]?.hash,me()]);
      if(quiet&&signature===lastSignature&&chart){plot.classList.remove('is-loading');if(status.textContent.startsWith('Updates delayed'))status.textContent=lastStatus;return;}
      lastSignature=signature;
      plot.classList.remove('is-loading');
      seriesRows=windowStart?rows.filter(r=>r.timestamp+interval>windowStart):rows;
      const view=marketSeries(seriesRows,interval,pref.spacing==='time',pref.maPeriod);
      // Price and market cap are only ever charted in dollars (6 November 2026).
      if(usdRate(token)===null){cleanup();plot.replaceChildren();legend.replaceChildren();empty('No dollar price yet',`The chart is in dollars, and ${q} has no dollar price reference yet.`);status.textContent='Price and market cap are shown in USD only.';return;}
      if(!view.bars.length){
        cleanup();plot.replaceChildren();legend.replaceChildren();empty(pref.range||custom?'No trades in range':'No trades yet',pref.range||custom?'Try a longer range.':'Candles start with the first buy or sell.');
        status.textContent='Executed trades only. Nothing is shown until someone trades.';
        return;
      }
      await ensureChartLibrary();
      if(request!==revision||!panel.isConnected)return;
      if(!window.LightweightCharts)throw new Error('Chart library could not load.');
      overlay.hidden=true;
      const rebuild=!chart||chart.__interval!==interval;
      if(rebuild){build();chart.__interval=interval;}
      trades=recent;
      redraw(rebuild||fit,view);
    }catch{
      if(request===revision){
        plot.classList.remove('is-loading');
        if(quiet&&chart)status.textContent='Updates delayed · showing the last successful candles. Retrying…';
        if(!quiet||!chart){
          cleanup();plot.replaceChildren();legend.replaceChildren();overlay.hidden=true;
          status.replaceChildren(document.createTextNode('Chart unavailable. '),h('button.btn.btn-secondary.btn-sm',{type:'button',on:{click:()=>load()}},'Retry'));
        }
      }
    }
  }

  /* ---------- hooks: live updates, tests and capture ---------- */
  // A streamed trade of this token: reload quietly (coalesced), keeping the reader's zoom and scroll.
  panel.updateMarket=next=>{const changed=usdRate(token)!==usdRate(next)||token.supply!==next.supply;token=next;header.update(next);if(changed)panel.refresh();};
  panel.refresh=()=>{clearTimeout(live);live=setTimeout(()=>{if(panel.isConnected)load({quiet:true,fit:false});},250);};
  panel.screenshot=()=>chart?.takeScreenshot?.()??null;
  panel.debug=()=>({basis:pref.basis,interval,magnitude,bars:current.bars.length,volume:pref.volume,series:chart?1+Number(pref.volume)+Number(pref.ma)+Number(pref.mode==='candles'&&line.options().visible):0,mode:pref.mode,spacing:pref.spacing,slots:current.slots?.length??0,crosshair:lastCrosshair,tip:!tip.hidden});

  panel.addEventListener('keydown',e=>{if(e.key==='Escape')drawing.cancel();});
  draw();overlay.hidden=true;load();
  // Only the chart that is actually on screen may keep polling (a replaced view must not keep fetching).
  timer=setInterval(()=>{
    if(!panel.isConnected||document.querySelector('.price-history')!==panel){clearInterval(timer);cleanup();return;}
    if(!document.hidden)load({quiet:true,fit:false});
  },15000);
  return panel;
}
