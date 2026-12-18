import {h,icon,avatar,short} from './ui.mjs';
import {chainIcon,chainLabel,assetIcon} from './chain-ui.mjs';
import {rewardsSection} from './v2-rewards-view.mjs';
import {usd,count,change,changeText,pairSplit,chainSplit,stockPairs,feeFlow,pctText,milestones,gridLines} from './analytics-figures.mjs';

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

function pills(items,current,onPick,aria){
  return h('div.pa-pills',{role:'group','aria-label':aria},items.map(([key,text])=>h('button',{type:'button','aria-pressed':String(key===current),on:{click:()=>onPick(key)}},text)));
}
function stats(items){return h('div.pa-stats',items.map(([value,name,extra])=>h('div.pa-stat',h('strong',value),h('span',name,extra??null))));}
function segbar(parts,format){
  const live=parts.filter(p=>p.value>0);
  return [h('div.pa-seg',live.length?live.map((p,i)=>{const s=h('span',{'data-i':String(Math.min(i,3))});s.style.flexGrow=String(p.value);return s;}):h('span.pa-seg-empty')),
    h('ul.pa-legend',parts.map((p,i)=>h('li',h('span',h('i',{'data-i':String(Math.min(i,3))}),p.label),h('span',`${format(p.value)} (${pctText(p.share)})`))))];
}

