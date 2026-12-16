import {h,artworkVariantUrl,safeImage} from './ui.mjs';
import {bindPosition,labels,privateAmounts} from './pnl-data.mjs';
import {aspect,fontFamilies,preset,styles,ratios,saveTemplate,templateNames,loadTemplate,deleteTemplate} from './pnl-templates.mjs';
import {history,hit,bounds,clamp,reorder,imageSettings} from './pnl-layers.mjs';
import {compose,decodeImage} from './pnl-images.mjs';
import {render,art} from './pnl-render.mjs';
import {UHD,EXPORT_EDGES,edgeLabel,dimensions,encode,filename,pixels} from './pnl-output.mjs';
import {snapshot,download,copyImage,shareUrl} from './pnl-export.mjs';

const btn=(name,click,cls='')=>h('button'+cls,{type:'button',on:{click}},name);
const options=(items,value,change,label)=>h('select',{'aria-label':label,on:{change:e=>change(e.target.value)}},
  Object.entries(items).map(([key,text])=>h('option',{value:key,selected:String(value)===key},text)));
const group=(...nodes)=>h('div.pn-row',...nodes);
const field=(label,el)=>h('label.pn-field',h('span',label),el);
const title=l=>labels[l.id]??l.text?.slice(0,22)??'Artwork';
const fonts=Object.fromEntries(Object.keys(fontFamilies).map(f=>[f,f]));

