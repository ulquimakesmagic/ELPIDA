// Only the explicit prompt leaves this tab. Never accept a provider URL from a draft or model.
const endpoint='https://openrouter.ai/api/v1/';
const palettes={
  mint:['#bcff70','#1a7149','#041d22'], gold:['#ffe684','#ea732f','#310f31'],
  ice:['#adffff','#217ce5','#08123c'], violet:['#f8b4ff','#9951ef','#1e0939'],
  rose:['#ffcad0','#fb4869','#260c27']
};
const motifs=['frog','cat','dog','moon','bolt','flower','star','rocket'];
const options={expectedOutputs:[{type:'text',languages:['en']}]};

export function idea(brief) {
  const s=brief.toLowerCase();
  const motif=motifs.find(k=>s.includes(k)) || (/shib|inu|puppy/.test(s)?'dog':/pepe/.test(s)?'frog':'star');
  const palette=/gold|orange|sunset|yellow|amber/.test(s)?'gold':/blue|ocean|ice|cyan/.test(s)?'ice':
    /purple|violet|lilac/.test(s)?'violet':/pink|rose|red/.test(s)?'rose':'mint';
  return {motif,palette,scene:/city|skyline|urban/.test(s)?'city':/mountain|peak|hill/.test(s)?'peaks':'orbit'};
}
export function parseDesign(text) {
  const data=JSON.parse(text.trim().replace(/^```(?:json)?\s*/i,'').replace(/\s*```$/,''));
  if(!motifs.includes(data?.motif)||!Object.hasOwn(palettes,data.palette)||!['orbit','city','peaks'].includes(data.scene))
    throw Error('Invalid design');
  return {motif:data.motif,palette:data.palette,scene:data.scene};
}
export function instructions(target,brief,raster) {
  const task=target==='description'?
    'Write a plain-text token description under 600 characters using only the brief. No unsupported facts, investment claims, links, hashtags or headings.':
    raster?'Design an original '+(target==='icon'?'square token icon, bold centered subject with safe margins':'3:1 wide token banner, with all important features in the center horizontal third')+'. No text, logos or watermarks.':
    'Choose the closest visual design for a token '+target+'. Return only one JSON object with exactly three string fields. motif must be one of '+motifs.join(', ')+'. palette must be one of '+Object.keys(palettes).join(', ')+'. scene must be orbit, city or peaks.';
  return task+'\nCreative brief follows.\n'+brief;
}
export async function localModel(prompt,signal) {
  const lm=globalThis.LanguageModel;
  if(!lm || await lm.availability(options)==='unavailable') throw Error('unsupported');
  const session=await lm.create({...options,signal});
  try { return await session.prompt(prompt,{signal}); }
  finally {session.destroy();}
}
export async function requestModel({key,model,prompt,raster,signal}) {
  if(!/^sk-or-[a-zA-Z0-9_-]{12,256}$/.test(key)||!/^[-.\w]+\/[-.:\w]+$/.test(model)) throw Error('config');
  const payload=raster?{model,prompt,n:1}:{model,messages:[{role:'user',content:prompt}],max_tokens:500};
  const response=await fetch(endpoint+(raster?'images':'chat/completions'),{
    method:'POST',credentials:'omit',redirect:'error',cache:'no-store',referrerPolicy:'no-referrer',signal,
    headers:{Authorization:'Bearer '+key,'Content-Type':'application/json'},body:JSON.stringify(payload)
  });
  if(!response.ok) throw Error(String(response.status));
  const limit=raster?16777216:65536;
  const stream=response.body.getReader(),decoder=new TextDecoder();
  let total=0,text='';
  while(true) {
    const {done,value}=await stream.read();
    if(done)break;
    total+=value.byteLength;
    if(total>limit){await stream.cancel();throw Error('large');}
    text+=decoder.decode(value,{stream:true});
  }
  const data=JSON.parse(text+decoder.decode());
  const result=raster?data.data?.[0]?.b64_json:data.choices?.[0]?.message?.content;
  if(typeof result!=='string'||!result.trim()||result.includes(key)) throw Error('empty');
  if(!raster)return result.trim();
  const bytes=Uint8Array.from(atob(result),c=>c.charCodeAt(0));
  const magic=String.fromCharCode(...bytes.subarray(0,12));
  if(!/^\x89PNG|^\xff\xd8\xff|^RIFF[\s\S]{4}WEBP/.test(magic))throw Error('format');
  return new Blob([bytes]);
}

