import {clamp} from './pnl-layers.mjs';
import {aspect} from './pnl-templates.mjs';

export async function decodeImage(file){
  if(!file||file.size>16*1024*1024)throw Error('Choose an image up to 16 MB.');
  const b=new Uint8Array(await file.slice(0,12).arrayBuffer());
  const type=String.fromCharCode(...b);
  if(!(b[0]===255&&b[1]===216&&b[2]===255||type.startsWith('\x89PNG\r\n\x1a\n')||
      type.startsWith('RIFF')&&type.endsWith('WEBP')))throw Error('Choose a JPG, PNG or WebP image.');
  const bitmap=await createImageBitmap(file);
  if(bitmap.width*bitmap.height>48000000){bitmap.close();throw Error('Choose an image under 48 megapixels.');}
  return bitmap;
}
export function drawImage(g,img,l,w,h,fit=false){
  g.save();
  g.beginPath();g.rect(0,0,w,h);g.clip();
  g.translate(w/2,h/2);
  const angle=l.rotation*Math.PI/180,c=Math.abs(Math.cos(angle)),s=Math.abs(Math.sin(angle));
  const scale=(fit?Math.min(w/(img.width*c+img.height*s),h/(img.height*c+img.width*s)):
    Math.max((w*c+h*s)/img.width,(h*c+w*s)/img.height))*l.zoom;
  const iw=img.width*scale,ih=img.height*scale;
  g.rotate(angle);
  g.translate(l.panX*(Math.abs(iw-w*c-h*s)/2),l.panY*(Math.abs(ih-h*c-w*s)/2));
  if(l.blur||l.brightness!==100||l.contrast!==100)
    g.filter='brightness('+l.brightness+'%) contrast('+l.contrast+'%) blur('+l.blur*w/1200+'px)';
  g.drawImage(img,-iw/2,-ih/2,iw,ih);
  g.restore();
}

// Sample the actual crop. Edge density and luminance variation estimate detail.
// Add a strong penalty around faces when the browser exposes a local detector.
export async function compose(model,img){
  const ratio=aspect(model.ratio),w=128,h=Math.round(w/ratio);
  const canvas=document.createElement('canvas');canvas.width=w;canvas.height=h;
  const g=canvas.getContext('2d',{willReadFrequently:true});
  g.fillStyle=model.start;g.fillRect(0,0,w,h);
  drawImage(g,img,model.background,w,h,model.background.contain);
  const bytes=g.getImageData(0,0,w,h).data;
  const lum=Array.from({length:w*h},(_,i)=>(bytes[i*4]*.2126+bytes[i*4+1]*.7152+bytes[i*4+2]*.0722)/255);
  let faces=[];
  try{if(globalThis.FaceDetector)faces=(await new FaceDetector({fastMode:true}).detect(canvas)).map(f=>f.boundingBox);}catch{}
  function score([x,y,b,d]){
    let sum=0,squares=0,edges=0,n=0;
    for(let j=Math.floor(y*h);j<(y+d)*h;j++)for(let i=Math.floor(x*w);i<(x+b)*w;i++){
      const k=j*w+i,v=lum[k];
      edges+=Math.abs(v-lum[k-1])+Math.abs(v-lum[k-w]);sum+=v;squares+=v*v;n++;
    }
    const face=faces.some(r=>r.right>x*w&&r.x<(x+b)*w&&r.bottom>y*h&&r.y<(y+d)*h);
    return {area:[x,y,b,d],light:sum/n,score:edges/n*2+Math.sqrt(Math.max(0,squares/n-(sum/n)**2))+(face?10:0)};
  }
  const choices=ratio>1?[[.05,.06,.54,.82],[.41,.06,.54,.82]]:[[.05,.05,.9,.62],[.05,.29,.9,.62]];
  const {area:[x,y,b,d],light,score:busy}=choices.map(score).sort((a,b)=>a.score-b.score)[0];
  model.ink=light>.67?'#080b12':'#ffffff';
  model.accent=light>.67?'#01432b':'#c2ff66';
  model.shade=light>.67?0:clamp(22+Math.round(busy*80),22,68);
  model.shadow=10;
  let idx=0;
  const cols=ratio>1?3:2;
  for(const l of model.layers){
    if(l.id.startsWith('image-')||l.id.startsWith('text-'))continue;
    const hero=l.id==='percent'||l.id==='price'&&l.accent;
    const set=(left,top,width,height)=>Object.assign(l,{x:x+left*b,y:y+top*d,w:width*b,h:height*d,align:'left',color:''});
    if(l.id==='avatar')set(0,0,.14,.15);
    else if(l.id==='title')set(.17,0,.59,.09);
    else if(l.id==='ticker')set(.17,.09,.58,.06);
    else if(l.id==='identity')set(0,.17,.76,.06);
    else if(l.id==='qr')set(.79,0,.21,.225);
    else if(hero)set(0,.25,1,.22);
    else if(l.id==='total')set(0,.49,.95,.12);
    else{
      const step=.36/Math.ceil(7/cols);
      set((idx%cols)/cols,.64+Math.floor(idx/cols)*step,1/cols-.018,step*.92);idx++;
    }
  }
}
