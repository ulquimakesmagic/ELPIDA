// Share a position as a 4K card or a short video (Malik, 21 Dec 2026: "new designs … much much more better 4k designs …
// capable of making pnl unto short videos … both live site and bot"). The scene comes from pnl-scene.mjs, the same one
// the Telegram and Discord bots draw, so a card looks the same wherever it is made. The layered PnL Studio stays one
// tap away for anyone who wants to design their own.
import {h,artworkVariantUrl,safeImage,short} from './ui.mjs';
import {bindPosition} from './pnl-data.mjs';
// The PnL Studio loads only when someone opens it.
const openStudio=input=>import('./pnl-editor.mjs').then(m=>m.openStudio(input));
import {chainIconFile,SCENE_THEMES,FONT,VIDEO,backgroundSvg,sceneOps,sceneSize,lookOf,nextTheme,themeOf,glyphRun,drift,designSize} from './pnl-scene.mjs';

const LOOK_KEY='elpida.pnlLook';
export function savedLook(storage=globalThis.localStorage){try{return lookOf(JSON.parse(storage?.getItem(LOOK_KEY)??'{}'));}catch{return lookOf({});}}
export function saveLook(look,storage=globalThis.localStorage){try{storage?.setItem(LOOK_KEY,JSON.stringify(lookOf(look)));}catch{}}

/** The card's figures from a position, or null when they cannot be shown in dollars. */
export function shareCard(input,data,now=new Date()){
  const n=data.numbers;
  if(!data.known||!n?.usd||n.pnl==null)return null;
  const {token,network}=input;
  return {symbol:token.symbol,name:token.name||'',chain:network.name||network.key,test:!network.mainnet,pnlUsd:n.pnl,pnlPct:n.pct,
    boughtUsd:n.bought,soldUsd:n.sold,holdUsd:n.hold,user:input.identity||data.values.identity||short(input.wallet),
    date:now.toUTCString().slice(5,22)+' UTC'};
}

/* ---------- canvas renderer: the twin of opsToSvg in pnl-scene.mjs ---------- */

