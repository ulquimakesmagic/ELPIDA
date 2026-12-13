import {render} from './pnl-render.mjs';
import {aspect} from './pnl-templates.mjs';

export function snapshot(scene,edge){
  const canvas=document.createElement('canvas'),ratio=aspect(scene.model.ratio);
  canvas.width=Math.round(edge*Math.min(1,ratio));canvas.height=Math.round(edge/Math.max(1,ratio));
  render(canvas,scene);
  return canvas;
}
export function download(canvas){
  canvas.toBlob(blob=>{
    if(!blob)return;
    const url=URL.createObjectURL(blob),a=document.createElement('a');
    a.download='elpida-position.png';a.href=url;a.click();
    setTimeout(()=>URL.revokeObjectURL(url),30000);
  },'image/png');
}
export function copyImage(canvas){
  const png=new Promise((resolve,reject)=>canvas.toBlob(b=>b?resolve(b):reject(Error('Image unavailable.'))));
  return navigator.clipboard.write([new ClipboardItem({'image/png':png})]);
}
// A static, flattened image keeps hidden layers and original uploads out of the link.
export function shareUrl(scene){
  for(const edge of [1200,960,720]){
    const image=snapshot(scene,edge);
    for(const quality of [.9,.74,.55]){
      let url=image.toDataURL('image/webp',quality);
      if(!url.startsWith('data:image/webp;'))url=image.toDataURL('image/jpeg',quality);
      if(url.length<120000&&/^data:image\/(webp|jpeg);base64,/.test(url))return location.origin+'/card#'+url.split(',')[1];
    }
  }
  throw Error('This artwork is too large for a card link. Save or copy the PNG.');
}
