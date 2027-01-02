import {restoreTradeDraft} from './trade-draft.mjs';
import { nowSeconds, syncClock } from './clock.mjs';
import { devLabel } from '/curve-model.mjs';
import { usdReferenceFor, setStockRegion } from '/pairs.mjs';
import { exploreHash, overlayToken, tokenKey, pairTokenReferences } from './discovery.mjs';
import { createExplore, exploreSkeleton } from './explore-view.mjs';
import { chainIcon, chainLabel, chainSelector } from './chain-ui.mjs';
import { initConsent } from './consent.mjs';
import { renderTermsPage } from './terms.mjs';
// Elpida web app shell: environment (local simulation or public testnet), wallets, routing, discovery,
// portfolio and the network/test-funds panel. Views live in launch-flow.mjs, token-page.mjs and
// rewards-view.mjs and receive the shared `ctx` object below.
import { RETIRE_AFTER_MS, withWalletTimeout, TestnetWallet, evmWallets, chosenEvmWallet, requestEvmWallets } from './wallet.mjs';
import { SolanaWallet, solanaWallets, chosenSolanaWallet, ensureSolanaWeb3 } from './solana-wallet.mjs';
import { browserWalletCatalog, walletIcon, onWalletsChanged } from './wallet-discovery.mjs';
import { storage, $, $$, h, icon, short, number, compact, avatar, bar, pricing, fmtPrice, fmtValue, progressOf, lifecycle, usdRate, toast, errorText, closeOnBackdrop, callout } from './ui.mjs';
import { initShell, renderLastSale, syncSearch } from './shell.mjs';
import { wireFooterBot } from './bot-link.mjs';
import { countdownBanner, lockedLaunchView, prelaunchHiddenView, PRELAUNCH_HIDDEN } from './launch-countdown.mjs';
import { startResilience } from './resilience.mjs';
import { connectTradeStream, mergeTrades } from './live-trades.mjs';

let config, evmWallet, solWallet, wallet;
// The EVM account linked by one connect (linkAccounts). It outlives a network switch, which clears `evmWallet.address`.
let linkedEvm = null;
let mode = 'local', account = '0', state = null, busy = false, refreshRevision = 0, progressHook = null;
// Whether every network's token list has been read once. Until then Explore shows its skeleton rather than an empty
// list that fills in network by network: that filling-in pushed the list down and was most of the home page's layout
// shift (PageSpeed, 14 Nov: CLS 0.83 on mobile, all from the Explore section).
let discoveryReady = false;
let allTokens = [], discoveryErrors = [], chainControls = [], connecting=false, recentBuys = [], liveTrades = null, stripDelay = 8000;

