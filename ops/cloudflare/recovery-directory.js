// Temporary read-only recovery Worker for elpida.fun/* while the standby backfills.
// Oracle stays authoritative. No wallet cookies, headers or user input reach Altare.
const standby = 'https://elpida-staging.go.altare.global';
const chains = [
  ['base', 'Base', 'basescan.org'], ['bnb', 'BNB Chain', 'bscscan.com'],
  ['robinhood', 'Robinhood', 'robinhoodchain.blockscout.com'],
  ['ethereum', 'Ethereum', 'etherscan.io'], ['hyperevm', 'HyperEVM', 'hyperevmscan.io'],
  ['elysium', 'Elysium', 'elysiumexplore.com']
];
const escape = value => String(value ?? '').replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;');
const headers = {'Cache-Control':'no-store', 'X-Content-Type-Options':'nosniff'};
async function read(url, allowBusy = false, timeout = 5500) {
  try {
    const r = await fetch(url, {redirect:'manual', cache:'no-store', signal:AbortSignal.timeout(timeout)});
    if (r.ok || (allowBusy && r.status === 503)) return await r.json();
  } catch {}
  return null;
}
function unavailable() {
  return Response.json({error:'Elpida is syncing. Wallet actions are paused.'},
    {status:503, headers:{...headers, 'Retry-After':'60'}});
}
async function directory(request) {
  const [health, ready] = await Promise.all([read(standby+'/health'),read(standby+'/ready',true)]);
  if (health?.mode !== 'mainnet' || health.status !== 'ok' || ready?.keeper?.enabled !== false) return unavailable();
  const [status, ...lists] = await Promise.all([read(standby+'/api/public/status'),
    ...chains.map(([key]) => read(standby+'/api/public/tokens?network='+key+'-mainnet'))]);
  if (!lists.some(Array.isArray)) return unavailable();
  const sections = chains.map(([key,name,explorer],i) => {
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
<nav>${chains.map(([key,name])=>'<a href="#'+key+'">'+name+'</a>').join('')}</nav>${sections}</main>
<footer>Updated ${new Date().toUTCString()} · Solana listings are temporarily unavailable.</footer></body></html>`;
  return new Response(request.method==='HEAD'?null:html,{headers:{...headers,'Content-Type':'text/html; charset=utf-8',
    'X-Elpida-Origin':'standby-directory','Content-Security-Policy':"default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'"}});
}
export default {
  async fetch(request) {
    const url=new URL(request.url);
    if (url.hostname!=='elpida.fun') return unavailable();
    if (url.protocol!=='https:') {url.protocol='https:';return Response.redirect(url.href,308);}
    const ready=await read(url.origin+'/ready',false,3000);
    const page=['GET','HEAD'].includes(request.method) && (url.pathname==='/' || request.headers.get('Accept')?.includes('text/html') && !/^\/(api|health|ready)(\/|$)/.test(url.pathname));
    if (ready?.ready===true) {
      try {
        const r=await fetch(request);
        if(!page || r.status<500) return r;
      } catch { if(!page) return unavailable(); }
    }
    return page ? directory(request) : unavailable();
  }
};

