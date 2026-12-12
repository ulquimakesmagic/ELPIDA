import sharp from 'sharp';
import { cleanText } from '../../packages/core/token-seo.mjs';

const escape = (value,len) => cleanText(value,len).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&apos;'}[c]));

// Read only published, local content. Untrusted URLs never trigger an outbound request.
export function artworkRecord(src, store, origin, validCid) {
  try {
    const u = new URL(src,origin);
    const cid = u.pathname.match(/^\/api\/content\/([^/]+)$/)?.[1];
    if (u.origin!==origin || !cid || !validCid(cid)) return null;
    const record=store.getPublic(cid);
    return /^image\/(png|jpeg|webp|gif|avif)$/.test(record?.type) ? record : null;
  } catch { return null; }
}

export async function tokenGraphic({token,networkName,testnet,artwork}) {
  const symbol=escape(token.symbol,12), name=escape(token.name,26);
  const label=token.graduated?'GRADUATED':token.complete?'CURVE COMPLETE':'TOKEN PROFILE';
  const celebration=token.graduated ? [1,2,3,4,5,6,7,8,9,10,11,12,13,14,15,16,17,18].map(i=>{
    const x=954+Math.cos(i*2.4)*(195+i%4*30), y=294+Math.sin(i*2.4)*(200+i%3*35);
    return `<path transform="translate(${x},${y}) rotate(${i*10})" d="M0 -12 Q2 -2 10 0 Q2 2 0 12 Q-2 2 -10 0 Q-2 -2 0 -12" fill="${i%3===0?'#ffe483':'#bdff69'}"/>`;
  }).join('') : '';
  const svg=Buffer.from(`<svg width="1200" height="630" xmlns="http://www.w3.org/2000/svg">
    <defs><linearGradient id="bg" x2="1" y2="1"><stop stop-color="#263023"/><stop offset="1" stop-color="#08090b"/></linearGradient></defs>
    <rect width="1200" height="630" fill="url(#bg)"/>
    <g transform="translate(954,294)" fill="none" stroke="#b4ff50" stroke-width="2">
    ${Array.from({length:20},(_,i)=>`<ellipse rx="${158+i*10}" ry="${151+i*4}" transform="rotate(${i*7})" opacity="${.67-i*.03}"/>`).join('')}</g>
    ${celebration}
    <g font-family="Arial, DejaVu Sans, sans-serif" font-weight="bold" fill="#f5f6f2">
    <text x="64" y="96" font-size="48">elpida.</text>
    <text x="66" y="208" font-size="28" letter-spacing="3" fill="#b4ff50">${testnet?'TEST ONLY · ':''}${label}</text>
    <text x="59" y="333" font-size="${Math.min(118,Math.floor(650/(symbol.length+1)))}">$${symbol}</text>
    <text x="66" y="406" font-size="${Math.min(52,Math.floor(665/Math.max(1,name.length)))}">${name}</text>
    <text x="66" y="530" font-size="30" fill="#b4ff50">${escape(networkName,36)} · ${escape(token.quoteSymbol||'Native',12)}</text>
    <text x="66" y="576" font-size="21" fill="#c6cebf">${escape(token.address,64)}</text>
    </g></svg>`);
  const layers=[];
  if (artwork?.data) {
    try {
      const input=await sharp(Buffer.from(artwork.data,'base64'),{limitInputPixels:25000000})
        .rotate().resize(264,264,{fit:'contain',background:'#00000000'}).png().toBuffer();
      layers.push({input,left:822,top:162});
    } catch { /* Keep the branded graphic even when the icon cannot be decoded. */ }
  }
  if(!layers.length) {
    const input=Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="244" height="244">
      <circle cx="122" cy="122" r="119" fill="#b4ff50"/>
      <text x="122" y="162" text-anchor="middle" font-family="Arial, DejaVu Sans, sans-serif" font-size="108" font-weight="bold" fill="#102018">${escape(Array.from(token.symbol||'E').slice(0,2).join(''),2)}</text>
    </svg>`);
    layers.push({input,left:832,top:172});
  }
  return sharp(svg).composite(layers).png().toBuffer();
}

// Coalesce crawlers and bound native image work and memory per process.
export function graphicCache(render=tokenGraphic) {
  const cache=new Map(), pending=new Map();
  return async (key,data)=>{
    if(cache.has(key)) return cache.get(key);
    if(pending.has(key)) return pending.get(key);
    if(pending.size>=3) return null;
    const job=render(data).then(bytes=>{
      if(cache.size>=48) cache.delete(cache.keys().next().value);
      cache.set(key,bytes);
      return bytes;
    }).finally(()=>pending.delete(key));
    pending.set(key,job);
    return job;
  };
}