async function api(path, body, renewed = false) {
  const response = await fetch(`/api/${path}`, body ? { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Elpida-Token': config.csrf }, body: JSON.stringify({ ...body, account }) } : {signal:AbortSignal.timeout(15000)});
  let result = {}; try { result = await response.json(); } catch {}
  // This rejection occurs before any operation is executed. Retry only this explicit
  // session-expiry response, never an uncertain transaction or other server error.
  if (body && !renewed && response.status === 403 && result.error === 'Refresh this page before submitting.') {
    const fresh = await fetch('/api/config', { cache: 'no-store' });
    if (fresh.ok) {
      const settings = await fresh.json();
      config.csrf = settings.csrf;
      return api(path, body, true);
    }
  }
  if (!response.ok) throw new Error(result.error ?? 'The local launchpad did not respond. Check that npm run dev is running.');
  return result;
}
const onWalletProgress = message => (progressHook ? progressHook(message) : toast(message));
// The networks this site serves: the testnets, or on the mainnet site (siteMode 'mainnet') the ready mainnets. Solana is
// listed unless the server switched it off (the mainnet site, until Solana itself is on mainnet).
const networks = () => [...config.testnets, ...(config.solana && !config.solana.disabled ? [config.solana] : [])];
const mainnetSite = () => config?.siteMode === 'mainnet';
const networkByKey = key => networks().find(net => net.key === key);
const currentChain = () => (mode === 'local' ? 'local' : wallet.net.key);
const txLink = hash => (hash && mode === 'testnet' ? { href: wallet.txUrl(hash), label: 'View transaction' } : undefined);

/** Runs a launchpad action in the current environment. Throws on failure so callers keep their drafts. */
async function run(action, body = {}, { quiet = false, onProgress } = {}) {
  if (busy) throw new Error('Another request is still in progress.');
  busy = true; updateChrome(); document.body.dataset.busy = 'true'; progressHook = onProgress ?? null;
  try {
    const result = action === 'deploy' ? await wallet.deploy(body) : action === 'deploy-test-dex' ? await wallet.deployTestDex() : mode === 'local' ? await api(action, body) : typeof action === 'function' ? await action(onWalletProgress) : await wallet.transact(action, body);
    if (!quiet) toast(result.message ?? 'Done.', { kind: 'success', link: txLink(result.hash) });
    // Confirmed on chain: ask the server to index this network now, so the trade appears everywhere within seconds.
    if (mode === 'testnet' && result?.hash) api('index-now', { network: wallet.net.key }).catch(() => {});
    try { await refresh(); } catch {}
    return result;
  } catch(error){api('client-error',{stage:typeof action==='function'?'cash-buy':action,code:error.code??error.name??'UNKNOWN'}).catch(()=>{});throw error;
  } finally { busy = false; delete document.body.dataset.busy; progressHook = null; updateChrome(); }
}
/** Same as run, but reports errors as notifications (for one-click actions). */
async function act(action, body, opts) { try { return await run(action, body, opts); } catch (error) { toast(errorText(error), { kind: 'error' }); return null; } }

let pendingRefresh=null,pendingRefreshKey=null;
/** A price reference that can value tokens on screen: it has a dollar amount (a stale one still does). */
const usable=p=>p&&p.status!=='unavailable'&&Number(p.usd)>0?p:null;
/**
 * Dollar values on screen never disappear because one price refresh failed (Malik, 6 November 2026): a network whose new
 * reference has no dollar amount keeps the last one it had, with that reference's own time and source.
 */
function keepPrices(previous,latest){
  const out={...(latest??{})};
  for(const [key,p] of Object.entries(previous??{}))if(!usable(out[key])&&usable(p))out[key]={...p,status:'stale'};
  return out;
}
function refresh(options={}){
  options={...options,walletRead:options.walletRead??!['explore','analytics'].includes(currentRoute.name)};
  const key=mode+':'+currentChain()+':'+(wallet.address??account)+':'+options.walletRead;
  if(pendingRefresh&&pendingRefreshKey===key)return pendingRefresh;
  pendingRefreshKey=key;
  const task=refreshNow(options).finally(()=>{if(pendingRefresh===task){pendingRefresh=null;pendingRefreshKey=null;}});
  pendingRefresh=task;return task;
}
async function refreshNow({ preserveInput = false,walletRead=false } = {}) {
  const revision = ++refreshRevision;
  // First visit speed (18 Dec 2026): the prices, the current network's list, every network's index and Solana's index
  // used to be read one after another, and Explore waited for the last of them. None depends on another, so they now
  // start together and the page waits only for the slowest one.
  const pricesRead=api('prices');
  const indexReads=mode==='testnet'?config.testnets.map(net=>api(`public/tokens?network=${encodeURIComponent(net.key)}`)):[];
  // Solana mainnet has no Elpida program of its own: its tokens are Raydium LaunchLab launches on Elpida's platform. So
  // Solana's index is read when there is either one, or Solana's coins and chain chip vanished while an EVM chain was
  // selected (Malik, 18 Dec 2026).
  const solanaRead=mode==='testnet'&&!config.solana?.disabled&&(solWallet.deployment||solWallet.launchlab)?solWallet.indexedTokens():null;
  const currentRead=mode==='testnet'&&(!wallet.address||!walletRead)?wallet.publicTokens():null;
  // Read below or dropped by a newer refresh: a failure here must not surface as an unhandled rejection.
  for(const read of [pricesRead,...indexReads,solanaRead,currentRead])read?.catch(()=>{});
  try{const latest=await pricesRead;config.prices=keepPrices(config.prices,latest);}catch{}
  if(mode==='local'){try{const c=await api('config');config.local=c.local;config.pricing=c.pricing;}catch{}}
  let next;
  if (mode === 'testnet' && (!wallet.address || !walletRead)) {
    let tokens=[],discoveryError=false;
    try{tokens=await currentRead;}catch{discoveryError=true;}
    next = { ...state, wallet:wallet.address, balance:state?.balance??'0', nativeBalance:state?.nativeBalance??'0', tokens, activity: [], disconnected: !wallet.address,discoveryError };
  }
  else if(mode==='local')next=await api(`state?account=${account}`);
  else{try{next=await wallet.state();}catch(error){
    if(wallet.net.kind==='evm'?!wallet.net.shared?.factory:!wallet.deployment)throw error;
    api('client-error',{stage:'wallet-state',code:error.code??error.name??'UNKNOWN',rpcMethod:error.payload?.method??error.info?.payload?.method,rpcCode:error.error?.code??error.info?.error?.code}).catch(()=>{});
    next={wallet:wallet.address,balance:'0',nativeBalance:'0',tokens:await wallet.publicTokens(),activity:[],disconnected:true,walletReadError:true};
  }}
  if (revision !== refreshRevision) return state;
  const reference=usable(config.prices?.[currentChain()])??usable(wallet.price)??config.prices?.[currentChain()]??null;
  for(const t of next.tokens??[]){t.network??=currentChain();t.usdReference=usdReferenceFor(t,reference,nowSeconds());}
  if(next.tokens)next.tokens=pairTokenReferences(next.tokens);
  state = next; updateChrome(); rerender(preserveInput ? 'background' : 'data');
  if(mode==='testnet'){
    const results=await Promise.allSettled(config.testnets.map(async (net,i)=>(await indexReads[i]).map(t=>({...t,network:net.key,usdReference:usdReferenceFor({...t,network:net.key},config.prices?.[net.key],nowSeconds())}))));
    if(revision!==refreshRevision)return state;
    discoveryErrors=results.flatMap((r,i)=>r.status==='rejected'?[config.testnets[i].name]:[]);
    if(next.discoveryError)discoveryErrors.push(wallet.net.name);
    // Solana's index is read with the other networks on every refresh, whichever wallet is active, so its tokens keep
    // their 24h activity and images; live wallet reads are laid over the index without erasing either.
    let solana=[];
    if(solanaRead){try{solana=(await solanaRead).map(t=>({...t,network:solWallet.net.key,usdReference:usdReferenceFor({...t,usdReference:t.pair==='xstock'?t.usdReference??null:null},config.prices?.[solWallet.net.key]??solWallet.price,nowSeconds())}));}catch{discoveryErrors.push(solWallet.net.name);}}
    if(revision!==refreshRevision)return state;
    const indexed=[...results.flatMap(r=>r.status==='fulfilled'?r.value:[]),...solana];
    const merged=new Map(indexed.map(t=>[tokenKey(t.network,t.address),t]));
    for(const t of next.tokens??[]){const key=tokenKey(currentChain(),t.address);merged.set(key,{...overlayToken(merged.get(key),t),network:currentChain()});}
    allTokens=pairTokenReferences([...merged.values()]);discoveryReady=true;
    if(['explore','portfolio','pulse','creator','profile','transparency'].includes(currentRoute.name))rerender('background');
    refreshLastSale();
  }else{allTokens=next.tokens;discoveryReady=true;refreshLastSale();}
  return state;
}
async function chooseChain(key){
  if(busy)throw new Error('Wait for the current request to finish.');
  if(key==='local')return useLocal();
  if(mode==='testnet'&&currentChain()===key)return;
  if(key===config.solana.key)await ensureSolanaWeb3();
  wallet=key===config.solana.key?solWallet:evmWallet;
  wallet.select(key);wallet.address=null;wallet.signer=null;
  mode='testnet';state=null;
  try{localStorage.setItem('elpida:network',key);}catch{}
  updateChrome();await refresh();
}
/**
 * One connect for every chain (Ulquiorra, 29 December 2026): after a wallet connects on one side, its account on the
 * other side (Solana or EVM) is linked too, when the same wallet has one. Wallets approve the two separately, so some ask
 * twice the first time. Nothing here switches networks or asks for a signature, and a refusal leaves the first connect as
 * it is.
 */
async function linkAccounts({silent=false}={}) {
  if(config.solana.disabled||!config.solana.mainnet)return;
  const active=wallet,name=active.walletName;
  if(active!==solWallet){
    linkedEvm={address:active.address,provider:active.eth,name};
    if(solWallet.address&&solWallet.walletName===name)return;
    const other=solanaWallets('solana:mainnet').find(w=>w.name.toLowerCase()===name.toLowerCase());
    if(!other)return;
    await ensureSolanaWeb3();await solWallet.connect(other.id,{silent});
  }else{
    const other=evmWallets().find(w=>w.name.toLowerCase()===name.toLowerCase());
    if(!other)return;
    const [address]=await withWalletTimeout(other.provider.request({method:silent?'eth_accounts':'eth_requestAccounts'}),name);
    if(/^0x[0-9a-fA-F]{40}$/.test(address??''))linkedEvm={address,provider:other.provider,name};
  }
  updateChrome();
}
/** The linked EVM account, checked with the wallet right before something is sent to it. */
async function confirmEvmAccount() {
  if(!linkedEvm)throw new Error('Connect a wallet that has an Ethereum account too: your tokens arrive there.');
  const [address]=await withWalletTimeout(linkedEvm.provider.request({method:'eth_accounts'}),linkedEvm.name);
  if(String(address??'').toLowerCase()!==linkedEvm.address.toLowerCase())throw new Error('Your wallet account changed. Connect again to refresh it.');
  return linkedEvm.address;
}
async function connect(key, walletId, {silent=false}={}) {
  if(connecting)throw Error('Finish the existing wallet request first.');
  connecting=true;updateChrome();
  const previousKey = currentChain();
  let retire;
  try {
    if (key === config.solana.key) await ensureSolanaWeb3();
    // Keep the new account out of the trading context until the server confirms consent.
    const sol=key===config.solana.key;
    const candidate=sol?new SolanaWallet(config,onWalletProgress):new TestnetWallet(config,onWalletProgress);
    if(!sol)retire=candidate;
    candidate.select(key);
    await withWalletTimeout(candidate.connect(walletId,{silent}),candidate.walletName,60000);
    const {authorizeWallet}=await import('./wallet-identity.mjs');
    await authorizeWallet({config,api,wallet:candidate,solWallet:sol?candidate:null},silent);
    if(previousKey!==currentChain())throw Error('Network changed. Reconnect to continue.');
    if(sol){
      if(String(candidate.provider.publicKey)!==candidate.address)throw Error('Wallet changed. Reconnect to continue.');
      solWallet=candidate;
    }else{
      await candidate.checkNetwork();
      retire=evmWallet;
      evmWallet=candidate;
    }
    wallet=candidate; mode = 'testnet';
    try { localStorage.setItem('elpida:network', key); } catch {}
    state = {wallet:wallet.address,balance:'0',tokens:previousKey===key?state?.tokens??[]:[],activity:[]};
    await refresh({walletRead:true});
    // Not awaited: a second wallet prompt left open must not hold up the connection that already worked.
    linkAccounts({silent}).then(()=>{if(!busy&&currentRoute.name==='token')rerender('background');}).catch(()=>{});
    // A notification for each reward payment this browser hasn't shown yet (Malik, 28 December 2026: "for every payout
    // round user gets notifed").
    if(!sol)import('./rewards-cash-view.mjs').then(m=>m.payoutNotices(ctx)).catch(()=>{});
    return true;
  } finally {
    // Let in-flight reads finish before releasing a replaced or rejected EVM connection.
    if(retire)setTimeout(()=>{
      for(const provider of [retire.signerProvider,retire.provider])try{provider?.destroy();}catch{}
    },RETIRE_AFTER_MS);
    connecting=false;updateChrome();
  }
}
async function useLocal() {
  mode = 'local'; state = null; recentBuys = []; refreshLastSale();
  try { localStorage.setItem('elpida:network', 'local'); } catch {}
  await refresh(); return true;
}
/**
 * One button per installed wallet of the network's kind, so the person picks which extension opens
 * (several extensions compete for window.ethereum; the wrong one never shows a prompt for some chains).
 */
/**
 * The wallet picker for a network. It lists every wallet the browser has, known or not, and redraws itself when one
 * appears after the page loaded (EIP-6963 announcement, wallet-standard registration or a late injection).
 */
function walletButtons(net, options = {}) {
  const box = h('div.wallet-picker');
  const draw = () => box.replaceChildren(walletChoices(net, options));
  // Stops listening once the picker has been shown and then removed (the dialog closed or redrew).
  let attached = false, off = () => {};
  off = onWalletsChanged(() => { if (box.isConnected) attached = true; else if (attached) { off(); return; } draw(); });
  if (net.kind !== 'solana') requestEvmWallets();
  draw();
  return box;
}
function walletChoices(net, { onDone = () => {}, onError = () => {} } = {}) {
  const solana = net.kind === 'solana';
  const list = solana ? solanaWallets(net.mainnet?'solana:mainnet':'solana:devnet') : evmWallets();
  const chosen = solana ? chosenSolanaWallet() : chosenEvmWallet();
  if (!list.length) return h('p.small.muted', solana ? 'No Solana wallet found. Install Phantom, Solflare or Backpack, then reload this page.' : 'No Ethereum wallet found. Install MetaMask or another browser wallet, then reload this page.');
  const sorted = [...list].sort((a, b) => Number(b.id === chosen) - Number(a.id === chosen));
  return h('div.wallet-choices',h('p.small.muted','Connecting lets you interact—it does not give us access to your funds.'), sorted.map((w, i) => h(`button.btn.${i === 0 ? 'btn-primary' : 'btn-secondary'}`, { type: 'button', 'data-busy-disable': '', on: { click: async event => {
    const button = event.currentTarget, text = button.lastChild, label = text.textContent; button.disabled = true; text.textContent = `Waiting for ${w.name}…`;
    try { await connect(net.key, w.id); toast(`Connected to ${net.name} with ${w.name}.`, { kind: 'success' }); onDone(); }
    catch (e) { onError(e); }
    finally { button.disabled = false; text.textContent = label; }
  } } }, w.icon && (/^data:image\//.test(w.icon)||/^\/assets\/wallets\//.test(w.icon)) ? h('img.wallet-icon', { src: w.icon, alt: '', width: 18, height: 18 }) : icon('wallet', 'icon-sm'), h('span', list.length > 1 ? w.name : `Connect ${w.name}`))));
}
const ctx = {
  get config() { return config; }, get state() { return state; }, get mode() { return mode; }, get wallet() { return wallet; }, get account() { return account; },
  get busy() { return busy; }, get solWallet() { return solWallet; }, get evmWallet() { return evmWallet; }, get evmAccount() { return linkedEvm?.address ?? null; }, confirmEvmAccount, api, run, act, refresh, connect, useLocal, chooseChain, currentChain, networks, networkByKey, txLink, walletButtons, openWalletDialog,
  /** The EVM provider for signatures outside a launch (ownership verification): the chosen wallet. */
  evmProvider: () => evmWallet.eth,
  navigate: hash => { if (location.hash === hash) route(); else location.hash = hash; },
  /** Tokens from every network (Explore's merged list), for the cross-chain Portfolio. */
  allTokens: () => allTokens,
  envLabel, isCreatorOf: token => !!state?.wallet && [token.creator, token.reward].some(a => a?.toLowerCase() === state.wallet.toLowerCase()),
};

function envLabel() { return mode === 'local' ? (config?.hostedSimulation ? 'Shared simulation' : 'Local simulation') : `${wallet.net.name} · ${wallet.net.mainnet ? 'mainnet' : 'testnet'}`; }
function updateChrome() {
  for (const button of [$('#env-button'), $('#env-button-mobile')]) if (button) button.dataset.env = mode;
  for (const control of chainControls) control.update(busy||connecting);
  $('#account-label').textContent = mode === 'local' ? (config?.accounts?.[Number(account)]?.name ? `Demo ${config.accounts[Number(account)].name.toLowerCase()}` : 'Demo account') : wallet.address ? short(wallet.address) : 'Connect wallet';
  $('#account-button').toggleAttribute('data-connected', mode === 'local' || !!wallet?.address);
  $('#account-button').toggleAttribute('data-address', mode === 'testnet' && !!wallet?.address);
  $('#account-button').setAttribute('aria-label', mode === 'testnet' && !wallet.address ? 'Connect wallet' : `${$('#account-label').textContent}. Open account and network settings.`);
  $$('[data-busy-disable]').forEach(button => { button.disabled = busy; });
}
/* ---------- Routing ---------- */
const toolTitles = { profile: 'Wallet profile', pulse: 'Pulse', creator: 'Creator profile', studio: 'Launch Studio', practice: 'Academy', transparency: 'Transparency', traders: 'Trader rewards', payouts: 'Airdrop payouts' };
let toolView;
let currentRoute = { name: 'explore' }, pendingSearchReveal=false;
function parseRoute() {
  const [hash,query] = (location.hash.replace(/^#/, '') || '/').split('?');
  if (hash === '/swap' && new URLSearchParams(query).get('tab') === 'bridge') return { name: 'swap', bridge: true };
  const tool = hash.slice(1);
  if (hash.startsWith('/') && Object.hasOwn(toolTitles, tool)) {
    const params = new URLSearchParams(query);
    return { name: tool, address: params.get('wallet'), chain: params.get('chain'), ...(tool === 'payouts' ? { month: params.get('month') } : {}) };
  }
  const doc = hash.match(/^\/docs\/([a-z-]+)$/);
  if (doc) return { name: 'docs', section: doc[1] };
  const token = hash.match(/^\/token\/([A-Za-z0-9]{32,64})$/);
  if (token) return { name: 'token', address: token[1],network:new URLSearchParams(query).get('network') };
  // A token's claim page in Rewards (wallet, X and website allocations): #/rewards?claim=<token>&network=<key>.
  if (hash === '/rewards') {
    const p = new URLSearchParams(query), x = p.get('x');
    // The result of an X sign-in (the server sends people back here): shown on the claim page as a banner.
    const xResult = x === 'verified' || x === 'failed' ? { ok: x === 'verified', handle: p.get('handle') ?? '', wallet: p.get('wallet') ?? '', reason: p.get('reason') ?? '' } : null;
    if (/^0x[0-9a-fA-F]{40}$/.test(p.get('claim') ?? '')) return { name: 'rewards', claim: p.get('claim'), address: p.get('claim'), network: p.get('network'), xResult };
    if (xResult) return { name: 'rewards', xResult };
  }
  return { name: { '/': 'explore', '': 'explore', '/portfolio': 'portfolio', '/rewards': 'rewards', '/launch': 'launch', '/analytics': 'analytics', '/swap': 'swap', '/docs': 'docs', '/monkey': 'admin', '/terms': 'terms' }[hash] ?? 'notfound' };
}
const ROUTE_TITLES = { explore: 'Explore tokens across chains | Elpida', portfolio: 'Portfolio | Elpida', rewards: 'Creator rewards | Elpida', launch: 'Create a token | Elpida', token: 'Token | Elpida', analytics: 'Analytics — Launches, volume & fees | Elpida', swap: 'Swap and bridge | Elpida', admin: 'Operations | Elpida', docs: 'Docs | Elpida', terms: 'Terms of Use | Elpida', notfound: 'Page not found | Elpida' };

/**
 * A deep link naming another network: show that the switch is under way, retry once if another request is still
 * finishing, and if the switch fails, say so in the page with a retry rather than leaving the previous view on screen
 * under the token page's chrome (audit WEB-06).
 */
function switchForRoute(next, previous, attempt = 0) {
  const name = networkByKey(next.network)?.name ?? next.network, view = $('#view');
  view.replaceChildren(h('section.not-found', { role: 'status' }, h('p', `Switching to ${name}…`)));
  chooseChain(next.network).then(() => { if (currentRoute === next) rerender('route'); }).catch(e => {
    if (currentRoute !== next) return;
    if (attempt === 0 && /Wait for the current request/.test(String(e?.message))) { setTimeout(() => switchForRoute(next, previous, 1), 1500); return; }
    document.body.dataset.route = 'switch-failed';
    const retry = h('button.btn.btn-primary', { type: 'button' }, 'Try again');
    retry.addEventListener('click', () => switchForRoute(next, previous));
    const back = h('a.btn.btn-secondary', { href: previous?.name === 'token' || !previous ? '#/' : `#/${previous.name === 'explore' ? '' : previous.name}` }, 'Back');
    view.replaceChildren(h('section.not-found', { role: 'alert' }, h('h1', `Could not switch to ${name}`), h('p', errorText(e)), h('div.not-found-actions', retry, back)));
  });
}

function route() {
  const previous = currentRoute, next = parseRoute(); const changed = next.name !== currentRoute.name || next.address !== currentRoute.address;
  currentRoute = next;
  document.body.dataset.route = next.name; // lets token pages drop the desktop top bar (token.css)
  // Title and navigation first, so a deep link that also switches network still names its page (audit WEB-06).
  $$('[data-nav]').forEach(link => { if (link.dataset.nav === next.name) link.setAttribute('aria-current', 'page'); else link.removeAttribute('aria-current'); });
  document.title = toolTitles[next.name] ? toolTitles[next.name] + ' | Elpida' : ROUTE_TITLES[next.name];

  if(next.network&&networkByKey(next.network)&&next.network!==currentChain()){switchForRoute(next, previous);return;}
  rerender('route');
  { const v = $('#view'); v.classList.remove('view-enter'); void v.offsetWidth; v.classList.add('view-enter'); }
  if(changed&&wallet?.address&&!['explore','analytics'].includes(next.name))refresh({preserveInput:true,walletRead:true}).catch(e=>toast(errorText(e),{kind:'error'}));
  if (changed) { window.scrollTo({ top: 0 }); if (next.name !== 'launch'&&!['top-search-input','sheet-search-input'].includes(document.activeElement?.id)) $('#main').focus({ preventScroll: true }); }
  if(next.name==='explore'&&pendingSearchReveal&&exploreView){pendingSearchReveal=false;exploreView.setQuery(exploreView.query,{reveal:true});}
}
// Pages other than Explore load when first opened (15 Nov 2026): the home page no longer downloads and parses the token
// page, launch flow, operator panel, analytics, docs, rewards and portfolio code (about 120 KB compressed) before it can
// draw. Each module is fetched once; while it arrives the page shows its loading state, then draws as before. They are
// also fetched in the background once the home page is idle, or as soon as a visitor points at a link, so opening a
// page stays instant.
const PAGES = {
  hub: () => import('./hub.mjs'),
  analytics: () => import('./analytics-view.mjs'), launch: () => import('./launch-flow.mjs'), docs: () => import('./docs-view.mjs'),
  token: () => import('./token-page.mjs'), rewards: () => import('./rewards-view.mjs'), split: () => import('./creator-split.mjs'),
  portfolio: () => import('./portfolio-view.mjs'), admin: () => import('./admin-view.mjs'), swap: () => import('./swap-view.mjs'),
};
const pageModules = {}, pageLoads = {};
function loadPage(name) {
  pageLoads[name] ??= PAGES[name]().then(m => { pageModules[name] = m; return m; }, error => { delete pageLoads[name]; throw error; });
  return pageLoads[name];
}
/** The page module if it is loaded; otherwise starts loading it, redraws when it arrives, and returns null. */
function page(name) {
  if (pageModules[name]) return pageModules[name];
  loadPage(name).then(() => rerender('route'), error => toast(errorText(error), 'error'));
  return null;
}
function preloadPages() { for (const name of Object.keys(PAGES)) loadPage(name).catch(() => {}); }
let launchView = null, analyticsView = null, exploreView = null;
const freshPrice = p => !!p && p.status === 'fresh' && Number.isFinite(p.usd) && nowSeconds() - p.updatedAt <= (p.maxAge ?? 180);
/** What the Explore view reads from the app; it never touches wallets or routing directly. */
const exploreSource = {
  // Hidden tokens (packages/core/hidden-tokens.mjs) stay reachable at their own page but are left off every list.
  tokens: () => (mode === 'local' ? state?.tokens ?? [] : allTokens.filter(t => !t.hidden)),
  networks: () => (mode === 'local' ? [] : networks()),
  mode: () => mode,
  errors: () => (mode === 'local' ? [] : discoveryErrors),
  tokenHref: t => `#/token/${t.address}${t.network && mode === 'testnet' ? '?network=' + encodeURIComponent(t.network) : ''}`,
  nativeSymbol: t => { const net = networkByKey(t.network); return net?.nativeCurrency?.symbol ?? (net?.kind === 'solana' ? 'SOL' : state?.nativeSymbol ?? 'ETH'); },
  networkName: t => networkByKey(t.network)?.name ?? 'the simulation',
  prices: () => {
    if (mode === 'local') { const p = config.prices?.local; return p ? [{ symbol: p.symbol ?? 'ETH', usd: freshPrice(p) ? p.usd : null, source: p.source ?? 'Simulated price', updatedAt: p.updatedAt }] : []; }
    // HYPE added 30 Nov (Malik: "add hype price in bottom of page"): HyperEVM and Elysium both price in HYPE.
    return ['ETH', 'BNB', 'HYPE', 'SOL'].map(symbol => { const p = Object.values(config.prices ?? {}).find(p => p.symbol === symbol && !p.simulation && freshPrice(p)); return { symbol, usd: p?.usd ?? null, source: p?.source, updatedAt: p?.updatedAt }; });
  },
  onQuery: query => syncSearch(query),
};
function closeExplore() { exploreView?.dispose(); exploreView = null; }
function rerender(reason) {
  const view = $('#view'); view.setAttribute('aria-busy', state ? 'false' : 'true');
  if (!config) return;
  const r = currentRoute;
  // Before the launch (Malik, 1 Dec 2026): tokens, token pages, portfolios and analytics stay hidden from the public;
  // early-access wallets see everything.
  const tool = Object.hasOwn(toolTitles, r.name);
  if (toolView && (toolView.route !== r || !view.contains(toolView.root) || launchLocked())) {
    toolView.dispose?.(); toolView = null;
  }
  if ((PRELAUNCH_HIDDEN.has(r.name) && launchLocked()) || (tool && launchLocked())) {
    analyticsView?.dispose(); analyticsView = null; closeExplore(); view.setAttribute('aria-busy', 'false');
    const key = `hidden:${r.name}:${wallet?.address ?? ''}`;
    if (view.dataset.lockKey !== key) { view.dataset.lockKey = key; view.replaceChildren(prelaunchHiddenView(config.launchAt, { page: r.name, now: nowSeconds, chains: networks().map(n => n.name), onDone: () => { config.launchAt = null; rerender('route'); }, wallet: wallet?.address ?? null, connect: connectCurrent })); }
    return;
  }
  if (view.dataset.lockKey?.startsWith('hidden:')) delete view.dataset.lockKey;
  if(r.name==='analytics'){
    view.setAttribute('aria-busy','false');
    if(!analyticsView||!view.contains(analyticsView.root)){const m=page('analytics');if(!m){view.replaceChildren(loadingView());return;}analyticsView=m.renderAnalytics({api,mainnetSite:mainnetSite()});view.replaceChildren(analyticsView.root);}
    return;
  }
  analyticsView?.dispose();analyticsView=null;
  if (r.name !== 'explore') closeExplore();
  if (tool) {
    const m = page('hub');
    if (!m) { view.replaceChildren(loadingView()); return; }
    // The private shortcut follows account switches. Shared profile links stay pinned.
    const personal = r.name === 'profile' && r.address === null && r.chain === null;
    const address = mode === 'testnet' ? wallet?.address : null;
    const profileKey = personal ? currentChain() + ':' + (address ?? '') : null;
    if (toolView && toolView.profileKey !== profileKey) { toolView.dispose?.(); toolView = null; }
    if (!toolView) {
      const target = personal ? { ...r, address, chain: currentChain(), personal } : r;
      toolView = { route: r, profileKey, ...m.renderHub(target, ctx, exploreSource) };
      view.replaceChildren(toolView.root);
    }
    toolView.update?.();
    view.setAttribute('aria-busy','false');
    return;
  }
  if(r.name==='notfound'){view.setAttribute('aria-busy','false');view.replaceChildren(notFoundView());return;}
  // The operator panel loads its own data; a background refresh must not reset it mid-read.
  if(r.name==='admin'){view.setAttribute('aria-busy','false');if(reason==='route'||!view.querySelector('.op')||view.querySelector('.op-signin')){const m=page('admin');view.replaceChildren(m?m.renderAdmin(ctx,{connect:connectCurrent}):loadingView());}return;}
  // Swap keeps its own state (amount, quote); a background refresh must not reset it. A network change redraws it.
  if (r.name === 'swap') { const key = mode + ':' + currentChain() + ':' + (wallet?.address ?? '') + ':' + Boolean(r.bridge); if (reason === 'route' || !view.querySelector('.swap-page') || view.dataset.swapKey !== key) { const m = page('swap'); view.dataset.swapKey = key; view.replaceChildren(m ? m.renderSwap(ctx, { bridge: r.bridge }).root : loadingView()); } return; }
  if (r.name === 'launch' && launchLocked()) {
    launchView = null; view.setAttribute('aria-busy', 'false');
    const key = 'locked:' + (wallet?.address ?? '');
    if (view.dataset.lockKey !== key || !view.querySelector('.countdown-locked')) { view.dataset.lockKey = key; view.replaceChildren(lockedLaunchView(config.launchAt, { now: nowSeconds, onDone: () => { config.launchAt = null; rerender('route'); }, wallet: wallet?.address ?? null, connect: connectCurrent })); }
    return;
  }
  delete view.dataset.lockKey;
  if (r.name === 'launch') {
    // The launch flow owns its own state; a data refresh only updates balances and connection status.
    if (!launchView || reason === 'route' && !view.contains(launchView.root)) { const m = page('launch'); if (!m) { launchView = null; view.replaceChildren(loadingView()); return; } launchView = m.renderLaunch(ctx); view.replaceChildren(launchView.root); }
    else launchView.update?.();
    return;
  }
  launchView = null;
  if(r.name==='rewards'&&!r.claim&&!r.xResult&&(mode!=='testnet'||!wallet.address)){view.replaceChildren(h('div.empty',h('h1',r.name==='rewards'?'Rewards':'Portfolio'),h('p','Connect your wallet to see your '+r.name+'.'),h('a.btn.btn-secondary',{href:'#/traders'},'Trader rewards hub'),h('p.small.muted','Connecting lets you interact—it does not give us access to your funds.'),h('button.btn.btn-primary',{type:'button',on:{click:connectCurrent}},'Connect wallet')));return;}
  // The server may have drawn the Explore skeleton with the first trending logos already in it: keep it until data arrives.
  if (!state) { closeExplore(); if (!(currentRoute.name === 'explore' && view.querySelector('.explore[aria-busy]'))) view.replaceChildren(loadingView()); return; }
  const needs = r.name === 'token' ? 'token' : r.name === 'portfolio' ? 'portfolio' : r.name === 'rewards' ? (r.claim || r.xResult ? 'split' : 'rewards') : r.name === 'docs' ? 'docs' : null;
  const mod = needs ? page(needs) : null;
  if (needs && !mod) { closeExplore(); view.replaceChildren(loadingView()); return; }
  if (r.name === 'token') {
    // Keep the editor and wallet-signing state intact while a holder is writing.
    const previous = reason === 'background' ? {
      side: view.querySelector('[data-side][role=tab][aria-selected=true]')?.dataset.side,
      amount: view.querySelector('#trade-amount')?.value,
      settlement:view.querySelector('#trade-amount')?.dataset.settlement,
      context:view.querySelector('#trade-amount')?.dataset.context,
      slippage: view.querySelector('#trade-slippage')?.value,
      focused: document.activeElement?.id,
    } : null;
    const previousPage = view.firstElementChild;
    const nextPage = mod.renderToken(ctx, r.address, { previousPage });
    if (nextPage !== previousPage) view.replaceChildren(nextPage);
    if (previous) {
      restoreTradeDraft(previous,{input:view.querySelector('#trade-amount'),slippage:view.querySelector('#trade-slippage'),panel:view.querySelector('.tk-trade')});
      if (previous.focused) document.getElementById(previous.focused)?.focus({ preventScroll: true });
    }
  }
  else if (r.name === 'portfolio') view.replaceChildren(mod.portfolioView(ctx, { connect: connectCurrent, rerender: () => rerender('route') }));
  else if (r.name === 'rewards' && r.claim) view.replaceChildren(mod.allocationClaimView(ctx, { address: r.claim, network: r.network, xResult: r.xResult }));
  else if (r.name === 'rewards' && r.xResult) view.replaceChildren(mod.xResultView(r.xResult));
  else if (r.name === 'rewards') view.replaceChildren(mod.renderRewards(ctx));
  else if (r.name === 'docs') view.replaceChildren(mod.renderDocs(ctx, r.section));
  else if (r.name === 'terms') view.replaceChildren(renderTermsPage(ctx));
  else if (mode === 'testnet' && !discoveryReady && (!exploreView || !view.contains(exploreView.root))) { if (!view.querySelector('.explore[aria-busy]')) view.replaceChildren(exploreSkeleton()); }
  else if (!exploreView || !view.contains(exploreView.root)) {
    // One Explore controller per visit: later refreshes update its cards in place.
    closeExplore(); exploreView = createExplore(exploreSource); view.replaceChildren(exploreView.root); exploreView.setTrades(recentBuys);
  }
  else if (reason === 'route') exploreView.readUrl();
  else exploreView.update();
}
function notFoundView() { return h('section.not-found', h('h1', 'Page not found.'), h('p', 'That page doesn’t exist. Every token, launch and chart starts from Explore.'), h('a.btn-accent', { href: '#/' }, icon('compass', 'icon-sm'), 'Explore tokens')); }
function loadingView() { return currentRoute.name === 'explore' ? exploreSkeleton() : h('div', h('div.page-head', h('div', h('h1', 'Loading…'), h('p', 'Loading the launchpad…'))), h('div.token-grid', [1, 2, 3].map(() => h('div.skeleton', { 'aria-hidden': 'true' })))); }

/* Portfolio lives in portfolio-view.mjs. */

/* ---------- Network and wallet ---------- */
/** Wallet picker for the current network: one row per wallet this browser announces. */
function openWalletDialog(net = wallet.net) {
  const dialog = $('#wallet-dialog'), body = $('#wallet-body'), error = h('p.error-text', { role: 'alert' });
  if (dialog.open) return;
  let connecting = false, refreshTimer;
  $('#wallet-intro').replaceChildren('Choose your wallet to connect on ', chainLabel(net.key, net.name), '.');
  const draw = () => {
    const solana = net.kind === 'solana';
    const list = solana ? solanaWallets(net.mainnet ? 'solana:mainnet' : 'solana:devnet') : evmWallets();
    const chosen = solana ? chosenSolanaWallet() : chosenEvmWallet();
    const sorted = [...list].sort((a, b) => Number(b.id === chosen) - Number(a.id === chosen));
    const again = h('button.round-button', { type: 'button', 'aria-label': 'Look for wallets again', on: { click: () => { window.dispatchEvent(new Event('eip6963:requestProvider')); setTimeout(draw, 250); } } }, icon('refresh-cw', 'icon-sm'));
    const row = w => h('button.wallet-row', { type: 'button', 'data-busy-disable': '', on: { click: async event => {
      const button = event.currentTarget, note = button.querySelector('small');
      if (connecting) return;
      connecting = true;
      body.querySelectorAll('button').forEach(b => { b.disabled = true; });
      note.textContent = `Waiting for ${w.name}…`; error.textContent = '';
      try { await connect(net.key, w.id); dialog.close(); toast(`Connected to ${net.name} with ${w.name}.`, { kind: 'success' }); }
      catch (e) { error.textContent = errorText(e); note.textContent = w.id === chosen ? 'Last used' : 'Detected'; }
      finally { connecting = false; body.querySelectorAll('button').forEach(b => { b.disabled = false; }); }
    } } },
      h('span.wallet-logo', w.icon && (/^data:image\//.test(w.icon) || /^\/assets\/wallets\//.test(w.icon)) ? h('img', { src: w.icon, alt: '', width: 28, height: 28 }) : icon('wallet')),
      h('span', h('strong', w.name), h('small', w.id === chosen ? 'Last used' : 'Detected')), icon('chevron-right'));
    body.replaceChildren(h('div.wallet-list-head', h('span', 'Available in this browser'), again),
      ...(sorted.length ? sorted.map(row) : [h('p.wallet-empty', solana ? 'No Solana wallet found. Open Elpida in your wallet’s browser, or install a compatible browser extension, then look again.' : 'No Ethereum wallet found. Open Elpida in your wallet’s browser, or install a compatible browser extension, then look again.')]),
      error,
      h('details.wallet-more', { open: !sorted.length }, h('summary', 'Get a compatible wallet'),
        h('div.wallet-catalog', browserWalletCatalog.filter(w => w.chains.includes(solana ? 'solana' : 'evm')).map(w =>
          h('a.wallet-install', { href: w.url, target: '_blank', rel: 'noopener noreferrer' },
            h('img', { src: walletIcon(w.name), alt: '', width: 24, height: 24 }), h('span', w.name), icon('external-link', 'icon-sm')))),
        h('p.hint', 'Already installed? Unlock your wallet, enable it for this site, then look again.')));
  };
  draw();
  const discovered = () => {
    clearTimeout(refreshTimer);
    refreshTimer = setTimeout(() => { if (dialog.open && !connecting) draw(); }, 100);
  };
  window.addEventListener('eip6963:announceProvider', discovered);
  window.addEventListener('wallet-standard:register-wallet', discovered);
  dialog.addEventListener('close', () => {
    clearTimeout(refreshTimer);
    window.removeEventListener('eip6963:announceProvider', discovered);
    window.removeEventListener('wallet-standard:register-wallet', discovered);
  }, { once: true });
  window.dispatchEvent(new Event('eip6963:requestProvider'));
  if (!dialog.open) dialog.showModal();
}
/** Wallets the server has said may launch before the public launch (apps/api/prelaunch.mjs); checked once each. */
const earlyAccess = new Map();
/** Whether the launch form is closed to this visitor: before the launch time and not an early-access wallet. */
function launchLocked() {
  if (!config?.launchAt || nowSeconds() >= config.launchAt) return false;
  const address = wallet?.address;
  if (!address) return true;
  const key = String(address).toLowerCase();
  if (!earlyAccess.has(key)) {
    earlyAccess.set(key, false);
    api(`prelaunch?address=${encodeURIComponent(address)}`).then(r => { earlyAccess.set(key, Boolean(r.allowed)); if (r.allowed) { rerender('route'); if (mode === 'testnet') renderLastSale(recentBuys, saleLinks); } }, () => earlyAccess.delete(key));
  }
  return !earlyAccess.get(key);
}
async function connectCurrent() { openWalletDialog(wallet.net); }

/* ---------- Last sale strip ---------- */
const saleLinks = {
  href: t => `#/token/${t.address}?network=${encodeURIComponent(t.network)}`,
  networkName: key => networkByKey(key)?.name,
};
// Recent buys feed the top bar strip (public networks only) and the Explore Live feed (the simulation's
// own buys in the simulation).
function syncLiveStream() {
  if (mode === 'testnet' && !liveTrades) {
    liveTrades = connectTradeStream({
      onOpen: () => { stripDelay = 30000; },
      onError: () => { stripDelay = 8000; },
      onTrades: trades => applyLiveTrades(trades),
    });
  } else if (mode !== 'testnet' && liveTrades) {
    liveTrades.close(); liveTrades = null; stripDelay = 8000;
  }
}
async function refreshLastSale() {
  syncLiveStream();
  const local = mode !== 'testnet', asked = mode;
  if (local) renderLastSale([], { href: () => '#/' });
  let trades = [];
  try { trades = await api(local ? 'recent-trades?limit=20' : 'public/recent-trades?limit=20'); } catch { return; }
  if (mode !== asked) return;
  recentBuys = Array.isArray(trades) ? trades : [];
  if (!local) renderLastSale(launchLocked() ? [] : recentBuys, saleLinks);
  exploreView?.setTrades(recentBuys);
}
let liveListTimer=null;
/** Inserts streamed trades into the strip and the live feed, newest first, without duplicates. */
function applyLiveTrades(trades) {
  if(!Array.isArray(trades)||!trades.length)return;
  // The token page listens for trades of its own token (trades table and chart).
  try{window.dispatchEvent(new CustomEvent('elpida:trades',{detail:{trades}}));}catch{}
  // Market caps on Explore and Portfolio follow trades too (23 Nov 2026), re-read at most every 5 seconds.
  if(['explore','portfolio','pulse','creator'].includes(currentRoute.name)&&!liveListTimer)liveListTimer=setTimeout(()=>{liveListTimer=null;if(document.visibilityState==='visible'&&!busy)refresh({preserveInput:true}).catch(()=>{});},5000);
  // Hidden tokens' trades still reach their own page (above) but stay out of the strip and the live feed.
  const hidden=new Set(allTokens.filter(t=>t.hidden).map(t=>`${t.network??''}:${String(t.address).toLowerCase()}`));
  const shown=hidden.size?trades.filter(t=>!hidden.has(`${t.network??''}:${String(t.address).toLowerCase()}`)):trades;
  const merged=mergeTrades(recentBuys,shown);
  if(!merged.added)return;
  recentBuys=merged.trades;
  renderLastSale(launchLocked() ? [] : recentBuys, saleLinks);
  exploreView?.setTrades(recentBuys);
}
async function openTools() {
  const body = $('#tools-body'); const error = h('p.error-text', { role: 'alert' });
  const fail = e => { error.textContent = errorText(e); };
  const local = mode === 'local';
  if(!local&&wallet.address&&wallet.deployment){try{await wallet.checkFeeAccounting?.();await wallet.checkLaunchFeatures?.();}catch(e){fail(e);}}
  const envSection = h('section.tools-section', h('h4', 'Environment'),
    h('p.small.muted', mainnetSite() ? 'Mainnet networks use your own wallet and real funds. The local simulation uses simulated balances on a private test chain.' : 'Local simulation uses simulated balances on a private test chain. Public testnets use your own wallet and free test funds.'),
    h('div.choice-grid', [...(mainnetSite() ? [] : [{ key: 'local', name: 'Local simulation', note: 'Demo accounts, instant test funds', env: 'sim' }]), ...networks().map(net => ({ key: net.key, name: net.name, note: net.kind === 'solana' ? 'Phantom, Solflare or Backpack' : 'Browser wallet such as MetaMask', env: 'testnet', mainnet: !!net.mainnet }))].map(item =>
      h('button.choice', { type: 'button', 'data-busy-disable': '', 'aria-pressed': String(currentChain() === item.key), on: { click: async () => { error.textContent = ''; try { if (item.key === 'local') await useLocal(); else await connect(item.key); $('#tools-dialog').close(); toast(`Switched to ${item.key === 'local' ? 'the local simulation' : item.name}.`, { kind: 'success' }); } catch (e) { fail(e); } } } },
        h('span.choice-title', chainIcon(item.key), item.name, currentChain() === item.key ? h('span.chip.chip-positive', 'Current') : null), h('p', item.note), h(`span.chip.chip-${item.env}`, item.env === 'sim' ? 'Simulated funds' : item.mainnet ? 'Mainnet beta · real funds' : 'Public testnet')))));
  // Only the account and the wallet connection here (Malik, 6 November 2026). The faucets, test assets and the launchpad
  // status are operator tools in the operator panel (#/monkey?tab=funds, ?tab=launchpads).
  const walletSection = h('section.tools-section', h('h4', local ? 'Demo account' : 'Wallet'));
  if (local) {
    walletSection.append(h('div.field', h('label', { for: 'demo-account' }, 'Demo account'),
      h('select.select#demo-account', { on: { change: async e => { account = e.target.value; await refresh(); updateChrome(); } } }, config.accounts.map(a => h('option', { value: a.id, selected: a.id === account }, `${a.name} · ${short(a.address)}`))),
      h('p.hint', 'Switch accounts to try trading against your own launches.')));
  } else {
    const net = wallet.net;
    if (!wallet.address) walletSection.append(h('p.small.muted', 'Connect a wallet'), walletButtons(net, { onDone: () => openTools(), onError: fail }));
    else walletSection.append(h('p.small.muted', `Connected${/^your/i.test(wallet.walletName ?? 'your') ? '' : ' with ' + wallet.walletName}: ${wallet.address}`), h('details.small', h('summary', 'Use a different wallet'), walletButtons(net, { onDone: () => openTools(), onError: fail })));
    if(wallet.address)walletSection.append(h('a.btn.btn-secondary',{href:'#/profile',on:{click:()=>$('#tools-dialog').close()}},'My profile'));
  }
  body.replaceChildren(envSection, walletSection, error);
  $('#tools-intro').textContent = local ? 'You are using the local simulation. Choose a network when you create a token, or switch here.' : `You are connected to ${wallet.net.name}.`;
  updateChrome();
  if (!$('#tools-dialog').open) $('#tools-dialog').showModal();
}

/* ---------- Start ---------- */
async function init() {
  const configSent = Date.now();
  config = await api('config');
  setStockRegion(config.stockRegion);
  syncClock(config.serverTime, configSent);
  // Pre-launch (1 Dec 2026): a countdown on the home page until ELPIDA_LAUNCH_AT; at zero the site simply opens.
  if (config.launchAt && config.launchAt > nowSeconds()) {
    const banner = countdownBanner(config.launchAt, { now: nowSeconds, chains: networks().map(n => n.name), onDone: () => { banner.remove(); config.launchAt = null; rerender('route'); } });
    $('#main').insertBefore(banner, $('#view'));
  }
  // Background refresh. Also on returning to the tab: timers do not run while it is hidden, and a dollar reference
  // older than 3 minutes is shown as stale (values fall back to the pair's own unit) until prices are re-read.
  const backgroundRefresh=()=>{if(!busy&&document.visibilityState==='visible'&&!(currentRoute.name==='rewards'&&(currentRoute.claim||document.activeElement?.closest('form'))))refresh({preserveInput:true}).catch(()=>{});};
  setInterval(backgroundRefresh,60000);
  document.addEventListener('visibilitychange',backgroundRefresh);
  // The trade strip is fed by the live stream. The poll stays as a fallback and slows down while the stream is up,
  // so a trade no longer waits for the next poll.
  const stripLoop=()=>{setTimeout(()=>{if(document.visibilityState==='visible')refreshLastSale();stripLoop();},stripDelay);};
  stripLoop();
  document.addEventListener('visibilitychange',()=>{if(document.visibilityState==='visible')liveTrades?.resume();else liveTrades?.pause();});
  if (mainnetSite()) {
    const names = (list => list.length < 2 ? list.join('') : `${list.slice(0, -1).join(', ')} and ${list.at(-1)}`)(networks().map(n => n.name)) || 'Mainnet'; // Solana included (23 Dec)
    // The mainnet notice lives on How it works, not in the footer (Malik, 20 Nov).
    $('#footer-note').textContent = ''; $('#footer-note').hidden = true;
    $('#how-network-note').textContent = `Elpida runs on ${names} mainnet with real funds. New launches have a daily cap and a launch stop. Every trade's fee goes 50% to traders (a monthly airdrop in USDC), 30% to the token's creator and 20% to Elpida.`;
  } else if (config.solana?.mainnet) {
    $('#footer-note').textContent = 'Solana mainnet beta: real funds, new contracts. Other networks are test networks with no monetary value.';
    $('#how-network-note').textContent = 'Solana runs as a mainnet beta with real funds and new contracts; launching is invite-only while the beta gate is on. The other networks are test networks.';
  }
  // Other pages' code: fetched as soon as a visitor points at or focuses a link, otherwise once the home page has settled.
  const warm = event => { if (event.isTrusted && event.target?.closest?.('a[href^="#/"]')) preloadPages(); };
  document.addEventListener('pointerover', warm, { passive: true }); document.addEventListener('focusin', warm);
  setTimeout(() => (window.requestIdleCallback ?? (f => setTimeout(f, 0)))(preloadPages, { timeout: 5000 }), 9000);
  // Never hold Explore in its skeleton for long: a network that never answers must not hide the others' tokens.
  setTimeout(() => { if (!discoveryReady) { discoveryReady = true; if (currentRoute.name === 'explore') rerender('background'); } }, 8000);
  evmWallet = new TestnetWallet(config, onWalletProgress);
  solWallet = new SolanaWallet(config, onWalletProgress);
  wallet = evmWallet;
  let saved = null; try { saved = localStorage.getItem('elpida:network'); } catch {}
  // The mainnet site has no simulation (24 Nov 2026): a visitor saved on it opens on a mainnet instead.
  if (mainnetSite() && saved === 'local') saved = null;
  // A visitor who left on Solana gets the Solana library before the first read; everyone else never downloads it.
  if (saved === config.solana.key && !config.solana.disabled) { try { await ensureSolanaWeb3(); wallet = solWallet; } catch { wallet = evmWallet; } } else if (saved && saved !== 'local') { try { evmWallet.select(saved); } catch {} }
  // Public markets can be browsed without granting wallet access.
  if(saved!=='local'){mode='testnet';}
  if (location.pathname === '/analytics') history.replaceState({}, '', '/#/analytics');
  // A shared payout link (/payouts/2026-12) carries its own preview picture; the page itself is #/payouts.
  const sharedPayout = location.pathname.match(/^\/payouts(?:\/(\d{4}-\d{2}))?$/);
  if (sharedPayout) history.replaceState({}, '', `/#/payouts${sharedPayout[1] ? `?month=${sharedPayout[1]}` : ''}`);
  if (location.pathname === '/launch') history.replaceState({}, '', '/#/launch');
  $$('dialog').forEach(d => { closeOnBackdrop(d); d.querySelectorAll('[data-close]').forEach(b => b.addEventListener('click', () => d.close())); });
  const selectChain=key=>chooseChain(key).catch(e=>{toast(errorText(e),{kind:'error'});updateChrome();});
  chainControls=[['#env-button','chain-options'],['#env-button-mobile','chain-options-mobile']].filter(([id])=>$(id)).map(([id,listId])=>chainSelector({button:$(id),listId,networks,simulation:()=>!mainnetSite(),current:()=>mode==='local'?'local':currentChain(),onSelect:selectChain}));
  $('#account-button').addEventListener('click', () => (mode === 'testnet' && !wallet.address ? connectCurrent() : openTools()));
  startResilience();
  import('./install.mjs').then(m => m.setupInstall()).catch(() => {});
  initShell({ onHow: () => { location.hash = '#/docs'; }, onSearch: (query,{submit=false}={}) => { if(currentRoute.name==='explore'&&exploreView)exploreView.setQuery(query,{reveal:submit});else if(query||submit||currentRoute.name==='explore'){pendingSearchReveal=submit;location.hash=exploreHash({query});} } });
  window.addEventListener('hashchange', route);
  updateChrome(); route();
  // First visit: the risk disclaimer, then the cookie banner; page views are sent only with analytics allowed.
  try { initConsent({ config }); } catch {}
  try { wireFooterBot(); } catch {}
  // Return to the testnet used last time, but only silently: wallets that already trust Elpida reconnect
  // without a prompt. Anything else shows the local simulation first, so the page never waits on a popup.
  // Show the public index before slow wallet/RPC reads; browsing must not wait for reconnection.
  if (mode === 'testnet') { try { await refresh({ walletRead: false }); } catch {} }
  const previous = saved && saved !== 'local' ? networkByKey(saved) : null;
  if (previous) {
    let trusted = false;
    try {
      // Give EIP-6963 wallets a moment to announce themselves before asking the chosen one.
      await new Promise(resolve => setTimeout(resolve, 150));
      if (previous.kind === 'solana') { const provider = solWallet.provider; trusted = !!provider && (provider.isConnected && !!provider.publicKey || !!(await Promise.race([provider.connect({ onlyIfTrusted: true }), new Promise((_, no) => setTimeout(() => no(new Error('timeout')), 2500))]))); }
      else trusted = ((await Promise.race([evmWallet.eth?.request({ method: 'eth_accounts' }), new Promise(resolve => setTimeout(() => resolve([]), 2500))])) ?? []).length > 0;
    } catch {}
    if (trusted) { try { await connect(previous.key,undefined,{silent:true}); } catch { trusted = false; } }
    if (!trusted) { wallet = previous.kind === 'solana' ? solWallet : evmWallet; mode='testnet';state=null;toast(`Browsing ${previous.name}. Connect your wallet to trade.`, { kind: 'info' }); }
  }
  try { if (!state) await refresh(); }
  catch (error) { $('#view').replaceChildren(h('div.page-head', h('div', h('h1', 'Elpida'))), callout('error', 'circle-alert', h('strong', 'The launchpad could not load. '), errorText(error), ' ', h('button.link-button', { type: 'button', on: { click: () => location.reload() } }, 'Try again'))); }
}
init().catch(error => { $('#view').replaceChildren(callout('error', 'circle-alert', h('strong', 'Elpida could not start. '), errorText(error))); });

export { ctx };
