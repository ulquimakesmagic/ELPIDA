import { h, number, short } from './ui.mjs';

const dollars = x => Number.isFinite(x) ? '$'+number(x) : 'Unavailable';
const stat = (label,value) => h('article.hub-stat',h('small',label),h('strong',value));
export function paidUsdc(data) {
  if(!data?.deployed || !data.chains?.length) return null;
  let total=0;
  for(const c of data.chains) {
    if(c.status?.error || !c.airdrop?.rounds) return null;
    for(const r of c.airdrop.rounds) {
      if(!Number(r.claimed)) continue;
      const asset=c.assets?.[r.asset]??c.assets?.[r.asset.toLowerCase()]; // Solana mints are case-sensitive
      if(!asset) return null;
      if(asset.symbol==='USDC') total+=Number(r.claimed)/10**asset.decimals;
    }
  }
  return Number.isFinite(total) ? total : null;
}

export function lockedReserves(tokens) {
  const markets=tokens.filter(t=>t.liquidityLocked && !t.hidden);
  if(!markets.length) return null;
  let total=0;
  for (const t of markets) {
    const ref=t.usdReference;
    if (t.reserve==null || ref?.status!=='fresh' || !(ref.usd>0)) return null;
    total+=Number(t.reserve)*ref.usd;
  }
  return Number.isFinite(total)?total:null;
}

async function health(path) {
  const r = await fetch(path,{cache:'no-store',signal:AbortSignal.timeout(10000)});
  return r.json(); // Status and readiness can return meaningful incidents with 503.
}
export function transparency(ctx,source) {
  const output=h('div', {role:'status'});
  const refresh=h('button.btn.btn-secondary',{on:{click:load}},'Refresh');
  async function load() {
    refresh.disabled=true;
    output.replaceChildren(h('p','Checking public records…'));
    try {
      const [stats,fees,ops,ready,networks,rewards] = (await Promise.allSettled([
        ctx.api('public/analytics?period=all'),ctx.api('public/fees?period=all'),
        health('/api/operations/status'),health('/ready'),ctx.api('v1/chains'),ctx.api('public/v2-rewards')
      ])).map(r=>r.value);
      const totals=stats?.totals, main=ctx.config.siteMode==='mainnet', shares=fees?.[main?'mainnet':'testnet']?.shares;
      const chains=networks?.chains || [];
      const paid=paidUsdc(rewards), reserves=stat('Listed locked quote reserves','Loading…');
      const update=()=>{ reserves.querySelector('strong').textContent = dollars(source.errors().length ? null : lockedReserves(source.tokens())); };
      output.update=update;
      update();
      output.replaceChildren(h('p.hint',(main?'Mainnet':'Test environment')+' · Checked '+new Date().toLocaleString()),
        h('div.hub-columns',stat('Indexed volume · all time',dollars(totals?.volumeUsd)),stat('Trades',totals?.trades??'Unavailable'),stat('Graduations',totals?.graduated??'Unavailable'),
          stat('Creator fees earned',dollars(shares?.creator?.earnedUsd)),stat('Trader fees accrued',dollars(shares?.traderAirdrop?.earnedUsd)),stat('Service status',ops?.status??'Unavailable'),reserves,stat('Indexed USDC payouts',paid===null?'Unavailable':number(paid,6)+' USDC'),stat('Indexed launches',totals?.launches??'Unavailable')),
        h('p.hint','Reserves include the quote side of listed locked pools at current prices. Analytics can also include unlisted launches.'),
        h('p.hint',stats?.basis || 'Activity index unavailable.'),
        h('p','Accrued fees may still be in vaults. ',h('a.hub-link',{href:'#/traders'},'View reward rounds and wallet receipts →')),
        h('section.hub-box',h('h2','Indexer freshness'),
          ...(ops?.incidents||[]).map(i=>h('p',i.message)),
          ...(ready?.networks||[]).map(n=>h('div.hub-line',h('b',n.network),
            h('small',n.lastSuccess ? new Date(n.lastSuccess).toLocaleString() : 'No sync recorded'),
            h('strong',!n.enabled?'Disabled':n.errorCode?'Sync error':n.fresh?'Fresh':'Delayed'))),
          !ready?.networks?.length?h('p','Index health unavailable.'):null),
        h('section.hub-box',h('h2','Launchpad contracts'),
          h('p','These are deployment addresses. The project’s internal review is not an independent security audit.'),
          ...(main && chains.length ? chains.map(c=>h('details.hub-contract',h('summary',c.name),
            ...c.launchpads.map(l=>h('div',h('h3',l.id+' · '+dollars(l.startMarketCapUsd)),
              ...['factory','hook','router','traderAirdrop'].filter(k=>l[k]).map(k=>h('div.hub-line',k,
                h('a.hub-link',{href:c.explorer+'/address/'+l[k],title:l[k],target:'_blank',rel:'noopener noreferrer'},short(l[k])+' ↗')))))))
            : [h('p','Mainnet deployment records unavailable here.')]),
          h('a.hub-link',{href:'#/docs/risk'},'Risk disclosures →')));
    } finally { refresh.disabled=false; }
  }
  load();
  return {root:h('div',refresh,output),update:()=>output.update?.()};
}
