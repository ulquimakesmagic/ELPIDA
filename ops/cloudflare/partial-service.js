// Temporary Cloudflare Worker on elpida.fun/* while Altare rebuilds the remaining chains.
// No request is retried against a different origin after submission.
const site = 'https://elpida.fun';
const standby = 'https://elpida-staging.go.altare.global';
// BNB (21 Dec 2026): listed, but served only once its primary and older indexes pass the same freshness gate as the rest.
const chains = new Map([['base-mainnet',8453],['bnb-mainnet',56],['robinhood-mainnet',4663],['ethereum-mainnet',1],
  ['hyperevm-mainnet',999],['elysium-mainnet',99901]]);
const sol='solana-mainnet';
const platform='FZ6ZiEtBfCjK6i4rXyaqJUCEnkuBsYdW3xz6p55PM5QB';
const program='LanMV9sAd7wArD4vJFi2qDdfnVhFxYSUg6eADduJ3uj';
const solReads=/^\/api\/(solana-stock-prices|public\/(solana-swap\/(tokens|order)|launchlab\/(unlisted|creator-fees\/[1-9A-HJ-NP-Za-km-z]{32,44})))$/;
const solToken=/^\/api\/public\/tokens\/[1-9A-HJ-NP-Za-km-z]{32,44}(\/(trades|holders|candles))?$/;
function solFresh(net,now){
  const age=now-Date.parse(net?.lastSuccess);
  return net?.enabled===true && net.network===sol && net.launchlabPlatform===platform &&
    !net.error && !net.errorPhase && net.phaseErrors && !Array.isArray(net.phaseErrors) &&
    typeof net.phaseErrors==='object' && !Object.keys(net.phaseErrors).length &&
    Number.isSafeInteger(net.tokens) && net.tokens>0 && age>=-30000 && age<90000;
}
const posts = new Set(['/api/telemetry','/api/metadata/stage','/api/swap/build','/api/index-now','/api/identity/status',
  '/api/identity/names','/api/identity/native','/api/identity/activity','/api/identity/holdings']);
// Analytics (all networks at once) and the token page's creator fees (21 Dec 2026): read-only.
const reads = new Set(['/api/public/analytics','/api/public/fees','/api/public/v2-rewards/ewpr','/api/public/stream','/api/config','/api/prices','/api/prelaunch','/api/v4-artifacts','/api/metadata/challenge',
  '/api/metadata/resolve','/api/public/recent-trades','/api/public/status','/api/public/pyth-update','/api/public/stock-status','/api/public/stock-catalog']);
const scoped = /^\/api\/public\/(tokens(\/0x[0-9a-fA-F]{40}(\/(trades|holders|candles))?)?|swap\/(tokens|quote)|quotes|balances|wallet-pnl|v2-rewards|stock-list|tokenized-equity|dex-chart|scanner\/tokens)$/;
const marker = {'Cache-Control':'no-store','X-Elpida-Origin':'standby-partial'};
const paused = (error='This network is syncing. Refresh Elpida to see available chains.') =>
  Response.json({error},{status:503,headers:{...marker,'Retry-After':'30'}});
