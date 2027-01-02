import {h,icon,avatar,short} from './ui.mjs';
import {chainIcon,chainLabel,assetIcon,stockTile} from './chain-ui.mjs';
import {rewardsSection} from './v2-rewards-view.mjs';
import {usd,count,change,changeText,pairSplit,chainSplit,stockPairs,feeFlow,monthFlow,airdropPool,pctText,milestones,gridLines} from './analytics-figures.mjs';

// Analytics page, laid out like a market dashboard (Malik, 18 December 2026: the Pons-style sample, in Elpida's own
// dark and light themes). Headline figures with the change against the period before, one chart with metric tabs,
// trading, top coins, tokenized stocks, where the fees went, the trader airdrop, all time and what the hooks still owe.
// Every figure comes from /api/public/analytics and /api/public/fees. A figure the API does not have yet is marked
// "To add" rather than invented. The Rewards section (airdrop rounds) follows below, unchanged.

const SVG='http://www.w3.org/2000/svg';
const svg=(tag,attrs={},...kids)=>{const el=document.createElementNS(SVG,tag);for(const [k,v] of Object.entries(attrs))el.setAttribute(k,String(v));el.append(...kids.filter(k=>k!==null&&k!==undefined));return el;};
const PERIODS=[['24h','24 hours'],['7d','7 days'],['30d','30 days'],['all','all time']];
const label=p=>PERIODS.find(([k])=>k===p)?.[1]??p;
const todo=(why)=>h('span.pa-todo',{title:why},'To add');
const pct=r=>r===null||r===undefined?'—':`${(r*100).toFixed(2)}%`;
const WINDOW={'24h':86400,'7d':604800,'30d':2592000};
// A stock token's own icon: Ondo's by symbol, Robinhood's by token address, Coinbase's by symbol (chain-ui.mjs).
const stockIcon=(symbol,network,address)=>stockTile(symbol,{provider:network==='robinhood-mainnet'?'robinhood':network==='base-mainnet'?'coinbase':null,address});
const chainMark=key=>key&&key!=='other'?h('span.pa-chain',chainIcon(key)):h('span.pa-chain',icon('layers','icon-sm'));
const monthName=m=>new Date(`${m}-01T00:00:00Z`).toLocaleDateString(undefined,{month:'short',year:'numeric',timeZone:'UTC'});

function pills(items,current,onPick,aria){
  return h('div.pa-pills',{role:'group','aria-label':aria},items.map(([key,text])=>h('button',{type:'button','aria-pressed':String(key===current),on:{click:()=>onPick(key)}},text)));
}
function stats(items){return h('div.pa-stats',items.map(([value,name,extra])=>h('div.pa-stat',h('strong',value),h('span',name,extra??null))));}
function segbar(parts,format,mark=null){
  const live=parts.filter(p=>p.value>0);
  return [h('div.pa-seg',live.length?live.map((p,i)=>{const s=h('span',{'data-i':String(Math.min(i,3)),title:`${p.label}: ${format(p.value)} (${pctText(p.share)})`});s.style.flexGrow=String(p.value);return s;}):h('span.pa-seg-empty')),
    h('ul.pa-legend',parts.map((p,i)=>h('li',h('span',h('i',{'data-i':String(Math.min(i,3))}),mark?mark(p):null,p.label),h('span',`${format(p.value)} (${pctText(p.share)})`))))];
}

