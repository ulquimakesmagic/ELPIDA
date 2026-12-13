import {h,avatar,pricing,copyButton,fmtPrice,fmtValue,short,usdRate} from './ui.mjs';
import {fields,colorKeys,palettes,modes,studyNames,periods,chartCsv} from './chart-model.mjs';
import {axisLabel} from './chart-format.mjs';

export const button=(text,click)=>h('button.chart-seg-btn',{type:'button',on:{click}},text);
export function pick(label,items,value,action){
  return h('select',{'aria-label':label,title:label,on:{change:e=>action(e.target.value)}},
    Object.entries(items).map(([k,v])=>h('option',{value:k,selected:k===value},v)));
}
export function marketHeader(ctx,t){
  const root=h('div.nt-market'),results=h('div.nt-results');
  const search=h('input',{type:'search',placeholder:'Find token or chain','aria-label':'Search token, ticker, address or chain',on:{input:()=>{
    const text=search.value.toLowerCase().trim();
    if(!text){results.replaceChildren();return;}
    const rows=(ctx.allTokens?.()??ctx.state?.tokens??[]).filter(x=>!x.hidden&&
      [x.name,x.symbol,x.address,x.network,ctx.networkByKey?.(x.network)?.name].join(' ').toLowerCase().includes(text)).slice(0,10);
    results.replaceChildren(...rows.map(x=>h('a',{href:'#/token/'+x.address+(x.network?'?network='+encodeURIComponent(x.network):'')},
      avatar(x),x.symbol+' · '+(x.name||'')+' · '+(x.network||'Local')+' · '+short(x.address))),...(!rows.length?['No listed tokens found']:[]));
  },keydown:e=>{if(e.key==='Escape')results.replaceChildren();}}});
  const picker=h('details.nt-search',h('summary','Search'),search,results);
  const metrics=h('div.nt-metrics');
  root.append(h('div.nt-title',avatar(t),h('b',t.name||t.symbol),h('span',t.symbol+' · '+(ctx.networkByKey?.(t.network||ctx.currentChain())?.name||t.network||ctx.currentChain())),
    copyButton(t.address),t.url?h('a',{href:t.url,rel:'noopener noreferrer',target:'_blank'},'Explorer ↗'):null,picker),metrics);
  root.update=token=>{
    const {price,marketCap,supply,fdv}=pricing(token),rate=usdRate(token),change=token.priceChange24h;
    const metric=(label,value)=>h('span',h('small',label),h('strong',value));
    const pct=change?.percent,delta=change?.changeQuote;
    const changeText=pct==null?'—':(pct>0?'+':'')+Number(pct).toFixed(2)+'%';
    metrics.replaceChildren(metric('Price',price>0?fmtPrice(token):'—'),
      h('span',{class:pct>=0?'gain':'loss'},h('small',change?.interval||'24h'),h('strong',changeText),
      delta!=null&&rate?h('small',(delta>0?'+':delta<0?'−':'')+'$'+axisLabel(Math.abs(delta)*rate)):null),
      ...[['Volume 24h',token.volume24h],['Liquidity',token.reserve],['MCap',marketCap],['FDV',fdv]].map(([k,v])=>metric(k,v!=null&&Number.isFinite(+v)?fmtValue(v,token):'—')),
      metric('Supply',Number.isFinite(supply)?new Intl.NumberFormat('en',{notation:'compact'}).format(supply):'—'),metric('Trades 24h',String(token.trades24h??'—')));
  };
  root.update(t);return root;
}
export function controls(p,actions){
  const root=h('div.nt-controls'),shelf=h('div.nt-shelf'),drawer=h('div.nt-drawer',{hidden:true});
  const note=h('span.nt-note',{role:'status'});
  const change=(key,v)=>{
    p[key]=v;
    if(key==='volume'&&!v){p.volMA=false;p.split=false;}
    if((key==='volMA'||key==='split')&&v)p.volume=true;
    if(['volume','split','volMA'].includes(key)){
      for(const [label,on] of [['Volume bars',p.volume],['Buy / sell volume',p.split],['Volume SMA',p.volMA]]){
        const input=drawer.querySelector('input[aria-label="'+label+'"]');
        if(input)input.checked=on;
      }
    }
    actions.change(key);
  };
  const input=(key,label,type='number')=>{
    const [min,max]=fields[key]??[0,100],check=type==='checkbox',color=type==='color';
    return h('label',h('input',{type,'aria-label':label,...(check?{checked:p[key]}:color?{value:p[key]}:{min,max,value:p[key]}),
      on:{change:e=>{
        const el=e.target;
        if(!check&&!color&&(!el.value||!el.validity.valid)){el.value=p[key];return;}
        change(key,check?el.checked:color?el.value:+el.value);
      }}}),label);
  };
  const check=(k,v)=>input(k,v,'checkbox'),color=(k,v)=>input(k,v,'color');
  const params={vwap:['vwapPeriod'],ma:['maPeriod'],ema:['emaPeriod'],bands:['bandPeriod','deviations'],rsi:['rsiPeriod'],macd:['fastPeriod','slowPeriod','signalPeriod'],volMA:['volPeriod'],profile:['bins'],levels:['lookback']};
  const studies=()=>[h('div.nt-setting',check('volume','Volume bars'),check('split','Buy / sell volume')), ...Object.entries(studyNames).map(([k,label])=>h('div.nt-setting',
    check(k,label),...(params[k]||[]).map(n=>input(n,n.replace('Period',' period').replace('ma','SMA').replace(/^eSMA/,'EMA'))),
    color(k+'Color',label+' color'),input(k+'Alpha',label+' opacity','range')))];
  const appearance=()=>[pick('Theme',Object.fromEntries(Object.keys(palettes).map(k=>[k,k])),p.theme,k=>{
    colorKeys.forEach((key,i)=>p[key]=palettes[k][i]);change('theme',k);drawer.replaceChildren(...appearance());
  }),...colorKeys.map(k=>color(k,k)),color('cross','Crosshair color'),
    ...Object.entries({thickness:'Line width',grid:'Grid opacity',fontSize:'Font size',gap:'Bar spacing',height:'Chart height',crossOpacity:'Crosshair opacity'}).map(([k,v])=>input(k,v)),
    ...Object.entries({dots:'Dots',wicks:'Wicks',hollow:'Hollow candles',tip:'Tooltip',compact:'Compact tooltip',crosshair:'Crosshair'}).map(([k,v])=>check(k,v)),
    h('small','Settings are saved in this browser.')];
  const from=h('input',{type:'date','aria-label':'From date'}),to=h('input',{type:'date','aria-label':'Through date'});
  const dates=()=>[h('label','From',from),h('label','Through',to),button('Apply dates',()=>{
    const a=new Date(from.value+'T00:00:00').getTime()/1000,b=new Date(to.value+'T23:59:59').getTime()/1000;
    if(!(a>0&&b>=a&&a<=Date.now()/1000)){note.textContent='Choose valid dates in order.';return;}
    actions.range('Custom',a,Math.min(b,Math.floor(Date.now()/1000)));drawer.hidden=true;note.textContent='';
  }),h('small','Local dates')];
  const run=fn=>async()=>{try{note.textContent=await fn()||'';}catch(e){note.textContent=e.message||'Unavailable';}};
  const save=(blob,ext)=>{
    const a=document.createElement('a');a.download='elpida-chart.'+ext;a.href=URL.createObjectURL(blob);a.click();setTimeout(()=>URL.revokeObjectURL(a.href),15000);
  };
  const image=()=>new Promise((resolve,reject)=>actions.image().toBlob(b=>b?resolve(b):reject(Error('No image available'))));
  const exports=()=>[button('Save PNG',run(async()=>save(await image(),'png'))),
    button('Copy image',run(async()=>{await navigator.clipboard.write([new ClipboardItem({'image/png':image()})]);return 'Chart copied';})),
    button('CSV',run(()=>{const view=actions.view();save(new Blob([chartCsv(view,view.usdScale,p.basis)],{type:'text/csv'}),'csv');})),
    button('Copy chart URL',run(async()=>{await navigator.clipboard.writeText(actions.url());return 'Chart link copied';})),
    h('small','CSV uses executed candles at current USD conversion. Links include view settings, excluding drawings and alerts.')];
  let active;
  const open=(key,fn)=>button(key,()=>{
    drawer.hidden=active===key&&!drawer.hidden;
    if(active==='Draw')actions.cancel();
    active=key;note.textContent='';
    if(!drawer.hidden)drawer.replaceChildren(...fn());
  });
  const format=pick('Chart type',modes,p.mode,v=>change('mode',v));
  shelf.append(format,open('Indicators',studies),open('Draw',()=>[actions.drawing]),open('Style',appearance),open('Export',exports),
    button('−',()=>actions.zoom(1.35)),button('+',()=>actions.zoom(.72)),button('Fit',()=>actions.zoom(0)));
  const ranges=h('div.nt-ranges',...Object.keys(periods).map(k=>button(k,()=>actions.range(k))),open('Dates',dates),note);
  function reflect(){
    for(const b of ranges.querySelectorAll('button'))b.setAttribute('aria-pressed',String(b.textContent===p.range));
  }
  reflect();root.append(shelf,drawer);
  return {root,ranges,reflect};
}
