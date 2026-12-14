import qrcode from '/vendor/qrcode.mjs';
import {labels} from './pnl-data.mjs';
import {drawImage} from './pnl-images.mjs';
import {fontFamilies} from './pnl-templates.mjs';

function rounded(g,x,y,w,h,r){
  g.beginPath();g.roundRect(x,y,w,h,Math.min(w/2,h/2,r));
}
export function art(g,m,W,H){
  const tint=m.accent;
  const cx=W*.775,cy=H*.395,R=Math.min(W,H)*.369;
  const gradient=(x,y,r,color)=>{
    const glow=g.createRadialGradient(x,y,0,x,y,r);
    glow.addColorStop(0,color);glow.addColorStop(1,color.slice(0,7)+'00');
    g.fillStyle=glow;g.fillRect(0,0,W,H);
  };
  if(m.art==='grid'){
    gradient(cx,cy,R*1.4,tint+'38');
    g.strokeStyle=tint+'16';g.lineWidth=1;
    for(let x=0;x<W;x+=46){g.beginPath();g.moveTo(x,0);g.lineTo(x,H);g.stroke();}
    for(let y=0;y<H;y+=46){g.beginPath();g.moveTo(0,y);g.lineTo(W,y);g.stroke();}
  }
  if(['waves','grid','prism'].includes(m.art)){
    if(m.art==='prism'){gradient(W*.8,H*.2,W*.58,'#fa47e568');gradient(W*.3,H*.92,W*.61,'#20dffe68');}
    for(let i=0;i<68;i++){
      g.beginPath();const t=i/68;
      for(let j=0;j<=150;j++){
        const a=Math.PI*2*j/150;
        const r=R*(.42+.43*t+.155*Math.cos(3*a+t*5)+.056*Math.sin(5*a+t*3));
        const x=cx+r*Math.cos(a),y=cy+r*Math.sin(a)*.86+R*.44*(t-.6);
        if(j)g.lineTo(x,y);else g.moveTo(x,y);
      }
      g.strokeStyle=m.art==='prism'?'hsl('+(174+t*148)+' 100% 80%)':tint;
      g.globalAlpha=.11+.5*Math.pow(Math.cos(i/11),4);g.lineWidth=1.6;g.stroke();
    }
    g.globalAlpha=1;
  }
  if(m.art==='sun'){
    const x=W*.21;
    gradient(x,cy,R*1.5,tint+'60');
    g.save();g.beginPath();g.arc(x,cy,R*.79,0,Math.PI*2);g.clip();
    g.fillStyle=tint;
    for(let i=0;i<42;i++)g.fillRect(x-R,cy-R*.8+i*R*.04,2*R,R*.04*(1-i/45));
    g.restore();
  }
  if(m.art==='glass'){
    gradient(.78*W,.35*H,.55*W,'#71ffe2aa');gradient(.25*W,.6*H,W*.48,'#893bf0aa');
    rounded(g,32,30,W-64,H-60,38);g.fillStyle='#0616235a';g.fill();
    g.lineWidth=2;g.strokeStyle='#ffffff61';g.stroke();
  }
  if(m.art==='paper'||m.art==='poster'){
    g.save();g.globalAlpha=.17;g.fillStyle=tint;g.translate(W*.22,H*.45);
    for(let i=0;i<36;i++){g.rotate(Math.PI/18);g.fillRect(R*.32,0,R*.64,R*.023);}
    g.restore();
  }
}
const qrCache=new Map();
function drawQr(g,url,w,h){
  if(!qrCache.has(url)){
    const qr=qrcode(0,'M');qr.addData(url);qr.make();
    if(qrCache.size>8)qrCache.clear();
    qrCache.set(url,qr);
  }
  // Align QR modules to whole device pixels so the edges stay sharp at any export size.
  const qr=qrCache.get(url),n=qr.getModuleCount(),size=Math.min(w,h);
  const {a,e,f}=g.getTransform(),step=size*a/(n+8);
  const s=step>=1?Math.floor(step):step;
  g.setTransform(1,0,0,1,Math.round(e+(w*a-s*(n+8))/2),Math.round(f+(h*a-s*(n+8))/2));
  g.fillStyle='#fff';g.fillRect(0,0,(n+8)*s,(n+8)*s);g.fillStyle='#000';
  for(let j=0;j<n;j++)for(let i=0;i<n;i++)if(qr.isDark(j,i))g.fillRect((i+4)*s,(j+4)*s,s,s);
}
function typeset(g,text,width,size,font,weight,align,spacing){
  g.font=weight+' '+size+'px '+font;
  g.textAlign=align;g.textBaseline='middle';
  if('letterSpacing' in g)g.letterSpacing=spacing+'px';
  const measured=g.measureText(text).width;
  if(measured>width)g.font=weight+' '+(size*width/measured)+'px '+font;
  g.fillText(text,align==='right'?width:align==='center'?width/2:0,0,width);
}
export function render(canvas,{model:m,assets,data,logo},selection){
  const g=canvas.getContext('2d'),W=1600,H=W*canvas.height/canvas.width;
  g.clearRect(0,0,canvas.width,canvas.height);
  g.save();g.scale(canvas.width/W,canvas.width/W);
  g.imageSmoothingQuality='high';
  rounded(g,0,0,W,H,m.radius);g.clip();
  const angle=m.angle*Math.PI/180,x=Math.cos(angle)*W/2,y=Math.sin(angle)*H/2;
  const bg=g.createLinearGradient(W/2-x,H/2-y,W/2+x,H/2+y);
  bg.addColorStop(0,m.start);bg.addColorStop(1,m.end);
  g.fillStyle=bg;g.fillRect(0,0,W,H);
  const back=assets.get(m.background.asset)?.img;
  if(!back)art(g,m,W,H);
  else{
    g.save();g.globalAlpha=m.background.opacity/100;
    drawImage(g,back,m.background,W,H,m.background.contain);
    g.restore();
  }
  if(m.shade){
    const shade=g.createLinearGradient(0,0,W,0);
    const reverse=m.layers.find(l=>l.id==='title').x>.4;
    shade.addColorStop(reverse?1:0,'rgba(0,0,0,'+m.shade/100+')');
    shade.addColorStop(reverse?0:1,'rgba(0,0,0,'+m.shade/260+')');
    g.fillStyle=shade;g.fillRect(0,0,W,H);
  }
  for(const l of m.layers){
    if(!l.show||data.values[l.id]==='—'&&l.id!=='percent')continue;
    const w=W*l.w,h=H*l.h;
    g.save();g.translate(l.x*W,l.y*H);g.globalAlpha=l.opacity/100;
    if(l.id==='qr')drawQr(g,data.href,w,h);
    else if(l.asset||l.id==='avatar'){
      const img=assets.get(l.asset)?.img??logo;
      if(l.id==='avatar'){
        const s=Math.min(w,h);
        g.translate((w-s)/2,(h-s)/2);
        rounded(g,0,0,s,s,s*.28);g.clip();
        if(img)drawImage(g,img,l,s,s);
        else{g.fillStyle=m.accent;g.fillRect(0,0,s,s);g.translate(0,s/2);g.fillStyle=m.ink==='#11182b'?'#ffffff':'#080c0e';typeset(g,data.values.ticker.slice(1,3),s,s*.49,'Arial',800,'center',0);}
      }else if(img)drawImage(g,img,l,w,h,l.contain);
    }else{
      const pending=l.id==='percent'&&data.values.percent==='—';
      const isStat=!['title','ticker','identity'].includes(l.id)&&l.text==null;
      const font=fontFamilies[l.font||m.font],value=pending?'Basis unknown':l.text??data.values[l.id];
      g.shadowBlur=m.shadow*canvas.width/W;g.shadowColor='#0009';
      g.fillStyle=l.color||(l.accent?(data.negative&&['percent','total'].includes(l.id)?'#ff716e':m.accent):m.ink);
      if(isStat){
        g.save();g.translate(0,h*.155);g.globalAlpha*=.82;g.fillStyle=l.color||m.ink;
        const scope=data.partial?'Tracked ':'';
        const caption=pending?'P&L':data.estimated?{total:'Open P&L',percent:'Estimated open return'}[l.id]:
          data.openOnly?{total:scope+'Open P&L',percent:scope+'Open return',balance:scope+'Tokens held',
            entry:scope+'Average entry',value:scope+'Position value',unrealized:scope+'Unrealized P&L'}[l.id]:null;
        typeset(g,(l.label||caption||labels[l.id]).toUpperCase(),w,Math.min(25,h*.26),fontFamilies.Sans,600,l.align,1.6);
        g.restore();
      }
      g.translate(0,h*(isStat?.656:.5));
      typeset(g,value,w,Math.min(pending?60:l.size,h*(isStat?.64:.95)),font,l.weight,l.align,l.spacing??m.spacing);
    }
    g.restore();
  }
  // Keep the snapshot basis visible even if every informational layer is hidden.
  const footer=H*.062;
  g.fillStyle='#020609b5';g.fillRect(0,H-footer,W,footer);
  g.save();g.translate(52,H-footer/2);g.fillStyle='#ffffff';
  typeset(g,'ELPIDA   /   '+data.network,460,Math.min(28,footer*.43),fontFamilies.Sans,700,'left',1);
  g.translate(480,0);
  typeset(g,data.note+'    /    '+data.date,W-584,Math.min(25,footer*.41),fontFamilies.Sans,500,'right',0);
  g.restore();
  if(m.border){rounded(g,0,0,W,H,m.radius);g.strokeStyle=m.accent;g.globalAlpha=.66;g.lineWidth=m.border*2;g.stroke();}
  g.restore();
  const l=m.layers.find(l=>l.show&&l.id===selection);
  if(l){
    g.save();g.strokeStyle='#ffffff';g.fillStyle='#aaff42';
    const x=l.x*canvas.width,y=l.y*canvas.height,w=l.w*canvas.width,h=l.h*canvas.height;
    const s=canvas.width/Math.max(canvas.clientWidth,240);
    g.lineWidth=1.3*s;g.setLineDash([4*s,4*s]);g.strokeRect(x,y,w,h);
    g.setLineDash([]);
    for(const dx of [0,w])for(const dy of [0,h]){g.beginPath();g.arc(x+dx,y+dy,5*s,0,Math.PI*2);g.fill();g.stroke();}
    g.restore();
  }
}
