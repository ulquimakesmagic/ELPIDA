import {privateAmounts} from './pnl-data.mjs';
import {imageSettings} from './pnl-layers.mjs';

export const styles=[
  ['Terminal','#44ff91','#030706','#0a2c20','grid','Mono'],
  ['Pulse','#bdff43','#090c08','#34510b','waves','Sans'],
  ['Ember','#ff802c','#130b08','#7f260b','sun','Condensed'],
  ['Frost','#94efff','#080e22','#505f9d','glass','Sans'],
  ['Ledger','#134fe3','#ffffff','#e8eef9','paper','Sans'],
  ['Prism','#a3fffa','#14132f','#7439b9','prism','Sans'],
  ['Edition','#fff2be','#230b11','#a02b40','poster','Serif'],
  ['Canvas','#ffffff','#101417','#313b45','photo','Sans']
];
export const fontFamilies={Sans:'Arial, sans-serif',Mono:'Consolas, monospace',Serif:'Georgia, serif',Condensed:'Impact, sans-serif'};
export const ratios={'Landscape':'16:9','Feed':'4:5','Square':'1:1','Story':'9:16','Wide':'2:1'};
export const aspect=r=>{const [w,h]=r.split(':').map(Number);return w/h;};
export function preset(index,ratio,data){
  const [name,accent,start,end,art,font]=styles[index],light=art==='paper',a=aspect(ratio),tall=a<=1;
  const ink=light?'#11182b':'#ffffff';
  const model={index,name,ratio,start,end,accent,ink,art,font,angle:125,shade:0,radius:28,border:1,shadow:10,
    spacing:0,background:{...imageSettings(),asset:null},layers:[]};
  const add=(id,x,y,w,h,size,more={})=>model.layers.push({id,x,y,w,h,size,show:!privateAmounts.includes(id)&&id!=='identity',
    align:'left',color:'',font:'',weight:700,opacity:100,...more});
  const x=.055;
  const logo=tall?.115:.077,lw=logo,lh=lw*a;
  add('avatar',x,.07,lw,lh,0,{...imageSettings(),asset:null});
  add('title',x+lw+.021,.07,.49,lh*.58,48);
  add('ticker',x+lw+.021,.07+lh*.58,.45,lh*.42,27);
  add('identity',x,tall?.2:.219,.72,tall?.064:.07,44,{accent:true});
  const headline='percent';
  const heroY=tall?.28:.302;
  add('percent',x,heroY,tall?.89:.765,tall?.15:.19,148,{accent:true});
  add('total',x,tall?.433:.49,.78,tall?.117:.143,86,{accent:true});
  const fields=['entry','price','realized','unrealized','received','balance','value'];
  fields.forEach((id,i)=>{
    add(id,x+(i%(tall?2:4))*(tall?.46:.227),(tall?.565:.65)+Math.floor(i/(tall?2:4))*(tall?.085:.119),
      tall?.42:.208,tall?.077:.107,31,{show:id==='price'||(id==='entry'&&data.values.entry!=='—')});
  });
  add('qr',.823,.07,.12,.12*a,0);
  if(art==='poster'||art==='sun'){
    for(const l of model.layers.filter(l=>l.id===headline||l.id==='total')){
      l.align='right';l.x=1-x-l.w;
    }
  }
  if(art==='paper'||art==='glass'){
    const main=model.layers.find(l=>l.id===headline);
    main.align='center';main.x=(1-main.w)/2;
    const total=model.layers.find(l=>l.id==='total');total.x=(1-total.w)/2;total.align='center';
  }
  return model;
}

// Templates contain styling and local artwork. The current position is rebound on load.
async function storage(mode,fn){
  const db=await new Promise((resolve,reject)=>{
    const req=indexedDB.open('elpida-pnl-designs',1);
    req.onupgradeneeded=()=>req.result.createObjectStore('designs');
    req.onerror=()=>reject(req.error);req.onsuccess=()=>resolve(req.result);
  });
  try{return await new Promise((resolve,reject)=>{
    const tx=db.transaction('designs',mode),req=fn(tx.objectStore('designs'));
    tx.oncomplete=()=>resolve(req.result);tx.onabort=()=>reject(tx.error);
  });}finally{db.close();}
}
export const templateNames=()=>storage('readonly',s=>s.getAllKeys());
export const saveTemplate=(name,design)=>storage('readwrite',s=>s.put(design,name));
export const loadTemplate=name=>storage('readonly',s=>s.get(name));
export const deleteTemplate=name=>storage('readwrite',s=>s.delete(name));
