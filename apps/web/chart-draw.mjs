import {h} from './ui.mjs';
import {button,pick} from './chart-controls.mjs';
import {priceText} from './chart-format.mjs';

const tools={cursor:'Pan',edit:'Select / move',level:'Horizontal level',time:'Time marker',trend:'Trendline',channel:'Parallel channel',
  fib:'Fibonacci',rect:'Rectangle',free:'Freehand',zone:'Support / resistance zone',text:'Annotation',measure:'Price & % range',alert:'Price alert'};
const distance=(p,a,b)=>{
  const dx=b.x-a.x,dy=b.y-a.y;
  const t=Math.max(0,Math.min(1,((p.x-a.x)*dx+(p.y-a.y)*dy)/(dx*dx+dy*dy||1)));
  return Math.hypot(p.x-a.x-t*dx,p.y-a.y-t*dy);
};
export function drawings(plot,p){
  let chart,series,view,request,selected,drag,scale,previous,mode='cursor',segments=[],items=[];
  const note=h('small',{role:'status'}),color=h('input',{type:'color',value:'#ffcc54','aria-label':'Drawing color'}),
    width=h('input',{type:'number',min:1,max:8,value:2,'aria-label':'Drawing width'}),
    text=h('input',{type:'text',maxLength:50,placeholder:'Annotation','aria-label':'Annotation text'});
  const selector=pick('Drawing tool',tools,mode,v=>selectMode(v));
  const label=h('span.nt-alarm',{role:'status',hidden:true});
  function selectMode(v){
    drag=null;mode=v;selector.value=v;plot.classList.toggle('nt-drawing',v!=='cursor');
    note.textContent=v==='alert'?'Tap a level. Alerts run while this live chart is open.':
      v==='edit'?'Drag a line or endpoint. Use Delete to remove it.':v==='cursor'?'':'Tap for a mark or drag between two points.';
    request?.();
  }
  const remove=()=>{items=items.filter(d=>d!==selected);selected=null;request?.();};
  const root=h('div.nt-setting',selector,text,color,width,button('Delete',remove),button('Clear',()=>{items=[];selected=null;request?.();}),note);
  for(const el of [text,color,width])el.oninput=()=>{
    if(selected){Object.assign(selected,{title:text.value,color:color.value,width:Math.max(1,Math.min(8,+width.value||1))});request?.();}
  };
  const coords=a=>({x:chart.timeScale().timeToCoordinate(a.time,true),y:series.priceToCoordinate(a.price*scale)});
  function at(e){
    const rect=plot.getBoundingClientRect(),{width,height}=chart.paneSize(0);
    const x=e.clientX-rect.left,y=e.clientY-rect.top;
    if(!drag&&(x<0||x>width||y<0||y>height))return;
    const px=Math.max(0,Math.min(width,x)),py=Math.max(0,Math.min(height,y));
    const logical=chart.timeScale().coordinateToLogical(px);
    if(logical==null)return;
    const idx=Math.min(view.slots.length-1,Math.max(0,Math.round(logical)));
    const price=series.coordinateToPrice(py)/scale;
    return {x:px,y:py,time:view.slots[idx].timestamp,idx,price};
  }
  function down(e){
    if(mode==='cursor'||e.button!==0||!view||drag)return;
    const a=at(e);if(!a)return;
    e.preventDefault();e.stopPropagation();
    if(mode==='edit'){
      selected=segments.slice().reverse().find(([d,start,end])=>distance(a,start,end)<10)?.[0];
      request?.();if(!selected)return;
      text.value=selected.title;color.value=selected.color;width.value=selected.width;
      const handle=selected.points.length===2?selected.points.findIndex(pt=>Math.hypot(coords(pt).x-a.x,coords(pt).y-a.y)<12):-1;
      drag={a,handle,origin:selected.points.map(pt=>({...pt,idx:view.slots.findIndex(s=>s.timestamp===pt.time)}))};
    }else{
      if(items.length>=80){note.textContent='Remove a drawing to add more.';return;}
      selected={type:mode,basis:p.basis,points:[a],title:text.value,color:color.value,width:Math.min(8,Math.max(1,+width.value||1))};
      items.push(selected);drag={a};
    }
    plot.setPointerCapture(e.pointerId);request?.();
  }
  function move(e){
    if(!drag)return;
    e.stopPropagation();const b=at(e);if(!b)return;
    if(mode==='edit'){
      selected.points=drag.origin.map((pt,i)=>{
        if(drag.handle>=0)return i===drag.handle?b:pt;
        const idx=Math.max(0,Math.min(view.slots.length-1,pt.idx+b.idx-drag.a.idx));
        return {time:view.slots[idx].timestamp,price:pt.price+b.price-drag.a.price,idx};
      });
      selected.fired=false;
    }else if(mode==='free'){if(selected.points.length<1200)selected.points.push(b);}
    else if(['trend','channel','fib','rect','zone','measure'].includes(mode))selected.points[1]=b;
    request?.();
  }
  function up(e){
    if(!drag)return;
    move(e);plot.releasePointerCapture(e.pointerId);drag=null;
    if(mode!=='edit')selectMode('cursor');
  }
  function draw(g,{width:w,height:h}){
    segments=[];g.save();g.beginPath();g.rect(0,0,w,h);g.clip();g.font='bold 12px Arial';
    if(p.mode==='area'&&p.dots&&view.bars.length>1){
      const points=view.bars.map(b=>coords({time:b.timestamp,price:b.close*view.usdScale})).filter(pt=>pt.x!=null&&pt.y!=null);
      if(points.length>1){
        g.save();g.beginPath();g.moveTo(points[0].x,h);
        for(const pt of points)g.lineTo(pt.x,pt.y);
        g.lineTo(points.at(-1).x,h);g.clip();
        const fade=g.createLinearGradient(0,0,0,h);fade.addColorStop(0,p.Line+'94');fade.addColorStop(1,p.Line+'00');g.fillStyle=fade;
        for(let x=2;x<w;x+=6)for(let y=2;y<h;y+=6)g.fillRect(x,y,1.6,1.6);
        g.restore();
      }
    }
    if(p.profile){
      const bins=Array(p.bins).fill(0);
      for(const bar of view.bars){
        const xy=coords({time:bar.timestamp,price:+bar.close*view.usdScale});
        if(xy.x!=null&&xy.y!=null&&xy.x>=0&&xy.x<=w&&xy.y>=0&&xy.y<h)bins[Math.floor(xy.y/h*p.bins)]+=bar.volume||0;
      }
      const max=Math.max(...bins)||1;
      g.fillStyle=p.profileColor;g.globalAlpha=p.profileAlpha/200;
      bins.forEach((n,i)=>g.fillRect(w,i*h/p.bins,-w*.22*n/max,h/p.bins-1));g.globalAlpha=1;
    }
    for(const d of items){
      if(d.basis!==p.basis)continue;
      const pts=d.points.map(coords);if(pts.some(pt=>pt.x==null||pt.y==null))continue;
      const [a,b=a]=pts,active=mode==='edit'&&d===selected;
      g.strokeStyle=g.fillStyle=d.color;g.lineWidth=d.width;
      const line=(u,v)=>{segments.push([d,u,v]);g.beginPath();g.moveTo(u.x,u.y);g.lineTo(v.x,v.y);g.stroke();};
      const horizontal=y=>line({x:0,y},{x:w,y});
      if(d.type==='time')line({x:a.x,y:0},{x:a.x,y:h});
      else if(['alert','level'].includes(d.type)){
        horizontal(a.y);g.fillText((d.type==='alert'?'Alert ':'')+'$'+priceText(d.points[0].price),8,a.y-5);
      }else if(d.type==='text'){
        g.fillText(d.title||'Note',a.x,a.y);segments.push([d,a,{x:a.x+g.measureText(d.title||'Note').width,y:a.y}]);
      }else if(d.type==='fib'){
        for(const f of [0,.236,.382,.5,.618,.786,1]){
          const [start,end=start]=d.points;
          const y=series.priceToCoordinate((start.price+f*(end.price-start.price))*scale);
          line({x:a.x,y},{x:b.x,y});
          if(Math.abs(b.y-a.y)>105||f===0||f===1&&Math.abs(b.y-a.y)>16)g.fillText(String(f),a.x+2,y-3);
        }
      }else if(d.type==='zone'||d.type==='rect'){
        const x=d.type==='zone'?0:a.x,end=d.type==='zone'?w:b.x;
        g.fillStyle=d.color+'22';g.fillRect(x,a.y,end-x,b.y-a.y);
        for(const y of [a.y,b.y])line({x,y},{x:end,y});
        for(const side of [x,end])line({x:side,y:a.y},{x:side,y:b.y});
      }else{
        for(let i=1;i<pts.length;i++)line(pts[i-1],pts[i]);
        if(d.type==='channel'){
          const offset=Math.max(18,Math.abs(b.y-a.y)/2);
          line({...a,y:a.y+offset},{...b,y:b.y+offset});
        }
        if(d.type==='measure'&&d.points[1]){
          const start=d.points[0].price,delta=d.points[1].price-start;
          g.fillText('$'+priceText(delta)+(start>0?'  '+(100*delta/start).toFixed(2)+'%':''),Math.min(a.x,b.x),Math.min(a.y,b.y)-6);
        }
      }
      if(active){g.fillStyle='#ffffff';for(const pt of [a,b])g.fillRect(pt.x-4,pt.y-4,8,8);}
    }
    g.restore();
  }
  const pane={renderer:()=>({draw:target=>target.useMediaCoordinateSpace(s=>draw(s.context,s.mediaSize))})};
  const primitive={attached:a=>{request=a.requestUpdate;},detached:()=>{request=null;},paneViews:()=>[pane]};
  function detach(){
    if(series)series.detachPrimitive(primitive);
    series=null;view=null;drag=null;
    for(const [type,fn] of events)plot.removeEventListener(type,fn,true);
  }
  const events=[['pointerdown',down],['pointermove',move],['pointerup',up],['pointercancel',up]];
  return {root,label,detach,cancel:()=>selectMode('cursor'),
    attach(c){chart=c;for(const [type,fn] of events)plot.addEventListener(type,fn,true);},
    update(data,s,factor,live){
      view=data;scale=factor;
      if(s!==series){series?.detachPrimitive(primitive);series=s;s.attachPrimitive(primitive);}
      if(live){
        const latest=Number(data.bars.at(-1).close)*data.usdScale;
        for(const d of items){
          if(d.type!=='alert'||d.fired||d.basis!==p.basis||previous?.basis!==p.basis)continue;
          const target=d.points[0].price;
          if(previous.value!==latest&&(previous.value-target)*(latest-target)<=0){
            d.fired=true;label.hidden=false;label.replaceChildren('Crossed '+d.basis+' $'+priceText(target),button('Dismiss',()=>{label.hidden=true;}));
          }
        }
        previous={value:latest,basis:p.basis};
      }else previous=null;
      request?.();
    }};
}