// Render only fixed shapes and colors. No model-provided HTML, SVG, code or asset URLs.
export function paintDesign(canvas,{motif,palette,scene},seed) {
  const g=canvas.getContext('2d'),w=canvas.width,h=canvas.height;
  const [light,mid,dark]=palettes[palette];
  let n=seed;
  const random=()=>((n=Math.imul(n,1664525)+1013904223>>>0)/4294967296);
  const circle=(x,y,r,color)=>{g.fillStyle=color;g.beginPath();g.arc(x,y,r,0,Math.PI*2);g.fill();};
  const path=(d,color)=>{g.fillStyle=color;g.fill(new Path2D(d));};
  g.save();
  const sky=g.createRadialGradient(w/2,h*.55,0,w/2,h*.55,w*.65);
  sky.addColorStop(0,mid);sky.addColorStop(1,dark);
  g.fillStyle=sky;g.fillRect(0,0,w,h);
  for(let i=0;i<100;i++)circle(random()*w,random()*h,random()*h*.003,light+'88');
  if(scene==='orbit'){
    g.strokeStyle=light+'55';g.lineWidth=2;
    for(let i=0;i<14;i++){
      g.beginPath();g.ellipse(w/2,h/2,h*(.49+i*.085),h*(.28+i*.04),-.34,0,Math.PI*2);g.stroke();
    }
  }else{
    for(let layer=0;layer<2;layer++){
      g.fillStyle=dark+(layer?'eb':'88');
      const step=h*(scene==='city'?.075:.37);
      for(let x=0;x<w;x+=step){
        const y=h*(.43+random()*.35+layer*.15);
        if(scene==='city')g.fillRect(x,y,step+1,h-y);
        else {g.beginPath();g.moveTo(x-step,h);g.lineTo(x,y);g.lineTo(x+step,h);g.fill();}
      }
    }
  }
  g.translate(w/2,h/2);g.scale(h/500,h/500);
  circle(0,0,188,dark);circle(0,0,179,light);circle(0,0,168,dark);
  if(['frog','cat','dog'].includes(motif)){
    if(motif==='cat')path('M-117 0 L-112 -125 L-25 -72 H25 L112 -125 L117 0Z',light);
    if(motif==='dog')path('M-60 -82 Q-160 -120 -133 45 L-70 15 H70 L133 45 Q160 -120 60 -82Z',mid);
    for(const x of [-65,65])circle(x,-50,motif==='frog'?58:38,light);
    g.fillStyle=light;g.beginPath();g.ellipse(0,19,120,94,0,0,Math.PI*2);g.fill();
    for(const x of [-57,57]){
      const y=motif==='frog'?-47:-12;
      circle(x,y,24,dark);circle(x+7,y-7,7,'#fff');
    }
    if(motif!=='frog')path('M-21 18 Q0 9 21 18 Q0 56 -21 18',dark);
    g.strokeStyle=dark;g.lineWidth=10;g.lineCap='round';g.beginPath();
    g.moveTo(-51,46);g.quadraticCurveTo(0,89,51,46);g.stroke();
  }else if(motif==='moon'){circle(-12,5,116,light);circle(40,-32,100,dark);}
  else if(motif==='bolt')path('M35 -140 L-96 20 H-16 L-46 139 L101 -22 H14Z',light);
  else if(motif==='flower'){
    for(let i=0;i<8;i++){g.rotate(Math.PI/4);circle(0,85,43,light);}
    circle(0,0,55,mid);
  }else if(motif==='rocket'){
    g.rotate(.6);path('M-53 22 Q-120 44 -95 111 L-31 70 H31 L95 111 Q120 44 53 22Z',mid);
    path('M0 -137 Q78 -72 53 67 H-53 Q-78 -72 0 -137 M-25 78 H25 L0 138Z',light);circle(0,-36,29,dark);
  }else path('M0 -138 L35 -40 L137 -40 L56 23 L84 126 L0 62 L-84 126 L-56 23 L-137 -40 L-35 -40Z',light);
  g.restore();
}