const align={start:'left',middle:'center',end:'right'};
// A glow is the blurred shadow of a copy drawn far off the canvas, so only the soft light lands on the card.
function glowing(g,k,blur,color,draw){
  if(!blur)return;
  g.save();g.shadowColor=color;g.shadowBlur=blur*2*k;g.shadowOffsetX=20000*k;g.translate(-20000,0);draw();g.restore();
}
export function drawScene(g,{W,H,ops},{width,height,images={}}){
  const k=width/W;
  g.save();g.scale(k,height/H);
  for(const o of ops){
    if(o.o===0)continue;
    g.save();g.globalAlpha=Math.max(0,Math.min(1,o.o??1));
    if(o.t==='shade'){
      const gr=o.dir==='x'?g.createLinearGradient(0,0,W,0):g.createLinearGradient(0,0,0,H);
      for(const [at,a] of o.stops)gr.addColorStop(at,`rgba(4,5,11,${a})`);
      g.globalAlpha=1;g.fillStyle=gr;g.fillRect(0,0,W,H);
    }else if(o.t==='rect'){
      g.beginPath();g.roundRect(o.x,o.y,o.w,o.h,o.r??0);g.fillStyle=o.fill;g.fill();
      if(o.stroke){g.globalAlpha=Math.max(0,Math.min(1,o.so??1));g.strokeStyle=o.stroke;g.lineWidth=o.sw??1;g.stroke();}
    }else if(o.t==='circle'){
      if(o.glow){
        const r=o.r+o.glow*2.2,gr=g.createRadialGradient(o.cx,o.cy,0,o.cx,o.cy,r),c=o.glowColor??o.fill;
        gr.addColorStop(0,c+'8c');gr.addColorStop(1,c+'00');g.fillStyle=gr;g.beginPath();g.arc(o.cx,o.cy,r,0,Math.PI*2);g.fill();
      }
      g.fillStyle=o.fill;g.beginPath();g.arc(o.cx,o.cy,o.r,0,Math.PI*2);g.fill();
    }else if(o.t==='path'){
      const p=new Path2D(o.d),draw=()=>{g.save();g.translate(o.x,o.y);g.scale(o.k,o.k);g.fillStyle=o.fill;g.fill(p);g.restore();};
      glowing(g,k,o.glow,o.glowColor??o.fill,draw);draw();
    }else if(o.t==='text'){
      g.font=`${o.w??400} ${o.s}px ${FONT}`;g.textAlign=align[o.a??'start'];g.textBaseline='alphabetic';
      if('letterSpacing' in g)g.letterSpacing=(o.ls??0)+'px';
      glowing(g,k,o.glow,o.glowColor??o.fill,()=>{g.fillStyle=o.glowColor??o.fill;g.fillText(o.text,o.x,o.y);});
      g.fillStyle=o.fill;g.fillText(o.text,o.x,o.y);
    }else if(o.t==='glyphs'){
      const {glyphs}=glyphRun(o.text,o.x,o.y,o.h);
      const strokeAll=(color,sw)=>{for(const q of glyphs){g.save();g.translate(q.x,q.y);g.scale(q.k,q.k);g.strokeStyle=color;g.lineWidth=sw;g.lineCap='round';g.lineJoin='round';g.stroke(new Path2D(q.d));g.restore();}};
      glowing(g,k,o.glow,o.glowColor,()=>strokeAll(o.glowColor,o.sw*1.6));
      strokeAll(o.stroke,o.sw);
      if(o.core){g.globalAlpha*=.7;strokeAll('#ffffff',o.sw*.32);}
    }else if(o.t==='image'){
      const cx=o.x+o.w/2,cy=o.y+o.h/2,r=o.w/2,img=images[o.key];
      g.save();g.beginPath();g.arc(cx,cy,r,0,Math.PI*2);g.clip();
      if(img&&!o.ring){g.restore();g.save();g.drawImage(img,o.x,o.y,o.w,o.h);}
      else if(img){const s=Math.max(o.w/img.naturalWidth,o.h/img.naturalHeight);g.drawImage(img,cx-img.naturalWidth*s/2,cy-img.naturalHeight*s/2,img.naturalWidth*s,img.naturalHeight*s);}
      else{g.fillStyle=o.ring;g.fillRect(o.x,o.y,o.w,o.h);g.fillStyle='#0a0a12';g.font=`800 ${r*.85}px ${FONT}`;g.textAlign='center';g.fillText(o.fallback,cx,cy+r*.3);}
      g.restore();if(o.ring){g.beginPath();g.arc(cx,cy,r,0,Math.PI*2);g.strokeStyle=o.ring;g.lineWidth=4;g.stroke();}
    }
    g.restore();
  }
  g.restore();
}

/** The artwork as an image, decoded once per theme, shape and size. */
const backgrounds=new Map();
export function backgroundImage(theme,portrait,width,bleed=0){
  const key=[theme,portrait,width,bleed].join('|');
  if(!backgrounds.has(key)){
    if(backgrounds.size>12)backgrounds.clear();
    const {height}=sceneSize(portrait,portrait?width*16/9:width);
    const svg=backgroundSvg(theme,{portrait,width,height,bleed});
    backgrounds.set(key,new Promise((resolve,reject)=>{const img=new Image();img.onload=()=>resolve(img);img.onerror=()=>reject(Error('This browser could not draw the artwork.'));img.src='data:image/svg+xml;charset=utf-8,'+encodeURIComponent(svg);}));
  }
  return backgrounds.get(key);
}