export function renderAnalytics({api,mainnetSite=false}){
  let period='7d',network='all',metric='volumeUsd',coins='all',revision=0;
  let data=null,fees=null,allData=null,allFees=null;
  const root=h('div.analytics-page.pa-page'),body=h('div.pa-body'),status=h('p.small.muted',{role:'status'}),updated=h('p.small.muted.pa-updated');
  const periodPills=h('div');
  const filterIcon=h('span.analytics-chain-filter-icon',{'aria-hidden':'true'},icon('globe','icon-sm'));
  const chain=h('select',{'aria-label':'Analytics chain',on:{change:()=>{network=chain.value;filterIcon.replaceChildren(network==='all'?icon('globe','icon-sm'):chainIcon(network));load();}}},h('option',{value:'all'},'All chains'));
  const rewards=rewardsSection({api,mainnetSite});
  const drawPills=()=>periodPills.replaceChildren(pills(PERIODS.map(([k])=>[k,k==='all'?'All':k]),period,p=>{period=p;drawPills();load();},'Analytics period'));
  drawPills();
  root.append(h('div.pa-head',h('h1','Analytics'),h('div.pa-controls',h('span.analytics-chain-filter',filterIcon,chain),periodPills)),status,body,rewards.root,updated);

  // Fees are kept apart for mainnet and test networks; never added together.
  function scope(f){
    if(!f)return null;
    const main=network==='all'?mainnetSite||f.networks.some(n=>n.mainnet):!!f.networks[0]?.mainnet;
    return {g:f[main?'mainnet':'testnet'],tag:main?'':' · test, no value',f};
  }

  function headline(){
    const t=data.totals,p=data.previous,s=scope(fees),g=s?.g;
    const item=(value,name,ratio,key)=>h('div.pa-kpi',{'data-key':key},h('strong',value),h('span',name,ratio===null||ratio===undefined?null:h('em',{'data-dir':ratio>0?'up':ratio<0?'down':'flat'},changeText(ratio))));
    return h('div.pa-kpis',
      item(usd(t.volumeUsd),'Volume',p&&change(t.volumeUsd,p.volumeUsd),'volume'),
      item(count(t.addresses),'Traders',p&&change(t.addresses,p.addresses),'traders'),
      item(count(t.launches),'Launches',p&&change(t.launches,p.launches),'launches'),
      // Malik, 18 December 2026: the trader airdrop sits among the top figures, beside launches and Elpida revenue.
      // It is the airdrop's 50% of the period's trading fees, what the monthly pool grew by, not a per-trader estimate.
      item(g?usd(g.shares.traderAirdrop.earnedUsd):'—','Trader airdrop'+(s?.tag??''),null,'airdrop'),
      item(g?usd(g.revenueUsd):'—','Elpida revenue'+(s?.tag??''),null,'revenue'),
      item(g?usd(g.feesGeneratedUsd+g.launchFeesUsd):'—','Fees'+(s?.tag??''),null,'fees'));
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
    const bars=h('div.pa-bars',series.map(([ts,v],i)=>{const b=h('span.pa-bar',{title:`${when(ts)}: ${fmt(v)}`,'data-now':i===series.length-1?'true':null});b.style.height=max>0?`${Math.max(v>0?1.5:0.6,v/max*100)}%`:'0.6%';return b;}));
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
      h('div.pa-block',h('p.pa-sub','Volume by chain'),...segbar(chainSplit(data.assets),usd)),
      h('div.pa-block',h('p.pa-sub','Launches, by what they are paired with'),...segbar(pairSplit(data.assets,'launches'),count)));
  }

  function coinsCard(){
    const rows=data.topTokens.filter(r=>r.trades&&(coins==='all'||r.pair==='xstock'));
    const body=rows.length?rows.map((r,i)=>h('tr',h('td',h('span.pa-rank',{'data-top':i<3?'true':null},String(i+1))),
      h('td',h('a.pa-coin',{href:`#/token/${r.address}?network=${encodeURIComponent(r.network)}`},avatar(r,'analytics-avatar'),h('span',h('b',r.symbol||short(r.address)),h('span',r.name||chainLabel(r.network,r.chain))))),
      h('td',h('span.pa-asset',assetIcon(r.quoteSymbol,r.pair==='xstock',{iconOnly:true}),r.quoteSymbol)),h('td.pa-num',r.priced?usd(r.volumeUsd):'—'),h('td.pa-num',count(r.trades)))):
      h('tr',h('td',{colSpan:5},coins==='all'?'No trades in this period.':'No stock-paired coins traded in this period.'));
    return h('section.pa-card',h('div.pa-card-head',h('h2',`Top coins, ${label(period)}`),pills([['all','All'],['stocks','Stocks']],coins,c=>{coins=c;draw();},'Coins')),
      h('div.pa-table-scroll',h('table.pa-table',h('thead',h('tr',h('th','#'),h('th','Coin'),h('th','Paired with'),h('th.pa-num','Volume'),h('th.pa-num','Trades'))),h('tbody',body))));
  }

  function stocksCard(){
    const stocks=stockPairs((allData??data).assets);
    if(!stocks.length)return null;
    const t=data.totals,top=Math.max(1,...stocks.map(s=>s.launches));
    return h('section.pa-card',h('h2',`Tokenized stocks, ${label(period)}`),
      h('div.pa-split',
        h('div.pa-col',stats([[usd(t.stockVolumeUsd),'Stock token volume'],[pct(t.stockVolumeShare),'Of total volume'],['—','Of stock trading',todo('Needs each stock token\'s total trading on its chain')]]),
          h('div.pa-block',h('p.pa-sub','Elpida coins paired with each stock, all time'),h('ul.pa-hbars',stocks.map(s=>{const fill=h('span');fill.style.width=`${s.launches/top*100}%`;return h('li',h('span.pa-asset',assetIcon(s.symbol,true,{iconOnly:true}),s.symbol),h('span.pa-track',fill),h('span.pa-num',count(s.launches)));})))),
        h('div.pa-col',h('p.pa-sub','Elpida coins\' share of each stock\'s trading ',todo('Needs each stock token\'s total trading on its chain')),
          h('div.pa-table-scroll',h('table.pa-table',h('thead',h('tr',h('th','Stock'),h('th','Elpida share'),h('th','30 days'),h('th.pa-num','Traded'))),
            h('tbody',stocks.map(s=>h('tr',h('td',h('span.pa-asset',assetIcon(s.symbol,true,{iconOnly:true}),s.symbol)),h('td.pa-dim','—'),h('td.pa-dim','—'),h('td.pa-num.pa-dim','—')))))))));
  }

  function sankey(flow){
    const W=560,H=250,x0=150,x1=400,nw=10,pad=10,gap=12;
    const scale=(H-2*pad-gap*Math.max(flow.sources.length-1,flow.targets.length-1,0))/Math.max(flow.total,1e-9);
    const place=list=>{let y=pad;return new Map(list.map(n=>{const hgt=Math.max(n.value*scale,2),at={...n,y,h:hgt,cursor:y};y+=hgt+gap;return [n.key,at];}));};
    const L=place(flow.sources),R=place(flow.targets),g=svg('svg',{viewBox:`0 0 ${W} ${H}`,class:'pa-sankey',role:'img','aria-label':`Fees from ${flow.sources.map(s=>s.label.toLowerCase()).join(' and ')} to ${flow.targets.map(t=>t.label.toLowerCase()).join(', ')}`});
    for(const l of flow.links){const a=L.get(l.from),b=R.get(l.to),hh=l.value*scale,ya=a.cursor,yb=b.cursor,m=(x0+nw+x1)/2;a.cursor+=hh;b.cursor+=hh;
      g.append(svg('path',{d:`M${x0+nw},${ya} C${m},${ya} ${m},${yb} ${x1},${yb} L${x1},${yb+hh} C${m},${yb+hh} ${m},${ya+hh} ${x0+nw},${ya+hh} Z`,class:l.from==='launch'?'pa-flow pa-flow-b':'pa-flow'}));}
    const node=(n,x,anchor,tx)=>[svg('rect',{x,y:n.y,width:nw,height:n.h,rx:3,class:'pa-node'}),
      svg('text',{x:tx,y:n.y+n.h/2-3,'text-anchor':anchor,class:'pa-node-name'},n.label),svg('text',{x:tx,y:n.y+n.h/2+12,'text-anchor':anchor,class:'pa-node-value'},`${usd(n.value)} ${pctText(n.share)}`)];
    for(const n of L.values())g.append(...node(n,x0,'end',x0-10));
    for(const n of R.values())g.append(...node(n,x1,'start',x1+nw+10));
    return g;
  }

  function feesCard(){
    const s=scope(fees);if(!s)return null;
    const all=scope(allFees)??s,flow=feeFlow(s.g),months=all.g.months??[];
    const paid=k=>all.g.shares[k]?.withdrawnUsd??0;
    const untracked=[...new Set((s.g.untracked??[]).map(u=>u.network==='solana-mainnet'||u.model==='launchlab'?'Solana LaunchLab':u.model))];
    return h('section.pa-card',h('h2','Fees and revenue'+s.tag),
      h('div.pa-split',
        h('div.pa-col',h('p.pa-sub',`Where the fees went, ${label(period)}`),
          flow.total>0?[h('div.pa-flow-heads',h('span','Paid on'),h('span','Went to')),sankey(flow),h('p.pa-sub',`Elpida kept ${usd(flow.kept)} of ${usd(flow.total)} in fees, ${pctText(flow.kept/flow.total)}.`)]:h('p.pa-empty','No fees in this period.')),
        h('div.pa-col',months.length?h('div.pa-table-scroll',h('table.pa-table',h('thead',h('tr',...['Month','Trading fees','Launch fees','Creators','Elpida','Paid out'].map((x,i)=>h(i?'th.pa-num':'th',x)))),
          h('tbody',[...months].reverse().map(m=>h('tr',h('td',new Date(`${m.month}-01T00:00:00Z`).toLocaleDateString(undefined,{month:'short',year:'numeric',timeZone:'UTC'})),...['feesUsd','launchFeesUsd','creatorUsd','revenueUsd','withdrawnUsd'].map(k=>h('td.pa-num',usd(m[k])))))))):null,
          h('p.pa-note',`Counted from confirmed on-chain events: the launch fee, and each trade's fee, split by the token's own contract: 50% to the trader airdrop, 30% to the creator and 20% to Elpida on V2 launchpads. Elpida's revenue is launch fees plus its share. Paid out so far: ${usd(paid('traderAirdrop'))} to the airdrop, ${usd(paid('creator'))} to creators and ${usd(paid('treasury'))} to Elpida.${untracked.length?` Not counted yet: ${untracked.join(', ')}.`:''}`))));
  }

  function airdropCard(){
    const s=scope(allFees)??scope(fees);if(!s)return null;
    const a=s.g.shares.traderAirdrop,now=scope(fees)?.g.shares.traderAirdrop,share=s.f.split?.traderAirdrop;
    return h('section.pa-card',h('h2','Trader airdrop'+s.tag),
      stats([[usd(a.earnedUsd),'Earned for traders'],[usd(a.withdrawnUsd),'Paid into the airdrop'],[usd(a.outstandingUsd),'Still held by token contracts']]),
      stats([[share?`${Math.round(share*100)}%`:'—','Of every trading fee'],[count((allData??data).totals.addresses),'Wallets that traded'],[now?usd(now.earnedUsd):'—',`Earned, ${label(period)}`]]),
      h('p.pa-note','Shared each month in USDC to every qualifying trader by score: fees paid count with diminishing returns, and trading on more days counts more. Amounts are only known when a round closes.'),
      h('button.pa-link',{type:'button',on:{click:()=>document.getElementById('rw-distribution')?.scrollIntoView({behavior:'smooth',block:'start'})}},'See every airdrop round →'));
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
    const cols=[['traderAirdrop','Owed to the trader airdrop'],['creator','Owed to creators'],['treasury','Owed to Elpida']];
    return h('section.pa-card',h('h2','Payout pipeline'+s.tag),
      h('div.pa-pipe',cols.map(([k,n])=>h('div',h('p.pa-sub',n),h('strong.pa-huge',usd(s.g.shares[k]?.outstandingUsd??0)),h('p.pa-row',h('span','By chain'),todo('Needs each chain\'s balance in the summary'))))),
      h('p.pa-note','What each token\'s contract still holds for each share, at today\'s price. It is paid out as the contracts settle.'));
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
    const [a,f,aa,fa]=await Promise.allSettled([api(`public/analytics?${q(period)}`),api(`public/fees?${q(period)}`),
      period==='all'?null:api(`public/analytics?${q('all')}`),period==='all'?null:api(`public/fees?${q('all')}`)]);
    if(id!==revision)return;
    body.setAttribute('aria-busy','false');
    if(a.status==='rejected'){status.textContent=`Analytics unavailable. ${a.reason?.message??''} It retries every 30 seconds.`;if(!data)body.replaceChildren(h('div.pa-card',h('h2','Unable to load analytics'),h('p','The indexer may be starting or temporarily unavailable.')));return;}
    data=a.value;fees=f.status==='fulfilled'?f.value:null;
    allData=period==='all'?data:aa.status==='fulfilled'?aa.value:null;allFees=period==='all'?fees:fa.status==='fulfilled'?fa.value:null;
    if(chain.options.length===1)for(const c of data.coverage)chain.append(h('option',{value:c.key},c.name));
    status.textContent=f.status==='rejected'?'Fee figures could not be loaded; they retry every 30 seconds.':'';
    updated.textContent=`Last updated at ${new Date(data.updatedAt*1000).toLocaleString(undefined,{hour:'numeric',minute:'2-digit',month:'short',day:'numeric'})}`;
    draw();
  }
  const timer=setInterval(()=>{if(root.isConnected&&!document.hidden)load();},30000);
  load();return {root,dispose:()=>{clearInterval(timer);rewards.dispose();}};
}