export function openStudio(input){
  const {ctx,token,wallet,network}=input;
  const href=new URL(input.href,location.origin+'/').href;
  const data=bindPosition({...input,href});
  const assets=new Map();
  let model=preset(1,'16:9',data),logo=null,selected='',tab='Design',drag=null,frame=0,assetId=0;
  const stack=history(model),swatches=[];
  const scene=()=>({model,data,assets,logo});
  const dialog=h('dialog.pnl-studio',{'aria-label':'PnL card designer'});
  const status=h('p.pn-status',{role:'status'}),panel=h('div.pn-panel'),tabs=h('nav.pn-tabs',{'aria-label':'Design tools'});
  const canvas=h('canvas',{...dimensions(model.ratio),tabIndex:0,'aria-label':'Card preview. Select a layer and use arrow keys to move it.'});
  const stage=h('div.pn-stage',canvas);
  const undo=btn('Undo',()=>travel(-1)),redo=btn('Redo',()=>travel(1));
  const ratio=options(Object.fromEntries(Object.entries(ratios).map(([k,v])=>[v,k+' · '+v])),model.ratio,r=>{
    model.ratio=r;
    const layout=preset(model.index,r,data);
    for(const l of model.layers){
      const ref=layout.layers.find(x=>x.id===l.id);
      if(ref)Object.assign(l,{x:ref.x,y:ref.y,w:ref.w,h:ref.h});
    }
    commit();if(model.background.asset)auto();
  },'Aspect ratio');
  const preview=options({desktop:'Desktop',mobile:'Mobile'},'desktop',v=>{stage.dataset.preview=v;paint();},'Preview size');
  const quality=options(Object.fromEntries(EXPORT_EDGES.map(e=>[e,''])),UHD,()=>{report('');paint();},'Export long edge');
  const output=()=>snapshot(scene(),Number(quality.value));
  const nameToggle=h('input',{type:'checkbox',on:{change:()=>visibility(['identity'],nameToggle.checked)}});
  const amountToggle=h('input',{type:'checkbox',on:{change:()=>visibility(privateAmounts,amountToggle.checked)}});
  const coverage=data.partial?'Cost tracked for '+data.values.balance+' of '+Number(input.position.balance).toLocaleString('en-US',{maximumFractionDigits:2})+' tokens. ':'';
  const notice=h('p.pn-note',data.openOnly?coverage+input.position.reason+(data.partial?' Enter a full-position average cost below to estimate the entire holding.':''):data.known?'Total return includes realized and open P&L, divided by all indexed buys. Gas excluded.':
    (input.position?.reason||'No matching trade history for this balance.')+(Number(input.balance??input.position?.balance)>0?' Enter your average cost to estimate open P&L.':''));
  function visibility(ids,show){
    for(const l of model.layers)if(ids.includes(l.id))l.show=show;
    commit();
  }
  const report=text=>{status.textContent=text;};
  const attempt=fn=>async()=>{try{await fn();}catch(e){report(e.message||'Unable to finish. Please try again.');}};
  const shareFile=navigator.canShare?.({files:[new File([''],'position.png',{type:'image/png'})]})?
    btn('Share',attempt(async()=>{
      const image=output(),blob=await encode(image);
      await navigator.share({files:[new File([blob],filename(image),{type:'image/png'})]});
    })):null;
  const exports=group(quality,shareFile,btn('Save PNG',attempt(async()=>{
      const image=output();
      await download(image);
      report('Downloading '+pixels(image)+' PNG.');
    }),'.pn-primary'),
    btn('Copy image',attempt(async()=>{
      const image=output();
      await copyImage(image);
      report('Copied '+pixels(image)+' PNG.');
    })),
    btn('Copy card link',attempt(async()=>{
      const edge=Math.min(Number(quality.value),UHD),size=pixels(dimensions(model.ratio,edge));
      report('Encoding '+size+' card…');
      const url=shareUrl(scene(),edge);
      // Pass a promise to the clipboard during the original user gesture on Safari.
      if(globalThis.ClipboardItem&&navigator.clipboard?.write){
        await navigator.clipboard.write([new ClipboardItem({'text/plain':url.then(text=>new Blob([text],{type:'text/plain'}))})]);
      }else await navigator.clipboard.writeText(await url);
      report(size+' link copied. Some apps truncate long links. Use the PNG there.');
    })));
  const reset=()=>{model=preset(model.index,model.ratio,data);selected='';tab='Design';commit();};
  const manual=h('input',{type:'number',step:'any',min:0,placeholder:'Average cost per token','aria-label':'Average cost per token'});
  const basis=(!data.known||data.partial)&&Number(input.balance??input.position?.balance)>0?
    group(manual,btn('Apply '+(token.quoteSymbol||network.nativeSymbol||'quote')+' cost',()=>{
      const cost=manual.valueAsNumber;
      if(!(cost>0&&Number.isFinite(cost)))return report('Enter a positive average cost in the trading pair currency.');
      const next=bindPosition({...input,href,identity:data.values.identity,manualCost:cost});
      if(!next.estimated)return report('A current token price is required.');
      Object.assign(data,next);
      for(const l of model.layers)if(l.id==='entry'||l.id==='percent')l.show=true;
      notice.textContent='Estimated open P&L from your average cost. Excludes sales and gas. Only used for this card.';
      commit();
    })):null;
  dialog.append(h('header.pn-top',h('h2',h('span.pn-mark','✦'),' PnL Studio'),group(undo,redo,btn('Reset',reset),btn('Close',()=>dialog.close()))),
    h('div.pn-body',h('div.pn-left',group(ratio,preview,btn('Preview',()=>{selected='';paint();})),stage,
    group(h('label',nameToggle,' Show name'),h('label',amountToggle,' Show amounts')),notice,basis,exports,status),
    h('aside.pn-inspector',tabs,panel)));
  document.body.append(dialog);dialog.showModal();
  const dismiss=()=>dialog.close();
  window.addEventListener('hashchange',dismiss,{once:true});
  dialog.addEventListener('close',()=>{
    cancelAnimationFrame(frame);window.removeEventListener('hashchange',dismiss);dialog.remove();
    for(const a of assets.values())a.img.close();
  },{once:true});
  function paint(){
    if(frame||!dialog.open)return;
    frame=requestAnimationFrame(()=>{
      frame=0;
      // Drag with a smaller buffer, then repaint at the exact output size on release.
      const a=aspect(model.ratio),edge=drag?1600:Math.min(Number(quality.value),UHD);
      const {width:w,height}=dimensions(model.ratio,edge);
      if(canvas.width!==w||canvas.height!==height){canvas.width=w;canvas.height=height;}
      canvas.style.setProperty('--ratio',a);
      render(canvas,scene(),selected);
    });
  }
  function sync(){
    for(const opt of quality.options){
      const edge=Number(opt.value);
      opt.textContent=edgeLabel(edge)+pixels(dimensions(model.ratio,edge));
    }
    undo.disabled=!stack.canUndo;redo.disabled=!stack.canRedo;ratio.value=model.ratio;
    const amounts=model.layers.filter(l=>privateAmounts.includes(l.id));
    nameToggle.checked=model.layers.some(l=>l.id==='identity'&&l.show);
    amountToggle.checked=amounts.every(l=>l.show);
    amountToggle.indeterminate=!amountToggle.checked&&amounts.some(l=>l.show);
    paint();
  }
  function commit(redraw=true){stack.push(model);sync();if(redraw)inspector();}
  function travel(n){
    model=stack.move(n);
    if(!model.layers.some(l=>l.id===selected))selected='';
    sync();inspector();
  }
  function control(obj,key,label,min,max,step=1){
    const display=h('output',String(+Number(obj[key]).toFixed(3)));
    const el=h('input',{type:'range',min,max,step,value:obj[key],'aria-label':label});
    el.oninput=()=>{obj[key]=+el.value;display.textContent=el.value;paint();};
    el.onchange=()=>commit(false);
    return h('label.pn-range',label,el,display);
  }
  function color(obj,key,label,fallback){
    const el=h('input',{type:'color',value:obj[key]||fallback,'aria-label':label});
    el.oninput=()=>{obj[key]=el.value;paint();};el.onchange=()=>commit(false);
    return field(label,el);
  }
  function textInput(obj,key,placeholder){
    const el=h('input',{type:'text',value:obj[key]??'',placeholder,maxLength:80,'aria-label':placeholder});
    el.oninput=()=>{obj[key]=el.value;paint();};el.onchange=()=>commit(false);
    return el;
  }
  function choose(panelName,layer=''){
    tab=panelName;selected=layer;inspector();panel.scrollTop=0;paint();
  }
  function add(l){
    model.layers.push(l);tab='Edit';selected=l.id;commit();panel.scrollTop=0;
  }
  function upload(label,fn){
    const el=h('input',{type:'file',accept:'image/jpeg,image/png,image/webp',hidden:true,'aria-label':label});
    el.onchange=attempt(async()=>{
      const file=el.files[0];if(!file)return;
      report('Preparing artwork…');
      const img=await decodeImage(file);
      if(!dialog.open||!panel.contains(el)){img.close();return;}
      const id='asset'+(++assetId);assets.set(id,{img,file});
      report('');await fn(id);
    });
    return h('span.pn-upload',el,btn(label,()=>el.click()));
  }
  async function auto(){
    const id=model.background.asset;
    if(!id)return;
    const draft=structuredClone(model),before=JSON.stringify(model);
    await compose(draft,assets.get(id).img);
    if(JSON.stringify(model)!==before||!dialog.open)return;
    model=draft;selected='';commit();report('Layout adapted to artwork. Drag any field to adjust.');
  }
  const layerUpload=()=>upload('Add image',asset=>add({id:'image-'+asset,x:.3,y:.3,w:.35,h:.35,asset,contain:true,show:true,...imageSettings()}));
  function photoTools(img){
    return [field('Fit',options({crop:'Fill / crop',fit:'Fit inside'},img.contain?'fit':'crop',v=>{img.contain=v==='fit';commit();},'Image fit')),
      ...[['zoom','Scale',.2,4,.01],['panX','Crop X',-1,1,.01],['panY','Crop Y',-1,1,.01],['rotation','Rotate',-180,180],
      ['blur','Blur',0,32],['brightness','Brightness',10,200],['contrast','Contrast',0,200],['opacity','Opacity',0,100]].map(p=>control(img,...p))];
  }
  function background(){
    const bg=model.background;
    panel.append(h('h3','Artwork'),h('p','JPG, PNG or WebP · Up to 16 MB. Files stay in this browser.'),
      group(upload(bg.asset?'Replace background':'Upload background',async asset=>{
        model.background={...imageSettings(),asset};model.shade=28;await auto();
      }),layerUpload()));
    if(bg.asset)panel.append(group(btn('Auto arrange',attempt(auto),'.pn-primary'),btn('Remove',()=>{model.background={...imageSettings()};model.shade=0;commit();})),...photoTools(bg));
    panel.append(h('h3','Gradient'),group(color(model,'start','From'),color(model,'end','To')),
      control(model,'angle','Angle',0,360),control(model,'shade','Darken',0,100));
  }
  function layers(){
    panel.append(group(btn('Add text',()=>add({id:'text-'+(++assetId),text:'Your caption',show:true,opacity:100,x:.12,y:.28,w:.48,h:.1,size:48,font:'',align:'left',weight:700})),layerUpload()),
      h('p','Select a layer to style it. First in the list draws on top.'));
    for(const l of [...model.layers].reverse()){
      const toggle=h('input',{type:'checkbox',checked:l.show,'aria-label':'Show '+title(l),on:{change:()=>{l.show=!l.show;commit();}}});
      panel.append(h('div.pn-layer',toggle,btn(title(l),()=>choose('Edit',l.id)),
        btn('↑',()=>{reorder(model.layers,l.id,1);commit();}),btn('↓',()=>{reorder(model.layers,l.id,-1);commit();})));
    }
  }
  function editLayer(){
    const l=model.layers.find(l=>l.id===selected);
    if(!l){layers();return;}
    panel.append(h('h3',title(l)),group(btn(l.show?'Hide':'Show',()=>{l.show=!l.show;commit();}),
      btn('Forward',()=>{reorder(model.layers,l.id,1);commit();}),
      btn('Back',()=>{reorder(model.layers,l.id,-1);commit();})));
    if(!labels[l.id])panel.append(btn('Delete layer',()=>{model.layers=model.layers.filter(i=>i!==l);selected='';tab='Layers';commit();}));
    if(l.id==='avatar'||l.asset){
      panel.append(upload(l.id==='avatar'?'Custom avatar':'Replace image',asset=>{l.asset=asset;commit();}));
      if(l.id==='avatar'&&l.asset)panel.append(btn('Use token logo',()=>{l.asset=null;commit();}));
    }else if(l.id!=='qr'){
      if(l.text!=null)panel.append(textInput(l,'text','Caption'));
      else if(!['title','identity','ticker'].includes(l.id))panel.append(textInput(l,'label',labels[l.id]));
      panel.append(group(color(l,'color','Text',l.accent?model.accent:model.ink),
        options({'':'Default',...fonts},l.font,v=>{l.font=v;commit();},'Typeface'),
        options({400:'Regular',600:'Medium',700:'Bold',900:'Black'},l.weight,v=>{l.weight=Number(v);commit();},'Weight')),
        field('Align',options({left:'Left',center:'Center',right:'Right'},l.align,v=>{l.align=v;commit();},'Alignment')),
        control(l,'size','Size',10,260),control(l,'opacity','Opacity',0,100));
    }
    if(l.id==='qr')panel.append(h('p','Scans open the public token page. Keep the QR large and unobstructed.'));
    panel.append(h('h3','Position & size'));
    const inputs={};
    for(const [k,label] of [['x','Left'],['y','Top'],['w','Width'],['h','Height']]){
      const el=h('input',{type:'number',min:0,max:100,step:.1,value:(l[k]*100).toFixed(1),'aria-label':label+' %'});
      inputs[k]=el;
      el.onchange=()=>{l[k]=el.valueAsNumber/100||0;bounds(l);for(const k in inputs)inputs[k].value=(l[k]*100).toFixed(1);commit(false);};
    }
    panel.append(group(...Object.entries(inputs).map(([k,v])=>field(v.getAttribute('aria-label'),v))));
    if(l.asset||l.id==='avatar')panel.append(...photoTools(l));
  }
  function designs(){
    const cards=h('div.pn-styles');
    styles.forEach(([name,accent,start,end],i)=>{
      if(!swatches[i]){
        const swatch=h('canvas.pn-swatch',{width:160,height:112,'aria-hidden':'true'});
        const g=swatch.getContext('2d'),bg=g.createLinearGradient(0,0,160,112);
        bg.addColorStop(0,start);bg.addColorStop(1,end);g.fillStyle=bg;g.fillRect(0,0,160,112);
        g.scale(.1,.1);
        const preview=preset(i,'16:9',data);
        art(g,preview,1600,1120);
        g.fillStyle=accent;g.fillRect(145,425,670,142);
        g.fillStyle=preview.ink;g.fillRect(145,239,360,65);g.fillRect(145,702,440,64);
        swatches[i]=swatch;
      }
      const swatch=swatches[i];
      const b=btn([swatch,name],()=>{
        const next=preset(i,model.ratio,data);
        // Keep custom layers and user privacy choices when switching styles.
        for(const l of next.layers){
          const old=model.layers.find(v=>v.id===l.id);
          if(old)l.show=old.show;
          if(l.id==='avatar'&&old?.asset)l.asset=old.asset;
        }
        if(model.background.asset){
          next.background={...model.background};next.shade=model.shade;
        }
        next.layers.push(...model.layers.filter(l=>!labels[l.id]));
        model=next;commit();
      });
      b.setAttribute('aria-pressed',String(i===model.index));cards.append(b);
    });
    const save=h('input',{type:'text',placeholder:'Template name',maxLength:36,'aria-label':'Template name'});
    const saved=h('div.pn-saved');
    const refresh=async()=>{
      const names=await templateNames();
      saved.replaceChildren();
      for(const name of names)saved.append(group(btn(name,attempt(async()=>{
        const record=await loadTemplate(name),draft=record.model;
        const map=new Map();
        for(const [ref,file] of record.files){
          const id='asset'+(++assetId);assets.set(id,{img:await decodeImage(file),file});map.set(ref,id);
        }
        for(const l of [draft.background,...draft.layers]){
          if(l.asset)l.asset=map.get(l.asset);
          if(l.id==='identity'||privateAmounts.includes(l.id))l.show=false;
          if(l.id&&!labels[l.id])l.id=l.id.split('-')[0]+'-'+(++assetId);
        }
        model=draft;selected='';commit();report('Template loaded with this position. Check visibility before sharing.');
      })),btn('Delete',attempt(async()=>{await deleteTemplate(name);await refresh();}))));
    };
    panel.append(cards,h('h3','Palette & type'),group(color(model,'accent','Accent'),color(model,'ink','Text'),
      options(fonts,model.font,v=>{model.font=v;commit();},'Default font')),
      control(model,'border','Border',0,16),control(model,'radius','Corners',0,160),control(model,'shadow','Shadow',0,60),
      control(model,'spacing','Spacing',-2,12,.25),h('h3','My templates'),
      h('p','Stores layout, captions and images on this device. Financial figures refresh when you reuse it.'),
      group(save,btn('Save',attempt(async()=>{
        const name=save.value.trim();
        if(!name)throw Error('Name your template first.');
        const files=new Map();
        for(const l of [model.background,...model.layers])if(l.asset)files.set(l.asset,assets.get(l.asset).file);
        if((await templateNames()).includes(name))throw Error('That name already exists. Choose another name.');
        await saveTemplate(name,{model,files});save.value='';report('Template saved.');await refresh();
      }))),saved);
    refresh().catch(()=>report('Local template storage unavailable.'));
  }
  const tools={Design:designs,Artwork:background,Layers:layers,Edit:editLayer};
  for(const key in tools)tabs.append(btn(key,()=>choose(key,key==='Edit'?selected:'')));
  function inspector(){
    for(const b of tabs.children)b.setAttribute('aria-pressed',String(b.textContent===tab));
    panel.replaceChildren();tools[tab]();
  }
  const point=e=>{const r=canvas.getBoundingClientRect();return [(e.clientX-r.left)/r.width,(e.clientY-r.top)/r.height];};
  canvas.onpointerdown=e=>{
    if(drag||e.button!==0)return;
    const [x,y]=point(e);
    let l=model.layers.find(l=>l.id===selected&&l.show),corner=null;
    if(l)for(const a of [0,1])for(const b of [0,1]){
      if(Math.abs(x-l.x-l.w*a)*canvas.clientWidth<14&&Math.abs(y-l.y-l.h*b)*canvas.clientHeight<14)corner=[a,b];
    }
    if(!corner)l=hit(model.layers,x,y);
    if(!l){choose('Artwork');return;}
    canvas.setPointerCapture(e.pointerId);
    drag={id:e.pointerId,x,y,l,start:{...l},corner};
    choose('Edit',l.id);
  };
  canvas.onpointermove=e=>{
    if(!drag||drag.id!==e.pointerId)return;
    const {start:s,l,corner}=drag,[x,y]=point(e),dx=x-drag.x,dy=y-drag.y;
    if(corner){
      l.w=clamp(s.w+(corner[0]?dx:-dx),.035,corner[0]?1-s.x:s.x+s.w);
      l.h=clamp(s.h+(corner[1]?dy:-dy),.03,corner[1]?1-s.y:s.y+s.h);
      l.x=corner[0]?s.x:s.x+s.w-l.w;l.y=corner[1]?s.y:s.y+s.h-l.h;
      if(l.size)l.size=clamp(s.size*l.h/s.h,10,260);
    }else bounds(Object.assign(l,{x:s.x+dx,y:s.y+dy}));
    paint();
  };
  canvas.onlostpointercapture=()=>{if(drag){drag=null;commit();}};
  dialog.onkeydown=e=>{
    if(['INPUT','SELECT'].includes(e.target.tagName))return;
    if((e.metaKey||e.ctrlKey)&&e.key.toLowerCase()==='z'){e.preventDefault();travel(e.shiftKey?1:-1);}
    const l=model.layers.find(l=>l.id===selected);
    if(!l||!e.key.startsWith('Arrow'))return;
    e.preventDefault();const step=e.shiftKey?.025:.003;
    l[e.key==='ArrowLeft'||e.key==='ArrowRight'?'x':'y']+=step*(e.key==='ArrowLeft'||e.key==='ArrowUp'?-1:1);
    bounds(l);commit();
  };
  const src=safeImage(token.metadata?.image??token.image??'');
  if(src){
    const img=new Image();img.crossOrigin='anonymous';img.referrerPolicy='no-referrer';
    img.onload=()=>{logo=img;paint();};img.src=artworkVariantUrl(src,512);
  }
  if(!input.identity&&network.key!=='local')ctx.api('identity/status',{network:network.key,wallet}).then(r=>{
    if(r.username){data.values.identity='@'+r.username;paint();}
  }).catch(()=>{});
  sync();inspector();
  return dialog;
}
