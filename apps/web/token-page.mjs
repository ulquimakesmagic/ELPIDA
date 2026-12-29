import { traderLink, canonical } from './wallet-label.mjs';
import { isKothContender, kingOfTheHill, curveProgress, isOfficial, OFFICIAL_LABEL } from './discovery.mjs';
import { isV4Token, isV2Token, v2DeploymentOf } from './v4-launchpad.mjs';
import { nowSeconds } from './clock.mjs';
import { snipeLabel } from '/curve-model.mjs';
import { assetIcon, chainIcon, pairAssetIcon } from './chain-ui.mjs';
// Token detail page: market figures with plain definitions, bonding-curve progress, trade panel,
// graduation actions, creator-fee summary and technical details.
import { h, icon, short, number, compact, avatar, tokenBanner, fmtValue, progressOf, lifecycle, copyButton, errorText, toast, usdRate, formatPrice, bar } from './ui.mjs';
import { tr } from './i18n.mjs';
import { solanaCashPanel } from './solana-cash-view.mjs';
import { cashBuyApplies, cashBuyEstimate, cashBalance, buyWithCash, parseUsdc, afterSlippage } from './cash-buy.mjs';
import { ensureSolanaWeb3, solanaWallets } from './solana-wallet.mjs';
import { usdcText } from './solana-cash.mjs';
import { withWalletTimeout, walletErrorText } from './wallet.mjs';
import { compactTradeAmount, exceedsRemaining } from './amounts.mjs';
import { workspaceChart } from './token-workspace-chart.mjs';
import { testStockStatus } from './test-stock.mjs';
import { stockRegionOff } from '/pairs.mjs';
const STOCK_LABELS = { fresh: 'Price fresh', 'market-closed': 'Market closed', stale: 'Price stale', 'corporate-action': 'Corporate action', paused: 'Issuer paused', outage: 'No price' };
import {holderTerminal} from './holder-terminal.mjs';
import {tokenWalletImage,watchEvmToken} from './wallet-token.mjs';
import { projectLinks, mobileTrade } from './community.mjs';
import {holderChat} from './holder-chat.mjs';
import {filterTrades} from './trade-filter.mjs';
import { tokenMarket } from './token-market.mjs';
import { v2LaunchTiers } from '/v2-economics.mjs';
import {filterByWho,topTraders,safetyChecks,quickAmounts,walletHolders,ownFeeBps} from './token-insights.mjs';
import { creatorSplitCard, creatorStrategyCard, identityAllocationCard, claimFeesTag, creatorWalletCard } from './creator-split.mjs';
const PAGE_SIZE = 20;
import { solanaCreatorVaultCard, solanaClaimTag } from './solana-creator-vault-view.mjs';
import { launchlabCreatorCard, launchlabFeesTag } from './launchlab-creator-view.mjs';
import { tokenLockCard } from './token-lock.mjs';
import { sellPresets, saveSellPresets, parseSellPresets, parsePercent, shareOfUnits, DEFAULT_SELL_PRESETS } from './sell-presets.mjs';
export { exceedsRemaining };

const metadataRequests = new Map();


/** The note under the swap for a Raydium LaunchLab token (16 Dec 2026: it showed the EVM launch-protection fee). */
function launchlabTradeNote(token) {
  const fee = Number(token.feeBps ?? 125) / 100, q = token.quoteSymbol ?? 'SOL';
  return token.graduated
    ? `Graduated: trading on its Raydium CPMM pool, where the liquidity is locked. Raydium's pool fee applies.`
    : `Trades on Raydium LaunchLab's bonding curve, in ${q}. Each trade pays ${number(fee, 2)}%: 1% to Elpida (50% to traders' monthly airdrop, 30% to the creator, 20% treasury) and the rest to Raydium. No launch-protection fee.`;
}

function dexName(ctx, token) {
  if (token.venue) return token.venue;
  if (token.dex) return token.dex;
  return ctx.mode === 'local' ? (ctx.config.dex ? 'Uniswap v3' : 'test') : ctx.wallet.dex?.name ?? 'test';
}

/** "3m ago" style relative age, used by the header and the trades table. */
export function ago(seconds) {
  const s = Math.max(0, Math.floor(nowSeconds() - seconds));
  if (s < 60) return `${s}s`;
  if (s < 3600) return `${Math.floor(s / 60)}m`;
  if (s < 86400) return `${Math.floor(s / 3600)}h`;
  if (s < 86400 * 30) return `${Math.floor(s / 86400)}d`;
  return `${Math.floor(s / 86400 / 30)}mo`;
}
const toSeconds = value => { const n = Number(value); return !Number.isFinite(n) || n <= 0 ? null : n > 1e12 ? Math.floor(n / 1000) : n; };

