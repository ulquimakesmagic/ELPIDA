import { promptPanel } from './studio-prompts.mjs';
import { h } from './ui.mjs';

const colors = { Lime:['#b9ff50','#092e25'], Tide:['#76edf2','#14204b'], Ember:['#ffb966','#491630'], Iris:['#d9aeff','#27145a'] };
function art(canvas, data, banner) {
  const g=canvas.getContext('2d'), [bright,dark]=colors[data.theme], w=canvas.width, height=canvas.height;
  const bg=g.createLinearGradient(0,0,w,height);
  bg.addColorStop(0,dark); bg.addColorStop(1,'#080a12');
  g.fillStyle=bg; g.fillRect(0,0,w,height);
  const x=banner ? w*.802 : w/2, y=height/2;
  g.save(); g.translate(x,y);
  g.strokeStyle=bright; g.lineWidth=2;
  for(let i=0;i<31;i++) {
    g.globalAlpha=.5-i*.015;
    g.beginPath();g.ellipse(0,0,height*(.41+i*.028),height*(.32+i*.025),i*.08,0,2*Math.PI);g.stroke();
  }
  g.restore();
  if (data.image) {
    const size=banner ? height*.72 : height;
    const s=Math.min(size/data.image.width,size/data.image.height);
    const iw=data.image.width*s, ih=data.image.height*s;
    g.drawImage(data.image,x-iw/2,y-ih/2,iw,ih);
  } else {
    g.fillStyle=bright; g.beginPath(); g.arc(x,y,height*.32,0,2*Math.PI); g.fill();
    g.fillStyle=dark; g.textAlign='center'; g.textBaseline='middle'; g.font='900 '+height*.32+'px Arial';
    g.fillText(data.symbol.slice(0,2)||'E',x,y+height*.015,height*.48);
  }
  if (banner) {
    g.textAlign='left';g.textBaseline='middle';
    g.fillStyle=bright;g.font='bold 45px Arial';g.fillText('$'+data.symbol,80,126,850);
    g.fillStyle='white';g.font='bold 112px Arial';g.fillText(data.name,76,240,830);
    g.font='38px Arial';g.fillText(data.caption,80,355,830);
  }
}
export function studio() {
  const image=h('canvas',{width:1024,height:1024,'aria-label':'Square icon preview'});
  const banner=h('canvas',{width:1500,height:500,'aria-label':'Wide banner preview'});
  const status=h('p.hint',{role:'status'});
  const input=(label,max,placeholder)=>h('input.input',{'aria-label':label,maxLength:max,placeholder,on:{input:draw}});
  const name=input('Token name',40,'Morning Garden'), symbol=input('Ticker',10,'GARDEN'), caption=input('Banner caption',65,'Your community tagline');
  const theme=h('select.input',{on:{change:draw}},...Object.keys(colors).map(t=>h('option',t)));
  const description=h('textarea.input',{rows:4,maxLength:1000,placeholder:'Who is this project for?'});
  const file=h('input.input',{type:'file',accept:'image/png,image/jpeg,image/webp'});
  let bitmap, revision=0, generatedIcon, generatedBanner;
  const generator=promptPanel((kind,value)=>{
    if(kind==='description')description.value=value;
    else if(kind==='banner')generatedBanner=value;
    else {revision++;generatedIcon=value;file.value='';bitmap?.close();bitmap=null;}
    draw();
  });
  file.onchange=async()=>{
    const f=file.files[0], rev=++revision;
    if (!f) return;
    try {
      if (!['image/png','image/jpeg','image/webp'].includes(f.type) || f.size>5242880) throw Error();
      const img=await createImageBitmap(f);
      if (rev!==revision) {img.close();return;}
      bitmap?.close();bitmap=img;generatedIcon=null;draw();
    } catch {status.textContent='Choose a PNG, JPEG or WebP up to 5 MB.';}
  };
  function draw() {
    symbol.value=symbol.value.toUpperCase().replace(/[^A-Z0-9]/g,'');
    const data={name:name.value.trim()||'Your token',symbol:symbol.value||'TOKEN',caption:caption.value,theme:theme.value,image:bitmap};
    if(generatedIcon){
      const g=image.getContext('2d');
      g.clearRect(0,0,image.width,image.height);
      g.drawImage(generatedIcon,0,0);
    }else art(image,data,false);
    if(generatedBanner)banner.getContext('2d').drawImage(generatedBanner,0,0);
    else art(banner,{...data,image:generatedIcon||bitmap},true);
    status.textContent='';
  }
  const button=(title,click)=>h('button.btn.btn-secondary',{type:'button',on:{click}},title);
  function download(canvas,kind) {
    const link=h('a',{download:(symbol.value||'elpida')+'-'+kind+'.png',href:canvas.toDataURL()});
    link.click();
  }
  function apply() {
    if(!symbol.value || !name.value.trim()){status.textContent='Enter a name and ticker to continue.';return;}
    const draft={name:name.value.trim(),symbol:symbol.value,description:description.value.trim(),
      image:image.toDataURL('image/webp',.92),banner:banner.toDataURL('image/webp',.92)};
    if (sessionStorage.getItem('elpida:launch-draft') && !confirm('Replace your existing launch draft with this design?')) return;
    try { sessionStorage.setItem('elpida:studio',JSON.stringify(draft)); location.hash='#/launch'; }
    catch { status.textContent='Browser storage is full. Download both images and attach them in Create.'; }
  }
  const field=(title,el)=>h('label.hub-field',title,el);
  draw();
  return {root:h('div.hub-pair',h('section.hub-box',h('h2','Identity'),
    field('Token name',name),field('Ticker',symbol),field('Palette',theme),field('Banner caption',caption),field('Custom artwork · optional',file),
    button('Use initials',()=>{revision++;bitmap?.close();bitmap=null;generatedIcon=null;file.value='';draw();}),
    field('Description',description),button('Draft from caption',()=>{
      if (!description.value || confirm('Replace the current description?')) description.value=(name.value||'Our community')+' ($'+(symbol.value||'TOKEN')+')'+(caption.value?' — '+caption.value:'.')+' Join the community and follow our project updates.';
    })),
    h('div.studio-main',h('section.hub-box',h('h2','Token preview'),h('div.studio-art',image,banner),
      h('p.hint','1024 × 1024 icon · 1500 × 500 banner'),
      h('div.hub-filters',button('Save icon',()=>download(image,'icon')),button('Save banner',()=>download(banner,'banner')),button('Use caption banner',()=>{generatedBanner=null;draw();})),
      h('p.hint','Continue opens a new launch draft with this artwork and clears previous launch settings. Review every field before you launch.'),
      h('button.btn.btn-accent',{on:{click:apply}},'Use in Create →'),status),generator.root)),
    dispose(){ generator.dispose();revision++;bitmap?.close(); }};
}