export function renderAnalytics({api,mainnetSite=false}){
  let period='7d',network='all',metric='volumeUsd',coins='all',revision=0;
  let data=null,fees=null,allData=null,allFees=null,rewardsData=null,ewpr=null,flowPick='period';
  const root=h('div.analytics-page.pa-page'),body=h('div.pa-body'),status=h('p.small.muted',{role:'status'}),updated=h('p.small.muted.pa-updated');
  const periodPills=h('div');
  const filterIcon=h('span.analytics-chain-filter-icon',{'aria-hidden':'true'},icon('globe','icon-sm'));
  const chain=h('select',{'aria-label':'Analytics chain',on:{change:()=>{network=chain.value;filterIcon.replaceChildren(network==='all'?icon('globe','icon-sm'):chainIcon(network));load();}}},h('option',{value:'all'},'All chains'));
  const rewards=rewardsSection({api,mainnetSite});
  const drawPills=()=>periodPills.replaceChildren(pills(PERIODS.map(([k])=>[k,k==='all'?'All':k]),period,p=>{period=p;drawPills();load();},'Analytics period'));
  drawPills();
  // One tooltip for every chart on the page: it follows the pointer, or sits by the element that has keyboard focus.
  const tip=h('div.pa-tip',{role:'tooltip',hidden:true});
  const showTip=(event,lines)=>{tip.replaceChildren(...lines.map((l,i)=>h(i?'span':'strong',l)));tip.hidden=false;
    const r=event.clientX!==undefined&&event.type!=='focus'?{x:event.clientX,y:event.clientY}:(b=>({x:b.left+b.width/2,y:b.top}))(event.currentTarget.getBoundingClientRect());
    const w=tip.offsetWidth,hh=tip.offsetHeight;tip.style.left=`${Math.max(8,Math.min(innerWidth-w-8,r.x-w/2))}px`;tip.style.top=`${Math.max(8,r.y-hh-14)}px`;};
  const hideTip=()=>{tip.hidden=true;};
  const hover=(el,lines)=>{el.addEventListener('pointermove',e=>showTip(e,lines()));el.addEventListener('pointerdown',e=>showTip(e,lines()));el.addEventListener('focus',e=>showTip(e,lines()));el.addEventListener('pointerleave',hideTip);el.addEventListener('blur',hideTip);return el;};
  root.append(h('div.pa-head',h('h1','Analytics'),h('div.pa-controls',h('span.analytics-chain-filter.pa-select',filterIcon,chain),periodPills)),status,body,rewards.root,updated,tip);

  // Fees are kept apart for mainnet and test networks; never added together.
  function scope(f){
    if(!f)return null;
    const main=network==='all'?mainnetSite||f.networks.some(n=>n.mainnet):!!f.networks[0]?.mainnet;
    return {g:f[main?'mainnet':'testnet'],tag:main?'':' · test, no value',f};
  }

  function headline(){
    const t=data.totals,p=data.previous,s=scope(fees),g=s?.g,gp=g?.previous;
    const since=WINDOW[period]?data.updatedAt-WINDOW[period]:null,pool=airdropPool(rewardsData,since);
    const chip=(text,dir)=>text?h('em',{'data-dir':dir},text):null;
    const ratio=r=>r===null||r===undefined?null:chip(changeText(r),r>0?'up':r<0?'down':'flat');
    const item=(value,name,extra,key)=>h('div.pa-kpi',{'data-key':key},h('strong',value),h('span',name,extra));
    const added=pool.before===null?null:pool.usd-pool.before;
    return h('div.pa-kpis',
      item(usd(t.volumeUsd),'Volume',p&&ratio(change(t.volumeUsd,p.volumeUsd)),'volume'),
      item(count(t.addresses),'Traders',p&&ratio(change(t.addresses,p.addresses)),'traders'),
      item(count(t.launches),'Launches',p&&ratio(change(t.launches,p.launches)),'launches'),
      // Malik, 18 December 2026: the trader airdrop sits among the top figures, beside launches and Elpida revenue. It is
      // the pool every chain's airdrop vault holds now, the same figure as the Rewards section, with what it grew by in
      // the period. Never a per-trader estimate: a trader's share is only known when the month is scored.
      item(rewardsData?.deployed?usd(pool.usd):'—','Trader airdrop pool',added!==null&&Math.abs(added)>=0.005?chip(`${added>0?'+':'−'}${usd(Math.abs(added))}`,added>0?'up':'down'):null,'airdrop'),
      item(g?usd(g.revenueUsd):'—','Elpida revenue'+(s?.tag??''),gp&&ratio(change(g.revenueUsd,gp.revenueUsd)),'revenue'),
      item(g?usd(g.feesGeneratedUsd+g.launchFeesUsd):'—','Fees'+(s?.tag??''),gp&&ratio(change(g.feesGeneratedUsd+g.launchFeesUsd,gp.feesUsd+gp.launchFeesUsd)),'fees'));
  }

  function chartCard(){
    const t=data.totals,g=scope(fees)?.g;
    const metrics=[['volumeUsd','Volume',usd,'a'],['traders','Traders',count,'a'],['trades','Trades',count,'a'],['launches','Launches',count,'a'],
      ...(g?.series?.length?[['feesUsd','Trading fees',usd,'f'],['revenueUsd','Revenue',usd,'f'],['creatorUsd','Creator payouts',usd,'f']]:[]),
      ['stockVolumeUsd','Stock volume',usd,'a'],['stockLaunches','Stock launches',count,'a']];
    if(!metrics.some(m=>m[0]===metric))metric='volumeUsd';
    const [,name,fmt,src]=metrics.find(m=>m[0]===metric);
    const series=(src==='f'?g.series:data.series).map(b=>[b.timestamp,Number(b[metric])||0]);
    const total=metric==='traders'?t.addresses:metric==='volumeUsd'?t.volumeUsd:series.reduce((s,[,v])=>s+v,0);
    const max=Math.max(0,...series.map(([,v])=>v));
    const when=ts=>new Date(ts*1000).toLocaleString(undefined,period==='24h'?{hour:'numeric',timeZone:'UTC'}:{month:'short',day:'numeric',timeZone:'UTC'})+(period==='24h'?' UTC':'');
    const bars=h('div.pa-bars',{role:'list','aria-label':`${name} by ${period==='24h'?'hour':'day'}`},series.map(([ts,v],i)=>{
      const b=hover(h('span.pa-bar',{role:'listitem',tabIndex:0,'aria-label':`${when(ts)}: ${fmt(v)}`,'data-now':i===series.length-1?'true':null}),()=>[fmt(v),`${name}, ${when(ts)}${i===series.length-1?' (so far)':''}`]);
      b.style.height=max>0?`${Math.max(v>0?1.5:0.6,v/max*100)}%`:'0.6%';return b;}));
    const grid=h('div.pa-grid',gridLines(max).map(v=>{const line=h('span',h('em',fmt(v)));line.style.bottom=`${v/max*100}%`;return line;}));
    const ticks=series.length?[series[0],series[Math.floor((series.length-1)/2)],series.at(-1)].map(([ts])=>h('span',when(ts))):[];
    return h('section.pa-card.pa-chart',
      h('div.pa-chart-head',h('div',h('strong.pa-big',fmt(total)),h('span.pa-caption',`${name}, ${label(period)}`)),
        pills(metrics.map(([k,n])=>[k,n]),metric,m=>{metric=m;draw();},'Chart metric')),
      max>0?h('div.pa-plot',grid,bars):h('p.pa-empty','Nothing to chart yet.'),
      max>0?h('div.pa-ticks',ticks):null);
  }

  function tradingCard(){
    const t=data.totals;
    return h('section.pa-card',h('h2',`Trading, ${label(period)}`),
      stats([[count(t.trades),'Trades'],[count(t.launches),'Launches'],[t.averageTradeUsd===null?'—':usd(t.averageTradeUsd),'Average trade']]),
      h('div.pa-block',h('p.pa-sub','Volume by pair, across every pool trading Elpida coins'),...segbar(pairSplit(data.assets),usd)),
      h('div.pa-block',h('p.pa-sub','Volume by chain'),...segbar(chainSplit(data.assets),usd,p=>chainMark(p.key))),
      h('div.pa-block',h('p.pa-sub','Launches, by what they are paired with'),...segbar(pairSplit(data.assets,'launches'),count)));
  }

  const stockAddress=(network,symbol)=>{const a=[...(data?.assets??[]),...(allData?.assets??[])].find(x=>x.network===network&&x.symbol===symbol&&x.pair==='xstock');return a?String(a.key).split(':')[1]:null;};
  function coinsCard(){
    const rows=data.topTokens.filter(r=>r.trades&&(coins==='all'||r.pair==='xstock'));
    const body=rows.length?rows.map((r,i)=>h('tr',h('td',h('span.pa-rank',{'data-top':i<3?'true':null},String(i+1))),
      h('td',h('a.pa-coin',{href:`#/token/${r.address}?network=${encodeURIComponent(r.network)}`},avatar(r,'analytics-avatar'),h('span',h('b',r.symbol||short(r.address)),h('span',...(r.name?[chainMark(r.network),r.name]:[chainLabel(r.network,r.chain)]))))),
      h('td',h('span.pa-asset',r.pair==='xstock'?stockIcon(r.quoteSymbol,r.network,stockAddress(r.network,r.quoteSymbol)):assetIcon(r.quoteSymbol),h('span.pa-hide-sm',r.quoteSymbol))),h('td.pa-num',r.priced?usd(r.volumeUsd):'—'),h('td.pa-num.pa-hide-sm',count(r.trades)))):
      h('tr',h('td',{colSpan:5},coins==='all'?'No trades in this period.':'No stock-paired coins traded in this period.'));
    return h('section.pa-card',h('div.pa-card-head',h('h2',`Top coins, ${label(period)}`),pills([['all','All'],['stocks','Stocks']],coins,c=>{coins=c;draw();},'Coins')),
      h('div.pa-table-scroll',h('table.pa-table',h('thead',h('tr',h('th','#'),h('th','Coin'),h('th','Paired with'),h('th.pa-num','Volume'),h('th.pa-num.pa-hide-sm','Trades'))),h('tbody',body))));
  }

  function stocksCard(){
    const stocks=stockPairs((allData??data).assets);
    if(!stocks.length)return null;
    const t=data.totals,top=Math.max(1,...stocks.map(s=>s.launches));
    const name=s=>h('span.pa-asset',stockIcon(s.symbol,s.network,s.address),h('span',s.symbol),chainMark(s.network));
    return h('section.pa-card',h('h2',`Tokenized stocks, ${label(period)}`),
      h('div.pa-split',
        h('div.pa-col',stats([[usd(t.stockVolumeUsd),'Volume paired with stocks'],[pct(t.stockVolumeShare),'Of Elpida volume'],['—','Of stock trading',todo('Needs each stock token\'s total trading on its chain, from a market data source')]]),
          h('div.pa-block',h('p.pa-sub','Elpida coins paired with each stock, all time'),h('ul.pa-hbars',stocks.map(s=>{const fill=h('span');fill.style.width=`${s.launches/top*100}%`;return h('li',name(s),h('span.pa-track',fill),h('span.pa-num',count(s.launches)));})))),
        h('div.pa-col',h('p.pa-sub','Each stock on Elpida, all time'),
          h('div.pa-table-scroll',h('table.pa-table',h('thead',h('tr',h('th','Stock'),h('th.pa-num','Coins'),h('th.pa-num','Volume'),h('th.pa-num.pa-hide-sm','Elpida share'))),
            h('tbody',stocks.map(s=>h('tr',h('td',name(s)),h('td.pa-num',count(s.launches)),h('td.pa-num',usd(s.volumeUsd)),h('td.pa-num.pa-hide-sm',todo('Needs each stock token\'s total trading on its chain, from a market data source'))))))))));
  }

  function sankey(flow){
    const W=560,H=250,x0=150,x1=400,nw=10,pad=10,gap=12;
    const scale=(H-2*pad-gap*Math.max(flow.sources.length-1,flow.targets.length-1,0))/Math.max(flow.total,1e-9);
    const place=list=>{let y=pad;return new Map(list.map(n=>{const hgt=Math.max(n.value*scale,2),at={...n,y,h:hgt,cursor:y};y+=hgt+gap;return [n.key,at];}));};
    const L=place(flow.sources),R=place(flow.targets),g=svg('svg',{viewBox:`0 0 ${W} ${H}`,class:'pa-sankey',role:'img','aria-label':`Fees from ${flow.sources.map(s=>s.label.toLowerCase()).join(' and ')} to ${flow.targets.map(t=>t.label.toLowerCase()).join(', ')}`});
    // Pointing at a band or a node lights it and its links and dims the rest; the tooltip gives the amount and share.
    const focus=keys=>{g.classList.toggle('pa-focus',!!keys);for(const el of g.querySelectorAll('[data-k]'))el.classList.toggle('pa-on',!!keys&&el.dataset.k.split(' ').some(k=>keys.includes(k)));};
    const live=(el,keys,lines)=>{el.setAttribute('tabindex','0');el.addEventListener('pointerenter',()=>focus(keys));el.addEventListener('focus',()=>focus(keys));el.addEventListener('pointerleave',()=>focus(null));el.addEventListener('blur',()=>focus(null));return hover(el,lines);};
    const nameOf=k=>(L.get(k)??R.get(k)).label;
    for(const l of flow.links){const a=L.get(l.from),b=R.get(l.to),hh=l.value*scale,ya=a.cursor,yb=b.cursor,m=(x0+nw+x1)/2;a.cursor+=hh;b.cursor+=hh;
      g.append(live(svg('path',{d:`M${x0+nw},${ya} C${m},${ya} ${m},${yb} ${x1},${yb} L${x1},${yb+hh} C${m},${yb+hh} ${m},${ya+hh} ${x0+nw},${ya+hh} Z`,class:l.from==='launch'?'pa-flow pa-flow-b':'pa-flow','data-k':`${l.from} ${l.to}`,'aria-label':`${nameOf(l.from)} to ${nameOf(l.to)}: ${usd(l.value)}`}),[l.from,l.to],()=>[usd(l.value),`${nameOf(l.from)} → ${nameOf(l.to)}`,`${pctText(l.value/flow.total)} of all fees`]));}
    const node=(n,x,anchor,tx)=>[live(svg('rect',{x,y:n.y,width:nw,height:n.h,rx:3,class:'pa-node','data-k':n.key,'aria-label':`${n.label}: ${usd(n.value)}`}),[n.key],()=>[usd(n.value),n.label,`${pctText(n.share)} of all fees`]),
      svg('text',{x:tx,y:n.y+n.h/2-3,'text-anchor':anchor,class:'pa-node-name'},n.label),svg('text',{x:tx,y:n.y+n.h/2+12,'text-anchor':anchor,class:'pa-node-value'},`${usd(n.value)} ${pctText(n.share)}`)];
    for(const n of L.values())g.append(...node(n,x0,'end',x0-10));
    for(const n of R.values())g.append(...node(n,x1,'start',x1+nw+10));
    return g;
  }

  function feesCard(){
    const s=scope(fees);if(!s)return null;
    const all=scope(allFees)??s,months=all.g.months??[],paid=k=>all.g.shares[k]?.withdrawnUsd??0;
    if(flowPick!=='period'&&!months.some(m=>m.month===flowPick))flowPick='period';
    const month=months.find(m=>m.month===flowPick),flow=month?monthFlow(month):feeFlow(s.g),when=month?monthName(month.month):label(period);
    const untracked=[...new Set((s.g.untracked??[]).map(u=>u.network==='solana-mainnet'||u.model==='launchlab'?'Solana LaunchLab':u.model))];
    const picker=pills([['period',period==='all'?'All':period],...[...months].reverse().map(m=>[m.month,monthName(m.month).split(' ')[0]])],flowPick,k=>{flowPick=k;draw();},'Fee flow period');
    return h('section.pa-card',h('h2','Fees and revenue'+s.tag),
      h('div.pa-split',
        h('div.pa-col',h('div.pa-card-head',h('p.pa-sub',`Where the fees went, ${when}`),picker),
          flow.total>0?[h('div.pa-flow-heads',h('span','Paid on'),h('span','Went to')),sankey(flow),h('p.pa-sub',`Elpida kept ${usd(flow.kept)} of ${usd(flow.total)} in fees, ${pctText(flow.kept/flow.total)}. Point at a band to see it.`)]:h('p.pa-empty','No fees in this period.')),
        h('div.pa-col',months.length?h('div.pa-table-scroll',h('table.pa-table.pa-pickable',h('thead',h('tr',...['Month','Trading fees','Launch fees','Creators','Elpida','Paid out'].map((x,i)=>h(i?'th.pa-num':'th',x)))),
          h('tbody',[...months].reverse().map(m=>h('tr',{'aria-selected':String(m.month===flowPick),tabIndex:0,title:'Show this month in the chart',on:{click:()=>{flowPick=m.month;draw();},keydown:e=>{if(e.key==='Enter'||e.key===' '){e.preventDefault();flowPick=m.month;draw();}}}},h('td',monthName(m.month)),...['feesUsd','launchFeesUsd','creatorUsd','revenueUsd','withdrawnUsd'].map(k=>h('td.pa-num',usd(m[k])))))))):null,
          h('p.pa-note',`Counted from confirmed on-chain events: the launch fee, and each trade's fee, split 50% to the trader airdrop, 30% to the creator and 20% to Elpida: by the token's own contract on V2 launchpads, and by Elpida's keeper on Solana. Elpida's revenue is launch fees plus its share. Paid out so far: ${usd(paid('traderAirdrop'))} into the trader airdrop pool, ${usd(paid('creator'))} to creators and ${usd(paid('treasury'))} to Elpida.${untracked.length?` Not counted here yet: ${untracked.join(', ')} fees.`:''}`))));
  }

  function airdropCard(){
    if(!rewardsData?.deployed)return null;
    const since=WINDOW[period]?data.updatedAt-WINDOW[period]:null,pool=airdropPool(rewardsData,since),added=since===null?pool.usd+pool.paidUsd:pool.before===null?null:Math.max(0,pool.usd-pool.before);
    const r=ewpr?.rules,live=(ewpr?.chains??[]).filter(c=>c.available),qualifying=live.reduce((n,c)=>n+c.participants,0),traders=live.reduce((n,c)=>n+c.traders,0);
    const share=scope(allFees)?.f.split?.traderAirdrop??0.5,endAt=ewpr?.epoch?.end?new Date(ewpr.epoch.end*1000):null,ends=endAt?endAt.toLocaleDateString('en-US',{month:'short',day:'numeric',timeZone:'UTC'}):null,endTime=endAt?endAt.toLocaleTimeString('en-US',{hour:'numeric',minute:'2-digit',timeZone:'UTC'}):null;
    const money=n=>`$${Number(n).toLocaleString('en-US',{maximumFractionDigits:2})}`;
    return h('section.pa-card.pa-airdrop',h('h2','Trader airdrop'),
      stats([[usd(pool.usd),'In the pool now'],[added===null?'—':`+${usd(added)}`,`Added, ${label(period)}`],[usd(pool.paidUsd),'Paid to traders so far']]),
      stats([[ewpr?`${count(qualifying)} of ${count(traders)}`:'—','Traders qualifying this month'],[ends??'—',endTime?`Round ends at ${endTime} UTC`:'Round ends'],[`${Math.round(share*100)}%`,'Of every trading fee']]),
      h('div.pa-block',h('p.pa-sub','How it works'),h('ol.pa-steps',
        h('li',h('b','The pool fills. '),`${Math.round(share*100)}% of every trading fee on every chain goes into the airdrop pool, as the trade happens.`),
        r?h('li',h('b','You qualify. '),`In a calendar month (UTC), trade at least ${money(r.minVolumeUsd)} in total, make ${r.minTrades} trades of ${money(r.minTradeUsd)} or more, trade on ${r.minDays} days spread over ${r.minWeeks} different weeks, and pay at least ${money(r.minFeesUsd)} in fees. A day counts when your fees that day reach ${money(r.minDayFeesUsd)}.`):null,
        r?h('li',h('b','You score. '),`Your score is your fees to the power 0.8, times a consistency factor that rises from 0.8 to 1 as you trade on more days, up to ${r.maxDays}. Paying more fees raises your score, but with diminishing returns. The launch-protection fee of a token's first minute does not count.`):null,
        h('li',h('b','You get paid. '),'When the month ends, the pool is shared by score among everyone who qualified, and sent to their wallets in USDC. There is nothing to claim. A reward is never more than the fees you paid that month; what that leaves unpaid stays in the pool for the next month. Linked wallets count as one trader, and wallets linked to a token\'s creator are left out.'))),
      pool.unpriced.size?h('p.pa-note',`Not in the pool total until priced: ${[...pool.unpriced].join(', ')}.`):null,
      h('div.pa-actions',h('a.btn.btn-secondary',{href:'#/payouts'},icon('receipt-text','icon-sm'),'See every payout'),
        h('a.btn.btn-secondary',{href:'/api/public/airdrop-payouts.csv',download:'elpida-airdrop-payouts.csv'},icon('file-text','icon-sm'),'Download payouts spreadsheet')),
      h('button.pa-link',{type:'button',on:{click:()=>document.getElementById('rw-ewpr')?.scrollIntoView({behavior:'smooth',block:'start'})}},'See this month\'s rounds and past payouts below →'));
  }

  function allTimeCard(){
    const d=allData??(period==='all'?data:null);if(!d)return null;
    const t=d.totals,s=scope(allFees),m=milestones(d.series);
    const paid=s?[['traderAirdrop','Trader airdrop'],['creator','Creators'],['treasury','Elpida']].map(([k,n])=>({key:k,label:n,value:s.g.shares[k]?.withdrawnUsd??0})):[];
    const total=paid.reduce((x,p)=>x+p.value,0);paid.forEach(p=>p.share=total>0?p.value/total:0);
    const facts=[...m.reached.map(r=>[count(r.days),`day${r.days===1?'':'s'} to ${usd(r.level).replace('.00','')}`]),[count(t.tokens),'tokens launched'],[count(t.creators),'creators'],[count(t.trades),'trades'],[count(t.addresses),'wallets']];
    return h('section.pa-card',h('h2','All time'),
      stats([[usd(t.volumeUsd),'Volume'],[s?usd(s.g.feesGeneratedUsd+s.g.launchFeesUsd):'—','Fees'+(s?.tag??'')],[s?usd(s.g.revenueUsd):'—','Elpida revenue'+(s?.tag??'')]]),
      s?h('div.pa-block',h('p.pa-sub','Fees paid out so far, by the token contracts'),...segbar(paid,usd)):null,
      h('ul.pa-facts',facts.map(([a,b])=>h('li',h('b',a),' ',b))));
  }

  function pipelineCard(){
    const s=scope(allFees)??scope(fees);if(!s)return null;
    const nets=(s.f.networks??[]).filter(n=>n.mainnet===!s.tag);
    const cols=[['traderAirdrop','Owed to the trader airdrop'],['creator','Owed to creators'],['treasury','Owed to Elpida']];
    return h('section.pa-card',h('h2','Payout pipeline'+s.tag),
      h('div.pa-pipe',cols.map(([k,n])=>{
        const rows=nets.map(x=>({key:x.key,name:x.name,usd:x.outstandingUsd?.[k]??0})).filter(x=>x.usd>=0.005).sort((a,b)=>b.usd-a.usd);
        return h('div',h('p.pa-sub',n),h('strong.pa-huge',usd(s.g.shares[k]?.outstandingUsd??0)),
          h('ul.pa-owed',rows.length?rows.slice(0,5).map(x=>h('li',h('span',chainLabel(x.key,x.name)),h('span.pa-num',usd(x.usd)))):h('li.pa-dim','Nothing owed right now')));
      })),
      h('p.pa-note','What is still owed to each share, at today\'s price: what each token\'s contract holds, and on Solana the fees still in the pools plus what Elpida\'s keeper holds for the airdrop and creators. They are paid out as trades settle and the keeper claims.'));
  }

  function notes(){
    const t=data.totals;
    return h('details.pa-card.pa-about',h('summary','About these figures'),
      h('p.small.muted',data.basis),
      h('p.small.muted',`${t.unpricedTrades} trades have no verified USD reference.${mainnetSite ? '' : ' Testnet tokens have no monetary value.'} Local simulations are excluded. Changes compare with the same length of time just before.`),
      h('ul.pa-coverage',data.coverage.map(c=>h('li',h('strong',chainLabel(c.key,c.name)),h('span.small.muted',c.error?'Sync delayed':!c.enabled?'Not indexed':c.lastSuccess?`Indexed ${new Date(c.lastSuccess).toLocaleString()}`:'Starting')))));
  }

  function draw(){
    if(!data)return;
    body.replaceChildren(...[headline(),chartCard(),h('div.pa-pair',tradingCard(),coinsCard()),stocksCard(),feesCard(),h('div.pa-pair',airdropCard(),allTimeCard()),pipelineCard(),notes()].filter(Boolean));
    for(const pair of body.querySelectorAll('.pa-pair'))if(!pair.children.length)pair.remove();
  }

  async function load(){
    const id=++revision;body.setAttribute('aria-busy','true');status.textContent=data?'':'Loading analytics…';
    const q=p=>`period=${p}&network=${encodeURIComponent(network)}`;
    const [a,f,aa,fa,rw,ew]=await Promise.allSettled([api(`public/analytics?${q(period)}`),api(`public/fees?${q(period)}`),
      period==='all'?null:api(`public/analytics?${q('all')}`),period==='all'?null:api(`public/fees?${q('all')}`),api('public/v2-rewards'),api('public/v2-rewards/ewpr')]);
    if(id!==revision)return;
    body.setAttribute('aria-busy','false');
    if(a.status==='rejected'){status.textContent=`Analytics unavailable. ${a.reason?.message??''} It retries every 30 seconds.`;if(!data)body.replaceChildren(h('div.pa-card',h('h2','Unable to load analytics'),h('p','The indexer may be starting or temporarily unavailable.')));return;}
    data=a.value;fees=f.status==='fulfilled'?f.value:null;
    if(rw.status==='fulfilled')rewardsData=rw.value;if(ew.status==='fulfilled')ewpr=ew.value;
    allData=period==='all'?data:aa.status==='fulfilled'?aa.value:null;allFees=period==='all'?fees:fa.status==='fulfilled'?fa.value:null;
    if(chain.options.length===1)for(const c of data.coverage)chain.append(h('option',{value:c.key},c.name));
    status.textContent=f.status==='rejected'?'Fee figures could not be loaded; they retry every 30 seconds.':'';
    updated.textContent=`Last updated at ${new Date(data.updatedAt*1000).toLocaleString(undefined,{hour:'numeric',minute:'2-digit',month:'short',day:'numeric'})}`;
    draw();
  }
  const timer=setInterval(()=>{if(root.isConnected&&!document.hidden)load();},30000);
  load();return {root,dispose:()=>{clearInterval(timer);rewards.dispose();}};
}
