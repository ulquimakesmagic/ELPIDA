import { h, avatar, short, compact, fmtMarketCap, bar, copyButton, toast } from './ui.mjs';
import { curveProgress, volumeUsd, matchesQuery, KOTH_PROGRESS } from './discovery.mjs';

const identity = a => /^0x[\da-f]{40}$/i.test(a) ? a.toLowerCase() : a;
export function launchTime(t) {
  const n=Number(t.created || t.launchedAt || 0);
  return n>1e12 ? n : n*1000;
}
const keyOf = t => (t.network || 'local') + ':' + identity(t.address);
export const creatorLink = t => '#/creator?' + new URLSearchParams({wallet:t.creator,chain:t.network || 'local'});
export const creatorTokens = (tokens,wallet,chain) => tokens.filter(t => !t.hidden && t.creator &&
  (t.network || 'local') === chain && identity(t.creator) === identity(wallet));
export function pulseLanes(tokens) {
  const byTime = (a,b) => launchTime(b)-launchTime(a);
  const visible = tokens.filter(t => !t.hidden);
  return [
    visible.filter(t=>!t.graduated && curveProgress(t)<KOTH_PROGRESS).sort(byTime),
    visible.filter(t=>!t.graduated && curveProgress(t)>=KOTH_PROGRESS).sort((a,b)=>curveProgress(b)-curveProgress(a)),
    visible.filter(t=>t.graduated).sort(byTime)
  ];
}

function saved(key, onChange) {
  const read = () => { try { return new Set(JSON.parse(localStorage.getItem(key) || '[]')); } catch { return new Set(); } };
  return { has:id=>read().has(id), toggle(id) {
    const entries = read();
    if (entries.has(id)) entries.delete(id); else entries.add(id);
    try { localStorage.setItem(key,JSON.stringify([...entries])); onChange(); }
    catch { toast('Browser storage is unavailable.', {kind:'error'}); }
  }};
}

export function listing(t,source,watch) {
  const volume = volumeUsd(t), pct = Math.min(100, Math.max(0,curveProgress(t)*100));
  const watched = watch?.has(keyOf(t));
  return h('article.pulse-row',
    h('div.hub-line', h('a.pulse-name',{href:source.tokenHref(t)}, avatar(t), h('span',h('strong',t.name),h('small', '$'+t.symbol+' · '+(source.networks().find(n=>n.key===t.network)?.name || t.network || 'Simulation')))),
      watch ? h('button.hub-watch',{type:'button','aria-pressed':String(watched),'aria-label':(watched?'Unwatch ':'Watch ')+t.symbol,on:{click:()=>watch.toggle(keyOf(t))}},watched?'★':'☆') : null),
    h('div.hub-line', h('small','Market cap ',h('b',fmtMarketCap(t))),h('small','24h vol ',h('b',volume===null?'—':'$'+compact(volume)))),
    t.graduated ? h('small.hub-positive','Graduated') : h('div.pulse-progress',bar(pct,t.complete),h('small',pct.toFixed(1)+'%')),
    h('div.hub-line',t.creator ? h('a.hub-link',{href:creatorLink(t)},'Creator '+short(t.creator)) : null,
      h('small', t.devHoldingPct != null ? 'Dev '+Number(t.devHoldingPct).toFixed(2)+'%' : '')));
}