/** One frame (or the finished card when time is null) on a canvas of the card's size. */
export async function paintCard(canvas,card,look,{time=null,images={},bleed=0,backdrop=null}={}){
  const L=lookOf(look),g=canvas.getContext('2d');
  if(!g)throw Error('This device cannot draw a card this large. Try the preview size.');
  g.save();g.fillStyle='#000';g.fillRect(0,0,canvas.width,canvas.height);
  // The person's own clip or photo behind the card (Malik, 22 Dec 2026: "make it possible for users to add short
  // videos"), cropped to fill; a photo drifts like the artwork, a clip plays as it is.
  if(backdrop){
    const w0=backdrop.videoWidth||backdrop.naturalWidth||1,h0=backdrop.videoHeight||backdrop.naturalHeight||1,d=backdrop.videoWidth?drift(null):drift(time);
    const s=Math.max(canvas.width/w0,canvas.height/h0)*(bleed&&!backdrop.videoWidth?(1+2*bleed)/d.scale:1),w=w0*s,hh=h0*s;
    g.drawImage(backdrop,(canvas.width-w)/2-(w-canvas.width)/2*d.dx,(canvas.height-hh)/2-(hh-canvas.height)/2*d.dy,w,hh);g.restore();
    drawScene(g,sceneOps(card,L,time),{width:canvas.width,height:canvas.height,images});return;
  }
  const bg=await backgroundImage(L.theme,L.portrait,canvas.width,bleed),d=drift(time);
  // With bleed the artwork is larger than the card: move and zoom it as the video plays.
  const bw=canvas.width*(1+2*bleed),bh=canvas.height*(1+2*bleed),z=bleed?1/d.scale:1;
  const w=bw*z,hh=bh*z,x=(canvas.width-w)/2-(w-canvas.width)/2*d.dx,y=(canvas.height-hh)/2-(hh-canvas.height)/2*d.dy;
  g.drawImage(bg,x,y,w,hh);g.restore();
  drawScene(g,sceneOps(card,L,time),{width:canvas.width,height:canvas.height,images});
}

/** The best video type this browser can record: MP4 where offered, else WebM. */
export function videoType(Recorder=globalThis.MediaRecorder){
  if(!Recorder?.isTypeSupported)return null;
  return ['video/mp4;codecs=avc1.640028','video/mp4','video/webm;codecs=vp9','video/webm'].find(t=>Recorder.isTypeSupported(t))??null;
}