// Token trading workspace: token information, chart and activity, and wallet trading.
export function renderToken(ctx, address, { previousPage } = {}) {
  const state = ctx.state;
  const token = state.tokens.find(t => t.address.toLowerCase() === address.toLowerCase());
  if (!token) {
    // A token opened right after its launch can be ahead of the index for a few seconds (first Base mainnet launch,
    // 20 Nov): look again a few times before giving up.
    const tries = (renderToken.tries ??= new Map()), n = (tries.get(address) ?? 0) + 1;
    tries.set(address, n);
    if (n <= 6 && !state.disconnected && ctx.mode !== 'local') setTimeout(() => { if (location.hash.toLowerCase().includes(address.toLowerCase())) ctx.refresh?.(); }, 5000);
    return h('div', h('a.back-link', { href: '#/' }, icon('arrow-left', 'icon-sm'), 'Launches'),
      h('div.empty', h('h3', n <= 6 && !state.disconnected ? 'Looking for this token…' : 'Token not found on this network'), h('p', state.disconnected ? 'Connect your wallet to load this network.' : n <= 6 ? `If it was just launched, it appears here within a minute. Checking ${ctx.envLabel()} again…` : `This token is not listed on ${ctx.envLabel()}. It may belong to another network or to a local session that has restarted.`),
        h('a.btn.btn-primary', { href: '#/' }, 'Back to launches')));
  }
  const pct = progressOf(token), life = lifecycle(token), q = token.quoteSymbol ?? ctx.state?.nativeSymbol ?? 'ETH', dex = dexName(ctx, token);
  const chainKey = token.network ?? ctx.wallet?.net?.key ?? ctx.currentChain();
  const solana = String(chainKey).startsWith('solana') || ctx.mode === 'testnet' && ctx.wallet === ctx.solWallet;
  const explorer = token.url ? token.url.replace(/\/(token|address)\/.*$/, '') : ctx.mode === 'testnet' ? ctx.wallet?.net?.explorer : null;
  const addressUrl = a => explorer ? `${explorer}/address/${a}${solana && ctx.wallet.net.cluster !== 'mainnet' ? `?cluster=${ctx.wallet.net.cluster}` : ''}` : null;
  const launchHash = token.launchHash ?? token.hash ?? null;
  const txUrl = hash => explorer && hash ? `${explorer}/tx/${hash}${solana && ctx.wallet.net.cluster !== 'mainnet' ? `?cluster=${ctx.wallet.net.cluster}` : ''}` : null;
  const created = toSeconds(token.created);
  const isCreator = a => a && token.creator && canonical(a) === canonical(token.creator);
  const social = token.metadata ?? {};

  const priceSource=usdRate(token)===null?`No dollar price reference for ${q} yet.`:`USD estimate · ${token.usdReference.source??'Price reference'} · updated ${new Date(token.usdReference.updatedAt*1000).toLocaleString()}`;
  const pill=(href,label,glyph)=>h('a.tk-pill',{href,target:'_blank',rel:'noopener noreferrer',title:label},icon(glyph,'icon-sm'),label);
  const linkPills=[['website','Website','globe'],['twitter','X','at-sign'],['telegram','Telegram','send'],['discord','Discord','message-circle']].filter(([k])=>social[k]).map(([k,label,glyph])=>pill(social[k],label,glyph));
  const explorerHref=token.url??addressUrl(token.address);
  if (explorerHref) linkPills.push(pill(explorerHref, 'Explorer', 'arrow-up-right'));
  const description = social.description;
  // Curve progress: real reserve raised toward the reserve that completes the curve (net of the fee).
  // Model 10 shows the cost at the 1.25% base fee: during the first minute the anti-snipe fee would inflate it.
  const remainingDisplay = token.remainingBase ?? token.remainingBuy;
  // LaunchLab (16 Dec 2026): the pool's own raise target, so the bar and the sentence below agree ($7.07K vs $7.16K before).
  const reserve = Number(token.reserve || 0), llTarget = token.launchlab ? Number(token.raiseTarget || 0) : 0;
  const remainingNet = llTarget > 0 ? Math.max(0, llTarget - reserve) : Number(remainingDisplay || 0) * (1 - 0.0125);
  const target = reserve + remainingNet, poolName = token.launchlab ? 'Raydium CPMM' : dex, raisedPct = token.complete || token.graduated ? 100 : target > 0 ? reserve / target * 100 : pct;
  const curve = h('section.curve-strip', { 'aria-label': 'Bonding curve progress' },
    h('div.curve-line', h('span', token.graduated ? `Graduated to ${dex === 'test' ? 'a locked test pool' : dex}` : token.complete ? 'Curve complete · ready to graduate' : 'Curve'),
      h('span.meta', token.graduated ? 'Liquidity locked permanently' : target > 0 ? `${number(raisedPct, raisedPct < 1 ? 2 : 1)}% of ${fmtValue(target, token)}` : `${number(pct, 1)}% sold`)),
    bar(raisedPct, token.complete || token.graduated, 'Bonding curve progress'),
    !token.graduated ? h('p.small.muted', isV2Token(token) ? 'Liquidity stays in the same locked pool at graduation.' : token.complete ? token.launchlab ? 'Curve complete. Raydium is moving the liquidity into its locked Raydium CPMM pool.' : `Anyone can graduate it: the ${fmtValue(reserve, token)} reserve and the remaining tokens open a ${dex} pool with permanently locked liquidity.` : `Virtual bonding curve: purchases build the reserve. About ${fmtValue(remainingNet, token)} more completes it, then the liquidity moves into a locked ${poolName} pool.`) : null);

  const creatorFeesTotal=h('strong','Loading…');
  // V2 EVM tokens show the creator's 30% in the Allocations card (one wallet, a split, or X/website rows), read live from
  // the hook, so the separate lifetime "Creator fees" panel is not shown for them (Malik, 14 Nov).
  // Solana V2 tokens (16 Nov): the same, from the creator vault or the creator wallet (solana-creator-vault-view.mjs).
  const v2Allocations=(token?.deploymentModel==='v2-hook'&&!String(token.network??'').startsWith('solana'))||!!token?.solanaV2;
  const creatorFeesStat=h('section.tk-card.tk-fees',{'aria-label':'Creator fees',title:'Lifetime creator fees, including claimed amounts. LP fees include collected and currently collectible fees. Assets are shown separately.'},h('h2.tk-h','Creator fees'),creatorFeesTotal,h('p.hint','Lifetime total, including amounts already claimed.'),h('a.btn.btn-secondary.btn-sm',{href:'#/rewards'},'Claim fees',icon('arrow-right','icon-sm')));
  // LaunchLab (16 Dec, PEPE: $0 here, $9 on GMGN): the curve's real SOL is what buyers paid in and did not take out.
  // Scanners read the vault balance, which also holds Raydium's uncollected 0.25% protocol fee, and count it on both sides.
  const liquidityNote=token?.launchlab&&token.graduated?`The ${q} in its Raydium CPMM pool (Raydium's booked fees left out).`:token?.launchlab?'The SOL buyers have paid into the bonding curve and not taken back out. Scanners such as GMGN read the whole vault, which also holds Raydium\'s uncollected protocol fee, and count it twice (both sides of the pool), so they can show more.':isV2Token(token)?`The ${q} actually in the locked pool, paid in by buyers. A new token's pool starts with its tokens and no ${q}; some scanners count the token side too and show about the market cap as liquidity.`:'Actual quote assets in the curve or pool. Virtual reserves are excluded.';

  const chartIdentity = `${chainKey}:${token.address}`;
  const sameToken = previousPage?.dataset.chartIdentity === chartIdentity;
  const market = tokenMarket(token, q, { priceSource, liquidityNote, liquidityLabel: token?.launchlab && !token.graduated ? `${q} in curve` : 'Liquidity', graduation: graduationCap(ctx, token)?.label ?? null, previous: sameToken ? previousPage.querySelector('.tk-market') : null });
  // The desktop top bar is hidden on token pages (token.css) so the chart fits on first view; its wallet button is
  // mirrored here. The mirror only forwards clicks, so connect and account settings behave exactly as in the bar.
  const accountButton = document.getElementById('account-button'), accountLabel = document.getElementById('account-label');
  const walletText = h('span', accountLabel?.textContent?.trim() || 'Connect wallet');
  const walletMirror = accountButton ? h('button.btn-accent.btn-wallet.tk-wallet', { type: 'button', on: { click: () => accountButton.click() } }, icon('wallet', 'icon-sm'), walletText) : null;
  if (walletMirror && accountLabel && typeof MutationObserver === 'function') {
    const follow = new MutationObserver(() => { if (!walletMirror.isConnected) { follow.disconnect(); return; } walletText.textContent = accountLabel.textContent.trim() || 'Connect wallet'; });
    follow.observe(accountLabel, { childList: true, characterData: true, subtree: true });
  }
  const head = h('header.tk-head',
    h('nav.tk-crumb', { 'aria-label': 'Breadcrumb' },
      h('a', { href: '#/' }, icon('arrow-left', 'icon-sm'), 'Explore'),
      h('span', { 'aria-hidden': 'true' }, '/'), h('span.tk-crumb-now', token.symbol),
      h('span.tk-crumb-end', walletMirror)),
    h('p.tk-device-note', 'For the best experience, view this page on a PC or iPad.'));
  const brand = h('header.tk-profile',
    h('div.tk-id', h('span.tk-avatar', avatar(token, 'avatar-lg', { priority: true })),
      h('div.tk-id-copy', h('h1#tk-token-name', { title: token.name }, token.name,
        isOfficial({ ...token, network: token.network ?? ctx.wallet?.net?.key }) ? h('span.official-tick', { role: 'img', title: OFFICIAL_LABEL, 'aria-label': OFFICIAL_LABEL }, icon('badge-check', 'icon-sm')) : null),
        h('div.tk-pair-line', h('span.tk-pair-symbol', { title: `${token.symbol} / ${q}` }, token.symbol),
          h('span', { 'aria-hidden': 'true' }, '/'), pairAssetIcon(token, q), h('span.tk-pair-quote', { title: q }, q),
          created ? h('time', { dateTime: new Date(created * 1000).toISOString(), title: new Date(created * 1000).toLocaleString() }, ago(created)) : null)),
      copyButton(token.address, '')),
    h('div.tk-market-context',
      h('span', chainIcon(chainKey), ctx.envLabel()),
      h('span', dex === 'test' ? life.label : dex)),
    (stock => stock ? h('span.tk-stock-status', { 'data-ok': String(stock.usable), title: stock.reason ?? 'Stock price is fresh.' },
      icon('chart-candlestick', 'icon-xs'), `${q} · ${STOCK_LABELS[stock.status] ?? stock.status}`) : null)(testStockStatus(token.stock)),
    (token.antiSnipeActive && isV2Token(token) && Number(token.feeBps) > ownFeeBps(token)) ?
      h('p.hint.tk-launch-protection', `Launch protection active. The fee returns to ${(ownFeeBps(token) / 100).toFixed(2)}% within a minute.`) : null);
  const summary = h('section.tk-card.tk-summary', { 'aria-labelledby': 'tk-token-name' },
    brand,
    tokenBanner(token, { priority: true }),
    linkPills.length ? h('nav.tk-token-links', { 'aria-label': 'Token links' }, linkPills) : null,
    market.panel,
    identityAllocationCard(ctx, token), solanaCreatorVaultCard(ctx, token),
    creatorSplitCard(ctx, token), creatorWalletCard(ctx, token), tokenLockCard(ctx, token));
  summary.append(projectLinks(ctx,token,chainKey,summary));
  // Keep the embedded chart in place while indexed trades update the surrounding panels.
  const oldChart = sameToken && (previousPage.querySelector('.tk-gmgn') || previousPage.querySelector('.price-history'))
    ? previousPage.querySelector('.tk-pricecard') : null;
  const chart = oldChart ?? workspaceChart(ctx, token, q, chainKey, priceSource);
  oldChart?.updateMarket(token, priceSource);

  const addresses = h('section.address-row', { 'aria-label': 'Contract addresses and dates' },
    h('div', h('span', 'Token'), h('a', { href: addressUrl(token.address) ?? '#', target: '_blank', rel: 'noopener noreferrer' }, short(token.address))),
    token.curve ? h('div', h('span', 'Curve'), h('a', { href: addressUrl(token.curve) ?? '#', target: '_blank', rel: 'noopener noreferrer' }, short(token.curve))) : null,
    token.pool && !/^0x0+$/.test(token.pool) && token.graduated ? h('div', h('span', 'Pool'), h('a', { href: addressUrl(token.pool) ?? '#', target: '_blank', rel: 'noopener noreferrer' }, short(token.pool))) : null,
    created ? h('div', h('span', 'Launched'), h('strong', new Date(created * 1000).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' }))) : null,
    token.graduated && toSeconds(token.completedAt ?? token.graduatedAt) ? h('div', h('span', 'Graduated'), h('strong', new Date(toSeconds(token.completedAt ?? token.graduatedAt) * 1000).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' }))) : null);

  const about = h('section.about', { 'aria-labelledby': 'about-title' }, h('h2#about-title', 'About'),
    h('p.section-text', token.metadata?.description || 'The creator has not added a description.'),
    token.metadataURI ? h('p.small.muted', token.metadataStatus === 'unavailable' ? 'Published metadata is temporarily unavailable.' : 'Metadata reference recorded on-chain.') : null,
    h('div.tk-links',
      isV2Token(token) ? h('span.tk-tag', { title: 'Base trading fee' },
        `${ctx.wallet?.net?.mainnet ? 'ELPIDA' : 'V2 test'} · ${(ownFeeBps(token) / 100).toFixed(2)}% fee`)
        : isV4Token(token) ? h('span.tk-tag', 'Model 11 test') : null,
      kothTag(ctx, token), claimFeesTag(ctx, token), solanaClaimTag(ctx, token), launchlabFeesTag(ctx, token),
      copyButton(`${location.origin}/token/${encodeURIComponent(chainKey)}/${token.address}`, 'Share token')));
  if(ctx.mode==='testnet'&&!solana){
    const walletToken={...token,network:ctx.wallet.net.key};
    const image=tokenWalletImage(walletToken,location.origin);
    const status=h('p.small.muted',{role:'status','aria-live':'polite'});
    const add=h('button.btn.btn-secondary.btn-sm',{type:'button',disabled:!ctx.wallet.address,on:{click:async()=>{
      add.disabled=true;status.textContent=tr('Waiting for your wallet…');
      try{
        const result=await withWalletTimeout(watchEvmToken({provider:ctx.wallet.eth,chainId:ctx.wallet.net.chainId,token:walletToken,origin:location.origin}),ctx.wallet.walletName);
        status.textContent=result.status==='added'?'Wallet accepted the token request. Image display depends on the wallet.':result.status==='unsupported'?'This wallet does not support adding tokens by request. Its own token-data service controls discovery and logos.':'Token request cancelled or not accepted.';
      }catch(e){status.textContent=errorText(e);}finally{add.disabled=false;}
    }}},icon('wallet','icon-sm'),'Add to wallet');
    about.append(h('details',h('summary','Wallet logo and token metadata'),
      h('p.small.muted',image?'A public logo URL is available. Wallets decide whether to use it.':'No public logo is available yet. Publish the token image before requesting wallet display.'),
      image?h('a.link',{href:image,target:'_blank',rel:'noopener noreferrer'},'Open token image'):null,
      h('p',h('a.link',{href:'/api/wallet-tokenlist.json?network='+encodeURIComponent(ctx.wallet.net.key),target:'_blank',rel:'noopener noreferrer'},'Open this network’s token list')),
      h('p.small.muted',`Phantom may use its own data providers. Publishing here does not guarantee a logo or a verified badge.${ctx.config?.siteMode === 'mainnet' ? '' : ' Testnet indexing can differ from mainnet.'}`),
      add,!ctx.wallet.address?h('p.hint','Connect an EVM wallet to request adding this token.'):null,status));
  }
  const tech = h('details.tech', h('summary', 'Technical details', icon('chevron-down', 'icon-sm')), h('dl.kv',
    h('dt', 'Token address'), h('dd', token.address),
    token.curve ? [h('dt', 'Bonding curve'), h('dd', token.curve)] : null,
    token.pool && !/^0x0+$/.test(token.pool) ? [h('dt', 'Pool'), h('dd', token.pool)] : null,
    token.pumpPool ? [h('dt', `${token.venue ?? 'DEX'} pool`), h('dd', token.pumpPool)] : null,
    token.quoteAddress && !/^0x0+$/.test(token.quoteAddress) ? [h('dt', `${q} address`), h('dd', token.quoteAddress)] : null,
    h('dt', 'Creator'), h('dd', token.creator ?? '—'), h('dt', 'Creator fee wallet'), h('dd', token.reward ?? '—'),
    h('dt', 'Trading reserve'), h('dd', fmtValue(Number(token.reserve ?? 0), token)),
    h('dt', 'Fees not yet distributed'), h('dd', `${number(token.creatorFees, 6)} ${q} to the creator`),
    h('dt','Market cap convention'),h('dd','Explore market cap uses price × current total supply (FDV). The token page shows the same figure as both Market cap and FDV: the supply is fixed and fully minted at launch.'),
    token.metadataURI ? [h('dt', 'Metadata URI'), h('dd', token.metadataURI)] : null));

  // Safety: facts the contracts guarantee, plus dev and top-10 holdings once the holder list arrives.
  const safetyList = h('ul.tk-safety-list');
  const drawSafety = holders => safetyList.replaceChildren(...safetyChecks(token, { holders, dex: token.launchlab ? 'its Raydium CPMM pool' : dex }).map(c => h(`li.${c.ok ? 'is-ok' : 'is-warn'}`, h('span.tk-safety-mark', { 'aria-hidden': 'true' }, c.ok ? '✓' : '!'), h('span', c.text))));
  drawSafety(null);
  const safety = h('section.tk-card.tk-safety', { 'aria-label': 'Safety' }, h('h2.tk-h', 'Safety'), safetyList, h('p.hint', 'Checks come from the contracts and indexed holders. A warning is worth a look, not a verdict.'));
  const me = ctx.mode === 'testnet' ? ctx.wallet?.address : ctx.state.wallet;
  if (txUrl(launchHash)) about.append(pill(txUrl(launchHash), 'Launch transaction', 'arrow-up-right'));
  const info = h('div.tk-info.stack', addresses, about, tech);
  // Price, market cap and liquidity follow every trade (Malik, 23 November 2026: they waited for the app's minute-long
  // background refresh). The server indexes each block within a few seconds; a trade of this token re-reads the listing,
  // at most once every 3 seconds.
  let statsAt = 0, statsTimer = null;
  const liveStats = () => { if (statsTimer) return; const wait = Math.max(0, statsAt + 3000 - Date.now()); statsTimer = setTimeout(() => { statsTimer = null; statsAt = Date.now(); if (location.hash.toLowerCase().includes(String(token.address).toLowerCase())) ctx.refresh?.({ preserveInput: true }).catch?.(() => {}); }, wait); };
  const activity = marketActivity(ctx, token, q, { addressUrl, isCreator, me, info,
    onCounts: ({ holders }) => market.setHolders(holders),
    onHolders: rows => drawSafety(rows), onLiveTrade: () => { chart.refresh?.(); document.dispatchEvent(new CustomEvent('elpida:trade', { detail: { token: token.address } })); liveStats(); } });
  const desk=holderTerminal(ctx, token, { onMarket: market.setActivity });
  const trade = tradePanel(ctx, token, { dex, solana });
  const project = h('div.tk-project.stack',
    description ? h('section.tk-card.tk-description', h('h2.tk-h', 'Token description'), h('p', description)) : null,
    creatorStrategyCard(ctx, token), token?.launchlab ? launchlabCreatorCard(ctx, token) : v2Allocations ? null : creatorFeesStat, curve, safety);
  const overview = h('aside.tk-overview', { 'aria-label': 'Token overview' }, summary, project);
  const rail = h('aside.tk-rail', { 'aria-label': 'Trading and position' }, trade, desk.position);
  let page = previousPage;
  if (oldChart) {
    page.querySelector('.tk-head').replaceWith(head);
    page.querySelector('.tk-overview').replaceWith(overview);
    page.querySelector('.tk-rail').replaceWith(rail);
    page.querySelector('.tk-records').replaceWith(activity);
  } else {
    page = h('div.tk-page', { 'data-chart-identity': chartIdentity }, head,
      h('div.tk-workspace', h('div.tk-layout', overview, h('div.tk-center', chart, activity), rail)));
  }
  page.querySelector('.hub-trade')?.remove();
  page.append(mobileTrade(trade,chart));
  async function loadCreatorFees(){if(!creatorFeesStat.isConnected)return;try{const result=await ctx.api(`creator-fees?network=${encodeURIComponent(token.network??ctx.currentChain())}&token=${encodeURIComponent(token.address)}`);if(!creatorFeesStat.isConnected)return;if(result.status==='ready'){creatorFeesTotal.textContent=result.assets.filter(a=>Number(a.amount)>0).map(a=>`${number(a.amount,6)} ${a.symbol}`).join(' + ')||`0 ${q}`;creatorFeesStat.title=`Lifetime creator fees through indexed block ${result.indexedBlock}, including claimed amounts. Token and quote assets are shown separately.`;}else{creatorFeesTotal.textContent=tr(result.status==='loading'?'Loading…':'Unavailable');}}catch{creatorFeesTotal.textContent=tr('Unavailable');}if(creatorFeesStat.isConnected)setTimeout(loadCreatorFees,15000);}
  queueMicrotask(loadCreatorFees);
  return page;
}

const WHO_LABELS={all:'All',dev:'Dev',mine:'Mine',large:'Large'};
const WHO_TITLES={all:'Every indexed trade',dev:"The creator's trades",mine:'Trades from your connected wallet',large:'The largest tenth of the indexed trades by size'};
const TAB_LABELS={trades:'Trades',holders:'Holders',traders:'Top traders',info:'Info',chat:'Holder chat'};
function marketActivity(ctx,token,q,{addressUrl,isCreator,me,info,onCounts,onHolders,onTrades,onLiveTrade}){
  const content=h('div',h('p.muted.small','Loading trades…')),total=h('span.meta'),tabs=h('div.tk-tabs',{role:'tablist','aria-label':'Token activity'});
  let selected='trades',revision=0,side='all',who='all',chatView=null,pageNo=0,counts={trades:null,holders:null};
  // Trades and holders come in pages of 20 with Prev / Next (Malik, 30 Nov: "we need to paginate the trades section").
  const pager=(count,label)=>{const pages=Math.ceil(count/PAGE_SIZE);if(pages<=1)return null;pageNo=Math.min(pageNo,pages-1);
    return h('nav.tk-pager',{'aria-label':`${label} pages`},h('button.btn.btn-ghost.btn-sm',{type:'button',disabled:pageNo===0,'aria-label':`Previous ${label} page`,on:{click:()=>{pageNo--;load();}}},icon('arrow-left','icon-sm'),'Prev'),
      h('span.small.muted',{'aria-live':'polite'},`Page ${pageNo+1} of ${pages}`),h('button.btn.btn-ghost.btn-sm',{type:'button',disabled:pageNo>=pages-1,'aria-label':`Next ${label} page`,on:{click:()=>{pageNo++;load();}}},'Next',icon('arrow-right','icon-sm')));};
  const sideFilter=h('label.trade-side-filter',h('span.visually-hidden','Side'),h('select.select',{'aria-label':'Filter trades by side',on:{change:event=>{side=event.target.value;pageNo=0;load();}}},...['all','buy','sell'].map(value=>h('option',{value},value==='all'?'Buys and sells':value==='buy'?'Buys':'Sells'))));
  const whoGroup=h('div.tk-who',{role:'group','aria-label':'Show trades from'});
  const drawWho=()=>whoGroup.replaceChildren(...Object.keys(WHO_LABELS).map(key=>h('button',{type:'button',title:WHO_TITLES[key],'aria-pressed':String(who===key),disabled:key==='mine'&&!me,on:{click:()=>{who=key;pageNo=0;load();}}},WHO_LABELS[key])));
  const controls=h('div.activity-controls',whoGroup,sideFilter,total);
  const panel=h('section.tk-card.tk-records',h('div.tk-records-head',tabs,controls),content);
  // The token carries the network it was listed on. Using it beats a race: route() hands a deep link's network to
  // chooseChain() and returns, so the view can render while the switch is still finishing and every request would
  // then be sent to the chain the reader came from.
  const tokenNetwork=token.network??ctx.currentChain();
  const base=ctx.mode==='local'?`tokens/${token.address}`:`public/tokens/${token.address}`,
    net=ctx.mode==='local'?'':`?network=${encodeURIComponent(tokenNetwork)}`;
  // What went wrong, in terms a reader can act on: the network, the path and the status or reason.
  const failedRequest=error=>{
    const url=error?.requestUrl??'';
    const network=/[?&]network=([^&]+)/.exec(url)?.[1]??(ctx.mode==='local'?'local':ctx.currentChain());
    const path=url.split('?')[0]||'';
    const reason=String(error?.message??error??'').slice(0,120)||'no response';
    return `Requested ${path} on ${network}: ${reason}`;
  };
  // The Uniswap v4 pool holds the tokens not yet bought, so it is a holder and is counted (Malik, 7 December 2026).
  // The indexer leaves it out of the holder list, which the safety checks read; it is added here for the count and table.
  const poolRow=()=>{const n=Number(token.poolTokens),s=Number(token.supply);return token.pool&&!/^0x0+$/.test(token.pool)&&n>0?{address:token.pool,balance:String(token.poolTokens),supplyShare:String(s>0?n/s:0)}:null;};
  const withPool=rows=>{const p=poolRow();return p?[p,...(rows??[]).filter(r=>String(r?.address).toLowerCase()!==String(token.pool).toLowerCase())]:rows??[];};
  const holderCount=rows=>walletHolders(rows,token).length+(poolRow()?1:0);
  const fetchKind=async kind=>{const url=`${base}/${kind}${net}`;try{return await ctx.api(url);}
    // The reader needs to know which request failed, not just that one did: a token page opened for another
    // network looks identical to an indexer outage.
    catch(error){if(error&&typeof error==='object'){error.requestUrl=url;error.kind=kind;}throw error;}};
  const usd=usdRate(token);
  const priceCell=row=>{const price=Number(row.quoteAmount)/Number(row.tokenAmount);return Number.isFinite(price)&&price>0&&usd!==null?formatPrice(price*usd):'—';};
  const money=v=>{v=Number(v);if(!Number.isFinite(v)||usd===null)return '—';const d=v*usd;return d!==0&&Math.abs(d)<0.01?(d<0?'-<$0.01':'<$0.01'):(d<0?'-$':'$')+number(Math.abs(d),2);};
  const amountCell=row=>money(row.quoteAmount);
  const isMe=a=>me&&a&&canonical(a)===canonical(me);
  const trader=a=>h('span.trader',traderLink(ctx,tokenNetwork,a,addressUrl(a)),isCreator(a)?h('span.badge-dev',{title:'The creator of this token'},'Dev'):null,isMe(a)?h('span.badge-you',{title:'Your connected wallet'},'You'):null);
  const role=a=>{const x=String(a??'').toLowerCase();if(isCreator(a))return 'Creator';if(token.curve&&x===token.curve.toLowerCase())return 'Curve';if(token.pool&&x===String(token.pool).toLowerCase())return 'Liquidity pool';if(/^0x0{40}$|^0x0{36}dead$/.test(x))return 'Burn';return null;};
  const kinds=['trades','holders','traders','info','chat'];
  function drawTabs(){tabs.replaceChildren(...kinds.map(kind=>h('button',{type:'button',role:'tab','aria-selected':String(selected===kind),on:{click:()=>{selected=kind;pageNo=0;load();}}},TAB_LABELS[kind],counts[kind]!=null?h('span.tk-count',String(counts[kind])):null)));}
  const txLink=row=>row.hash&&addressUrl(row.account)?addressUrl(row.account).replace(/\/address\/[^?]+/,'/tx/'+row.hash):null;
  async function load(){const current=++revision;
    chatView?.dispose();chatView=null;drawTabs();drawWho();
    controls.hidden=!['trades','holders','traders'].includes(selected);whoGroup.hidden=sideFilter.hidden=selected!=='trades';total.textContent='';
    if(selected==='chat'){chatView=holderChat(ctx,token);content.replaceChildren(chatView.element);return;}
    if(selected==='info'){content.replaceChildren(info);return;}
    try{const fetched=await fetchKind(selected==='traders'?'trades':selected);if(current!==revision||!panel.isConnected)return;
      // A live reload carries the newest list, so the tab count follows it instead of keeping the first load's figure.
      const kind=selected==='traders'?'trades':selected,count=kind==='trades'?`${fetched.length}${fetched.length>=100?'+':''}`:kind==='holders'?`${holderCount(fetched)}${fetched.length>=50?'+':''}`:null;
      if(count!==null&&counts[kind]!==count){counts={...counts,[kind]:count};onCounts({trades:counts.trades,holders:counts.holders});drawTabs();}
      if(selected==='trades'){onTrades?.(fetched);
        const all=filterTrades(filterByWho(fetched,who,{creator:token.creator,me}),side),nav=pager(all.length,'trades'),rows=all.slice(pageNo*PAGE_SIZE,(pageNo+1)*PAGE_SIZE);
        total.textContent=tr(`${all.length} of ${fetched.length}${fetched.length>=100?'+':''} recent trades`);
        const table=h('table.market-table.tk-table',h('thead',h('tr',...['Time','Type','$'+token.symbol,'Amount','Trader','Price'].map((l,i)=>h('th',{scope:'col',class:i===0||i===1||i===4?'':'num'},l)))),h('tbody',rows.map(row=>h('tr',{class:`tk-row tk-row-${row.side==='buy'?'buy':'sell'}`},
            h('td.tk-time',txLink(row)?h('a',{href:txLink(row),target:'_blank',rel:'noopener noreferrer',title:new Date(row.timestamp*1000).toLocaleString()},ago(row.timestamp)+' ago'):ago(row.timestamp)+' ago'),
            h('td',h(`span.tk-badge.tk-${row.side==='buy'?'buy':'sell'}`,row.side==='buy'?'Buy':'Sell')),
            h('td.num',compact(row.tokenAmount)),h('td.num',amountCell(row)),h('td',trader(row.account)),h('td.num',priceCell(row))))));
        const empty=who==='mine'?'No trades from your wallet in the recent indexed trades.':who==='dev'?'The creator has no trades in the recent indexed trades.':side==='all'?'No trades yet.':`No ${side==='buy'?'buys':'sells'} in the recent indexed trades.`;
        content.replaceChildren(...[rows.length?h('div.table-scroll',table):h('p.muted.small.tk-empty',empty),nav].filter(Boolean));
      }else if(selected==='traders'){onTrades?.(fetched);
        const rows=topTraders(fetched,20);
        total.textContent=tr(`From the ${fetched.length}${fetched.length>=100?'+':''} most recent trades`);
        const table=h('table.market-table.tk-table',h('thead',h('tr',...['#','Trader','Bought','Sold','Net','Trades'].map((l,i)=>h('th',{scope:'col',class:i>1?'num':''},l)))),h('tbody',rows.map((row,i)=>h('tr',{class:'tk-row'},h('td',String(i+1)),h('td',trader(row.account)),h('td.num',money(row.bought)),h('td.num',money(row.sold)),h('td.num',{class:row.net>0?'up':row.net<0?'down':''},money(row.net)),h('td.num',h('span.up',String(row.buys)),' / ',h('span.down',String(row.sells)))))));
        content.replaceChildren(rows.length?h('div.table-scroll',table):h('p.muted.small.tk-empty','No trades yet.'),h('p.meta','Net is what a wallet took out minus what it put in. Tokens still held are not counted.'));
      }else{onHolders?.(fetched);
        const listed=withPool(fetched),nav=pager(listed.length,'holders'),rows=listed.slice(pageNo*PAGE_SIZE,(pageNo+1)*PAGE_SIZE);
        total.textContent=tr(`${holderCount(fetched)}${fetched.length>=50?'+':''} holders`);
        const table=h('table.market-table.tk-table',h('thead',h('tr',...['#','Holder','Balance','Share'].map((l,i)=>h('th',{scope:'col',class:i>1?'num':''},l)))),h('tbody',rows.map((row,i)=>{const share=Number(row.supplyShare)*100,r=role(row.address);return h('tr',{class:'tk-row'},h('td',String(pageNo*PAGE_SIZE+i+1)),h('td',r&&r!=='Creator'?h('a.tk-trader',{href:addressUrl(row.address),target:'_blank',rel:'noopener noreferrer'},short(row.address)):trader(row.address),r?h('span.tk-role',r):null),h('td.num',compact(row.balance)),h('td.num.tk-share',h('span',number(share,2)+'%'),h('span.tk-minibar',{'aria-hidden':'true'},h('i',{style:{width:`${Math.min(100,Math.max(1,Number(row.supplyShare)*400))}%`}}))));})));
        content.replaceChildren(...[rows.length?h('div.table-scroll',table):h('p.muted.small.tk-empty','No holders yet.'),nav,h('p.meta',poolRow()?'Wallets and the locked Uniswap v4 pool. The burn address is not counted. Shares use the full 1B supply.':'Wallets only: the curve, the DEX pool and the burn address are not counted. Shares use the full 1B supply.')].filter(Boolean));
      }
    }catch(error){if(current===revision)content.replaceChildren(h('p.muted.small',`Trades are still indexing or temporarily unavailable. ${failedRequest(error)}`),h('button.btn.btn-secondary.btn-sm',{type:'button',on:{click:load}},'Retry'));}
  }
  Promise.allSettled([fetchKind('trades'),fetchKind('holders')]).then(([t,hd])=>{const f=r=>r.status==='fulfilled'?r.value:null,tr=f(t),ho=f(hd);if(tr)onTrades?.(tr);if(ho)onHolders?.(ho);const wallets=ho?holderCount(ho):null;counts={trades:tr?`${tr.length}${tr.length>=100?'+':''}`:null,holders:ho?`${wallets}${ho.length>=50?'+':''}`:null};onCounts({trades:counts.trades,holders:counts.holders});if(panel.isConnected)drawTabs();});
  // Live: a streamed trade of this token reloads the open table and the chart at once; a light poll covers a dropped
  // stream (only when the newest trade changed, so an idle page does not redraw).
  let liveTimer=null,newest=null;
  const refreshLive=()=>{clearTimeout(liveTimer);liveTimer=setTimeout(()=>{if(!panel.isConnected)return;if(['trades','traders','holders'].includes(selected))load();onLiveTrade?.();},350);};
  const same=a=>String(a??'').toLowerCase()===String(token.address).toLowerCase();
  const onStream=event=>{if(!panel.isConnected){window.removeEventListener('elpida:trades',onStream);return;}if((event.detail?.trades??[]).some(t=>same(t.address)))refreshLive();};
  window.addEventListener('elpida:trades',onStream);
  const poll=setInterval(async()=>{
    if(!panel.isConnected){clearInterval(poll);window.removeEventListener('elpida:trades',onStream);return;}
    if(document.hidden)return;
    try{const rows=await fetchKind('trades'),top=rows[0]?`${rows[0].hash}:${rows[0].index??0}`:'';if(newest!==null&&top!==newest)refreshLive();newest=top;}catch{/* the next poll retries */}
  },8000);
  load();return panel;
}

/** King of the Hill: the crowned token closest to graduating, or a contender with 80%+ of its curve sold. */
function kothTag(ctx, token) {
  if (!isKothContender(token)) return null;
  const king = kingOfTheHill(ctx.allTokens?.() ?? []), crowned = king && king.address?.toLowerCase() === token.address?.toLowerCase() && (king.network ?? '') === (token.network ?? king.network ?? '');
  const pct = Math.round(curveProgress(token) * 100);
  return h('span.tk-tag.tk-tag-koth', { 'data-king': crowned ? 'true' : undefined, title: crowned ? 'King of the Hill: the token closest to graduating right now' : `King of the Hill contender: ${pct}% of the curve sold` }, icon('crown', 'icon-xs'), crowned ? `King of the Hill · ${pct}%` : `KOTH · ${pct}%`);
}
/** Ondo pause or sValue change coming for this token's stock quote (from /api/public/stock-status). Fills in when the
 * server has Ondo's API key; otherwise stays empty. Onchain trading continues during these pauses. */
export function ondoStockNotice(summary, symbol, now = Date.now()) {
  const e = (summary?.events ?? []).find(x => x.symbol === symbol);
  if (!e) return null;
  const when = t => t ? new Date(t).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }) : null;
  const span = e.start && e.end ? `${when(e.start)} to ${when(e.end)}` : e.start ? `from ${when(e.start)}` : 'until further notice';
  const live = e.status === 'active' || (e.start && Date.parse(e.start) <= now);
  return `${symbol}: Ondo ${live ? 'has' : 'will have'} ${e.kind === 'paused' ? 'paused' : 'limited'} minting and redemption for ${e.reason}, ${span}.${e.sValueChanges ? ' Its share multiplier changes, so the stock price used here will step.' : ''} Trading here continues.`;
}
function ondoNotice(token, q) {
  if (token.pair !== 'xstock' || !/^[A-Za-z0-9.]{1,16}on$/.test(q)) return null;
  const note = h('p.callout.callout-warn.small.tk-ondo-note', { role: 'status', hidden: true });
  fetch(`/api/public/stock-status?symbol=${encodeURIComponent(q)}`).then(r => r.ok ? r.json() : null).then(s => { const text = ondoStockNotice(s, q); if (text) { note.textContent = text; note.hidden = false; } }).catch(() => {});
  return note;
}
/**
 * Where a V2 token graduates, as a market cap, from its own launchpad's terms ($3K → $30K, $20K → $100K); null when the
 * launchpad is not known here (Solana, older models, a network without the terms).
 */
export function graduationCap(ctx, token) {
  if (!isV2Token(token) || token.solanaV2 || token.graduated || token.complete) return null;
  let tiers = []; try { tiers = v2LaunchTiers(ctx.networkByKey?.(token.network)); } catch { return null; }
  const f = String(token.factory ?? '').toLowerCase(), hk = String(token.hook ?? '').toLowerCase();
  const t = tiers.find(x => (f && x.deployment?.factory?.toLowerCase() === f) || (hk && x.deployment?.hook?.toLowerCase() === hk));
  return t ? { usd: t.graduationUsd, label: t.graduationLabel } : null;
}
export function tradePanel(ctx, token, { dex, solana }) {
  const q = token.quoteSymbol ?? ctx.state?.nativeSymbol ?? 'ETH';

  // Raydium LaunchLab tokens (15 December 2026): Raydium moves a complete curve into its CPMM pool itself. A graduated
  // token trades here on that pool (16 December 2026), through the usual panel; the link stays for when it cannot be read.
  if (token.launchlab && token.complete && !token.graduated) {
    const link = token.graduated && token.dexUrl ? h('a.btn.btn-primary.btn-block', { href: token.dexUrl, target: '_blank', rel: 'noopener noreferrer' }, 'Trade on Raydium') : null;
    return h('section.panel.trade-panel', h('h2', token.graduated ? 'Graduated to Raydium' : 'Curve complete'),
      h('p.muted', { role: 'status' }, token.graduated ? 'This token now trades in its Raydium pool. 90% of the pool\'s liquidity was burned at graduation.' : 'Raydium is moving the raised SOL and the remaining tokens into a Raydium pool. Nothing is needed from you; trading opens there in a moment.'), link);
  }
  // A migrated Solana token trades here too, through its locked Raydium (SOL pairs) or PumpSwap pool (solana-wallet).
  if (token.complete && !token.graduated) {
    const error = h('p.error-text', { role: 'alert' });
    const label = solana && token.dex ? `Migrate to ${token.dex}` : `Graduate to ${dex === 'test' ? 'a locked test pool' : dex}`;
    // Model 10 escape hatch: if graduation keeps failing for 24 h, anyone can reopen the curve for trading.
    const reopenAt = Number(token.reopenableAt) || null, canReopen = reopenAt && nowSeconds() >= reopenAt;
    const reopenNote = reopenAt ? h('p.small.muted', canReopen ? 'Graduation has not happened within 24 hours of completion, so anyone can reopen the curve and every holder can trade again.' : `If graduation keeps failing, anyone can reopen the curve for trading from ${new Date(reopenAt * 1000).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' })}.`) : null;
    const reopen = canReopen ? h('button.btn.btn-secondary.btn-block', { type: 'button', 'data-busy-disable': '', on: { click: async () => { error.textContent = ''; try { await ctx.run('reopen', { token: token.address }); } catch (e) { error.textContent = errorText(e); } } } }, 'Reopen curve trading') : null;
    const automatic = token.network === 'base-sepolia';
    const progress = h('p.muted', {role:'status'}, automatic ? 'Checking automatic graduation…' : `Curve trading has stopped. ${label} to open the DEX pool. ${solana ? token.dex === 'Raydium' ? 'You lend about 0.19 SOL for Raydium\'s pool fee and rent; the raised SOL repays all of it in the same transaction.' : 'You advance about 0.05 SOL of account rent; the unused part is refunded in the same transaction.' : 'You pay the network fee.'}`);
    if(automatic)fetch('/api/graduation/status').then(r=>{if(!r.ok)throw new Error();return r.json();}).then(s=>{
      progress.textContent = token.factory && s.factory && token.factory.toLowerCase() !== s.factory.toLowerCase() ? 'This legacy token is outside the automatic graduation service. Manual graduation remains available below.' : !s.enabled ? 'Automatic graduation is awaiting operator setup. No further purchase is needed.' : s.reason === 'needs_gas' || s.reason === 'daily_budget' ? 'Graduation is waiting for the operator to replenish its gas budget. No payment is required from you.' : s.state === 'retrying' || s.reason ? 'Automatic graduation encountered a delay. The operator will retry; no payment is required from you.' : 'Graduation is processed automatically. Elpida pays the network fee; no action is required from you.';
    }).catch(()=>{progress.textContent=tr('Graduation status is temporarily unavailable. No further purchase is needed.');});
    const manual = h('button.btn.btn-secondary.btn-block', { type: 'button', 'data-busy-disable': '', on: { click: async () => { error.textContent = ''; try { await ctx.run('graduate', { token: token.address }); } catch (e) { error.textContent = errorText(e); } } } }, label);
    return h('section.panel.trade-panel', h('h2', automatic ? 'Graduation pending' : 'Curve complete'), progress,
      automatic ? h('details',h('summary.small.muted','Manual fallback'),h('p.small.muted','Optional: submit graduation yourself and pay network gas.'),manual) : manual, reopenNote, reopen, error);
  }
  let settlement='pair',nativeQuote=null;
  const native=ctx.wallet?.net?.nativeCurrency?.symbol??(solana?'SOL':q);
  const routed=()=>settlement==='native'&&token.pair!=='native';
  // Cash (USDC in the linked Solana wallet) pays a buy on this network in one signature (cash-buy.mjs).
  const cashOffered=!solana&&cashBuyApplies(ctx,token);
  const cash=()=>cashOffered&&side==='buy'&&settlement==='cash';
  let cashHeld=null,cashFloor=0n;
  const currency=()=>cash()?'USDC':routed()?native:q;
  let side = 'buy', revision = 0, timer, quoteReady = false, submitting = false;
  let syncCash = () => {};
  const amount = h('input.input#trade-amount', { type: 'number', min: '0', step: 'any', inputmode: 'decimal', placeholder: '0.00', required: true, 'aria-describedby': 'trade-balance' });
  const unit=h('div.swap-asset-slot'),receiveUnit=h('div.swap-asset-slot'),routeLabel=h('p.swap-route');
  const currencyIcon = symbol => symbol === q ? pairAssetIcon(token, q) : assetIcon(symbol);
  const chip=(symbol,isToken=false)=>h('span.swap-asset',isToken?avatar(token,'',{size:128}):currencyIcon(symbol),h('span',symbol));
  function picker(){
    if(token.pair==='native'&&!(cashOffered&&side==='buy'))return chip(q);
    const menu=h('div.swap-asset-menu',{hidden:true});
    const button=h('button.swap-asset',{type:'button','aria-label':'Choose trading currency','aria-expanded':'false',on:{click:()=>{menu.hidden=!menu.hidden;button.setAttribute('aria-expanded',String(!menu.hidden));}}},currencyIcon(currency()),currency(),icon('chevron-down','icon-sm'));
    const choices=token.pair==='native'?[['cash','USDC','From your Solana wallet','Cash (USDC)'],['pair',q,'From this network']]:[['pair',q,'Paired token'],['native',native,'Native coin']];
    for(const [value,symbol,label,title=symbol] of choices)menu.append(h('button.swap-asset-option',{type:'button','aria-pressed':String(settlement===value),on:{click:()=>{if(submitting)return;settlement=value;rememberPay();setSide(side);}}},currencyIcon(symbol),h('span',h('strong',title),h('small',label)),settlement===value?icon('check','icon-sm'):null));
    menu.addEventListener('keydown',e=>{if(e.key==='Escape'){menu.hidden=true;button.setAttribute('aria-expanded','false');button.focus();}});
    return h('div.swap-picker',button,menu);
  }
  const balance = h('p.hint#trade-balance');
  const shortcuts = h('div.shortcuts', { role: 'group', 'aria-label': 'Amount shortcuts' });
  const out = h('strong', '0.00'), fee = h('strong', '—'), minOut = h('strong', '—'), feeNote = h('p.hint');
  // Live anti-snipe countdown ("Launch fee window: 47% → 4% in 31 s", ending at the token's own fee) while the first minute lasts.
  const feeWindow = h('p.hint.fee-window', { role: 'status', 'aria-live': 'off' });
  let feeTicks = 0;
  const tickFeeWindow = () => {
    const label = token.launchedAt && !token.complete && !token.graduated ? snipeLabel(token.launchedAt, nowSeconds(), token.feeSchedule ?? (token.feeBps ? { base: Number(token.feeBps) } : {})) : null;
    feeWindow.textContent = label ? tr(label) : ''; feeWindow.hidden = !label;
    if (label) {
      feeTicks++;
      // Refresh an entered quote every 5 s while the fee falls; stop once the panel leaves the page.
      if (feeTicks % 5 === 0 && Number(amount.value) > 0) quote();
      if (feeTicks < 3 || feeWindow.isConnected) setTimeout(tickFeeWindow, 1000);
    } else if (feeTicks) { feeTicks = 0; if (Number(amount.value) > 0) quote(); }
  };

  const error = h('p.error-text', { role: 'alert' });
  const slippage = h('select.select#trade-slippage', [['0.1', '0.1%'], ['0.5', '0.5%'], ['1', '1%'], ['3', '3%'], ['5', '5%']].map(([v, l]) => h('option', { value: v, selected: v === '1' }, l)));
  const submit = h('button.btn.btn-block.btn-lg', { type: 'submit', disabled:true });
  const walletHere=ctx.mode!=='testnet'||!!ctx.wallet?.address;
  // Cash needs only the two linked accounts, not a wallet connected to this network.
  const cashReady=()=>!!ctx.solWallet?.address&&!!ctx.evmAccount;
  let connected=walletHere;
  const rememberPay=()=>{if(cashOffered)try{localStorage.setItem('elpida:pay-with',settlement);}catch{}};
  // Not connected (Malik, 7 December 2026): the swap button connects the wallet instead of a disabled Buy.
  const updateSubmit = () => { submit.disabled = connected ? (!quoteReady || submitting) : false; };
  // The cash amounts shown; the minimum shown is the least the purchase may deliver.
  const showCash=tokens=>{
    const whole=v=>Number(v/10n**9n)/1e9;
    cashFloor=afterSlippage(tokens,slippage.value);
    out.textContent=compactTradeAmount(whole(tokens));out.title=String(whole(tokens));
    minOut.textContent=`${compactTradeAmount(whole(cashFloor))} $${token.symbol}`;
  };
  submit.addEventListener('click', event => { if (connected) return; event.preventDefault(); if (cash() && ctx.evmAccount) linkSolana(); else document.getElementById('account-button')?.click(); });
  const remainingDisplay = token.remainingBase ?? token.remainingBuy;
  const remaining = !token.complete && !token.graduated && Number(token.remainingBuy) > 0;
  const remainingHint = h('p.hint.swap-remaining', {title:remaining?`${remainingDisplay} ${q} remains to complete the curve`:''}, remaining ? `Curve remaining: ${compactTradeAmount(remainingDisplay)} ${q}` : '');
  const useRemaining = h('button.btn.btn-secondary.btn-sm.curve-limit-action', {type:'button',hidden:true,on:{click:()=>{amount.value=token.remainingBuy;quote();}}}, 'Use remaining amount');

  const tabs = h('div.segmented', { role: 'tablist', 'aria-label': 'Trade side' }, ['buy', 'sell'].map(s => h('button', { type: 'button', role: 'tab', 'data-side': s, 'aria-selected': String(s === side), on: { click: () => setSide(s) } }, s === 'buy' ? 'Buy' : 'Sell')));
  const quoteBalance = () => {
    if(token.pair === 'native') return `${number(ctx.state.nativeBalance ?? 0, 6)} ${q}`;
    // EVM wallets key pair balances by the asset's address; the Solana wallet by the token's pair config.
    const held=Object.entries(ctx.state.pairBalances??{}).find(([address])=>address.toLowerCase()===token.quoteAddress?.toLowerCase()||address===token.config)?.[1];
    if(held!=null)return `${number(held,4)} ${q}`;
    return ctx.state.balanceSymbol===q?`${number(ctx.state.balance,4)} ${q}`:null;
  };
  // The Solana side when one connect could not link it (a wallet without Solana): the visitor picks one here.
  const cashRow=h('div.shortcuts',{hidden:true});
  async function linkSolana(id){
    const found=solanaWallets('solana:mainnet');error.textContent='';
    if(!found.length){error.textContent=tr('Install Phantom, Solflare or Backpack to pay from Solana USDC.');return;}
    if(!id&&found.length>1){cashRow.replaceChildren(...found.map(w=>h('button.chip-btn',{type:'button',on:{click:()=>linkSolana(w.id)}},w.name)));cashRow.hidden=false;return;}
    try{await ensureSolanaWeb3();await ctx.solWallet.connect(id??found[0].id);cashRow.hidden=true;setSide(side);}catch(e){error.textContent=errorText(e);}
  }
  async function readCash(){
    if(!cash()||!cashReady())return;
    try{await ensureSolanaWeb3();cashHeld=(await cashBalance(ctx))?.usdc??null;}catch{return;}
    if(cash()&&!submitting&&cashHeld!=null)balance.textContent=`Available: ${usdcText(cashHeld)} USDC`;
  }
  function setSide(next) {
    if(submitting)return; side = next; connected=cash()?cashReady():walletHere;cashRow.hidden=true; amount.dataset.settlement=settlement;amount.dataset.context=[ctx.mode,token.network??ctx.wallet?.net?.key,token.address,ctx.wallet?.address??ctx.state.wallet??''].join(':').toLowerCase(); nativeQuote=null; slippage.disabled=routed();if(routed())slippage.value='1'; revision++; clearTimeout(timer);
    form?.querySelectorAll('.swap-slippage button').forEach(b=>{b.disabled=routed();b.setAttribute('aria-pressed',String(b.dataset.value===slippage.value));});
    quoteReady = false; updateSubmit(); useRemaining.hidden = true; remainingHint.hidden = side !== 'buy' || routed() || cash();
    syncCash();
    tabs.querySelectorAll('button').forEach(b => { b.setAttribute('aria-selected', String(b.dataset.side === side)); b.tabIndex = b.dataset.side === side ? 0 : -1; });
    form?.querySelector('label[for=trade-amount]')?.replaceChildren(tr('You pay'));
    unit.replaceChildren(side==='buy'?picker():chip('$'+token.symbol,true));receiveUnit.replaceChildren(side==='buy'?chip('$'+token.symbol,true):picker());routeLabel.textContent=side==='buy'?`${currency()} → $${token.symbol}`:`$${token.symbol} → ${currency()}`;
    submit.textContent = cash() && !connected && ctx.evmAccount ? tr('Connect Solana wallet') : connected ? `${tr(side === 'buy' ? 'Buy' : 'Sell')} $${token.symbol}` : tr('Connect wallet');
    submit.type = connected ? 'submit' : 'button';
    submit.className = `btn btn-block btn-lg ${!connected ? 'btn-accent' : side === 'buy' ? 'btn-buy' : 'btn-sell'}`;
    amount.value = ''; out.textContent = '0.00'; fee.textContent = '—'; minOut.textContent = '—'; feeNote.textContent = ''; error.textContent = '';
    const qb=routed()?`${number(ctx.state.nativeBalance??0,6)} ${native}`:quoteBalance();
    if (cash()) { balance.textContent = cashHeld != null && cashReady() ? `Available: ${usdcText(cashHeld)} USDC` : ''; readCash(); }
    else balance.textContent = tr(side === 'buy' ? (qb ? `Available: ${qb}` : '') : `Available: ${number(token.balance, 4)} $${token.symbol}`);
    // 25/50/75/Max of the spendable balance. Buys keep a small native reserve for network fees.
    const decimals = cash() ? 6 : side === 'buy' ? (routed() || token.pair === 'native' ? (solana ? 9 : 18) : (token.quoteDecimals ?? 18)) : (token.decimals ?? 18);
    const available = cash() ? null : side === 'buy' ? (routed() || token.pair === 'native' ? ctx.state.nativeBalance : Object.entries(ctx.state.pairBalances ?? {}).find(([k]) => k.toLowerCase() === String(token.quoteAddress).toLowerCase() || k === token.config)?.[1] ?? null) : token.balance;
    const gasReserve = side === 'buy' && !cash() && (routed() || token.pair === 'native') ? (solana ? 0.02 : 0.0005) : 0;
    const toUnits = text => { const [w, f = ''] = String(text ?? '0').split('.'); return BigInt(w || '0') * 10n ** BigInt(decimals) + BigInt((f.slice(0, decimals) || '0').padEnd(decimals, '0')); };
    const fromUnits = n => `${n / 10n ** BigInt(decimals)}.${(n % 10n ** BigInt(decimals)).toString().padStart(decimals, '0')}`.replace(/\.?0+$/, '') || '0';
    // Buys: one-tap sizes in the pair asset, then Max. Sells: a share of the tokens held.
    const funded = available != null && Number(available) > gasReserve;
    const quick = side === 'buy' ? quickAmounts(currency()).map(v => `quick:${v}`) : [];
    // Sells: the person's own three shares (sell-presets.mjs), then X% for any other share and a pencil to change them.
    const presets = [...quick, ...(funded ? (side === 'buy' ? [100] : [...sellPresets(), 'x', 'edit']) : []), ...(!routed() && !cash() && side === 'buy' && !token.complete && token.remainingBuy ? ['curve'] : [])];
    const spendableUnits = () => { const v = toUnits(available) - toUnits(String(gasReserve)); return v > 0n ? v : 0n; };
    const sellPanel = (kind) => {
      const input = h('input.input', { type: 'text', inputMode: 'decimal', maxLength: 20, 'aria-label': kind === 'x' ? 'Percent to sell' : 'Your three sell buttons', placeholder: kind === 'x' ? 'Percent, e.g. 37' : sellPresets().join(' ') });
      const note = h('span.small.muted', { role: 'status' });
      const apply = () => {
        try {
          if (kind === 'x') { amount.value = fromUnits(shareOfUnits(spendableUnits(), parsePercent(input.value))); quote(); panel.remove(); }
          else { saveSellPresets(parseSellPresets(input.value)); panel.remove(); renderShortcuts(); }
        } catch (e) { note.textContent = e.message; }
      };
      input.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); apply(); } });
      const panel = h('div.sell-panel', input, h('button.btn.btn-sm.btn-secondary', { type: 'button', on: { click: apply } }, kind === 'x' ? 'Use' : 'Save'),
        kind === 'edit' ? h('button.btn.btn-sm.btn-ghost', { type: 'button', on: { click: () => { saveSellPresets([...DEFAULT_SELL_PRESETS]); panel.remove(); renderShortcuts(); } } }, 'Reset') : null, note);
      shortcuts.querySelector('.sell-panel')?.remove(); shortcuts.append(panel); input.focus();
    };
    const renderShortcuts = () => { if (side === 'sell') setSide('sell'); };
    shortcuts.replaceChildren(...presets.map(value => h('button.chip-btn', { type: 'button', 'data-preset': String(value), 'aria-label': value === 'x' ? 'Sell another share of your balance' : value === 'edit' ? 'Change your sell buttons' : value === 'curve' ? 'Fill the amount that completes the curve' : String(value).startsWith('quick:') ? `Buy with ${String(value).slice(6)} ${currency()}` : `${value === 100 ? 'Maximum' : value + '%'} of your balance`, on: { click: () => {
      if (value === 'x' || value === 'edit') { sellPanel(value); return; }
      if (value === 'curve') amount.value = token.remainingBuy;
      else if (String(value).startsWith('quick:')) {
        amount.value = String(value).slice(6);
        if (!routed() && !cash() && remaining && exceedsRemaining(amount.value, token.remainingBuy) && !solana && !token.partialFill) amount.value = token.remainingBuy;
      }
      else {
        // Integer arithmetic so Max never exceeds the actual balance.
        const spendable = toUnits(available) - toUnits(String(gasReserve));
        amount.value = fromUnits((spendable > 0n ? spendable : 0n) * BigInt(value) / 100n);
        if (!routed() && !cash() && side === 'buy' && remaining && exceedsRemaining(amount.value, token.remainingBuy)) amount.value = token.remainingBuy;
      }
      quote();
    } } }, value === 'x' ? 'X%' : value === 'edit' ? '✎' : value === 'curve' ? 'Complete curve' : String(value).startsWith('quick:') ? String(value).slice(6) : value === 100 ? 'Max' : `${value}%`)));
  }
  function quote() {
    nativeQuote=null; const value = amount.value, rev = ++revision; clearTimeout(timer); error.textContent = '';
    quoteReady = false; updateSubmit(); useRemaining.hidden = true;
    if (!connected || !(Number(value) > 0)) { out.textContent = '0.00'; fee.textContent = '—'; minOut.textContent = '—'; feeNote.textContent = ''; return; }
    // A curve reopened after its graduation grace is fully sold: selling works, buying resumes once a holder sells.
    if (side === 'buy' && token.soldOut && !token.complete && !token.graduated) {
      out.textContent = tr('Nothing left to buy'); fee.textContent = '—'; minOut.textContent = '—'; feeNote.textContent = '';
      error.textContent = tr('Every curve token is sold. This curve was reopened after graduation did not happen, so holders can sell now; buying resumes as soon as someone sells.');
      return;
    }
    if (!routed() && !cash() && side === 'buy' && remaining && exceedsRemaining(value,token.remainingBuy) && !solana && !token.partialFill) {
      out.textContent = tr('Amount exceeds the curve limit'); fee.textContent = '—'; minOut.textContent = '—'; feeNote.textContent = '';
      error.textContent = `About ${number(token.remainingBuy,8)} ${q} remains on the bonding curve. Use the remaining-amount button to fill the exact limit, then graduate to the locked pool.`;
      useRemaining.hidden = false; return;
    }
    fee.textContent = '—'; minOut.textContent = '—'; feeNote.textContent = '';
    out.textContent = '…';
    timer = setTimeout(async () => {
      try {
        if (cash()) {
          const units = parseUsdc(value), usd = usdRate(token);
          if (!units) throw new Error(tr('Enter dollars with up to 6 decimals, for example 25.'));
          if (cashHeld != null && units > cashHeld) throw new Error(`Your cash is ${usdcText(cashHeld)} USDC. Enter a smaller amount.`);
          const { tokens, gas } = await cashBuyEstimate(ctx, token, units, usd);
          if (rev !== revision) return;
          showCash(tokens); fee.textContent = tr('Included'); quoteReady = true; updateSubmit();
          feeNote.textContent = `One approval in your Solana wallet. The tokens go to your wallet ${short(ctx.evmAccount)} on ${ctx.wallet.net.name}. Fees are included.${gas ? ` A little ${q} comes along so you can sell later.` : ''}`;
          return;
        }
        if(routed()&&typeof ctx.wallet?.getNativePairTradeQuote!=='function')throw new Error('Native routing is not supported by this wallet or network. Choose the paired token.');
        const result = routed() ? await ctx.wallet.getNativePairTradeQuote({token:token.address,side,amount:value}) : ctx.mode === 'local' ? await ctx.api('quote', { token: token.address, side, amount: value }) : await ctx.wallet.getQuote({ token: token.address, side, amount: value });
        if (rev !== revision) return;
        nativeQuote=routed()?result:null; quoteReady = true; updateSubmit();
        out.textContent = compactTradeAmount(routed()?result.output:result.out);out.title=String(routed()?result.output:result.out);
        fee.textContent=routed()?tr('Included in route'):`${compactTradeAmount(result.fee)} ${result.feeSymbol??q}`;
        minOut.textContent = `${compactTradeAmount(Number(routed()?result.output:result.out) * (1 - (routed()?1:Number(slippage.value)) / 100))} ${side === 'buy' ? '$' + token.symbol : currency()}`;
        feeNote.textContent = routed() ? (result.twoStep ? (side === 'buy' ? `Two confirmations: SOL swaps into ${q} through Jupiter, then buys on ${token.complete ? 'the pool' : 'the curve'}. If the buy stops, the ${q} stays in your wallet.` : `Two confirmations: the sale pays ${q}, then Jupiter swaps it into SOL. If the swap stops, the ${q} stays in your wallet.`) : solana ? `One transaction: SOL converts through ${result.via ?? 'the conversion pool'}, then trades. Each hop keeps a 1% margin; any unused ${q} stays in your wallet.` : (result.execution==='v4'?`${native} converts through the conversion pool, then trades on the Uniswap v4 pool. Each hop keeps a 1% margin. One confirmation if your wallet batches calls, otherwise separate steps; any extra ${q} stays in your wallet.`:'Native routes protect each hop with 1% slippage. Any unused pair asset stays in your wallet. Requires funded conversion liquidity and a verified native router or atomic-capable wallet.')) : result.antiSnipeActive ? `Launch protection is active: the fee is ${number(result.feeBps / 100, 2)}% right now and falls to this token's ${number(ownFeeBps(token) / 100, 2)}% by the end of the first minute. The amount above ${number(ownFeeBps(token) / 100, 2)}% is added to the token's locked liquidity.` : result.completesCurve ? `This purchase completes the curve. Only ${number(result.spend, 4)} ${q} will be charged.` : '';
      } catch (e) {
        if (rev !== revision) return; out.textContent = '—'; fee.textContent = '—'; minOut.textContent = '—'; error.textContent = errorText(e);
        // No pool converts the native coin on this network yet (15 Nov, Base Sepolia tTSLAon): one tap trades in the pair asset.
        if (routed() && /no funded/i.test(error.textContent)) error.append(' ', h('button.link-button', { type: 'button', on: { click: () => { if (submitting) return; settlement = 'pair'; setSide(side); } } }, `Trade in ${q} instead`));
      }
    }, 300);
  }
  amount.addEventListener('input', quote);
  slippage.addEventListener('change', () => { if (Number(amount.value) > 0) quote(); });
  const form = h('form', { class: 'stack', on: { submit: async event => {
    event.preventDefault(); error.textContent = '';
    if (!(Number(amount.value) > 0)) { error.textContent = tr('Enter an amount greater than zero.'); amount.focus(); return; }
    if (!quoteReady || submitting) { quote(); return; }
    if (cash()) {
      submitting = true; updateSubmit();
      const units = parseUsdc(amount.value);
      try { await ctx.run(report => buyWithCash(ctx, token, { units, usd: usdRate(token), slippage: slippage.value, floor: cashFloor }, report)); }
      catch (e) { error.textContent = errorText(e); if (e.moved) showCash(e.tokens); }
      finally { submitting = false; updateSubmit(); }
      return;
    }
    if (ctx.mode === 'testnet' && !ctx.wallet.address) { error.textContent = tr('Connect your wallet first.'); return; }
    // Issuer eligibility: a visitor in a blocked region may sell but not buy into a stock-paired token.
    if (side === 'buy' && token.pair === 'xstock' && stockRegionOff()) { error.textContent = `${stockRegionOff()} Selling stays open.`; return; }
    submitting = true; updateSubmit();
    try { if(routed()){if(!nativeQuote)throw new Error('Get a fresh native quote.');await ctx.run('trade-native-pair',{...nativeQuote,symbol:token.symbol});}else await ctx.run(side, { token: token.address, amount: amount.value, slippage: slippage.value }); }
    catch (e) { error.textContent = errorText(e); }
    finally { submitting = false; updateSubmit(); }
  } } },
    tabs,
    h('div.pay-box',h('div.swap-card-top',h('label',{for:'trade-amount'},'You pay'),balance),h('div.pay-input',amount,unit),shortcuts,cashRow),
    h('div.swap-direction',icon('chevron-down','icon-sm')),h('div.receive',h('div.swap-card-top',h('span','You receive'),h('span','Estimated')),h('div.swap-receive-row',out,receiveUnit)),routeLabel,remainingHint,useRemaining,
    h('div.trade-meta', h('span', 'Trading fee'), fee),
    h('div.trade-meta', h('span', 'Minimum received'), minOut),
    h('details.trade-settings', h('summary', icon('sliders-horizontal', 'icon-sm'), 'Slippage settings'), h('div.trade-meta', h('label', { for: 'trade-slippage' }, 'Slippage tolerance'), slippage)),
    feeWindow, feeNote, error, submit);
  const settings=form.querySelector('.trade-settings');
  settings.append(h('div.swap-slippage',['0.1','0.5','1','3'].map(value=>h('button',{type:'button','data-value':value,'aria-pressed':String(value===slippage.value),on:{click:()=>{slippage.value=value;settings.querySelectorAll('button').forEach(b=>b.setAttribute('aria-pressed',String(b.dataset.value===value)));quote();}}},value+'%'))),h('p.hint','Swaps revert if output is below the minimum. Native routes use 1% protection per hop.'));
  form.insertBefore(settings,tabs.nextSibling);
  form.querySelector('label[for=trade-amount]').dataset.dynamic = 'true';
  tabs.addEventListener('click', () => { form.querySelector('label[for=trade-amount]').textContent = tr('You pay'); });
  tabs.addEventListener('keydown', event => {
    if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
    event.preventDefault();
    setSide(event.key === 'Home' ? 'buy' : event.key === 'End' ? 'sell' : side === 'buy' ? 'sell' : 'buy');
    tabs.querySelector(`[data-side=${side}]`).focus();
  });
  // The last choice is kept; without a wallet on this network, linked cash is the way to pay.
  if (cashOffered) { let saved = null; try { saved = localStorage.getItem('elpida:pay-with'); } catch {} if (saved === 'cash' || (!saved && !walletHere && cashReady())) settlement = 'cash'; }
  setSide('buy');
  tickFeeWindow();
  const section = h('section.panel.trade-panel.tk-trade', { 'aria-labelledby': 'trade-title' }, h('div.swap-heading',h('h2#trade-title','Swap'),h('button.icon-btn',{type:'button','aria-label':'Toggle slippage settings',on:{click:()=>{const d=form.querySelector('.trade-settings');d.open=!d.open;}}},icon('sliders-horizontal','icon-sm'))),
    form,ondoNotice(token, q),
    // EVM V2 tokens show no fee note under the swap (Malik, 20 Nov): the fee and its split are in the header tag and Info.
    isV2Token(token) && !token.solanaV2 ? null : h('p.small.muted.tk-trade-note', token.solanaV2 ? `ELPIDA V2 test on Solana (not audited). Every trade pays this token's ${((token.v2FeeBps ?? token.feeBps ?? 125) / 100).toFixed(2)}% fee, on the curve and ${token.lockedPool ? 'in Elpida\u2019s locked pool' : 'after graduation'} (higher in the first minute, which locks extra liquidity). Each fee is shared: 30% creator, 30% traders' monthly airdrop, 10% flywheel buy-and-burn, 10% holder rewards, 20% treasury.` : isV2Token(token) ? `ELPIDA V2 ${ctx.wallet?.net?.mainnet ? 'mainnet beta' : 'test'} (Uniswap v4, not audited). Every trade pays this token's ${(ownFeeBps(token) / 100).toFixed(2)}% fee, before and after graduation (higher in the first minute, which locks extra liquidity). Each fee is shared: ${v2DeploymentOf(ctx.wallet?.net, token)?.model === 'v2.3-hook' ? "50% traders' monthly airdrop, 30% creator, 20% Elpida" : "30% creator, 30% traders' monthly airdrop, 10% flywheel buy-and-burn, 10% holder rewards, 20% treasury"}. Liquidity is locked from launch.` : isV4Token(token) ? (token.graduated ? 'Model 11 test (Uniswap v4, not audited). Past the milestone: a 1% fee in the pair asset on every trade, split as before. The liquidity has been locked since launch.' : 'Model 11 test (Uniswap v4, not audited). The curve runs inside its v4 pool and the liquidity is locked from launch: there is no graduation step. 1.25% fee (higher in the first minute, which locks extra liquidity), split 50/50.') : token.tax ? `Buy tax ${token.tax.buyBps/100}% / sell tax ${token.tax.sellBps/100}%, fixed at launch. Tax revenue: 30% Elpida / 70% creator allocations. ${token.graduated?'The V2 pool fee is additional; the curve fee has stopped. LP fees compound in locked liquidity. Creator tax claims are paid in this token.':'The 1.25% curve fee remains additional, split 50/50. First-minute protection adds locked liquidity.'}` : token.launchlab ? launchlabTradeNote(token) : token.graduated ? `Trading on ${dex === 'test' ? 'the locked test pool' : dex}. Liquidity is locked permanently. The curve fee has stopped; the DEX pool fee applies.${token.venue === 'PumpSwap' ? ' Pool trading fees pay the creator share and any buyback when they are harvested.' : ''}` : 'Trades on the bonding curve. Each trade pays 1.25%, plus a higher launch-protection fee during the first minute.'));
  // Solana USDC as cash (solana-cash-view.mjs): pay a native-pair buy from Solana USDC, or send the coin back after a sell.
  if (token.pair === 'native') {
    const cashIn = cashOffered ? null : solanaCashPanel(ctx, { mode: 'in', amount: () => amount.value, symbol: q });
    const cashOut = solanaCashPanel(ctx, { mode: 'out', symbol: q });
    if (cashIn || cashOut) {
      form.after(...[cashIn, cashOut].filter(Boolean));
      syncCash = () => { if (cashIn) cashIn.hidden = side !== 'buy'; if (cashOut) cashOut.hidden = side !== 'sell'; };
      syncCash();
    }
  }
  // Preserve the selected trade side and currency during background refreshes.
  section.selectCurrency = value => {if(!['native','pair',...(cashOffered?['cash']:[])].includes(value)||submitting)return;settlement=value;setSide(side);};
  section.selectSide = (next,{focus=true}={}) => { if (next !== side) setSide(next); if(focus)amount.focus({ preventScroll: true }); };
  return section;
}