export function pulse(ctx,source) {
  const lanes = h('div.hub-columns'), status = h('p.hint',{role:'status'});
  const search = h('input.input',{type:'search',placeholder:'Search name, ticker or address','aria-label':'Search Pulse',on:{input:draw}});
  const chain = h('select.input',{'aria-label':'Filter network',on:{change:draw}},h('option',{value:''},'All chains'),
    ...source.networks().map(n=>h('option',{value:n.key},n.name)));
  const only = h('input',{type:'checkbox',on:{change:draw}});
  const active = h('input',{type:'checkbox',on:{change:draw}});
  const watch = saved('elpida:pulse:watch', draw);
  const followed = saved('elpida:pulse:creators',draw);
  const mine = h('input',{type:'checkbox',on:{change:draw}});
  const label = (control,name) => h('label.hub-check',control,name);
  let previous = null, audio;
  const sound = h('button.btn.btn-secondary',{type:'button','aria-pressed':'false',on:{click:async()=>{
    if (audio) { audio.close(); audio = null; }
    else try { audio = new AudioContext(); await audio.resume(); } catch { audio = null; toast('Audio is unavailable.'); }
    sound.textContent = audio?'Sound on':'Sound off';
    sound.setAttribute('aria-pressed',String(!!audio));
  }}},'Sound off');
  function draw() {
    const all = source.tokens();
    const tokens = all.filter(t=>(!chain.value || chain.value===t.network) && matchesQuery(t,search.value.trim().toLowerCase()) &&
      (!only.checked || watch.has(keyOf(t))) && (!active.checked || t.trades24h>0) &&
      (!mine.checked || t.creator && followed.has(creatorLink(t))));
    const groups = pulseLanes(tokens);
    const focus = lanes.contains(document.activeElement) ? [...lanes.querySelectorAll('button')].indexOf(document.activeElement) : -1;
    lanes.replaceChildren(...['New launches','Near graduation','Graduated'].map((title,i)=>
      h('section.hub-box',h('div.hub-line',h('h2',title),h('b.hub-positive',groups[i].length)),
        h('p.hint',['Newest first · below 80%','80% and above','Completed curves'][i]),
        groups[i].length ? groups[i].map(t=>listing(t,source,watch)) :
        h('p.pulse-empty',tokens.length?'No matching launches here yet.':'No results for these filters.'))));
    if (focus>=0) lanes.querySelectorAll('button')[focus]?.focus({preventScroll:true});
    status.textContent = source.errors().length ? 'Some networks are unavailable. Results may be incomplete.' :
      tokens.length+' shown · Watchlists and follows are saved on this device. Sound alerts cover new listings while Pulse is open.';
  }
  function update() {
    const tokens = source.tokens(), ids = new Set(tokens.map(keyOf));
    if (audio && previous && !document.hidden && [...ids].some(id=>!previous.has(id))) {
      const tone = audio.createOscillator(), gain = audio.createGain();
      tone.connect(gain).connect(audio.destination);
      gain.gain.setValueAtTime(.06,audio.currentTime);
      gain.gain.exponentialRampToValueAtTime(.0001,audio.currentTime+.25);
      tone.start(); tone.stop(audio.currentTime+.26);
    }
    if (tokens.length && !source.errors().length) previous = ids;
    draw();
  }
  return {root:h('div',h('div.hub-filters',search,chain,label(only,'Watchlist'),label(mine,'Following'),label(active,'Traded in 24h'),sound), status,lanes),
    update,dispose:()=>audio?.close()};
}

export function feeCards(ctx,route) {
  const feePanels = new Map();
  function fees(t,expanded=false) {
    const id=keyOf(t);
    if (feePanels.has(id)) return feePanels.get(id);
    const result=h('p.hint');
    const detail=h('details.hub-contract', h('summary','Lifetime creator fees'),result);
    let timer,pending=false;
    async function readFees(retry=true){
      clearTimeout(timer);
      if(!detail.open||pending)return;
      pending=true;
      result.textContent='Reading the fee ledger…';
      try {
        const r=await ctx.api('creator-fees?'+new URLSearchParams({network:t.network??route.chain,token:t.address}));
        result.textContent=r.status==='ready' && r.assets?.length ?
          r.assets.map(a=>a.amount+' '+a.symbol).join(' + ')+' · earned by all recipients, including payouts' : 'Fee history unavailable.';
      } catch {
        result.replaceChildren('Fee history unavailable. ',h('button.btn.btn-secondary',{on:{click:()=>readFees()}},'Retry fees'));
        if(retry&&expanded&&detail.open&&detail.isConnected){
          timer=setTimeout(()=>{
            if(detail.isConnected&&!document.hidden)readFees(false);
          },8000);
        }
      } finally {pending=false;}
    }
    detail.ontoggle=()=>readFees();
    if(expanded)detail.open=true;
    feePanels.set(id,detail);
    return detail;
  }
  return fees;
}

export function profile(ctx,source,route) {
  const fees=feeCards(ctx,route);
  const root = h('div'), follows = saved('elpida:pulse:creators',update);
  function update() {
    const rows = creatorTokens(source.tokens(),route.address,route.chain);
    if (!rows.length) { root.replaceChildren(h('p.hint','No public launches loaded for this address on this chain.')); return; }
    const id = creatorLink(rows[0]), yes = follows.has(id);
    const net = source.networks().find(n=>n.key===route.chain);
    const sorted = rows.sort((a,b)=>launchTime(b)-launchTime(a));
    root.replaceChildren(h('section.hub-box',h('div.hub-line',h('h2',net?.name || route.chain),
      h('button.btn.btn-secondary',{'aria-pressed':String(yes),on:{click:()=>follows.toggle(id)}},yes?'Following':'Follow creator')),
      copyButton(route.address),net?.explorer ? h('a.hub-link',{href:net.explorer+'/address/'+route.address,target:'_blank',rel:'noopener noreferrer'},'Wallet activity ↗') : null,
      h('p',rows.length+' launches · '+rows.filter(t=>t.graduated).length+' graduations · '+rows.reduce((n,t)=>n+Number(t.trades24h||0),0)+' trades in 24h')),
      h('div.hub-columns',...sorted.map(t=>h('section.hub-box',h('small',launchTime(t)?new Date(launchTime(t)).toLocaleDateString():'Launch date unavailable'),listing(t,source),fees(t)))));
  }
  return {root,update};
}