// Altare may serve partially when it cannot pay anyone: its keeper is off, or it says it does not hold the lock.
const signsNothing = ready => ready?.keeper?.enabled===false || (ready?.keeper?.enabled===true && ready.failover?.required===true && ready.failover.active===false);
async function read(url, busy=false) {
  try {
    const r=await fetch(url,{cache:'no-store',redirect:'manual',signal:AbortSignal.timeout(4000)});
    if(r.ok || (busy && r.status===503)) return await r.json();
  } catch {}
  return null;
}
function eligible(ready,status,now=Date.now()){
  // A read that failed on every endpoint once (the indexer then reports an error until its next success, seconds later)
  // made Ethereum flicker in and out (21 Dec 2026). An entry that succeeded within the last 45 seconds, is caught up and
  // only carries that transient error is still healthy; a lasting error, or stale data, is not.
  const recent = entry => { const age=now-Date.parse(entry?.lastSuccess); return age>=-30000 && age<45000; };
  const healthy = entry => (entry?.stale===false && !entry.error && !entry.errorCode || entry?.errorCode && recent(entry) && entry.lag<=5) &&
    Number.isSafeInteger(entry.lag) && entry.lag>=0 && ['lastSuccess','indexedThrough'].every(key=>{
      const age=now-Date.parse(entry[key]);
      return age>=-30000 && age<180000;
    });
  const keys=[...chains.keys()].filter(key=>{
    const net=status?.networks?.[key];
    const check=ready?.networks?.find(n=>n.network===key);
    return check?.enabled && check.fresh===true && !check.errorCode && healthy(net) &&
      Array.isArray(net.legacy) && net.legacy.length>0 && net.legacy.every(healthy);
  });
  if(solFresh(status?.networks?.[sol],now))keys.push(sol);
  return keys;
}
// Cache only health decisions briefly for the many JS, CSS and image requests.
let recent;
async function route(force){
  if(!force && recent && recent.until>Date.now())return recent;
  const primary=await read(site+'/ready');
  if(primary?.ready===true)return recent={primary:true,until:Date.now()+8000};
  const [health,ready,status]=await Promise.all([read(standby+'/health'),read(standby+'/ready',true),read(standby+'/api/public/status')]);
  if(health?.mode!=='mainnet'||health.status!=='ok'||!signsNothing(ready)||!Array.isArray(ready.networks))return recent=null;
  return recent={keys:eligible(ready,status),until:Date.now()+8000};
}
async function proxy(request,url,keys){
  const path=url.pathname, post=request.method==='POST', query=url.searchParams;
  const challenge=path==='/api/metadata/challenge';
  if(path==='/ready')return paused('Partial service. Some networks are syncing.');
  if(path==='/health'&&!keys.length)return paused();
  const headers=new Headers();
  for(const name of ['Accept','Accept-Language','Range'])if(request.headers.has(name))headers.set(name,request.headers.get(name));
  if(request.cf?.country)headers.set('CF-IPCountry',request.cf.country);
  let body;
  if(post){
    const rpc=path==='/api/solana-rpc', execute=path==='/api/solana-swap/execute';
    if((rpc||execute)&&!keys.includes(sol))return paused();
    if(!rpc&&!execute&&!posts.has(path))return paused('New wallet agreements, profile changes and other saved updates are paused during recovery.');
    if(request.headers.get('Origin')!==site || request.headers.get('Content-Type')!=='application/json'||
      (!rpc&&!request.headers.get('X-Elpida-Token')))return new Response('Forbidden',{status:403});
    const limit=path==='/api/metadata/stage'?14046552:rpc?65536:8192;
    const length=Number(request.headers.get('Content-Length'));
    if(!length || length>limit)return new Response('Invalid body length',{status:413});
    body=await request.arrayBuffer();
    if(body.byteLength>limit)return new Response('Payload too large',{status:413});
    let data;
    try{data=JSON.parse(new TextDecoder('utf-8',{fatal:true,ignoreBOM:false}).decode(body));}catch{return new Response('Invalid JSON',{status:400});}
    // Wallet RPC uses the server's method allowlist. Jupiter execute is inherently Solana.
    if(rpc||execute){
      if(!data||Array.isArray(data)||typeof data!=='object'||('network' in data&&data.network!==sol))return paused();
    }else if(!keys.includes(data?.network)||(data.network===sol&&path==='/api/swap/build'))return paused();
    for(const name of ['Content-Type','Origin','X-Elpida-Token','X-Elpida-Upload-Id','X-Elpida-Upload-Nonce'])
      if(request.headers.has(name))headers.set(name,request.headers.get(name));
  }else{
    if(!['GET','HEAD'].includes(request.method))return paused();
    if(solReads.test(path)||solToken.test(path)){
      if(!keys.includes(sol)||(solToken.test(path)&&!query.has('network'))||
        (query.has('network')&&query.get('network')!==sol))return paused();
    }else if(path.startsWith('/api/')&&!reads.has(path)&&!scoped.test(path)&&path!=='/api/creator-fees'&&!path.startsWith('/api/content/')&&!path.startsWith('/api/wallet-logo/'))return paused();
    // All-network reads (analytics) carry no network; a scoped read must name one that is served.
    const allNetworks=(path==='/api/public/analytics'||path==='/api/public/fees')&&query.get('network')==='all';
    if(!allNetworks&&(scoped.test(path)&&!(path==='/api/public/v2-rewards'&&!query.has('network'))||path==='/api/creator-fees'||query.has('network'))){
      if(query.getAll('network').length!==1||!keys.includes(query.get('network')))return paused();
    }
  }
  if(challenge || path==='/api/metadata/stage'){
    const cookie=request.headers.get('Cookie')?.split(';').map(s=>s.trim()).find(s=>/^elpida_upload=[a-f0-9]{64}$/.test(s));
    if(cookie)headers.set('Cookie',cookie);
  }
  const target=new URL(standby);
  target.pathname=path;target.search=url.search;
  const r=await fetch(target,{method:request.method,headers,body,redirect:'manual',cache:'no-store'});
  if(r.status>=300&&r.status<400)return paused();
  const out=new Response(r.body,r);
  out.headers.delete('Set-Cookie');
  const cookie=r.headers.get('Set-Cookie');
  if(challenge&&/^elpida_upload=[a-f0-9]{64};/.test(cookie))out.headers.set('Set-Cookie',cookie);
  for(const [key,value] of Object.entries(marker))out.headers.set(key,value);
  if(!r.ok || request.method==='HEAD')return out;
  if(path==='/api/config'){
    const config=await out.json();
    if(config.siteMode!=='mainnet'||!Array.isArray(config.testnets))return paused();
    config.testnets=config.testnets.filter(n=>keys.includes(n.key)&&n.mainnet&&n.enabled&&n.chainId===chains.get(n.key)&&n.v2?.shared?.factory);
    const n=config.solana;
    const showSol=keys.includes(sol)&&n?.key===sol&&n.enabled===true&&n.mainnet===true&&
      n.cluster==='mainnet'&&n.rpcUrl==='/api/solana-rpc'&&n.launchlab?.programId===program&&
      n.launchlab?.platformId===platform;
    if(!config.testnets.length&&!showSol)return paused();
    if(!showSol)config.solana={...config.solana,disabled:true,enabled:false,deployment:null,launchlab:null};
    if(!/^[A-Z]{2}$/.test(request.cf?.country)||'US PR GU VI AS MP UM CA CU IR KP SY RU BY AF LY MM SO SS SD VE XX'.split(' ').includes(request.cf.country))
      config.stockRegion={allowed:false,reason:'Tokenized stock pairs are unavailable in your region.'};
    config.v2Identities={x:false};
    return Response.json(config,{headers:marker});
  }
  if(path==='/api/public/recent-trades'){
    const trades=await out.json();
    return Response.json(trades.filter(t=>keys.includes(t.network)),{headers:marker});
  }
  if(path==='/api/identity/status'){
    const profile=await out.json();
    if(!profile.accepted)return paused('New wallet agreements are paused during recovery. Please try again later.');
    return Response.json(profile,{headers:marker});
  }
  if(out.headers.get('Content-Type')?.includes('text/html') && typeof HTMLRewriter!=='undefined'){
    const notice='Partial service · Only synced chains are shown. '+(keys.includes('bnb-mainnet')?'':'BNB is syncing. ')+(keys.includes(sol)?'Solana LaunchLab is available. Jupiter swaps are paused.':'Solana is paused.')+' Previously accepted wallets can launch and trade. Profile changes and reward payouts are paused.';
    return new HTMLRewriter().on('main#main',{element(el){el.prepend('<p class="callout" role="status">'+notice+'</p>',{html:true});}}).transform(out);
  }
  return out;
}
const directoryChains = [
  ['base', 'Base', 'basescan.org'], ['bnb', 'BNB Chain', 'bscscan.com'],
  ['robinhood', 'Robinhood', 'robinhoodchain.blockscout.com'],
  ['ethereum', 'Ethereum', 'etherscan.io'], ['hyperevm', 'HyperEVM', 'hyperevmscan.io'],
  ['elysium', 'Elysium', 'elysiumexplore.com']
];
const escape = value => String(value ?? '').replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;');
const headers = {'Cache-Control':'no-store', 'X-Content-Type-Options':'nosniff'};
function unavailable() {
  return Response.json({error:'Elpida is syncing. Wallet actions are paused.'},
    {status:503, headers:{...headers, 'Retry-After':'60'}});
}
async function directory(request) {
  const [health, ready] = await Promise.all([read(standby+'/health'),read(standby+'/ready',true)]);
  if (health?.mode !== 'mainnet' || health.status !== 'ok' || !signsNothing(ready)) return unavailable();
  const [status, ...lists] = await Promise.all([read(standby+'/api/public/status'),
    ...directoryChains.map(([key]) => read(standby+'/api/public/tokens?network='+key+'-mainnet'))]);
  if (!lists.some(Array.isArray)) return unavailable();
  const sections = directoryChains.map(([key,name,explorer],i) => {
    const net = status?.networks?.[key+'-mainnet'];
    const synced = net?.stale === false && Array.isArray(net.legacy) &&
      [net,...net.legacy].every(n=>!n.error && !n.stale && Number.isFinite(n.lag) && n.lag<=20);
    const list = lists[i];
    const state = !Array.isArray(list) || !net ? 'Unavailable' : synced ? 'Synced' : 'Syncing';
    const rows = (Array.isArray(list)?list:[]).filter(t=>t && !t.hidden && typeof t.address==='string' && /^0x[a-fA-F0-9]{40}$/.test(t.address)).map(t=>
      '<a href="https://'+explorer+'/address/'+t.address+'" target="_blank" rel="noopener noreferrer"><strong><bdi>'+escape(t.name)+'</bdi> <em>$<bdi>'+escape(t.symbol)+'</bdi></em></strong><code>'+t.address+'</code><span>Explorer ↗</span></a>').join('');
    return '<section id="'+key+'"><h2>'+name+' <small class="'+state+'">'+state+'</small></h2>'+(rows||'<p>Listings pending</p>')+'</section>';
  }).join('');
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Elpida · Explore tokens</title><meta name="robots" content="noindex">
<style>
*{box-sizing:border-box}body{margin:auto;max-width:1024px;padding:24px;color:#f1f4ef;background:radial-gradient(ellipse at 85% 0,#17220e,transparent 480px),#060708;font:16px/1.5 system-ui,sans-serif}
header,h2,a,nav{display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap}
header{font-size:28px;letter-spacing:-1px;font-weight:800;color:#b9fe44;border-bottom:1px solid #30322f;padding-bottom:20px}
h1{font-size:clamp(34px,6vw,60px);letter-spacing:-.05em;line-height:1.1;margin:42px 0 16px}
p,code,em{color:#b3b9b4}p{max-width:650px;margin:8px 0 18px}em{font-size:14px;font-style:normal}small,nav a,header a{font:600 13px system-ui;letter-spacing:0;border:1px solid #383e35;padding:7px 12px;border-radius:40px}
small{color:#efc880}.Synced,span{color:#bbff50}nav{justify-content:flex-start;gap:7px;margin:26px 0}
section{border-radius:20px;border:1px solid #2c302c;background:#111413dd;padding:16px 22px;margin:12px 0}
h2{font-size:19px;margin:0}a{color:inherit;text-decoration:none}a:hover,a:focus-visible{color:#bbff50;border-color:#bbff50}
section a{border-top:1px solid #282b29;margin-top:14px;padding:16px 0 4px;overflow-wrap:anywhere}
strong{flex:1;min-width:150px}code,span{font-size:14px}span{font-weight:600}footer{color:#a9b0a6;margin:24px 0;font-size:14px}
@media(max-width:760px){body{padding:16px}code{width:100%;order:3;font-size:12px}section{padding:16px}}
</style></head><body><header>elpida<a href="/">Refresh ↻</a></header>
<main><h1>Explore tokens</h1><p><strong>Read-only mode.</strong> We’re syncing mainnet history. Some listings are missing. Trading, launches and wallet actions are paused. Check each contract on its explorer.</p>
<nav>${directoryChains.map(([key,name])=>'<a href="#'+key+'">'+name+'</a>').join('')}</nav>${sections}</main>
<footer>Updated ${new Date().toUTCString()} · Solana listings are temporarily unavailable.</footer></body></html>`;
  return new Response(request.method==='HEAD'?null:html,{headers:{...headers,'Content-Type':'text/html; charset=utf-8',
    'X-Elpida-Origin':'standby-directory','Content-Security-Policy':"default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'"}});
}


// ——— Active-server lock (21 Dec 2026) ———
// The active-server lock (Malik, 21 December 2026: "constantly check if the Oracle instance is down to automatically
// switch to Altare, and when Altare's down switch to Oracle, without having both instances at the same time").
//
// One row in Cloudflare D1 says which server is active: `holder` ('oracle' or 'altare'), until `expires` (seconds), with
// a fencing `token` that goes up each time the lock changes hands. Only the holder runs keepers and saves data; the
// Worker sends every visitor to it. The holder renews every 30 seconds; if it stops for LEASE_TTL, the other server may
// take the lock (after loading the latest data copy and checking its keeper wallets on chain).
//
// Servers call POST /__elpida/lease with JSON { host, action, ts } and the header X-Elpida-Lease: hex HMAC-SHA256 of
// `${ts}.${body}` under the LEASE_SECRET both servers share; ts must be within a minute of the Worker's clock.
export const LEASE_TTL = 180;
export const HOSTS = Object.freeze(['oracle', 'altare']);
const ACTIONS = new Set(['acquire', 'renew', 'release', 'status']);
const SKEW = 60;

const hex = bytes => [...new Uint8Array(bytes)].map(b => b.toString(16).padStart(2, '0')).join('');
export async function leaseSignature(secret, ts, body) {
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return hex(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(`${ts}.${body}`)));
}
const same = (a, b) => { if (a.length !== b.length) return false; let d = 0; for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i); return d === 0; };

const SCHEMA = 'CREATE TABLE IF NOT EXISTS lease (id INTEGER PRIMARY KEY CHECK (id = 1), holder TEXT NOT NULL DEFAULT \'\', token INTEGER NOT NULL DEFAULT 0, expires INTEGER NOT NULL DEFAULT 0, updated INTEGER NOT NULL DEFAULT 0)';
async function ready(db) {
  await db.prepare(SCHEMA).run();
  await db.prepare('INSERT OR IGNORE INTO lease (id) VALUES (1)').run();
}
/** The lock as stored: { holder, token, expires, now, active } (`active`: held and not expired). */
export async function currentLease(db, now) {
  await ready(db);
  const row = await db.prepare('SELECT holder, token, expires FROM lease WHERE id = 1').first();
  return { holder: row?.holder || null, token: Number(row?.token ?? 0), expires: Number(row?.expires ?? 0), now, active: !!row?.holder && Number(row.expires) > now };
}

/**
 * One request from a server. acquire: take the lock if it is free or expired, or extend it if `host` holds it (the
 * token goes up only when it changes hands). renew: extend only if `host` holds it. release: give it up. status: read.
 * The compare-and-set is a single UPDATE … WHERE, so two servers can never both get it.
 */
export async function leaseRequest(db, { host, action }, now) {
  await ready(db);
  if (action === 'acquire' || action === 'renew') {
    const until = now + LEASE_TTL;
    const sql = action === 'acquire'
      ? 'UPDATE lease SET holder = ?1, token = CASE WHEN holder = ?1 THEN token ELSE token + 1 END, expires = ?2, updated = ?3 WHERE id = 1 AND (holder = ?1 OR holder = \'\' OR expires <= ?3) RETURNING holder, token, expires'
      : 'UPDATE lease SET expires = ?2, updated = ?3 WHERE id = 1 AND holder = ?1 RETURNING holder, token, expires';
    const row = await db.prepare(sql).bind(host, until, now).first();
    const state = await currentLease(db, now);
    return { ...state, granted: !!row && row.holder === host };
  }
  if (action === 'release') await db.prepare('UPDATE lease SET expires = 0, updated = ?2 WHERE id = 1 AND holder = ?1').bind(host, now).run();
  return { ...(await currentLease(db, now)), granted: false };
}

/** Checks a server's signed request; returns { host, action } or a Response to send back. */
export async function readLeaseRequest(request, secret, now) {
  const bad = (status, error) => Response.json({ error }, { status, headers: { 'Cache-Control': 'no-store' } });
  if (!secret || secret.length < 32) return bad(503, 'The lock is not configured.');
  if (request.method !== 'POST') return bad(405, 'POST only.');
  const body = await request.text();
  if (body.length > 512) return bad(413, 'Too large.');
  let data; try { data = JSON.parse(body); } catch { return bad(400, 'Invalid JSON.'); }
  const ts = Number(data?.ts);
  if (!Number.isSafeInteger(ts) || Math.abs(ts - now) > SKEW) return bad(401, 'Clock or timestamp out of range.');
  const sig = String(request.headers.get('X-Elpida-Lease') ?? '');
  if (!/^[0-9a-f]{64}$/.test(sig) || !same(sig, await leaseSignature(secret, ts, body))) return bad(401, 'Bad signature.');
  if (!HOSTS.includes(data.host) || !ACTIONS.has(data.action)) return bad(400, 'Unknown host or action.');
  return { host: data.host, action: data.action };
}

// The lock as the Worker last read it (5 seconds): which server visitors go to.
let leaseSeen;
async function activeHost(db){
  const now=Math.floor(Date.now()/1000);
  if(leaseSeen&&leaseSeen.until>Date.now())return leaseSeen.lease;
  let lease=null;try{lease=await currentLease(db,now);}catch{lease=null;}
  leaseSeen={lease,until:Date.now()+5000};
  return lease;
}
// The whole site from Altare while it holds the lock: every method, header and cookie, unchanged.
async function fromStandby(request,url){
  const target=new URL(standby);target.pathname=url.pathname;target.search=url.search;
  const headers=new Headers(request.headers);headers.delete('Host');
  const r=await fetch(target,{method:request.method,headers,body:['GET','HEAD'].includes(request.method)?undefined:request.body,redirect:'manual'});
  const out=new Response(r.body,r);out.headers.set('X-Elpida-Origin','standby-active');
  return out;
}

export default {
  async fetch(request,env={}){
    const url=new URL(request.url);
    if(url.origin==='http://elpida.fun'){url.protocol='https:';return Response.redirect(url.href,308);}
    if(url.origin!==site)return paused();
    // Servers renew or take the lock here (signed; see leaseRequest).
    if(url.pathname==='/__elpida/lease'){
      if(!env.LEASE_DB)return Response.json({error:'The lock is not configured.'},{status:503});
      const now=Math.floor(Date.now()/1000), req=await readLeaseRequest(request,env.LEASE_SECRET,now);
      if(req instanceof Response)return req;
      return Response.json(await leaseRequest(env.LEASE_DB,req,now),{headers:{'Cache-Control':'no-store'}});
    }
    try{
      // The active server gets everyone. With no active holder (the lock not set up, or both silent), the health-based
      // routing below applies: Oracle when ready, else Altare's partial service.
      const lease=env.LEASE_DB?await activeHost(env.LEASE_DB):null;
      if(lease?.active&&lease.holder==='oracle')return await fetch(request);
      if(lease?.active&&lease.holder==='altare')return await fromStandby(request,url);
      const decision=await route(request.method==='POST'||url.pathname==='/api/config'||url.pathname==='/api/public/swap/quote'||url.pathname==='/api/public/solana-swap/order'||url.pathname==='/');
      if(decision?.primary)return await fetch(request);
      if(!decision||request.headers.has('Authorization'))return paused();
      if(!decision.keys.length && url.pathname==='/' && request.method==='GET')return await directory(request);
      return await proxy(request,url,decision.keys);
    }catch{
      return paused(request.method==='POST'?'Connection interrupted. Check your wallet before trying again.':'Elpida is reconnecting. Please refresh.');
    }
  }
};
