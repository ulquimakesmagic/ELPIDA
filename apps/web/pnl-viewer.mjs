import {maxCardChars} from './pnl-output.mjs';
const img=document.querySelector('img'),status=document.querySelector('p');
function load(){
  const data=location.hash.slice(1);
  img.hidden=true;
  status.textContent='Invalid or incomplete image link.';
  if(data.length>maxCardChars||!/^(?:UklGR|\/9j\/)[A-Za-z0-9+/=]+$/.test(data))return;
  img.onload=()=>{
    img.hidden=false;
    status.textContent=img.naturalWidth+' × '+img.naturalHeight+' px · User-created image · Figures are a snapshot and have not been verified.';
  };
  img.src='data:image/'+(data.startsWith('UklGR')?'webp':'jpeg')+';base64,'+data;
}
addEventListener('hashchange',load);load();
