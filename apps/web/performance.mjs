import {h} from './ui.mjs';

let sequence=0;
function svg(tag,props){
  const node=document.createElementNS('http://www.w3.org/2000/svg',tag);
  for(const [key,value] of Object.entries(props))node.setAttribute(key,value);
  return node;
}

// Horizontal tangents at reversals prevent the curve overshooting observed peaks.
export function smoothPath(points){
  const slope=i=>(points[i+1][1]-points[i][1])/(points[i+1][0]-points[i][0]||1);
  const tangents=points.map((_,i)=>{
    if(!i)return slope(0);
    if(i===points.length-1)return slope(i-1);
    const a=slope(i-1),b=slope(i);
    return a*b>0?2*a*b/(a+b):0;
  });
  const f=n=>Number(n.toFixed(3));
  return points.map(([x,y],i)=>{
    if(!i)return 'M'+f(x)+' '+f(y);
    const [a,b]=points[i-1],step=(x-a)/3;
    return 'C'+[a+step,b+step*tangents[i-1],x-step,y-step*tangents[i],x,y].map(f).join(' ');
  }).join(' ');
}
export function nearest(points,x){
  let lo=0,hi=points.length-1;
  while(lo<hi){
    const m=(lo+hi)>>1;
    if(points[m][0]<x)lo=m+1;else hi=m;
  }
  return lo&&x-points[lo-1][0]<points[lo][0]-x?lo-1:lo;
}
export function periods(active,select){
  return h('div.profile-periods',{role:'group','aria-label':'Chart period'},
    [7,30,90,0].map(d=>h('button',{type:'button','aria-pressed':String(active===d),on:{click:()=>select(d)}},d?d+'D':'ALL')));
}
export const money=n=>n>0&&n<.01?'<$0.01':n.toLocaleString('en-US',{style:'currency',currency:'USD'});

export function performanceChart({points,label,format=money,controls,external,note='',utc=false}){
  if(!points?.length||points.some(([t,v])=>!Number.isFinite(t)||!Number.isFinite(v)))return h('p.muted','No chart data available.');
  const id='spark'+(++sequence),last=points.length-1,start=points[0][0],end=points[last][0];
  const date=(time,full)=>new Date(time*1000).toLocaleString(undefined,{month:'short',day:'numeric',
    ...(full?{year:'numeric',hour:'2-digit',minute:'2-digit'}:{}),...(utc?{timeZone:'UTC'}:{})})+(utc&&full?' UTC':'');
  const min=points.reduce((v,p)=>Math.min(v,p[1]),Infinity),high=points.reduce((v,p)=>Math.max(v,p[1]),-Infinity);
  const low=Math.max(0,min-(high-min)*.12);
  const xy=points.map(([t,v])=>[end===start?500:10+980*(t-start)/(end-start),high===low?100:184-166*(v-low)/(high-low)]);
  const value=external??h('strong'),output=h('output');
  const plot=svg('svg',{viewBox:'0 0 1000 200',preserveAspectRatio:'none','aria-hidden':true});
  const gradient=svg('linearGradient',{id,x1:0,y1:0,x2:0,y2:1});
  for(const [offset,alpha] of [[0,.38],[.55,.12],[1,0]])gradient.append(svg('stop',{offset,'stop-color':'#32ff7d','stop-opacity':alpha}));
  const pattern=svg('pattern',{id:id+'dots',patternUnits:'userSpaceOnUse'});
  const grain=svg('ellipse',{fill:'#33ff70'});pattern.append(grain);
  const fade=svg('linearGradient',{id:id+'fade',x1:0,y1:0,x2:0,y2:1});
  for(const [offset,opacity] of [[0,1],[.55,.53],[1,0]])fade.append(svg('stop',{offset,'stop-color':'white','stop-opacity':opacity}));
  const mask=svg('mask',{id:id+'mask'});
  mask.append(svg('rect',{width:1000,height:200,fill:'url(#'+id+'fade)'}));
  const defs=svg('defs',{});defs.append(gradient,pattern,fade,mask);plot.append(defs);
  const d=last?smoothPath(xy):'M500 100';
  const area=d+' L'+xy[last][0]+' 200 L'+xy[0][0]+' 200Z';
  const under=svg('path',{d:area,fill:'url(#'+id+')'});
  const line=svg('path',{d,fill:'none',stroke:'#35ff79','stroke-width':2.6,'vector-effect':'non-scaling-stroke','stroke-linejoin':'round'});
  const cursor=svg('line',{y1:0,y2:200,stroke:'#bcffcb','stroke-opacity':.65,'stroke-dasharray':'4 4','vector-effect':'non-scaling-stroke'});
  const dot=svg('ellipse',{fill:'#40ff80',stroke:'#051b0c','stroke-width':2,'vector-effect':'non-scaling-stroke'});
  const halo=svg('ellipse',{fill:'#39ff793d'});
  const dots=svg('path',{d:area,fill:'url(#'+id+'dots)',mask:'url(#'+id+'mask)'});
  plot.append(under,dots,line,cursor,halo,dot);
  const field=h('div.perf-field',{tabIndex:0,role:'slider','aria-label':label,'aria-valuemin':0,'aria-valuemax':last},plot);
  let index=last;
  function show(i){
    index=Math.max(0,Math.min(i,last));
    const [x,y]=xy[index],[time,v]=points[index];
    cursor.setAttribute('x1',x);cursor.setAttribute('x2',x);
    for(const el of [halo,dot]){el.setAttribute('cx',x);el.setAttribute('cy',y);}
    value.textContent=format(v);output.textContent=date(time,true);
    field.setAttribute('aria-valuenow',index);
    field.setAttribute('aria-valuetext',value.textContent+' · '+output.textContent);
  }
  function resize(){
    const sx=1000/(field.clientWidth||1000),sy=200/(field.clientHeight||200);
    for(const [el,r] of [[dot,5],[halo,11]]){el.setAttribute('rx',r*sx);el.setAttribute('ry',r*sy);}
    pattern.setAttribute('width',5*sx);pattern.setAttribute('height',5*sy);
    grain.setAttribute('cx',2.5*sx);grain.setAttribute('cy',2.5*sy);
    grain.setAttribute('rx',1.05*sx);grain.setAttribute('ry',1.05*sy);
  }
  if(typeof ResizeObserver!=='undefined')new ResizeObserver(resize).observe(field);
  else resize();
  function inspect(e){
    const box=field.getBoundingClientRect();
    show(nearest(xy,(e.clientX-box.left)/box.width*1000));
  }
  field.addEventListener('pointerdown',inspect);
  field.addEventListener('pointermove',inspect);
  field.addEventListener('pointerleave',e=>{if(e.pointerType!=='touch')show(last);});
  field.addEventListener('blur',()=>show(last));
  field.addEventListener('keydown',e=>{
    const target={Home:0,End:last,ArrowLeft:index-1,ArrowRight:index+1,ArrowUp:index+1,ArrowDown:index-1,Escape:last}[e.key];
    if(typeof target==='number'){e.preventDefault();show(target);}
  });
  show(last);
  return h('section.performance',h('div.perf-head',h('div',!external?h('small',label):null,!external?value:null,output),controls),
    field,h('div.perf-axis',h('span',date(start)),h('span',note||'Peak '+format(high)),h('span',date(end))));
}