/** Records the video in real time from a canvas: six seconds, or the length of the person's clip up to ten. */
export async function recordVideo(card,look,{images={},edge=1920,backdrop=null,onProgress=()=>{}}={}){
  const type=videoType();
  if(!type)throw Error('This browser cannot record video. Try Chrome, Edge or Safari, or save the picture.');
  const L=lookOf(look),canvas=Object.assign(document.createElement('canvas'),sceneSize(L.portrait,edge));
  const clip=backdrop?.videoWidth?backdrop:null,seconds=clip?Math.min(10,Math.max(VIDEO.seconds,Math.round(clip.duration)||VIDEO.seconds)):VIDEO.seconds;
  if(clip){clip.loop=true;clip.currentTime=0;await clip.play().catch(()=>{});}
  await paintCard(canvas,card,L,{time:0,images,bleed:.05,backdrop});
  const stream=canvas.captureStream(VIDEO.fps);
  // The clip's own sound goes into the video where the browser allows it.
  let audio=null;
  if(clip){try{audio=new AudioContext();const src=audio.createMediaElementSource(clip),out=audio.createMediaStreamDestination();src.connect(out);out.stream.getAudioTracks().forEach(t=>stream.addTrack(t));}catch{audio=null;}}
  const rec=new MediaRecorder(stream,{mimeType:type,videoBitsPerSecond:12_000_000}),chunks=[];
  rec.ondataavailable=e=>{if(e.data.size)chunks.push(e.data);};
  const stopped=new Promise(resolve=>{rec.onstop=resolve;});
  rec.start(250);
  const start=performance.now();
  await new Promise((resolve,reject)=>{
    const step=async()=>{
      const time=(performance.now()-start)/1000;
      if(time>=seconds){resolve();return;}
      try{await paintCard(canvas,card,L,{time,images,bleed:.05,backdrop});}catch(e){reject(e);return;}
      onProgress(time/seconds);requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
  });
  rec.stop();await stopped;stream.getTracks().forEach(t=>t.stop());
  if(clip)clip.pause();audio?.close().catch(()=>{});
  return new Blob(chunks,{type:type.split(';')[0]});
}

const btn=(name,click,cls='')=>h('button'+cls,{type:'button',on:{click}},name);
function save(blob,name){
  const url=URL.createObjectURL(blob),a=document.createElement('a');
  a.download=name;a.href=url;a.click();setTimeout(()=>URL.revokeObjectURL(url),30000);
}
const toBlob=canvas=>new Promise((resolve,reject)=>canvas.toBlob(b=>b?.size?resolve(b):reject(Error('Unable to save this card. Try again.')),'image/png'));

/** The share dialog. Falls back to the PnL Studio when the position has no dollar figures. */
export function openShare(input){
  const href=new URL(input.href,location.origin+'/').href;
  const data=bindPosition({...input,href}),card=shareCard(input,data);
  if(!card)return openStudio(input);
  let look=savedLook(),busy=false,backdrop=null,backdropUrl=null;
  const images={};
  const MAX_CLIP=50*1024*1024;
  const clipNote=h('p.small.muted');
  const picker=h('input',{type:'file',hidden:true,accept:'video/mp4,video/webm,video/quicktime,image/png,image/jpeg,image/webp','aria-label':'Your clip or photo',on:{change:async()=>{
    const f=picker.files?.[0];picker.value='';if(!f)return;
    if(f.size>MAX_CLIP){report('Choose a clip or photo up to 50 MB.');return;}
    clearBackdrop();
    try{
      if(f.type.startsWith('video/')){
        backdropUrl=URL.createObjectURL(f);
        const v=document.createElement('video');v.muted=false;v.playsInline=true;v.preload='auto';v.src=backdropUrl;
        await new Promise((resolve,reject)=>{v.onloadeddata=resolve;v.onerror=()=>reject(Error('This browser cannot play that clip. Try an MP4.'));});
        backdrop=v;clipNote.textContent=`Your clip: ${Math.round(v.duration)||'?'} s. Videos use up to 10 seconds of it, and a shorter clip repeats.`;
      }else{
        const url=await new Promise((resolve,reject)=>{const r=new FileReader();r.onload=()=>resolve(r.result);r.onerror=()=>reject(Error('Unable to read that photo.'));r.readAsDataURL(f);});
        const img=new Image();await new Promise((resolve,reject)=>{img.onload=resolve;img.onerror=()=>reject(Error('Choose a PNG, JPG or WebP photo.'));img.src=url;});
        backdrop=img;clipNote.textContent='Your photo is behind the card.';
      }
      paint();
    }catch(e){clearBackdrop();report(e.message);}
  }}});
  function clearBackdrop(){backdrop?.pause?.();backdrop=null;if(backdropUrl)URL.revokeObjectURL(backdropUrl);backdropUrl=null;clipNote.textContent='';}
  const dialog=h('dialog.pnl-studio.pnl-share',{'aria-label':'Share your PnL'});
  const preview=h('canvas.ps-preview',{'aria-label':'Your PnL card'});
  const status=h('p.pn-status',{role:'status'});
  const report=t=>{status.textContent=t;};
  const artName=h('strong.ps-art');
  const toggle=(key,label)=>{const el=h('input',{type:'checkbox',checked:look[key],on:{change:()=>{look={...look,[key]:el.checked};changed();}}});return h('label',el,' '+label);};
  const nameInput=h('input',{type:'text',value:card.user??'',maxLength:24,placeholder:'Name on the card','aria-label':'Name on the card',on:{input:()=>{card.user=nameInput.value.trim()||null;paint();}}});
  const busyWrap=fn=>async()=>{if(busy)return;busy=true;try{await fn();}catch(e){report(e.message||'Unable to finish. Please try again.');}finally{busy=false;}};
  async function paint(){
    const size=sceneSize(look.portrait,1600);
    Object.assign(preview,size);preview.style.setProperty('--ratio',size.width/size.height);
    artName.textContent=themeOf(look.theme).name;
    try{await paintCard(preview,card,look,{images,backdrop});}catch(e){report(e.message);}
  }
  function changed(){saveLook(look);paint();}
  const pickArt=theme=>{clearBackdrop();look={...look,theme};changed();};
  const save4k=btn('Save 4K picture',busyWrap(async()=>{
    report('Drawing your 4K card…');
    const canvas=Object.assign(document.createElement('canvas'),sceneSize(look.portrait,3840));
    await paintCard(canvas,card,look,{images,backdrop});
    save(await toBlob(canvas),`elpida-pnl-${String(card.symbol).replace(/[^A-Za-z0-9]/g,'').slice(0,12)||'token'}-${canvas.width}x${canvas.height}.png`);
    report(`Saved ${canvas.width} × ${canvas.height}.`);
  }),'.pn-primary');
  const copy=navigator.clipboard?.write?btn('Copy picture',busyWrap(async()=>{
    const canvas=Object.assign(document.createElement('canvas'),sceneSize(look.portrait,1920));
    await paintCard(canvas,card,look,{images,backdrop});
    await navigator.clipboard.write([new ClipboardItem({'image/png':toBlob(canvas)})]);report('Copied.');
  })):null;
  const video=btn('Record video',busyWrap(async()=>{
    report('Recording a 6-second video. Keep this tab open…');
    const blob=await recordVideo(card,look,{images,backdrop,onProgress:p=>report(`Recording… ${Math.round(p*100)}%`)});
    save(blob,`elpida-pnl-${String(card.symbol).replace(/[^A-Za-z0-9]/g,'').slice(0,12)||'token'}.${blob.type.includes('mp4')?'mp4':'webm'}`);
    report(blob.type.includes('mp4')?'Saved the MP4 video.':'Saved the video as WebM, the format this browser records.');
  }));
  dialog.append(
    h('header.pn-top',h('h2',h('span.pn-mark','✦'),' Share your PnL'),h('div.pn-row',btn('Design my own',()=>{dialog.close();openStudio(input);}),btn('Close',()=>dialog.close()))),
    h('div.ps-body',h('div.ps-stage',preview),
      h('aside.ps-panel',
        h('h3','Artwork'),h('div.pn-row.ps-arts',btn('◀',()=>pickArt(nextTheme(look.theme,-1))),artName,btn('▶',()=>pickArt(nextTheme(look.theme,1)))),
        h('div.ps-swatches',SCENE_THEMES.map(t=>h('button.ps-swatch',{type:'button',title:t.name,'aria-label':t.name,'data-theme':t.key,on:{click:()=>pickArt(t.key)}},t.name))),
        h('h3','Background'),h('div.pn-row',btn('Elpida artwork',()=>{clearBackdrop();paint();}),btn('My clip or photo',()=>picker.click()),picker),clipNote,
        h('h3','Look'),h('div.ps-toggles',toggle('glow','Neon glow'),toggle('overlay','Dark shade'),toggle('portrait','Portrait'),toggle('name','Show name')),
        h('h3','Name'),nameInput,
        h('h3','Save'),h('div.pn-row',save4k,copy,video),status,
        h('p.pn-note',`${data.note}. Figures are a snapshot of your indexed trades.`))));
  document.body.append(dialog);
  dialog.addEventListener('close',()=>{clearBackdrop();dialog.remove();});
  dialog.showModal();
  const chainFile=chainIconFile(input.network.key);
  if(chainFile){const img=new Image();img.onload=()=>{images.chain=img;card.chainIcon=true;paint();};img.src='/assets/chains/'+chainFile;}
  const src=safeImage(input.token.metadata?.image??input.token.image??'');
  if(src){const img=new Image();img.crossOrigin='anonymous';img.referrerPolicy='no-referrer';img.onload=()=>{images.icon=img;paint();};img.src=artworkVariantUrl(src,512);}
  paint();
  return dialog;
}
export {designSize};
