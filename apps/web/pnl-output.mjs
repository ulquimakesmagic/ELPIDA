export const UHD=3840;
export function dimensions(ratio,edge=UHD){
  const [x,y]=ratio.split(':').map(Number);
  const scale=edge/Math.max(x,y);
  return {width:Math.round(x*scale),height:Math.round(y*scale)};
}
export const pixels=({width,height})=>width+' × '+height;
export const filename=({width,height})=>'elpida-position-'+width+'x'+height+'.png';

// Keep flattened links below the browser URL limit, including the origin.
// Only the selected pixels are encoded. Never publish a layered document or original upload.
export const maxCardChars=1800000;
export async function linkImage(canvas){
  for(const quality of [.97,.91,.84]){
    let blob=await encode(canvas,'image/webp',quality);
    if(blob.type!=='image/webp')blob=await encode(canvas,'image/jpeg',quality);
    if(4*Math.ceil(blob.size/3)<=maxCardChars)return blob;
  }
  throw Error('This image is too detailed for a link. Share the PNG or choose a smaller size.');
}
export function encode(canvas,type='image/png',quality){
  return new Promise((resolve,reject)=>canvas.toBlob(
    blob=>blob?.size?resolve(blob):reject(Error('Unable to encode this card. Try a smaller size.')),type,quality));
}
