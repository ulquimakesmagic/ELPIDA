import { h, icon, compact, formatPrice, avatar, copyButton } from './ui.mjs';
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

const svg=(tag,attrs)=>{
  const el=document.createElementNS('http://www.w3.org/2000/svg',tag);
  for(const [key,value] of Object.entries(attrs))el.setAttribute(key,String(value));
  return el;
};
const date=time=>new Date(time*1000).toLocaleDateString(undefined,{month:'short',day:'numeric'});

export function portfolioGraph(series,days,onChange){
  const points=portfolioSeries(series,days,Math.floor(Date.now()/1000));
  if(points.length<2)return null;
  const first=points[0][0],duration=points.at(-1)[0]-first;
  const high=points.reduce((max,p)=>Math.max(max,p[1]),0);
  if(!duration||!high)return null;
  const x=p=>Math.round((p[0]-first)*1000/duration),y=p=>Math.round(176-p[1]/high*159);
  const chart=svg('svg',{viewBox:'0 0 1000 190',preserveAspectRatio:'none',role:'img',
    'aria-label':'Estimated holdings from '+dollars(points[0][1])+' to '+dollars(points.at(-1)[1])+' at indexed trades, peak '+dollars(high)});
  const path=points.map((p,i)=>(i?'L':'M')+x(p)+' '+y(p)).join(' ');
  const gradient=svg('linearGradient',{id:'profile-fill',x2:0,y2:1});
  gradient.append(svg('stop',{offset:0,'stop-color':'currentColor','stop-opacity':.29}),
    svg('stop',{offset:1,'stop-color':'currentColor','stop-opacity':0}));
  const cursor=svg('line',{x1:1000,x2:1000,y1:0,y2:190,stroke:'currentColor','stroke-dasharray':'4 4'});
  chart.append(gradient,svg('path',{d:path+'L1000 190L0 190Z',fill:'url(#profile-fill)'}),
    svg('path',{d:path,fill:'none',stroke:'currentColor','stroke-width':2.5,'vector-effect':'non-scaling-stroke','stroke-linejoin':'round'}),cursor);
  const readout=h('output');
  function show(i){
    const p=points[i];
    cursor.setAttribute('x1',x(p));cursor.setAttribute('x2',x(p));
    readout.textContent=new Date(p[0]*1000).toLocaleString()+' · '+dollars(p[1]);
  }
  show(points.length-1);
  const range=h('input',{type:'range',min:0,max:1000,value:1000,'aria-label':'Inspect holdings over time'});
  range.addEventListener('input',()=>{
    const at=Number(range.value);
    let i=points.findIndex(p=>x(p)>=at);
    if(i>0&&at-x(points[i-1])<x(points[i])-at)i--;
    show(i);
    range.setAttribute('aria-valuetext',readout.textContent);
  });
  const intervals=h('div.profile-periods',{role:'group','aria-label':'Chart period'},
    [7,30,90,0].map(d=>h('button',{type:'button','aria-pressed':String(days===d),on:{click:()=>onChange(d)}},d?d+'D':'All')));
  return h('section.profile-graph',h('div.profile-chart-tools',readout,intervals),h('div.profile-plot',chart,range),
    h('div.profile-axis',date(first),h('span','Last trade prices · current USD rates · includes transfers'),date(points.at(-1)[0])));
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

/** Render the public position locally. Wallet identifiers and absolute amounts
 * are opt-in, and the copied token URL never contains the wallet. */
export function positionCard({t,network,amount,value,rate},entry,displayName,href){
  const canvas=h('canvas',{width:1120,height:560,role:'img','aria-label':'Elpida position for '+t.symbol});
  const g=canvas.getContext('2d');
  const name=h('input',{type:'checkbox'}),amounts=h('input',{type:'checkbox'});
  const status=h('small',{role:'status'});
  const captured=new Date().toLocaleString();
  const p=entry?.position;
  const pct=p?.unrealizedPercent==null?null:Number(p.unrealizedPercent);
  const pnl=p&&rate>0?Number(p.unrealizedQuote)*rate:null;
  function paint(){
    const tint=pct<0?'#ff898f':'#b2ff45';
    const bg=g.createRadialGradient(900,100,0,900,100,700);
    bg.addColorStop(0,pct<0?'#451d29':'#233819');bg.addColorStop(1,'#0b0d10');
    g.fillStyle=bg;g.fillRect(0,0,1120,560);
    function text(value,x,y,size,color='#f8f9fa',max=920){
      g.fillStyle=color;g.font='600 '+size+'px system-ui';g.fillText(value,x,y,max);
    }
    const subtle='#bcc2c8';
    text('elpida.fun',875,75,32,'#b2ff45',190);
    text(t.name||t.symbol,56,80,42,undefined,770);
    text('$'+t.symbol+'  /  '+network.name,56,126,25,subtle,970);
    text(name.checked?displayName:'Wallet position',56,205,27,undefined,970);
    text(Number.isFinite(pct)?(pct>0?'+':'')+pct.toFixed(2)+'%':'—',52,320,94,tint,560);
    text('Unrealized P&L',56,371,25,subtle);
    if(amounts.checked){
      text('Balance',680,220,24,subtle);
      text(compact(amount),680,273,38,undefined,365);
      text('Estimated value',680,333,24,subtle);
      text(dollars(value),680,385,38,undefined,365);
      if(pnl!=null)text((pnl>0?'+':pnl<0?'−':'')+dollars(Math.abs(pnl)),56,423,32,tint,500);
    }
    g.fillStyle='#ffffff22';g.fillRect(56,457,1008,1);
    text(captured+'   ·   Estimated at current rates, excluding gas',56,511,22,subtle,1008);
    status.textContent='';
  }
  const save=h('button.btn.btn-primary',{on:{click:()=>{
    const a=h('a',{download:'elpida-position.png',href:canvas.toDataURL('image/png')});a.click();
  }}},'Save image');
  const copy=h('button.btn.btn-secondary',{on:{click:async()=>{
    try{
      const blob=new Promise(resolve=>canvas.toBlob(resolve,'image/png'));
      await navigator.clipboard.write([new ClipboardItem({'image/png':blob})]);
      status.textContent='Image copied.';
    }catch{status.textContent='Image copy unavailable. Use Save image.';}
  }}},'Copy image');
  const dialog=h('dialog.position-dialog',{'aria-label':'Share position'},
    h('div.dialog-head',h('h2','Share position'),h('button.btn.btn-ghost',{on:{click:()=>dialog.close()}},'Close')),
    h('div.dialog-body',canvas,h('div.wallet-links',h('label',name,' Show name'),h('label',amounts,' Show amounts')),
      !p?h('small','Cost basis unavailable. The card leaves P&L blank.'):null,
      h('div.wallet-links',save,copy,copyButton(new URL(href,location.href).href,'Copy token link')),status));
  name.addEventListener('change',paint);amounts.addEventListener('change',paint);
  dialog.addEventListener('close',()=>dialog.remove());
  paint();
  return dialog;
}
