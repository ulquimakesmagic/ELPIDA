import {performanceChart,periods} from './performance.mjs';
import { h, icon, compact, formatPrice, avatar } from './ui.mjs';
import { chainLabel } from './chain-ui.mjs';

export const dollars=value=>value==null||!Number.isFinite(value)?'—':
  value>0&&value<.01?'<$0.01':value.toLocaleString('en-US',{style:'currency',currency:'USD'});

export function chainFilter(networks,change){
  const label=n=>n?chainLabel(n.key,n.name):h('span.chain-label',icon('globe','icon-sm'),'All chains');
  const trigger=h('button.profile-filter-button',{type:'button','aria-expanded':'false'},label(),icon('chevron-down','icon-sm'));
  const menu=h('div.profile-options',{hidden:true,role:'group','aria-label':'Filter profile by chain'});
  const root=h('div.profile-filter',trigger,menu);
  const outside=e=>{if(!root.contains(e.target))close();};
  function close(){
    menu.hidden=true;trigger.setAttribute('aria-expanded','false');
    document.removeEventListener('pointerdown',outside);
  }
  function open(){
    menu.hidden=false;trigger.setAttribute('aria-expanded','true');
    document.addEventListener('pointerdown',outside);
    Array.from(menu.children).find(b=>b.getAttribute('aria-pressed')==='true')?.focus();
  }
  for(const n of [null,...networks]){
    const button=h('button',{type:'button','aria-pressed':String(!n),on:{click:()=>{
      for(const b of menu.children)b.setAttribute('aria-pressed',String(b===button));
      trigger.replaceChildren(label(n),icon('chevron-down','icon-sm'));
      close();trigger.focus();change(n?.key??'');
    }}},label(n),icon('check','icon-sm'));
    menu.append(button);
  }
  trigger.addEventListener('click',()=>menu.hidden?open():close());
  root.addEventListener('focusout',e=>{if(e.relatedTarget&&!root.contains(e.relatedTarget))close();});
  root.addEventListener('keydown',e=>{
    if(e.key==='Escape'){close();trigger.focus();}
    if(!['ArrowUp','ArrowDown','Home','End'].includes(e.key))return;
    e.preventDefault();
    if(menu.hidden)return open();
    const buttons=Array.from(menu.children),i=buttons.indexOf(document.activeElement),len=buttons.length;
    buttons[e.key==='Home'?0:e.key==='End'?len-1:(i+len+(e.key==='ArrowDown'?1:-1))%len].focus();
  });
  return {root,close};
}

// Merge changes in quote value before clipping the time window. Use one current
// conversion per pair, just like the token chart. Deposits and sales affect value.
export function portfolioSeries(assets,days,now){
  const deltas=new Map();
  for(const {points,rate} of assets){
    if(!(rate>0))return [];
    let last=0;
    for(const [time,value] of points){
      if(!Number.isFinite(value)||time>now)return [];
      deltas.set(time,(deltas.get(time)??0)+(value-last)*rate);
      last=value;
    }
  }
  const start=days?now-days*86400:0;
  let total=0,prior=false;
  const out=[];
  for(const [time,delta] of [...deltas].sort(([a],[b])=>a-b)){
    if(time>=start){
      if(prior&&!out.length&&time>start)out.push([start,total]);
      out.push([time,Math.max(0,total+delta)]);
    }else prior=true;
    total=Math.max(0,total+delta);
  }
  if(prior&&!out.length)out.push([start,total]);
  if(out.length&&out.at(-1)[0]<now)out.push([now,total]);
  return out;
}

export function portfolioGraph(series,days,onChange,balance){
  const points=portfolioSeries(series,days,Math.floor(Date.now()/1000));
  if(points.length<2)return null;
  const chart=performanceChart({points,label:'Elpida token history',external:balance,format:dollars,
    controls:periods(days,onChange),note:'Trade prices · current USD rates · includes transfers'});
  chart.classList.add('profile-graph');
  return chart;
}

export function holdingLine({t,row,amount,value,rate,network},source,position,sharePosition){
  const href=source.tokenHref(t);
  const identity=h('a.wallet-row-link',{href},avatar(t),
    h('span.wallet-asset',h('strong',t.name||t.symbol),h('small',t.symbol,' · ',chainLabel(network.key,network.name))));
  const share=h('button.copy',{type:'button','aria-label':'Share '+t.symbol+' position',on:{click:sharePosition}},'Share',icon('arrow-up-right','icon-sm'));
  return h('div.profile-line',identity,h('span',{title:String(row.balance)},compact(amount)),
    h('span.profile-price',amount>0&&value!=null?formatPrice(value/amount):'—'),
    h('strong',dollars(value)),position(t,rate,amount),share);
}
