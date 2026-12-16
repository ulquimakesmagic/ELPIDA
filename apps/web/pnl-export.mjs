import {render} from './pnl-render.mjs';
import {dimensions,encode,filename,linkImage} from './pnl-output.mjs';

export function snapshot(scene,edge){
  const canvas=document.createElement('canvas');
  Object.assign(canvas,dimensions(scene.model.ratio,edge));
  // Some phones cannot draw an 8K canvas (iOS caps canvas area): say so instead of failing silently.
  if(!canvas.getContext('2d'))throw Error('This device cannot draw a card this large. Choose 4K.');
  render(canvas,scene);
  return canvas;
}
export async function download(canvas){
  const url=URL.createObjectURL(await encode(canvas)),a=document.createElement('a');
  a.download=filename(canvas);a.href=url;a.click();
  setTimeout(()=>URL.revokeObjectURL(url),30000);
}
export function copyImage(canvas){
  return navigator.clipboard.write([new ClipboardItem({'image/png':encode(canvas)})]);
}
export async function shareUrl(scene,edge){
  const blob=await linkImage(snapshot(scene,edge));
  return new Promise((resolve,reject)=>{
    const reader=new FileReader();
    reader.onload=()=>resolve(location.origin+'/card#'+reader.result.split(',')[1]);
    reader.onerror=()=>reject(Error('Unable to read this image.'));
    reader.readAsDataURL(blob);
  });
}
