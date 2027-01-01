import {taxPolicy} from './tax-policy.mjs';
import { nowSeconds } from './clock.mjs';
import { assetIcon, chainIcon } from './chain-ui.mjs';
// Guided token creation: details → network and trading pair → creator rewards → first purchase →
// review. The draft survives step changes, failed requests and page reloads (session storage).
import { h, icon, short, number, compact, metadataLinks, callout, field, setError, errorText, storage, artStore, toast } from './ui.mjs';
import { tr } from './i18n.mjs';
import { solanaCashPanel } from './solana-cash-view.mjs';
import { normalizeMetadata } from './metadata.mjs';
import { artworkEditor, cropPreview } from './branding-editor.mjs';
import { DEFAULT_CROP } from './branding-spec.mjs';
import { normalizeRewardPolicy, recipientBps } from './reward-policy.mjs';
import { launchProfile } from './launch-capabilities.mjs';
import { STRATEGIES } from './rewards-view.mjs';
import { usdcFunding } from './usdc-funding.mjs';
import { PAIR_KINDS as ALL_PAIR_KINDS, PAIR_INFO, EQUITY_PROVIDERS, stockPairsBlocked } from '/pairs.mjs';
import { stockPicker, loadStockCatalog, stockCatalog } from './stock-picker.mjs';
import { curveShape, DEX_MODEL, BETA_MODEL, BASE_FEE_BPS, LOCAL_START_FDV_USD } from '/curve-model.mjs';
import { v2Deployment } from './v4-launchpad.mjs';
import { splitPreview } from './v2-launchpad.mjs';
import { V2, V2_MODEL, feeSplitOf, v2LaunchTiers, v2TierOf } from '/v2-economics.mjs';
import { V4_MODEL } from '/v4-model.mjs';
// Token-to-token launches were removed from the launch flow (20 November 2026): a new token pairs with the native
// coin, USDC or a tokenized stock. Existing token-paired tokens keep trading.
const PAIR_KINDS = ALL_PAIR_KINDS.filter(k => k !== 'token');

const DRAFT_KEY = 'elpida:launch-draft';
/** The draft's logo and banner, which are too large for the session store (ui.mjs artStore). */
const DRAFT_ART_KEY = 'elpida:launch-draft-art';
const STEPS = [
  { key: 'details', title: 'Token details', lead: 'How your token appears everywhere on Elpida. Name and symbol cannot be changed after launch.' },
  { key: 'network', title: 'Network & market', lead: 'Pick the network, where your token starts, and the asset buyers pay with.' },
  { key: 'rewards', title: 'Creator rewards', lead: 'Decide where the creator share of trading fees goes. Your choice is fixed at launch.' },
  { key: 'purchase', title: 'Creator purchase', lead: 'Enter the required first purchase. It executes in the same transaction that creates your token.' },
  { key: 'review', title: 'Review and create', lead: 'Check everything before you create your token. Items marked as fixed cannot be changed later.' },
];
const STEP_ICONS = { details: 'file-pen', network: 'layers', rewards: 'coins', purchase: 'zap', review: 'shield-check' };
const STRATEGY_TEXT = {
  creator: 'Creator fees accumulate for one or more wallets you choose. Each wallet can claim its share.',
  holders: 'When the distribution threshold is reached, creator fees are paid to eligible holders, weighted by their holdings at a snapshot. Pay them in the trading asset, the network coin, USDC, or an approved token or stock.',
  exclusive: 'Fees are allocated by percentage to wallets, X accounts, websites or GitHub accounts and repositories. X, website and GitHub shares stay held until ownership is verified.',
};
const blankDraft = () => ({ name: '', symbol: '', description: '', image: '', banner: '', brandingCrop: {}, website: '', twitter: '', telegram: '', discord: '', chain: '', pair: 'native', quoteAsset: '', rewardMode: 'creator', recipients: [{ kind: 'wallet', target: '', percent: '100' }], threshold: '0.01', minimumHolding: '0', minimumHoldingUsd: '20', thresholdUsd: '20', vestingDays: '30', rewardToken: '', feeCurrency:'native', firstBuy: '0', buyWith: 'pair', nativeBuy: '0', taxBuy:'0', taxSell:'0' });

export function renderLaunch(ctx) {
  const simulationAllowed = ctx.config.siteMode !== 'mainnet';
  const launchChain = () => {
    const chain = ctx.currentChain();
    return chain === 'local' && !simulationAllowed ? '' : chain;
  };
  const artworkDraft = storage.get('elpida:studio');
  const draft = { ...blankDraft(), ...(artworkDraft ? {} : storage.get(DRAFT_KEY) ?? {}) };
  if (artworkDraft) {
    for (const k of ['name','symbol','description','image','banner']) if (typeof artworkDraft[k]==='string') draft[k]=artworkDraft[k];
    storage.remove(DRAFT_KEY);
    storage.remove('elpida:studio');
  }
  // The saved logo and banner come back from IndexedDB a moment after the text (19 December 2026).
  let savedArt = { image: '', banner: '' };
  // Only for a draft this tab saved, so a new tab's blank form never picks up an older draft's images.
  if (!artworkDraft && storage.get(DRAFT_KEY) && (!draft.image || !draft.banner)) artStore.get(DRAFT_ART_KEY).then(art => {
    let changed = false;
    for (const k of ['image', 'banner']) if (!draft[k] && typeof art?.[k] === 'string' && /^(data:image\/|https:\/\/)/.test(art[k])) { draft[k] = art[k]; savedArt[k] = art[k]; changed = true; }
    if (changed && phase === 'edit') draw();
  });
  const clearDraft = () => { storage.remove(DRAFT_KEY); artStore.remove(DRAFT_ART_KEY); savedArt = { image: '', banner: '' }; };
  if (!STRATEGIES[draft.rewardMode]) draft.rewardMode = 'creator'; // a saved draft from before a strategy was removed
  // 17 Dec 2026 (Malik): "Buy a reward token for holders" is fused into "Share fees with holders". The form offers one
  // holder option with a "Paid in" picker; paying in anything but the trading asset is still the 'paired' strategy
  // underneath (the keeper swaps first), so contracts, keepers and launched tokens are unchanged.
  const HOLDER_MODES = ['holders', 'paired'];
  if (draft.quoteToken && !draft.quoteAsset) draft.quoteAsset = draft.quoteToken; // drafts saved before pair kinds
  if (draft.launchModel === 'v11') draft.launchModel = 'v10'; // Model 11 drafts, from before it was retired (9 Nov 2026)
  if (!PAIR_KINDS.includes(draft.pair)) { draft.pair = 'native'; draft.quoteAsset = ''; draft.firstBuy = '0.01'; } // drafts from the USDC era
  delete draft.quoteToken;
  draft.chain = launchChain();
  let step = 0, maxStep = 0, rewardData = null, phase = 'edit', result = null, statusState = null, networkError = '', pricingRefresh=()=>{};
  // The text goes to the session store; the logo and banner, which can exceed its quota, go to IndexedDB, written only
  // when they change (19 December 2026: drafts used to come back without their images).
  const save = () => {
    storage.set(DRAFT_KEY, { ...draft, image: '', banner: '' });
    if (draft.image !== savedArt.image || draft.banner !== savedArt.banner) { savedArt = { image: draft.image, banner: draft.banner }; artStore.set(DRAFT_ART_KEY, { ...savedArt }); }
  };
  const artwork = kind => cropPreview(draft[kind], kind, draft.brandingCrop[kind] ?? DEFAULT_CROP).stage;
  const stepper = h('ol.stepper', { 'aria-label': 'Create token steps' });
  const panel = h('section.step-panel', { 'aria-live': 'polite' });
  const preview = h('aside.preview', { 'aria-label': 'Live preview' });
  const root = h('div.lk',
    h('header.lk-head', h('h1', 'Launch your token, ', h('em', 'built on hope'), ' across any chain.'),
      h('button.tk-pill', { type: 'button', on: { click: () => location.hash = '#/docs' } }, icon('circle-help', 'icon-sm'), 'How it works')),
    h('nav.lk-stepper', { 'aria-label': 'Create token progress' }, stepper),
    h('div.launch', panel, preview));

  const profile = () => launchProfile(draft.chain === 'local' ? 'local' : draft.chain || 'local');
  const net = () => draft.chain && draft.chain !== 'local' ? ctx.networkByKey(draft.chain) : null;
  const isPublic = () => draft.chain && draft.chain !== 'local';
  const solana = () => draft.chain?.startsWith('solana');
  const connected = () => !!draft.chain && ctx.currentChain() === draft.chain && (draft.chain === 'local' || !!ctx.wallet.address);
  const freshPrice = p => p?.status === 'fresh' && Number(p.usd) > 0 && nowSeconds()-p.updatedAt <= (p.maxAge ?? 180);
  // Solana: the program verifies the bound Pyth SOL/USD account itself; launches need it active and fresh.
  const solanaPriced = () => !!ctx.wallet?.deployment?.usdPricing;
  // An EVM V2 launch needs only its V2 launchpad (v4-launchpad.mjs v2Deployment): launchV2 reads the fee from the factory
  // and checks the balance itself. Mainnet has no curve launchpad, so the curve checks below would always block it.
  // Raydium LaunchLab on Solana (Malik, 15 December 2026): Elpida's platform, the $3K or $20K curve, SOL pair, a $10 launch fee in SOL.
  const solanaLL = () => solana() && !!ctx.wallet?.launchlab;
  // Share fees with holders on Solana (21 Dec 2026): SOL and USDC pairs, while the LaunchLab keeper runs. Paid in USDC
  // (preselected) or SOL; paying in the other asset than the pair needs the keeper's Jupiter swap.
  const llHolders = () => solanaLL() && !!ctx.config.launchlabHolders && ['native', 'usdc'].includes(draft.pair);
  const llPairAsset = () => (draft.pair === 'usdc' ? 'USDC' : 'SOL');
  const llCanPay = asset => asset === llPairAsset() || !!ctx.config.launchlabHolders?.swap;
  const llPaidIn = () => { const want = draft.llPaidIn ?? 'USDC'; return llCanPay(want) ? want : llPairAsset(); };
  const ready = () => solanaLL() ? connected() && freshPrice(ctx.wallet.price) && !!ctx.wallet.llTiers?.some(t => t.curve && !t.problems?.length) : solana() ? connected() && !!ctx.wallet.deployment && solanaPriced() && freshPrice(ctx.wallet.price) : draft.chain !== 'local' && v2Chosen() ? connected() : (draft.chain==='local'||!!ctx.config.oracles?.[draft.chain]?.available) && connected() && (draft.chain === 'local' || (!!ctx.wallet.deployment&&freshPrice(ctx.wallet.price)));
  const nativeSymbol = () => draft.chain === 'local' ? 'ETH' : net()?.nativeCurrency.symbol ?? 'ETH';
  /** Same structure on every chain: { native, xstock, token } → { assets, unavailable }. Null until known. */
  const pairOptions = () => {
    if (!draft.chain) return null;
    if (draft.chain === 'local') return localPairs();
    if (!connected()) return null;
    try { return ctx.wallet.pairOptions?.(tierId()) ?? null; } catch { return null; }
  };
  function localPairs() {
    // Simulation uses the same fee enforcement with an explicitly labelled mock oracle.
    const fee = { feeAmount: ctx.config.local?.launchFee ?? '0.004', feeSymbol: 'ETH' };
    const startFdv = Number(ctx.config.pricing?.local?.startFdv ?? 2);
    // One curve shape for every chain (packages/core/curve-model.mjs); the basic local launchpad keeps model 8.
    const shape = curveShape(ctx.config.dex ? DEX_MODEL : BETA_MODEL);
    const curveFor = startValue => ({ vq: startValue * shape.virtualFactor, vt: shape.virtualTokens, cap: shape.saleCap, feeBps: BASE_FEE_BPS });
    const nativeCurve = curveFor(startFdv);
    const assets = rewardData?.assets ?? [];
    const loading = rewardData ? null : 'Loading the approved assets…';
    const paired = (list, empty) => !ctx.config.dex ? { assets: [], unavailable: 'Needs the local DEX environment, which graduates into Uniswap v3.' } : list.length ? { assets: list } : { assets: [], unavailable: loading ?? empty };
    return {
      native: { assets: [{ id: 'native', symbol: 'ETH', name: 'Local test ETH', decimals: 18, curve: nativeCurve, ...fee }] },
      usdc: ctx.config.dex ? { assets: [{ id:ctx.config.local.feeUsdc,symbol:'USDC',name:'Simulated USDC (test only)',decimals:6,curve:curveFor(LOCAL_START_FDV_USD),...fee }] } : { assets:[],unavailable:'USDC trading pairs need the local DEX environment.' },
      xstock: paired(assets.filter(a => a.kind === 'simulation').map(a => ({ id: a.address, symbol: 'TEST-STOCK', name: 'Simulated stock (test only, not an issued oStock)', decimals: 18, test: true, ...fee, faucet: { label: 'Get 1 TEST-STOCK for 0.04 local ETH', action: 'reward-stock-faucet', body: {} } })), 'The simulated stock is not available.'),
      token: paired(assets.filter(a => a.kind === 'elpida' && a.pairEligible).map(a => ({ id: a.address, symbol: a.symbol, name: `${a.symbol}, a graduated Elpida token`, decimals: 18, ...fee })), 'No graduated ETH-paired Elpida token yet. Graduate one first, and it can become a pair.'),
    };
  }
  const selectedAsset = () => { const group = pairOptions()?.[draft.pair]; return group?.assets.find(a => a.id === draft.quoteAsset) ?? group?.assets[0] ?? null; };
  const pairSymbol = () => selectedAsset()?.symbol ?? (draft.pair === 'native' ? nativeSymbol() : PAIR_INFO[draft.pair]?.title ?? nativeSymbol());
  // Native payment uses the execution-time oracle; USDC payment is independent of the pool asset.
  const feeAmount = () => draft.feeCurrency==='usdc'&&!solanaLL()?tierFeeUsd():selectedAsset()?.feeAmount!=null?Number(selectedAsset().feeAmount):freshPrice(launchPrice())?tierFeeUsd()/launchPrice().usd:null;
  const feeSymbol = () => draft.feeCurrency==='usdc'&&!solanaLL()?'USDC':selectedAsset()?.feeSymbol ?? nativeSymbol();
  const launchPrice = () => draft.chain==='local'?ctx.config.local.price:connected()?ctx.wallet.price??ctx.config.prices?.[draft.chain]:ctx.config.prices?.[draft.chain];
  const priceNote = () => {const p=launchPrice();return freshPrice(p)?`1 ${nativeSymbol()} ≈ USD ${number(p.usd,2)} · ${p.source} · Updated ${new Date(p.updatedAt*1000).toLocaleTimeString()}`:'Price feed unavailable or stale. Refresh before launching.';};
  const usdcAvailable = () => draft.chain==='local'||(connected()&&!!ctx.wallet.feeUsdc&&!/^0x0{40}$/.test(ctx.wallet.feeUsdc));
  const assetDecimals = () => selectedAsset()?.decimals ?? 18;
  // Creator purchase paid in the native coin on a non-native pair: swapped into the pair asset before the launch
  // (apps/web/launch-conversion.mjs). Public EVM testnets with a DEX only; the quote shows what the swap delivers.
  // Solana: stock pairs only, converted in the program's devnet SOL/stock pool (Jupiter on mainnet later).
  // ELPIDA V2 converts right before its launch (v2-launchpad.mjs), on the network's conversion pool.
  // Raydium LaunchLab stock pairs (Malik, 19 December 2026): the first buy can be paid in SOL, converted through Jupiter
  // in its own confirmation before the launch (launchlab-wallet.mjs). Mainnet only, where Jupiter runs.
  const llStockNative = () => solanaLL() && draft.pair === 'xstock' && !!net()?.mainnet;
  const canPayNative = () => !(draft.launchModel === 'v11' && v4Offered()) && (!solana() || llStockNative() || !!selectedAsset()?.lockedPool) && isPublic() && draft.pair !== 'native' && connected() && (!net()?.mainnet || v2Chosen() || llStockNative()) && typeof ctx.wallet.firstBuyConversionQuote === 'function' && !!selectedAsset();
  const payNative = () => draft.buyWith === 'native' && canPayNative();
  let conversion = { key: '', state: 'idle' };
  const conversionFor = () => `${draft.chain}:${selectedAsset()?.id}:${draft.nativeBuy}`;
  let conversionTimer = null, conversionDrawn = () => {};
  function quoteConversion() {
    const key = conversionFor();
    if (!payNative() || conversion.key === key && conversion.state !== 'error') return;
    clearTimeout(conversionTimer);
    if (!(Number(draft.nativeBuy) > 0)) { conversion = { key, state: 'idle' }; conversionDrawn(); return; }
    conversion = { key, state: 'loading' }; conversionDrawn();
    conversionTimer = setTimeout(async () => {
      try { const q = await ctx.wallet.firstBuyConversionQuote({ quoteAsset: selectedAsset().address ?? selectedAsset().id, nativeAmount: draft.nativeBuy, v2: v2Chosen() }); if (conversionFor() === key) conversion = { key, state: 'ok', ...q }; }
      catch (error) { if (conversionFor() === key) conversion = { key, state: 'error', error: errorText(error) }; }
      if (conversionFor() === key) conversionDrawn();
    }, 400);
  }
  const converted = () => payNative() && conversion.key === conversionFor() && conversion.state === 'ok' ? conversion : null;
  /** The pair-asset amount the first purchase spends (for estimates): converted output when paying natively. */
  const buyAmount = () => payNative() ? Number(converted()?.pending ?? converted()?.output ?? 0) : Number(draft.firstBuy || 0);
  const buyText = () => {
    if (!payNative()) return `${number(draft.firstBuy, 6)} ${pairSymbol()}`;
    const c = converted();
    return c?.pending ? `${number(c.pending, 6)} ${pairSymbol()} (converted earlier)` : `${number(draft.nativeBuy, 6)} ${nativeSymbol()} → ${c ? `about ${number(c.output, 6)}` : '…'} ${pairSymbol()}`;
  };
  // Model 11 (Uniswap v4 hook) is offered where its test launchpad exists; it pairs with the native coin or USDC.
  // Model 11 is retired for new launches (Malik, 9 November 2026): ELPIDA V2 replaces it. Its tokens keep trading.
  const v4Offered = () => false;
  const v4Chosen = () => draft.launchModel === 'v11' && v4Offered();
  // ELPIDA V2 is offered where its test launchpad exists: the creator's own fee, the five-way split, native or USDC pairs.
  // ELPIDA V2 on Solana: the SOL pair the deploy set up (`launch_v2`), graduating into a locked Raydium pool.
  const solanaV2 = () => (solana() ? ctx.wallet?.deployment?.v2 ?? null : null);
  const v2Offered = () => !!draft.chain && draft.chain !== 'local' && (solana() ? !solanaLL() && !!solanaV2() : !!v2Deployment(net()));
  // On Solana: the SOL pair and, once the deploy sets them up (--v2-stocks, test networks), the V2 test stock pairs.
  const solanaV2Kinds = () => ['native', ...(solanaV2()?.pairs ?? []).map(p => p.kind), ...((solanaV2()?.stocks?.length ?? 0) > 0 ? ['xstock'] : [])];
  const v2Pairs = () => (solana() ? solanaV2Kinds() : V2_PAIRS.filter(k => k !== 'xstock' || !stockPairsBlocked(net()?.chainId)));
  const solanaV2Only = () => `V2 test launches on Solana pair with ${solanaV2Kinds().map(k => ({ native: 'SOL', usdc: 'USDC', token: 'the test paired token', xstock: 'a test stock' })[k]).join(', ')}.`;
  // Model 10 is retired from the launch page (Malik, 9 November 2026): ELPIDA V2 is the only model wherever its
  // launchpad exists. Model 10 tokens keep trading. The local simulation keeps its own test curve.
  const v2Chosen = () => v2Offered();
  // The starting market cap a creator picks (7 December 2026): the $3K launchpad or V2.3's $20K, each with its own
  // graduation, launch fee and virtual token. A network without the $3K launchpad offers V2.3 alone and shows no toggle.
  // LaunchLab tiers are priced at the live SOL price, so they load once the wallet is on Solana; the form redraws then.
  let llTiersLoading = null;
  const llTiers = () => {
    if (!ctx.wallet.llTiers && !llTiersLoading && typeof ctx.wallet.launchlabTiers === 'function') llTiersLoading = ctx.wallet.launchlabTiers().then(() => draw(), () => {}).finally(() => { llTiersLoading = null; });
    return ctx.wallet.llTiers ?? [];
  };
  const tiers = () => (solanaLL() ? llTiers() : solana() || !v2Offered() ? [] : v2LaunchTiers(net()));
  const tier = () => (solanaLL() ? tiers().find(t => t.id === draft.tier) ?? tiers()[0] ?? null : solana() || !v2Offered() ? null : v2TierOf(net(), draft.tier));
  const tierId = () => tier()?.id ?? 'standard';
  const launchDeployment = () => (solana() ? null : tier()?.deployment ?? v2Deployment(net()));
  const threeWay = () => ['v2.3-hook', 'lowcap-hook'].includes(launchDeployment()?.model);
  const tierFeeUsd = () => (tier() ? tier().launchFeeUsd : 10);
  const tierFeeLabel = () => (tierFeeUsd() > 0 ? `$${tierFeeUsd()}` : 'none');
  const tierVirtualTokens = () => (tier() ? Number(tier().virtualToken / 10n ** 18n) : 1.25e9);
  // V2 creator splits on public EVM networks: up to 8 wallets through an ownerless split contract (v2-launchpad.mjs).
  // Solana: creator vaults (16 November 2026) once the deploy records the upgraded program (`v2.creatorVaults`).
  const solanaCreatorVaults = () => solana() && !!solanaV2()?.creatorVaults;
  const v2Splits = () => v2Chosen() && draft.chain !== 'local' && (solana() ? solanaCreatorVaults() : !!ctx.config.contracts?.creatorAllocation?.bytecode);
  // V2 holder strategies on public EVM networks: a strategy vault run by the server's V2 keeper (v2-launchpad.mjs).
  // On mainnet since 20 November 2026 (Malik reversed Option B): the same keeper-run vaults as on the test networks.
  const v2Strategies = () => v2Splits() && (solana() ? !!solanaV2()?.keeper : !!ctx.config.v2Keeper?.address && !!ctx.config.v2Keeper?.active);
  // Raydium LaunchLab (16 Dec 2026): wallet splits and X, website and GitHub allocations, kept in the token's metadata.
  const strategyAllowed = key => draft.chain === 'local' || key === 'creator' || (solanaLL() && key === 'exclusive') || (key === 'holders' && llHolders()) || (v2Strategies() && ['holders', 'paired', 'exclusive'].includes(key) && !(solana() && key === 'paired' && !solanaRewardAssets().length));
  // Reward assets on public networks: the native coin and the approved pair assets, except the token's own pair asset.
  // Solana reward assets: the swaps a creator vault can make (16 November 2026). A SOL pair can buy USDC (the recorded
  // Raydium pool) or a test stock (the devnet conversion pool); a USDC or stock pair can buy SOL.
  const WSOL = 'So11111111111111111111111111111111111111112';
  const solanaRewardAssets = () => {
    const v2 = solanaV2() ?? {}, usdc = v2.usdc?.mint && v2.usdc?.pool ? v2.usdc.mint : null, stocks = (v2.stocks ?? []).map(s => ({ address: s.mint, symbol: s.symbol }));
    if (draft.pair === 'native') return [...(usdc ? [{ address: usdc, symbol: 'USDC' }] : []), ...stocks];
    if (draft.pair === 'usdc' && usdc) return [{ address: WSOL, symbol: 'SOL' }];
    if (draft.pair === 'xstock') return [{ address: WSOL, symbol: 'SOL' }];
    return [];
  };
  const sameAsset = (a, b) => (solana() ? String(a ?? '') === String(b ?? '') : String(a ?? '').toLowerCase() === String(b ?? '').toLowerCase());
  const publicRewardAssets = () => solana() ? solanaRewardAssets() : [{ address: '0x0000000000000000000000000000000000000000', symbol: nativeSymbol(), name: net()?.nativeCurrency?.name ?? nativeSymbol(), kind: 'native' }, ...(ctx.wallet?.approvedQuotes ?? []).filter(a => a.kind !== 'xstock' || !stockPairsBlocked(net()?.chainId)).map(a => ({ address: a.address, symbol: a.symbol, name: a.name, kind: a.kind, stock: a.stock }))]
    .filter(a => a.address.toLowerCase() !== String(draft.pair === 'native' ? '0x0000000000000000000000000000000000000000' : selectedAsset()?.address ?? '').toLowerCase());
  const v2Missing = () => !!draft.chain && draft.chain !== 'local' && !v2Offered() && !solanaLL();
  const modelsOffered = () => v4Offered() || v2Offered() || solanaLL();
  // Where a native-coin first buy is swapped into the pair asset: V2 trades on its own v4 pool but converts on the
  // network's conversion DEX.
  const swapDex = () => llStockNative() ? 'Jupiter' : v2Chosen() ? (net()?.mainnet ? 'KyberSwap' : ctx.config.publicDexes?.[draft.chain]?.name ?? 'the conversion pool') : dexName();
  const feePercent = () => (Number(draft.feeBps ?? V2.defaultFeeBps) / 100).toFixed(2);
  const modelName = () => solanaLL() ? `Raydium LaunchLab${net()?.mainnet ? '' : ' test'}${tier() ? ` · ${tier().label} start` : ''} · ${((selectedAsset()?.curve?.feeBps ?? 125) / 100).toFixed(2)}% fee` : v2Chosen() ? `ELPIDA V2${net()?.mainnet ? '' : ' test'}${tiers().length > 1 ? ` · ${tier().label} start` : ''} · ${feePercent()}% fee` : v4Chosen() ? 'Model 11 test · Uniswap v4' : 'Bonding curve (local simulation)';
  const dexName = () => v2Chosen() && solana() ? 'Raydium' : v4Chosen() || v2Chosen() ? 'Uniswap v4' : !draft.chain ? 'DEX' : solana() ? 'Raydium' : draft.chain === 'local' ? (ctx.config.dex ? 'Uniswap v3' : 'test') : draft.chain === 'base-sepolia' ? 'Uniswap v3' : ctx.config.publicDexes?.[draft.chain]?.name ?? 'test';

  async function loadRewards() {
    if (rewardData || ctx.mode !== 'local') return;
    try { rewardData = await ctx.api('rewards'); if (!draft.rewardToken && rewardData.assets[0]) draft.rewardToken = rewardData.assets[0].address; draw(); } catch {}
  }

  /* ---------- Stepper and preview ---------- */
  function drawStepper() {
    stepper.replaceChildren(...STEPS.map((s, i) => h('li', h('button', { type: 'button', 'aria-label': `Step ${i + 1}: ${s.title}`, disabled: i > maxStep || phase !== 'edit', 'aria-current': i === step ? 'step' : undefined, 'data-done': String(i < step || i < maxStep && i !== step), on: { click: () => go(i) } },
      h('span.n', i < maxStep && i !== step ? icon('check', 'icon-sm') : String(i + 1)), h('span', s.title)))));
  }
  function drawPreview() {
    let links = h('div'); try { links = metadataLinks(draft); } catch {}
    // Choices the creator has not reached yet show a dash, not a default (Malik, 7 December 2026).
    const chosen = !!draft.chain && maxStep >= 1; // the network step has been opened, so the market is a choice made
    const strategy = maxStep >= 2 ? STRATEGIES[draft.rewardMode]?.name ?? 'Creator wallets' : '—';
    const est = estimate();
    preview.replaceChildren(
      h('div.preview-card', h('span.lk-label', h('i'), 'Token preview'),
        draft.banner ? artwork('banner') : null,
        draft.image ? h('div.lk-icon-preview', artwork('image')) : h('div.lk-well', h('span.lk-spark', icon('sparkles'))),
        h('div.lk-name', h('h3', draft.name || 'Your token name'), h('span.sym.muted.small', `$${(draft.symbol || 'SYMBOL').toUpperCase()}`), h('span.lk-paired', 'Paired with ', h('strong', pairSymbol()))),
        h('dl.lk-facts', h('dt', 'Network'), h('dd', draft.chain ? (draft.chain === 'local' ? 'Local simulation' : net()?.name ?? draft.chain) : 'Not chosen'), h('dt', 'Status'), h('dd', phase === 'done' ? 'Live' : phase === 'submitting' ? 'Launching…' : 'Pre-launch'), ...(startCap() ? [h('dt', 'Starts at'), h('dd', startCap())] : [])),
        draft.description ? h('p.desc', draft.description) : null, links,
        h('div.chips', { class: 'links' }, h('span.chip',chainIcon(draft.chain), draft.chain ? (draft.chain === 'local' ? 'Local simulation' : net()?.name ?? draft.chain) : 'Network not chosen'), h('span.chip',assetIcon(pairSymbol()), `Pair: ${pairSymbol()}`))),
      h('div.summary-card', h('h4', 'Launch summary'), h('dl.kv',
        ...(modelsOffered() ? [h('dt', 'Launch model'), h('dd', chosen ? modelName() : '—')] : []),
        h('dt', chosen ? `Launch fee · ${tierFeeLabel()}` : 'Launch fee'), h('dd', !chosen ? '—' : tierFeeUsd() === 0 ? 'None' : feeAmount()===null?'Quote unavailable':`${number(feeAmount(), 6)} ${feeSymbol()}${connected()?'':' (estimate)'}`),
        h('dt', 'First purchase'), h('dd', buyText()),
        h('dt', 'Estimated tokens'), h('dd', est ? `${compact(est.tokens)}` : '—'),
        h('dt', 'Creator rewards'), h('dd', strategy),
        h('dt.total', connected()?'You pay':'Estimated total'), h('dd.total', chosen ? youPay() : '—')),
        h('p.hint', { text: `Launch fee conversion is verified before signing. Plus the network fee. Fixed supply of 1,000,000,000 ${draft.symbol ? draft.symbol.toUpperCase() : 'tokens'}.` })));
  }
  /** Market cap the token starts at, from the selected pair's curve. USD only when the conversion is known. */
  function startCap() {
    const asset = selectedAsset(), curve = asset?.curve;
    if (!curve || !(curve.vt > 0)) return '';
    // USD per pair asset: USDC is $1; SOL/native at the launch price; a stock at its price (Solana V2 quote pricing).
    const usd = asset.symbol === 'USDC' ? 1 : (asset.id === 'native' || draft.pair === 'native') && freshPrice(launchPrice()) ? launchPrice().usd
      : draft.pair === 'xstock' && (asset.stockPrice?.usd ?? asset.usd) > 0 ? (asset.stockPrice?.usd ?? asset.usd) : null;
    const quote = curve.vq * 1e9 / curve.vt;
    const testNote = draft.chain === 'local' ? ' · simulation' : draft.chain && !net()?.mainnet ? ' · test size' : '';
    return usd !== null ? `$${number(quote * usd, 0)} market cap${testNote}` : `USD market cap unavailable${testNote}`;
  }
  function youPay() {
    if(feeAmount()===null)return 'Quote unavailable';
    if (payNative()) { const buy = converted()?.pending ? 0 : Number(draft.nativeBuy || 0), fee = feeAmount(); return feeSymbol() === nativeSymbol() ? `${number(buy + fee, 6)} ${nativeSymbol()}` : `${number(fee, 6)} ${feeSymbol()} + ${number(buy, 6)} ${nativeSymbol()}`; }
    const buy = Number(draft.firstBuy || 0);
    return feeSymbol() === pairSymbol() ? `${number(buy + feeAmount(), 6)} ${pairSymbol()}` : `${number(feeAmount(), 6)} ${feeSymbol()} + ${number(buy, 6)} ${pairSymbol()}`;
  }
  function estimate() {
    const buy = buyAmount(), curve = selectedAsset()?.curve;
    if (!(buy > 0) || !curve) return null;
    // Same virtual-reserve curve the contracts use: tokens = Vt × net / (Vq + net), net of the base fee.
    // The creator's first buy always pays the 1.25% base fee; the anti-snipe fee applies to other traders only.
    const tax=solana()||v2Chosen()||v4Chosen()?0:Number(draft.taxBuy??0);
    if(!Number.isFinite(tax)||tax<0||tax>10)return null;
    if (v2Chosen()) {
      // V2: virtual token (1.25 B at the $20K start, 1.11 B at the $3K start) and virtual quote = start × 5/4 (Model 10's is start × 10/9 at the same test start), the
      // creator's own fee, no token tax; the hook refuses a first buy above 3% of supply.
      const net = buy * (1 - Number(draft.feeBps ?? V2.defaultFeeBps) / 10000), vq = curve.v2vq ?? curve.vq * 1.125, tokens = tierVirtualTokens() * net / (vq + net), cap = 3e7;
      return { tokens: Math.min(tokens, cap), exceeds: tokens > cap, completes: false, share: Math.min(tokens, cap) / 1e9 * 100 };
    }
    const net = buy * (1 - ((curve.feeBps ?? 125)+tax*100) / 10000), tokens = curve.vt * net / (curve.vq + net);
    return { tokens: Math.min(tokens, curve.cap),exceeds:tokens>curve.cap, completes: tokens >= curve.cap, share: Math.min(tokens, curve.cap) / 1e9 * 100 };
  }
  /** A first purchase of about 0.5% of the starting FDV, rounded to two significant figures. */
  function defaultBuy() { return '0'; }

  /* ---------- Steps ---------- */
  function input(key, { multiline, onInput, ...attrs } = {}) {
    return h(multiline ? 'textarea.textarea' : 'input.input', { ...attrs, value: draft[key] ?? '', on: { input: e => { onInput?.(e); draft[key] = e.target.value; setError(e.target, ''); save(); drawPreview(); } } });
  }
  function detailsStep() {
    const name = input('name', { maxLength: profile().maxNameBytes, placeholder: 'e.g. Morning Garden', autocomplete: 'off', required: true });
    const symbol = input('symbol', { maxLength: 10, placeholder: 'e.g. GARDEN', autocomplete: 'off', required: true, autocapitalize: 'characters', onInput: e => { e.target.value = e.target.value.toUpperCase(); } });
    const counter = h('span.hint');
    const description = input('description', { multiline: true, maxLength: 1000, rows: 4, placeholder: 'What is your token about, and who is it for?', onInput: e => { counter.textContent = `${e.target.value.length} / 1,000`; } });
    counter.textContent = `${draft.description.length} / 1,000`;
    const edit = kind => artworkEditor(kind, draft[kind], draft.brandingCrop[kind], (source, crop) => {
      draft[kind] = source;
      draft.brandingCrop[kind] = crop;
      save();
      drawPreview();
    });
    const iconEditor = edit('image');
    const logoError = iconEditor.querySelector('#branding-image-error');
    const file = iconEditor.querySelector('#logo-file');
    return { body: [
      h('div.row-2', field({ label: 'Token name', control: name, hint: `Up to ${profile().maxNameBytes} characters.` }), field({ label: 'Symbol', control: symbol, hint: '1–10 letters or numbers, shown in capitals.' })),
      h('div.field', h('label', { for: description.id = 'f-description' }, 'Description ', h('span.opt', 'Optional'), counter), description, h('p.error-text#f-description-error', { role: 'alert' })),
      h('a.hub-link',{href:'#/studio'},'Design an icon and banner in Launch Studio →'),
      iconEditor, edit('banner'),
      h('p.hint', 'Keep this tab open to retain large uploads.'),
      h('fieldset', { class: 'stack' }, h('legend.field-label', 'Community links ', h('span.opt', 'Optional')),
        h('div.row-2', field({ label: 'Website', control: input('website', { type: 'url', placeholder: 'https://yourproject.com' }) }), field({ label: 'X', control: input('twitter', { type: 'url', placeholder: 'https://x.com/yourproject' }) })),
        h('div.row-2', field({ label: 'Telegram', control: input('telegram', { type: 'url', placeholder: 'https://t.me/yourproject' }) }), field({ label: 'Discord', control: input('discord', { type: 'url', placeholder: 'https://discord.gg/invite' }) }))),
    ], validate: () => {
      let ok = true;
      const fail = (control, message) => { setError(control, message); if (ok) control.focus(); ok = false; };
      if (!draft.name.trim()) fail(name, 'Enter a token name.');
      else if (new TextEncoder().encode(draft.name.trim()).length > profile().maxNameBytes) fail(name, `Use at most ${profile().maxNameBytes} characters.`);
      if (!/^[A-Za-z0-9]{1,10}$/.test(draft.symbol.trim())) fail(symbol, 'Use 1–10 letters or numbers, with no spaces.');
      if (!draft.image) { logoError.textContent = tr('Upload a token icon.'); if (ok) file.focus(); return false; }
      draft.brandingCrop.image ??= { ...DEFAULT_CROP };
      try { normalizeMetadata(draft); } catch (e) { logoError.textContent = errorText(e); ok = false; }
      return ok;
    } };
  }

  /** Model 11 pairs with the native coin, USDC or a test stock: a saved token pair falls back to the native coin. */
  const V4_PAIRS = ['native', 'usdc', 'xstock'], V2_PAIRS = ['native', 'usdc', 'xstock'];
  const modelPairs = () => v2Chosen() ? v2Pairs() : v4Chosen() ? V4_PAIRS : null;
  function fitPairToModel() {
    if (!modelPairs() || modelPairs().includes(draft.pair)) return;
    draft.pair = 'native';
    const native = pairOptions()?.native?.assets?.[0];
    if (native) { draft.quoteAsset = native.id; draft.firstBuy = defaultBuy('native', native); }
  }
  /** V2: the creator's trading fee, from the launchpad's minimum to 4%, and what it means on a $1,000 trade. */
  const minFeeBps = () => Number((solana() ? solanaV2()?.minFeeBps : launchDeployment()?.minFeeBps) ?? 100);
  /** Switching the starting market cap changes the launchpad, so its pairs and first-buy maths are chosen again. */
  function setTier(id) {
    if (tierId() === id) return;
    draft.tier = id; draft.pair = 'native'; draft.feeCurrency = 'native';
    const native = pairOptions()?.native?.assets?.[0];
    draft.quoteAsset = native?.id ?? '';
    if (native) draft.firstBuy = defaultBuy('native', native);
    save(); draw();
  }
  /** "Starting market cap": $3K or $20K, with what each means for graduation and the launch fee. */
  function tierPicker() {
    if (tiers().length < 2) return null;
    const t = tier();
    // Two large cards, first in the step (Malik, 7 December 2026): start → graduation, and the launch fee.
    const cards = tiers().map(x => h('button.tier-card', { type: 'button', role: 'radio', 'aria-checked': String(x.id === t.id), tabIndex: x.id === t.id ? 0 : -1, on: { click: () => setTier(x.id) } },
      h('span.tier-start', x.label), h('span.tier-path', `Starts at ${x.label}, graduates at ${x.graduationLabel}`), h('small.muted', `Launch fee ${x.launchFeeUsd > 0 ? `$${x.launchFeeUsd}` : 'none'}`)));
    const group = h('div.tier-grid', { role: 'radiogroup', 'aria-label': 'Starting market cap' }, cards);
    group.addEventListener('keydown', e => { if (!['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(e.key)) return; e.preventDefault(); const at = cards.indexOf(document.activeElement); cards[(at + 1) % cards.length]?.click(); });
    return h('div.stack.tier-picker', h('h3', 'Starting market cap'), group,
      h('p.small.muted', 'The pool stays the same one all the way. You cannot change this after launch.'));
  }
  function feeSelector() {
    const bps = draft.feeBps ?? V2.defaultFeeBps, set = value => { draft.feeBps = value; save(); draw(); };
    const presets = [...new Set([minFeeBps(), 125, 200, 300, 400])].filter(b => b >= minFeeBps() && b <= V2.maxFeeBps).sort((a, b) => a - b);
    const input = h('input.input', { type: 'number', min: (minFeeBps() / 100).toFixed(2), max: '4.00', step: '0.01', value: (bps / 100).toFixed(2), inputmode: 'decimal', 'aria-label': 'Trading fee, percent',
      on: { change: e => { const v = Math.round(Number(e.target.value) * 100); set(Number.isFinite(v) ? Math.min(V2.maxFeeBps, Math.max(minFeeBps(), v)) : V2.defaultFeeBps); } } });
    const preview = splitPreview('1000', bps, 6, feeSplitOf(solana() ? null : launchDeployment()?.model)), labels = { creator: 'You (creator)', traderAirdrop: 'Traders · monthly airdrop in USDC', flywheel: 'Flywheel · buy and burn', holderRewards: 'Holders', treasury: 'Elpida treasury' };
    return h('div.stack.fee-picker', h('h3', 'Trading fee'), h('p.small.muted', `Charged on every buy and sell, before and after graduation. You choose it once: it can never be changed. ${(minFeeBps() / 100).toFixed(2)}% to 4.00%; 1.25% is the default. A higher fee earns more per trade but may slow trading.`),
      h('div.fee-row', h('div.fee-presets', { role: 'group', 'aria-label': 'Common fees' }, ...presets.map(b => h('button.btn.btn-secondary.btn-sm', { type: 'button', 'aria-pressed': String(b === bps), on: { click: () => set(b) } }, `${(b / 100).toFixed(2)}%${b === 125 ? ' · default' : ''}`))),
        h('label.fee-input', input, h('span', '%'))),
      h('div.fee-split', h('p.small', h('strong', `On a $1,000 trade: $${Number(preview.fee).toFixed(2)} fee`)),
        h('ul', ...preview.parts.map(p => h('li', h('span', labels[p.key]), h('span.small.muted', `${p.bps / 100}%`), h('strong', `$${Number(p.amount).toFixed(2)}`))))),
      h('p.small.muted', 'For the first 60 seconds after launch the fee starts at 90% and falls to your fee, to deter sniping; that surplus is added to the locked liquidity.'));
  }
  function networkStep() {
    fitPairToModel();
    const error = h('p.error-text', { role: 'alert' }, networkError);
    const connection = h('div.connection');
    if (!draft.chain) connection.append(h('p.muted', ctx.config.siteMode === 'mainnet' ? 'Choose a network to continue. You are asked to connect a wallet only after choosing one.' : 'Choose a network to continue. You are asked to connect a wallet only after choosing a public testnet.'));
    else if (draft.chain === 'local') connection.append(h('div.connection-row', icon('flask-conical'), h('div.grow', h('strong', 'Local simulation ready'), h('p.small.muted', `Using the demo ${ctx.config.accounts[Number(ctx.account)].name.toLowerCase()} account with simulated ETH.`))));
    else {
      const n = net();
      if (!connected()) connection.append(h('div.connection-row', icon('wallet'), h('div.grow', h('strong', `Connect your wallet to ${n.name}`), h('p.small.muted', `Choose the wallet to use. It asks you to approve the connection${n.kind === 'solana' ? '' : ' and to switch to ' + n.name + ' if needed'}.`)),
        ctx.walletButtons(n, { onDone: () => { networkError = ''; draw(); }, onError: e => { networkError = errorText(e); draw(); } })));
      else {
        connection.append(h('div.connection-row', icon('circle-check'), h('div.grow', h('strong', `Connected to ${n.name}${/^your/i.test(ctx.wallet.walletName ?? 'your') ? '' : ' with ' + ctx.wallet.walletName}`), h('p.small.muted', ctx.wallet.address)), h('button.btn.btn-ghost.btn-sm', { type: 'button', on: { click: async () => { networkError = ''; try { await ctx.connect(draft.chain); } catch (e) { networkError = errorText(e); } draw(); } } }, 'Reconnect')));
        if (ctx.wallet.beta?.enabled && !ctx.wallet.beta.allowed) connection.append(callout('warn', 'lock', 'Launching is invite-only during the mainnet beta, and this wallet is not on the list yet. You can still browse and trade; ask the Elpida team to add this wallet to launch.'));
        else if (n.mainnet) connection.append(callout('', 'info', `This launch is on ${n.name} mainnet and uses real funds.`));
        // Launchpad setup is operator work (operator panel, Launchpads); a visitor only learns the network is not ready.
        if (!ctx.wallet.deployment && !ctx.wallet.launchlab && !(n.kind !== 'solana' && v2Offered())) connection.append(callout('warn', 'triangle-alert', `${n.name} is not set up for launches yet. Choose another network, or try again later.`));
      }
    }
    // Network cards with each chain's icon. Choosing one switches the app's chain, exactly like the header menu.
    function networkPicker() {
      const choices = [...(ctx.networks?.() ?? []), ...(simulationAllowed ? [{ key: 'local', name: 'Simulation' }] : [])];
      const label = n => n.key === 'local' ? 'Test funds' : n.mainnet ? 'Mainnet' : n.kind === 'solana' ? 'Devnet' : 'Testnet';
      const pick = async key => { if (key === draft.chain) return; networkError = ''; try { await ctx.chooseChain(key); draft.chain = launchChain(); save(); } catch (e) { networkError = errorText(e); } draw(); };
      const cards = choices.map((n, i) => h('button.network-card', { type: 'button', role: 'radio', 'aria-checked': String(n.key === draft.chain), tabIndex: n.key === draft.chain || (!draft.chain && i === 0) ? 0 : -1, 'data-busy-disable': '', disabled: ctx.busy, on: { click: () => pick(n.key) } }, chainIcon(n.key), h('span.network-name', n.name), h('small', label(n))));
      // Two even rows once the chains no longer fit in one, so no card is left alone on a row.
      const columns = cards.length > 7 ? Math.ceil(cards.length / 2) : 0;
      const group = h('div.network-grid', { role: 'radiogroup', 'aria-label': 'Network', 'data-columns': columns >= 4 && columns <= 7 ? String(columns) : undefined }, cards);
      // Arrow keys move between cards, as in any radio group.
      group.addEventListener('keydown', e => { if (!['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(e.key)) return; e.preventDefault(); const at = cards.indexOf(document.activeElement), next = cards[(at + (['ArrowRight', 'ArrowDown'].includes(e.key) ? 1 : -1) + cards.length) % cards.length]; next?.focus(); });
      return h('div.stack', h('h3', 'Network'), group);
    }
    // The pair's own icon: the network's coin for native pairs, USDC for USDC, the asset's icon when it has one.
    function pairIcon(kind, group) {
      if (kind === 'usdc') return assetIcon('USDC');
      if (kind === 'native') return assetIcon(group?.assets?.[0]?.symbol ?? nativeSymbol());
      return group?.assets?.length === 1 ? assetIcon(group.assets[0].symbol) : icon(PAIR_INFO[kind].glyph);
    }
    const pairs = pairOptions();
    const stockPairIssue = solana() ? null : stockPairsBlocked(net()?.chainId);
    if (!stockCatalog() && pairs?.xstock?.assets?.length) loadStockCatalog().then(c => { if (c) draw(); });
    if (net()?.mainnet && connected() && !solana() && ctx.wallet.v2PairsFor !== net()?.chainId) ctx.wallet.loadV2Pairs?.().then(() => draw());
    const pairGrid = h('div.choice-grid', { class: 'pair-grid', role: 'radiogroup', 'aria-label': 'Trading pair' }, PAIR_KINDS.map(kind => {
      const info = PAIR_INFO[kind], group = pairs?.[kind];
      const reason = !draft.chain ? 'Choose a network first.' : kind === 'xstock' && stockPairIssue ? stockPairIssue : v2Chosen() && !v2Pairs().includes(kind) ? (solana() ? solanaV2Only() : (net()?.mainnet ? 'ELPIDA V2 pairs with the native coin, USDC or an approved stock.' : 'V2 test launches pair with the native coin, USDC or a test stock approved for V2.')) : v4Chosen() && !V4_PAIRS.includes(kind) ? 'Model 11 test launches pair with the native coin, USDC or a test stock. Choose Model 10 above for this pair.' : !pairs ? (draft.chain === 'local' ? 'The local simulation is not running.' : null) : group?.unavailable ?? (group?.assets.length ? null : 'Not available on this network.');
      const symbols = group?.assets.map(a => a.symbol).join(', ');
      const ownerSetup=kind==='usdc'&&!!reason&&draft.chain!=='local'&&!solana()&&connected()&&ctx.state?.pricing?.owner&&ctx.wallet.dex&&ctx.wallet.feeUsdc;
      const finish=ownerSetup?h('a.btn.btn-secondary.btn-sm',{href:'#/monkey?tab=pairs'},'Approve in the operator panel'):null;
      return h('div.choice', { 'data-unavailable': reason ? 'true' : undefined }, h('label',h('input', { type: 'radio', name: 'pair', value: kind, checked: draft.pair === kind, disabled: !!reason, on: { change: () => { draft.pair = kind; draft.quoteAsset = group?.assets[0]?.id ?? ''; draft.firstBuy = defaultBuy(kind, group?.assets[0]); save(); draw(); } } }),
        h('span.choice-title', pairIcon(kind, group), info.title, !pairs && kind === 'native' ? h('span.chip', nativeSymbol()) : symbols && kind !== 'xstock' ? h('span.chip', { title: symbols }, symbols) : null), h('p', ownerSetup?'This launchpad has not approved USDC yet. Pair approvals are made by the treasury in the operator panel (Pairs).':reason ?? info.note(kind === 'native' ? group?.assets[0]?.symbol ?? nativeSymbol() : ''))),finish);
    }));
    const asset = selectedAsset(), group = pairs?.[draft.pair];
    const balanceOf = a => ctx.state?.pairBalances?.[a.id] ?? (draft.pair === 'native' ? ctx.state?.nativeBalance : null);
    const fund = a => !a?.faucet ? null : a.faucet.href ? h('a.btn.btn-secondary.btn-sm', { href: a.faucet.href, target: '_blank', rel: 'noopener noreferrer' }, icon('droplet', 'icon-sm'), a.faucet.label, icon('external-link', 'icon-sm'))
      : h('button.btn.btn-secondary.btn-sm', { type: 'button', 'data-busy-disable': '', on: { click: async () => { error.textContent = ''; try { await ctx.run(a.faucet.action, a.faucet.body); draw(); } catch (e) { error.textContent = errorText(e); } } } }, icon('droplet', 'icon-sm'), a.faucet.label);
    const assetBox = asset && group?.assets.length ? h('div.reveal.stack',
      draft.pair === 'xstock' ? stockPicker({ assets: group.assets, selectedId: asset.id, onSelect: a => { draft.quoteAsset = a.id; draft.firstBuy = defaultBuy('xstock', a); save(); draw(); } }) :
      group.assets.length > 1 ? field({ label: `${PAIR_INFO[draft.pair].title} asset`, control: h('select.select', { on: { change: e => { draft.quoteAsset = e.target.value; draft.firstBuy = defaultBuy(draft.pair, selectedAsset()); save(); draw(); } } }, group.assets.map(a => h('option', { value: a.id, selected: a.id === asset.id }, `${a.symbol} · ${a.name}`))) }) : null,
      // A stock's identity is in the dropdown above; here only its balance, the creation fee and the test faucet.
      draft.pair === 'xstock' ? h('div.connection-row.stock-balance-row', h('p.small.muted.grow', [balanceOf(asset) != null ? `Balance: ${number(balanceOf(asset), 4)} ${asset.symbol}` : `${asset.symbol} balance appears once your wallet is connected`, `Creation fee: ${number(Number(asset.feeAmount ?? 0), 6)} ${asset.feeSymbol ?? nativeSymbol()}`].join(' · ')), fund(asset)) :
      h('div.connection-row', assetIcon(asset.symbol,false,{size:'md'}), h('div.grow', h('strong', asset.symbol), h('p.small.muted', [asset.name, balanceOf(asset) != null ? `Balance: ${number(balanceOf(asset), 4)} ${asset.symbol}` : null, `Creation fee: ${number(Number(asset.feeAmount ?? 0), 6)} ${asset.feeSymbol ?? nativeSymbol()}`].filter(Boolean).join(' · '))), fund(asset)),
      asset.lockedPool && draft.pair === 'xstock' ? callout('', 'lock', `When this curve completes, trading continues in Elpida's own locked pool on Solana, opened by the buy that completes it. Its liquidity can never be withdrawn. No Solana DEX accepts this stock's mint yet, so aggregators do not route to the pool.`) : null,
      asset.test && draft.pair === 'xstock' && asset.stock?.provider === 'ondo-test' && asset.lockedPool ? callout('warn', 'flask-conical', `${asset.symbol} is a test stand-in for an Ondo stock on Solana, with no value and no real-world backing. Its mint has the same controls as Ondo's: the issuer can pause it or freeze a wallet, which halts trading in it until lifted. Live Ondo stocks stay off until the provider and our checks are verified.`) : null,
      asset.test && draft.pair === 'xstock' && asset.stock?.provider === 'ondo-test' && !asset.lockedPool ? callout('warn', 'flask-conical', v4Chosen() ? `${asset.symbol} is a test stock with no value or real-world backing. Its issuer can pause it or block the shared PoolManager, stopping trading and payouts until transfers resume. Liquidity stays locked. Model 11 has no on-chain stock-market or corporate-action gate yet; real stocks remain unavailable.` : `${asset.symbol} is a test stand-in for an Ondo stock, with no value and no real-world backing. Like the real token, its (test) issuer can pause it or block wallets, which halts trading in it; and the buy that completes the curve waits for a fresh stock price, so graduation pauses during a corporate action or a stale price. Live Ondo stocks stay off until the provider and our checks are verified.`) : null,
      asset.test && draft.pair === 'xstock' && asset.stock?.provider !== 'ondo-test' ? callout('warn', 'flask-conical', `${asset.symbol} is a simulated stock for testing. It is not an issued token from ${EQUITY_PROVIDERS[draft.chain] ?? 'any provider'} and has no real-world backing. Live tokenized stocks stay off until the provider and our checks are verified.`) : null,
      // 18 December 2026 (Malik: "remove those warnings", then "drop the notice totally"): no issuer boxes and no issuer
      // or US-persons line on the pair step. Buying stocks still follows the stock region list.
      asset.wsol ? callout('', 'info', 'You pay and receive plain SOL. Elpida wraps it for each trade and unwraps what is left in the same transaction.') : null) : null;
    const mainnetPairCopy = stockPairIssue ? 'Native or USDC pairs. ' : 'Native, USDC or approved stock pairs. ';
    const explorerCopy = !net()?.mainnet ? 'Not audited; test networks only.' : net().explorerSourceVerified === false ? '' : 'Contracts verified on the block explorer.';
    const traderPayoutCopy = net()?.mainnet && !launchDeployment()?.usdcAirdrop // the $3K launchpad has no USDC airdrop distributor yet (7 Dec 2026)
      ? 'Trading fees accrue 50% for trader rewards, 30% for you, and 20% for Elpida. Trader payouts are pending. '
      : 'Every fee is shared: 50% to traders as a monthly airdrop in USDC, 30% to you, 20% to Elpida. ';
    return { body: [
      networkPicker(),
      v2Missing() ? callout('warn', 'info', `ELPIDA V2 is not on ${net()?.name ?? 'this network'} yet, so new tokens cannot launch here. Choose another network.`) : null,
      v2Chosen() || solanaLL() ? tierPicker() : null,
      h('div.stack', h('h3', 'Trading pair'), h('p.small.muted', (stockPairIssue ? `Choose ${nativeSymbol()} or USDC. ` : 'Choose native currency, USDC or a tokenized stock. ') + 'Buyers pay in this asset, and the graduated pool keeps the same pair. ' + (tierFeeUsd() > 0 ? (solanaLL() ? `The $${tierFeeUsd()} launch fee is paid in SOL inside the launch transaction. ` : `Pay the $${tierFeeUsd()} launch fee separately in native currency or USDC. `) : 'There is no launch fee. ') + 'Network gas is always paid in the native coin.' + (!pairs && draft.chain && draft.chain !== 'local' ? ' Connect your wallet below to choose the exact asset and see your balance.' : '')), pairGrid, assetBox),
      connection,
      // The launch model is not a choice, so it is one line that opens for the details (Malik, 7 December 2026).
      v2Offered() ? h('details.model-line', h('summary', icon('sparkles', 'icon-sm'), `Launch model: ELPIDA V2${net()?.mainnet ? '' : ' test'} · locked liquidity · your fee`),
        h('p.small.muted', (solana() ? 'A bonding curve that graduates at ×5 into a Raydium pool whose liquidity is locked for good; the pool\'s fees are shared the same way. You choose' : 'Liquidity locked from the first trade in one Uniswap v4 pool. You choose')+' the trading fee (up to 4%), fixed for good. '+(!solana() && threeWay() ? traderPayoutCopy : 'Every fee is shared: 30% to you, 30% to traders as a monthly airdrop, 10% buys and burns top tokens, 10% to holders, 20% to Elpida. ')+'First buy capped at 3% of supply. '+(solana() ? 'SOL pair. ' : net()?.mainnet ? mainnetPairCopy : 'Native, USDC or test-stock pairs (stocks once the operator approves them for V2). ')+explorerCopy)) : null,
      // The trading fee is set once and 1.25% suits most tokens, so it sits under Advanced, open once changed.
      v2Chosen() ? h('details.advanced-settings', { open: draft.feeBps != null && draft.feeBps !== V2.defaultFeeBps }, h('summary', icon('sliders-horizontal', 'icon-sm'), `Advanced · trading fee ${((draft.feeBps ?? V2.defaultFeeBps) / 100).toFixed(2)}%${(draft.feeBps ?? V2.defaultFeeBps) === V2.defaultFeeBps ? ' (default)' : ''}`), feeSelector()) : null,
      draft.chain && draft.chain !== 'local' && !solanaLL() && (solana() ? !solanaPriced() : !ctx.config.oracles?.[draft.chain]?.available)
        ? callout('warn', 'info', solana() ? 'USD pricing is not active on this Solana cluster yet. It turns on when the team upgrades the program and runs the deploy (solana-upgrade.cmd). Existing tokens can still be browsed and traded.'
          : `Verified launch pricing is pending configuration on this network.${simulationAllowed ? ' Use simulation to test creation.' : ''}`) : null,
      error,
    ], validate: () => {
      if (!draft.chain) { error.textContent = tr('Choose a network.'); return false; }
      if (v2Missing()) { error.textContent = `ELPIDA V2 is not on ${net()?.name ?? 'this network'} yet. Choose another network.`; return false; }
      if (!connected()) { error.textContent = draft.chain === 'local' ? 'The local simulation is not running.' : 'Connect your wallet to continue.'; return false; }
      if (!ready()) { error.textContent = solana()?(!solanaPriced()?'USD pricing is not active on this Solana cluster yet. Use simulation, or ask the team to run the Solana upgrade.':'The on-chain SOL/USD price is stale right now. Wait a moment, then refresh.'):!ctx.config.oracles?.[draft.chain]?.available?'A verified USD feed has not been configured for this network.':!ctx.wallet.deployment?'This network is not set up for launches yet. Choose another network.':'Launch pricing is not active on this network yet. Choose another network, or try again later.'; return false; }
      if (ctx.wallet.beta?.enabled && !ctx.wallet.beta.allowed) { error.textContent = tr('This wallet is not on the beta launch list yet.'); return false; }
      const group = pairOptions()?.[draft.pair];
      if (!group?.assets.length) { error.textContent = group?.unavailable ?? 'Choose a trading pair.'; return false; }
      if (v4Chosen() && !V4_PAIRS.includes(draft.pair)) { error.textContent = tr('Model 11 test launches pair with the native coin, USDC or a test stock.'); return false; }
      if (draft.pair === 'xstock' && !solana() && stockPairsBlocked(net()?.chainId)) { error.textContent = stockPairsBlocked(net()?.chainId); return false; }
      if (v2Chosen() && !v2Pairs().includes(draft.pair)) { error.textContent = solana() ? solanaV2Only() : 'V2 test launches pair with the native coin, USDC or a test stock approved for V2.'; return false; }
      if (v2Chosen() && !(Number.isInteger(draft.feeBps ?? V2.defaultFeeBps) && (draft.feeBps ?? V2.defaultFeeBps) >= minFeeBps() && (draft.feeBps ?? V2.defaultFeeBps) <= V2.maxFeeBps)) { error.textContent = `Choose a trading fee from ${(minFeeBps() / 100).toFixed(2)}% to 4.00%.`; return false; }
      if (!group.assets.some(a => a.id === draft.quoteAsset)) { draft.quoteAsset = group.assets[0].id; save(); }
      return true;
    } };
  }

  function rewardsStep() {
    const error = h('p.error-text', { role: 'alert' });
    const local = draft.chain === 'local';
    const grid = h('div.choice-grid', { role: 'radiogroup', 'aria-label': 'Reward strategy' }, Object.entries(STRATEGIES).filter(([key]) => key !== 'paired').map(([key, s]) => h('label.choice', h('input', { type: 'radio', name: 'strategy', value: key, checked: key === 'holders' ? HOLDER_MODES.includes(draft.rewardMode) : draft.rewardMode === key, disabled: !strategyAllowed(key), on: { change: () => { draft.rewardMode = key; if (key === 'holders') draft.rewardToken = ''; if (key === 'creator') draft.recipients = draft.recipients.map(r => ({ ...r, kind: 'wallet' })); save(); draw(); } } }),
      h('span.choice-title', icon(s.glyph), s.name), h('p', STRATEGY_TEXT[key]), !strategyAllowed(key) ? h('span.chip', net()?.mainnet ? 'Coming to mainnet' : 'Local simulation only') : null)));
    const settings = h('div.stack.reveal');
    const automated = ['holders', 'paired'].includes(draft.rewardMode);
    // A payout asset no longer offered (another network or pair): back to the trading asset.
    if (draft.rewardMode === 'paired' && !local && !publicRewardAssets().some(a => sameAsset(a.address, draft.rewardToken))) { draft.rewardMode = 'holders'; draft.rewardToken = ''; }
    // The USD threshold, with what it is worth in the pair today (fixed in the pair asset at launch).
    const thresholdHint = h('span'), drawThresholdHint = () => {
      const usd = draft.pair === 'usdc' ? 1 : draft.pair === 'native' && freshPrice(launchPrice()) ? launchPrice().usd : Number(selectedAsset()?.usd) > 0 ? Number(selectedAsset().usd) : null;
      const n = Number(draft.thresholdUsd);
      thresholdHint.textContent = solanaLL() ? 'Creator fees, in USD at the time, that gather before each round. Holders count once they appear in two daily snapshots.'
        : `Creator fees, in USD, that gather before each distribution runs.${usd && n > 0 ? ` $${number(n, 2)} ≈ ${number(n / usd, 6)} ${pairSymbol()} at today's price;` : ''} It is converted to ${pairSymbol()} at the launch-time price and fixed for good.`;
    };
    drawThresholdHint();
    if (automated) {
      settings.append(h('div.row-2',
        local ? field({ label: 'Distribution threshold', control: h('div.input-affix', input('threshold', { type: 'number', min: '0.000001', step: 'any' }), h('span.affix', pairSymbol())), hint: 'Creator fees collected before each distribution runs, in the trading asset.' })
          : field({ label: 'Distribution threshold', control: h('div.input-affix', input('thresholdUsd', { type: 'number', min: '0.01', max: '1000000', step: 'any', onInput: e => { draft.thresholdUsd = e.target.value; save(); drawThresholdHint(); } }), h('span.affix', 'USD')), hint: thresholdHint }),
        field({ label: 'Minimum token holding', control: h('div.input-affix', input('minimumHolding', { type: 'number', min: '0', step: 'any' }), h('span.affix', (draft.symbol || 'tokens').toUpperCase())), hint: 'Wallets holding less are skipped. Pools, the curve and treasuries never qualify.' })),
        field({ label: 'Minimum holding value', control: h('div.input-affix', input('minimumHoldingUsd', { type: 'number', min: '0', max: '100000', step: 'any', placeholder: '20' }), h('span.affix', 'USD')), hint: 'Holders must also hold at least this much in USD, converted to tokens at each distribution using a fresh price. The larger of the two minimums applies. If no fresh USD price exists for the pair, distributions wait instead of guessing.' }));
      // EVM public networks: the same icon dropdown as the stock pair (stock-picker.mjs), coins and stocks together.
      // Paid in: the trading asset (no swap) or another asset (the keeper swaps first). Only assets the network's holder
      // vaults can swap into are offered; with none, holders are paid in the trading asset.
      if (solanaLL()) {
        settings.append(field({ label: 'Paid in', control: h('select.select', { on: { change: e => { draft.llPaidIn = e.target.value; save(); draw(); } } },
          ['USDC', 'SOL'].map(a => h('option', { value: a, selected: llPaidIn() === a, disabled: !llCanPay(a) }, `${a}${a === llPairAsset() ? ' (trading asset)' : ''}${llCanPay(a) ? '' : ' (not available yet)'}`))),
          hint: `Fees gather in ${llPairAsset()}.${llPaidIn() !== llPairAsset() ? ` Each round swaps them into ${llPaidIn()} through Jupiter first.` : ''} A holder who needs a ${llPaidIn() === 'USDC' ? 'USDC account opened pays its rent (about $0.40) from their share' : 'SOL payout to an empty wallet needs at least 0.00089 SOL'}; smaller shares wait for the next round.` }));
      }
      const others = solanaLL() ? null : local ? (rewardData?.assets ?? []).filter(x => !sameAsset(x.address, selectedAsset()?.address)) : strategyAllowed('paired') ? publicRewardAssets() : [];
      const paidIn = [{ address: '', symbol: pairSymbol(), name: `${pairSymbol()}, the trading asset (no swap)`, kind: draft.pair }, ...others];
      const choose = address => { draft.rewardToken = address ? (solana() ? address : address.toLowerCase()) : ''; draft.rewardMode = address ? 'paired' : 'holders'; save(); draw(); };
      const chosen = draft.rewardMode === 'paired' ? String(draft.rewardToken ?? '') : '';
      const paidHint = 'Fees gather in the trading asset. Paid in anything else, they are swapped into it at each distribution.';
      if (!others) { /* Solana LaunchLab: above */ }
      else if (others.length && !local && !solana()) settings.append(field({ label: 'Paid in', control: stockPicker({ assets: paidIn.map(x => ({ ...x, id: x.address.toLowerCase() || 'trading-asset' })), selectedId: chosen.toLowerCase() || 'trading-asset', label: 'Paid in', noun: 'asset', emptyText: 'No asset matches.', onSelect: x => choose(x.address) }), hint: paidHint }));
      else if (others.length) settings.append(field({ label: 'Paid in', control: h('select.select', { on: { change: e => choose(e.target.value) } }, paidIn.map(x => h('option', { value: x.address, selected: x.address ? sameAsset(x.address, chosen) : !chosen }, x.address ? x.symbol : `${x.symbol} (trading asset)`))), hint: paidHint }));
      else settings.append(field({ label: 'Paid in', control: h('p.muted', `${pairSymbol()}, the trading asset`), hint: 'Other payout assets are not available on this network yet.' }));
      settings.append(callout('', 'info', 'Holder payouts are weighted by each wallet’s eligible token balance at the recorded snapshot, not by total supply.'));
    } else settings.append(allocationEditor());
    const canTax = local ? !!ctx.config.taxLaunch?.available : !!ctx.wallet?.net?.taxDeployment;
    // The optional token tax belongs to Model 10's tax curves. V2 (and Model 11) have their own trading fee, chosen in the
    // Trading pair step, and ignore any tax, so the section is not shown for them (Malik, 15 Nov: no longer needed).
    const taxControls = !solana() && !v2Chosen() && !v4Chosen() ? h('section.stack',h('h3','Optional token tax'),
      field({label:'Buy tax (%)',control:input('taxBuy',{type:'number',min:'0',max:'10',step:'0.01',disabled:!canTax})}),
      field({label:'Sell tax (%)',control:input('taxSell',{type:'number',min:'0',max:'10',step:'0.01',disabled:!canTax})}),
      h('p.hint',canTax?'0–10% per side, fixed at launch. Additional tax splits 30% to Elpida and 70% to your wallet allocations. The 1.25% curve fee remains 50/50. After migration, the token tax and V2 pool fee apply. Creator tax rewards after migration are paid in your launched token.':'Tax launches require the verified V2 tax factory deployment. Available in the local DEX rehearsal; existing public V3 factories cannot create transfer-tax tokens.')) : null;
    settings.append(h('div.summary-card', h('h4', 'Fixed at launch'), h('ul.fixed-list', h('li', 'The reward strategy and its settings'), h('li', 'Recipients and their percentages'), h('li', 'Your creator share of trading fees'))));
    return { body: [
      local ? null : callout('', 'info', solanaLL() ? 'Your 30% creator share can go to one wallet, or be split between up to 8 wallets, X accounts, websites and GitHub accounts or repositories. The split is saved in the token\'s metadata, whose address is written on chain at launch, so it can never change. Each wallet claims its own share on the token page; X, website and GitHub shares stay held until their owners verify. Holder strategies come later on Solana.' : v2Splits() ? (solana() ? 'Your 30% creator share can go to one wallet, or into a creator vault fixed for good at launch: split between up to 8 wallets, X accounts and websites, or paid to holders. Each wallet claims its own share on the token page. ' : 'Your 30% creator share can go to one wallet or be split between up to 8 wallets. A split deploys a small contract with no owner that fixes the wallets and percentages for good; each wallet claims its own share on the token page. ') + (v2Strategies() ? 'Holder strategies and X, website or GitHub allocations are run by the Elpida keeper: X, website and GitHub shares stay held until their owners verify on the token page.' + (net()?.mainnet ? '' : ' Test networks only; not audited.') : net()?.mainnet ? 'Holder strategies and X or website allocations are not on mainnet yet; the first mainnet release pays the creator share to wallets.' : 'Holder strategies and X or website allocations need the Elpida V2 keeper, which is not running on this server; they work in the local simulation.') : (solana() ? 'On this network creator fees go to one creator wallet until the Solana program with creator vaults is deployed here.' : 'On public testnets, creator fees go to one creator wallet. Holder distributions and X or website allocations are available in the local simulation until their contracts are deployed publicly.')),
      taxControls, grid, settings, error,
    ], validate: () => {
      error.textContent = '';
      try { buildPolicy(); const tax=v2Chosen()||v4Chosen()?null:taxPolicy({buy:draft.taxBuy,sell:draft.taxSell,recipients:draft.recipients,owner:ctx.state?.wallet});
        if(tax&&(!canTax||draft.rewardMode!=='creator'))throw new Error('Tax launches require a verified V2 deployment and creator wallet allocations.');return true; } catch (e) { error.textContent = errorText(e); return false; }
    } };
  }
  function allocationEditor() {
    const exclusive = draft.rewardMode === 'exclusive';
    const local = draft.chain === 'local' || !!ctx.wallet?.net?.taxDeployment || v2Splits() || solanaLL();
    const maxRows = (v2Splits() || solanaLL()) && draft.chain !== 'local' ? 8 : 12;
    const list = h('div.alloc');
    const total = h('div.alloc-total', { role: 'status' });
    const updateTotal = () => { const sum = draft.recipients.reduce((n, r) => n + Number(r.percent || 0), 0); total.dataset.ok = String(Math.abs(sum - 100) < 1e-9); total.replaceChildren(h('span', 'Total'), h('span', `${number(sum, 2)}% of 100%`)); };
    const drawRows = () => {
      list.replaceChildren(...draft.recipients.map((r, i) => {
        // The recipient type as icon buttons (Malik, 25 Nov 2026), not a drop-down. Creator-wallet mode has only wallets.
        const kinds = exclusive ? [['wallet', 'Wallet', 'wallet'], ['x', 'X account', 'x-logo'], ['domain', 'Website', 'globe'], ...((solana() && !solanaLL()) || draft.chain === 'local' ? [] : [['github', 'GitHub account or repository', 'github']])] : [['wallet', 'Wallet', 'wallet']];
        const kind = h('div.segmented.alloc-kind', { role: 'group', 'aria-label': `Recipient ${i + 1} type` }, kinds.map(([v, l, g]) => h('button', { type: 'button', title: l, 'aria-label': l, 'aria-pressed': String(r.kind === v), on: { click: () => { if (r.kind === v) return; r.kind = v; save(); drawRows(); } } }, icon(g, 'icon-sm'))));
        const target = h('input.input', { 'aria-label': `Recipient ${i + 1}`, value: r.target, placeholder: r.kind === 'x' ? '@account' : r.kind === 'domain' ? 'community.org' : r.kind === 'github' ? 'owner or owner/repo' : i === 0 ? 'Empty = your connected wallet' : solana() ? 'Solana address' : '0x…', on: { input: e => { r.target = e.target.value; save(); } } });
        const pct = h('div.input-affix', h('input.input', { type: 'number', min: '0.01', max: '100', step: '0.01', value: r.percent, 'aria-label': `Recipient ${i + 1} percentage`, on: { input: e => { r.percent = e.target.value; save(); updateTotal(); } } }), h('span.affix', '%'));
        const remove = h('button.icon-button', { type: 'button', 'aria-label': `Remove recipient ${i + 1}`, disabled: draft.recipients.length === 1, on: { click: () => { draft.recipients.splice(i, 1); save(); drawRows(); } } }, icon('x'));
        return h('div.alloc-row', kind, target, pct, remove);
      }));
      updateTotal();
    };
    drawRows();
    return h('div.stack', h('h3', exclusive ? 'Allocations' : 'Creator wallets'),
      h('p.small.muted', exclusive ? ((solana() && !solanaLL()) || draft.chain === 'local' ? 'Split the creator share between wallets, X accounts and websites.' : 'Split the creator share between wallets, X accounts, websites and GitHub accounts or repositories.') + ' Percentages must total exactly 100%.' : `Split the creator share between up to ${maxRows} wallets. Percentages must total exactly 100%.`),
      list, h('div', h('button.btn.btn-secondary.btn-sm', { type: 'button', disabled: !local && !exclusive, on: { click: () => { if (draft.recipients.length >= maxRows) return; draft.recipients.push({ kind: 'wallet', target: '', percent: '0' }); save(); drawRows(); } } }, icon('plus', 'icon-sm'), 'Add recipient'), !local ? h('span.hint', '  Public testnets support one creator wallet.') : null), total,
      exclusive ? callout('warn', 'shield-check', 'X, website and GitHub shares stay held until the owner verifies the account, domain or repository and chooses a payout wallet. Nobody else, including you, can claim them.') : null);
  }
  function buildPolicy() {
    const policy = normalizeRewardPolicy({ mode: draft.rewardMode, threshold: draft.threshold, minimumHolding: draft.minimumHolding, minimumHoldingUsd: draft.minimumHoldingUsd || '0', vestingDays: draft.vestingDays, rewardToken: draft.rewardToken, recipients: draft.recipients }, draft.chain || 'local');
    const taxed=!solana()&&!v2Chosen()&&!v4Chosen()&&(Number(draft.taxBuy)>0||Number(draft.taxSell)>0)&&!!ctx.wallet?.net?.taxDeployment;
    const split=v2Splits()&&policy.recipients.length<=8;
    if (split && policy.recipients.length > 1 && policy.recipients.slice(1).some(r => !r.target)) throw new Error('Enter a wallet address for every recipient after the first (the first can stay empty for your connected wallet).');
    if (solanaLL()) {
      if (policy.mode === 'holders' && llHolders()) {
        if (!(Number(draft.thresholdUsd) > 0)) throw new Error('Set a distribution threshold in USD above zero.');
        return policy;
      }
      if (!['creator', 'exclusive'].includes(policy.mode)) throw new Error('On Solana the creator share goes to wallets, X accounts, websites or GitHub, or to holders of SOL and USDC pairs while Elpida\'s fee keeper runs.');
      if (policy.recipients.length > 8) throw new Error('A creator split has up to 8 recipients.');
      if (policy.recipients.slice(1).some(r => r.kind === 'wallet' && !r.target)) throw new Error('Enter a wallet address for every recipient after the first (the first can stay empty for your connected wallet).');
      return policy;
    }
    if (draft.chain !== 'local' && policy.mode === 'exclusive') {
      if (!v2Strategies()) throw new Error('X, website and GitHub allocations need ELPIDA V2 and its keeper on this network.');
      if (policy.recipients.length > 8) throw new Error('On test networks allocations have up to 8 recipients.');
      return policy;
    }
    if (draft.chain !== 'local' && ['holders', 'paired'].includes(policy.mode)) {
      if (!v2Strategies()) throw new Error('Holder strategies need ELPIDA V2 and its keeper on this network; they work in the local simulation now.');
      if (!(Number(draft.thresholdUsd) > 0)) throw new Error('Set a distribution threshold in USD above zero.');
      return policy;
    }
    if (draft.chain !== 'local' && (policy.mode !== 'creator' || (!taxed&&!split&&policy.recipients.length!==1) || policy.recipients.some(r=>r.kind!=='wallet'))) throw new Error(v2Splits() ? 'On test networks a V2 launch pays its creator share to wallets: one, or a split between up to 8.' : 'Public standard launches support one creator wallet. Verified tax deployments support fixed wallet allocations.');
    return policy;
  }

  // The creator's first buy is required (Malik, 22 November 2026): a launch always opens with a real trade, so the token
  // page, explorers and scanners have a price, market cap and pool from the start. Local simulations are exempt.
  const buyRequired = () => draft.chain !== 'local';
  const hasFirstBuy = () => payNative()
    ? Number(draft.nativeBuy) > 0 || Number(converted()?.pending) > 0
    : Number(draft.firstBuy) > 0;

  function purchaseStep() {
    const est = estimate();
    const amount = input('firstBuy', { type: 'number', min: '0', step: 'any', inputmode: 'decimal', required: buyRequired(), onInput: e => { draft.firstBuy = e.target.value; drawEstimate(); } });
    const nativeAmount = input('nativeBuy', { type: 'number', min: '0', step: 'any', inputmode: 'decimal', onInput: e => { draft.nativeBuy = e.target.value; quoteConversion(); drawEstimate(); } });
    const amountField = h('div');
    const drawAmount = () => amountField.replaceChildren(payNative()
      ? field({ label: 'Purchase amount', control: h('div.input-affix', nativeAmount, h('span.affix', nativeSymbol())), hint: `${buyRequired() ? 'Required: every launch opens with your first buy.' : 'Optional.'} Swapped into ${pairSymbol()} on ${swapDex()} at the live pool price, at most 1% below the quote, in a separate confirmation before the launch. If the launch then stops, the ${pairSymbol()} stays in your wallet and your next attempt uses it.` })
      : field({ label: 'Purchase amount', control: h('div.input-affix', amount, h('span.affix', pairSymbol())), hint: buyRequired() ? `Required: every launch opens with your first buy, so the token has a price and market cap from the first block.${v2Chosen() ? ' It can receive at most 3% of the supply (30,000,000 tokens); a larger amount is refused before anything is sent.' : ''}` : v2Chosen() ? 'Optional. Your first buy can receive at most 3% of the supply (30,000,000 tokens); a larger amount is refused before anything is sent. Enter 0 to launch without buying.' : 'Optional. Enter 0 to launch without buying. Launch fees and network gas still apply.' }));
    const buyWith = canPayNative() ? h('select.select', { on: { change: e => { draft.buyWith = e.target.value; save(); drawAmount(); quoteConversion(); drawEstimate(); } } },
      h('option', { value: 'pair', selected: !payNative() }, `${pairSymbol()} from your wallet`),
      h('option', { value: 'native', selected: payNative() }, `${nativeSymbol()}, converted to ${pairSymbol()} first`)) : null;
    const conversionRows = () => {
      if (!payNative()) return [];
      const c = conversion.key === conversionFor() ? conversion : { state: 'idle' };
      if (c.state === 'ok' && c.pending) return [callout('', 'info', `You already converted ${number(c.pending, 6)} ${pairSymbol()} for an earlier launch attempt. This launch uses it as the first purchase; no new conversion is sent.`)];
      if (c.state === 'ok') return [h('dl.kv', h('dt', 'You convert'), h('dd', `${number(draft.nativeBuy, 6)} ${nativeSymbol()}`), h('dt', 'You receive about'), h('dd', `${number(c.output, 6)} ${pairSymbol()} (at least ${number(c.minimum, 6)})`))];
      if (c.state === 'loading') return [h('p.hint', `Quoting ${nativeSymbol()} → ${pairSymbol()} on ${swapDex()}…`)];
      if (c.state === 'error') return [callout('warn', 'triangle-alert', /No funded/.test(c.error) ? `There is no funded ${nativeSymbol()}/${pairSymbol()} market on ${net()?.name} yet, so the purchase cannot be paid in ${nativeSymbol()}. Pay with ${pairSymbol()} instead.` : c.error)];
      return [];
    };
    const estBox = h('div'),priceStatus=h('p.price-status',priceNote());
    const balance = () => { if (!connected()) return null; const a = selectedAsset(); const v = a ? ctx.state?.pairBalances?.[a.id] ?? (draft.pair === 'native' ? ctx.state?.nativeBalance : null) : null; return v == null ? null : `${number(v, 6)} ${pairSymbol()}`; };
    const drawEstimate = () => {
      const e = estimate();
      estBox.replaceChildren(...[...conversionRows(), h('dl.kv', h('dt', `Launch fee · ${tierFeeLabel()}`), h('dd', tierFeeUsd() === 0 ? 'None' : feeAmount()===null?'Quote unavailable':`${number(feeAmount(), 6)} ${feeSymbol()}${connected()?'':' (estimate)'}`), h('dt', 'First purchase'), h('dd', buyText()), h('dt', 'Trading fee included'), h('dd', `${number(buyAmount() * (v2Chosen() ? Number(draft.feeBps ?? V2.defaultFeeBps) / 10000 : 0.0125), 6)} ${pairSymbol()}`),
        h('dt', 'Estimated tokens'), h('dd', e ? `${compact(e.tokens)} (${number(e.share, 2)}% of supply)` : 'Shown after launch'), balance() ? [h('dt', 'Available balance'), h('dd', balance())] : null,
        connected()&&draft.chain!=='local'?[h('dt','Available for native payment and gas'),h('dd',`${number(ctx.state?.nativeBalance??0,8)} ${nativeSymbol()}`)]:null),
        connected()&&draft.chain!=='local'&&Number(ctx.state?.nativeBalance)===0?callout('warn','info',`This wallet has no ${nativeSymbol()} on ${net()?.name}. Add native currency for approval and launch gas, even when both payments use USDC.`):null,
        e?.completes ? callout('warn', 'triangle-alert', 'This amount reaches the curve limit. An amount above the remaining curve is rejected. Reduce your first purchase to leave supply for the community.') : null,
        !e && buyAmount() > 0 ? h('p.hint', 'This pair\'s price is not available right now, so the exact amount appears on the token page.') : null].filter(Boolean));
      drawPreview();
    };
    conversionDrawn = drawEstimate;
    drawAmount(); quoteConversion(); drawEstimate();
    pricingRefresh=()=>{drawEstimate();priceStatus.textContent=priceNote();};
    const payment=h('select.select',{on:{change:e=>{draft.feeCurrency=e.target.value;save();drawEstimate();}}},h('option',{value:'native',selected:draft.feeCurrency!=='usdc'},nativeSymbol()+` · $${tierFeeUsd()} equivalent`),h('option',{value:'usdc',disabled:!usdcAvailable(),selected:draft.feeCurrency==='usdc'},`USDC · ${tierFeeUsd()} USDC`+(usdcAvailable()?'':' (unavailable on this network)')));
    if(draft.feeCurrency==='usdc'&&!usdcAvailable()){draft.feeCurrency='native';payment.value='native';drawEstimate();}
    return { body: [
      solanaLL() && tierFeeUsd() > 0 ? field({label:'Launch fee',control:h('p.small',`$${tierFeeUsd()} in SOL, sent to Elpida's treasury in the launch transaction.`),hint:'It keeps spam launches off Elpida and pays for running the site. A launch without it is not listed.'}) : tierFeeUsd() === 0 ? null : field({label:'Pay launch fee with',control:payment,hint:'Independent of the trading pair. USDC payment does not change your token’s pool.'}),
      priceStatus,
      buyWith ? field({ label: 'Pay first purchase with', control: buyWith, hint: `Buyers always trade in ${pairSymbol()}. Paying in ${nativeSymbol()} adds one conversion confirmation before the launch.` }) : null,
      amountField,
      estBox,
      draft.pair==='native'?usdcFunding(ctx,{amount:()=>String(draft.firstBuy),symbol:nativeSymbol()}):null,
      draft.pair==='native'&&!solana()?solanaCashPanel(ctx,{amount:()=>String(draft.firstBuy),symbol:nativeSymbol()}):null,
      callout('', 'info', 'Native payment uses the on-chain price at execution, rounded up by at most one smallest unit. A 1% fee cap protects your total; unused native funds are refunded. The oracle price can differ from the live market. USDC payment is exactly 10 USDC, whose dollar value can move.'),
      callout('', 'info', `This is the first trade on the virtual bonding curve. The curve is not a funded pool: your purchase starts the trading reserve, which moves into a locked ${dexName()} pool when the curve sells out.${solana() ? ' Your first purchase pays the normal 1.25% fee; other buyers pay a higher launch-protection fee during the first minute.' : ''}`),
    ], validate: () => {
      if (payNative()) {
        if (!(Number(draft.nativeBuy) >= 0) || !/^\d+(\.\d{0,18})?$/.test(draft.nativeBuy)) { setError(nativeAmount, 'Enter zero or a positive amount, at most 18 decimal places.'); nativeAmount.focus(); return false; }
        if (buyRequired() && !hasFirstBuy()) { setError(nativeAmount, 'A first buy is required. Enter an amount above zero.'); nativeAmount.focus(); return false; }
        if (Number(draft.nativeBuy) > 0 && !converted()) { setError(nativeAmount, conversion.state === 'loading' ? 'Wait for the conversion quote.' : `This amount cannot be converted to ${pairSymbol()} right now.`); return false; }
        if (estimate()?.exceeds) { setError(nativeAmount, 'This amount exceeds the curve. Reduce your first purchase.'); return false; }
        return true;
      }
      const control = amount;
      if(estimate()?.exceeds){setError(control,v2Chosen()?'A first buy can receive at most 3% of the supply. Reduce your first purchase.':'This amount exceeds the curve. Reduce your first purchase.');control.focus();return false;}
      if (!(Number(draft.firstBuy) >= 0)) { setError(control, 'Enter zero or a positive amount.'); control.focus(); return false; }
      if (buyRequired() && !hasFirstBuy()) { setError(control, 'A first buy is required. Enter an amount above zero.'); control.focus(); return false; }
      const places = assetDecimals();
      if (!new RegExp(`^\\d+(\\.\\d{0,${places}})?$`).test(draft.firstBuy)) { setError(control, `Use at most ${places} decimal places.`); return false; }
      return true;
    } };
  }

  function reviewStep() {
    const policy = (() => { try { return buildPolicy(); } catch { return null; } })();
    const edit = i => h('button.link-button', { type: 'button', on: { click: () => go(i) } }, icon('pencil', 'icon-sm'), 'Edit');
    const block = (title, i, ...rows) => h('section.review-block', h('header', h('h4', title), edit(i)), h('dl.kv', ...rows));
    const row = (k, v) => [h('dt', k), h('dd', v)];
    const recipients = policy?.recipients?.length ? policy.recipients.map(r => `${r.bps / 100}% · ${r.kind === 'x' ? '@' + r.target : r.kind === 'domain' ? r.target : r.kind === 'github' ? 'GitHub ' + r.target : r.target ? short(r.target) : 'your connected wallet'}`).join(', ') : '—';
    return { body: [
      h('div.review',
        block('Token', 0, row('Name', draft.name), row('Symbol', `$${draft.symbol.toUpperCase()}`), row('Description', draft.description), row('Token icon', 'Uploaded image'), row('Banner', draft.banner ? 'Uploaded image' : 'None'), row('Links', ['website', 'twitter', 'telegram', 'discord'].filter(k => draft[k]).map(k => ({ website: 'Website', twitter: 'X', telegram: 'Telegram', discord: 'Discord' })[k]).join(', ') || 'None')),
        block('Network and trading pair', 1, ...(modelsOffered() ? [row('Launch model', modelName())] : []), ...(tiers().length > 1 ? [row('Starting market cap', `${tier().label}, graduates at ${tier().graduationLabel}`)] : []), ...(solanaLL() ? [row('Trading fee', '1.25% on every curve trade: 1% for Elpida\'s split and 0.25% for Raydium'), row('Fee split', '50% traders (monthly airdrop) · 30% you · 20% Elpida')] : []), ...(v2Chosen() ? [row('Trading fee', `${feePercent()}% on every trade, fixed for good`), row('Fee split', threeWay() ? '50% traders · 30% you · 20% Elpida' : '30% you · 30% traders · 10% flywheel · 10% holders · 20% Elpida')] : []), row('Network', draft.chain === 'local' ? 'Local simulation' : net()?.name ?? '—'), row('Wallet', draft.chain === 'local' ? `Demo ${ctx.config.accounts[Number(ctx.account)].name.toLowerCase()}` : short(ctx.wallet.address)), row('Trading pair', `${PAIR_INFO[draft.pair]?.title ?? ''} · ${pairSymbol()}`), v4Chosen() || (v2Chosen() && !solana()) ? row('Liquidity', 'Locked from launch in the same Uniswap v4 pool') : row('Graduates into', `A locked ${dexName()} pool`)),
        block('Creator rewards', 2, row('Strategy', STRATEGIES[draft.rewardMode].name), ...(['holders', 'paired'].includes(draft.rewardMode) ? [row('Distribution threshold', draft.chain === 'local' ? `${draft.threshold} ${pairSymbol()}` : (solanaLL() ? `$${number(draft.thresholdUsd, 2)} per round` : `$${number(draft.thresholdUsd, 2)} (in ${pairSymbol()} at the launch price)`)), row('Minimum token holding', `${number(draft.minimumHolding, 0)} ${draft.symbol.toUpperCase()}`), ...(Number(draft.minimumHoldingUsd) > 0 ? [row('Minimum holding value', `$${number(draft.minimumHoldingUsd, 2)}`)] : [])] : [row('Recipients', recipients)]), HOLDER_MODES.includes(draft.rewardMode) ? row('Paid in', solanaLL() ? llPaidIn() : draft.rewardMode === 'paired' ? ((draft.chain === 'local' ? rewardData?.assets ?? [] : publicRewardAssets()).find(a => sameAsset(a.address, draft.rewardToken))?.symbol ?? '—') : `${pairSymbol()} (trading asset)`) : null, draft.rewardMode === 'buyback' ? row('Vesting', `${draft.vestingDays} days`) : null),
        block('Creator purchase and costs', 3, row(`Launch fee · ${tierFeeLabel()}`, tierFeeUsd() === 0 ? 'None' : feeAmount()===null?'Quote unavailable':`${number(feeAmount(), 6)} ${feeSymbol()}${connected()?'':' (estimate)'}`), row('First purchase', buyText()), payNative() ? row('Paid with', `${nativeSymbol()}, converted to ${pairSymbol()} in a separate confirmation first`) : null, row('Buy / sell token tax', `${draft.taxBuy||0}% / ${draft.taxSell||0}% · additional to trading fees`), row('Estimated tokens', estimate() ? compact(estimate().tokens) : 'Shown after launch'), row('Conversion',priceNote()),row('Network gas', 'Estimated before signing; paid separately'))),
      h('section.summary-card', h('h4', 'Fixed after launch'), h('ul.fixed-list', h('li', 'Name, symbol and the 1,000,000,000 fixed supply'), h('li', `Trading pair (${pairSymbol()})`), h('li', 'Creator reward strategy, recipients and percentages'), ...(v2Chosen() ? [h('li', `Trading fee ${feePercent()}% and its ${threeWay() ? 'three-way' : 'five-way'} split`)] : []), h('li', v4Chosen() || (v2Chosen() && !solana()) ? 'Uniswap v4 liquidity locked from launch; the milestone keeps the same pool' : `Graduation into a ${dexName()} pool with permanently locked liquidity`))),
      ctx.mode!=='local'&&!solana() ? h('p.hint',draft.pair==='native'&&draft.feeCurrency!=='usdc' ? 'One launch confirmation pays the native fee, records supported metadata, creates your token and makes the first purchase. No token spending approval is needed.' : ctx.wallet.atomicLaunch ? 'Your wallet supports one atomic confirmation for payment approval, creation, supported metadata and the first purchase.' : 'Metadata uses the launch confirmation. This wallet may require a separate token payment approval; one-confirmation approval and launch requires an atomic-capable wallet.') : null,
      draft.chain==='base-sepolia'&&!ctx.wallet.needsMetadataUpgrade ? h('p.hint',ctx.config.metadataPublishing?.publicEnabled ? 'Token details are pinned to public IPFS and their reference is included in your launch transaction.' : 'Token details are stored on Elpida’s persistent server and their content reference is included in your launch transaction. Public IPFS pinning is not configured.') : null,
      policy ? null : callout('error', 'circle-alert', 'The reward settings need attention before you can create this token.'),
    ], validate: () => !!policy };
  }

  /* ---------- Submission ---------- */
  const STATUS_STEPS = () => ctx.mode === 'local'
    ? [['submit', 'Create on the local simulation', 'Simulated funds, no wallet needed'], ['confirm', 'Confirmed', 'Your token is live']]
    : [...(payNative() && Number(draft.nativeBuy) > 0 ? [['convert', `Convert ${nativeSymbol()} to ${pairSymbol()}`, 'A separate swap at the live pool price. If the launch stops, you keep it and the next attempt uses it']] : []), ...(!solana() && !ctx.wallet.atomicLaunch && (draft.pair !== 'native'||draft.feeCurrency==='usdc') ? [['approve', 'Approve the payment if needed', 'Allows only the requested launch payment; no unlimited approval']] : []), ['wallet', 'Confirm in your wallet', `Pays the ${feeSymbol()} creation fee, records supported metadata, creates the token and makes your first purchase`], ['submit', 'Submitted', 'Waiting for the network to confirm'], ['confirm', 'Confirmed', 'Your token is live']];
  function statusView() {
    const steps = STATUS_STEPS();
    const at = steps.findIndex(s => s[0] === statusState.step);
    return h('ol.status-list', { 'aria-label': 'Creation progress' }, steps.map(([key, title, note], i) => {
      const state = statusState.error && i === at ? 'error' : i < at || statusState.done ? 'done' : i === at ? 'active' : 'pending';
      return h('li', { 'data-state': state }, h('span.mark', state === 'done' ? icon('check', 'icon-sm') : state === 'error' ? icon('x', 'icon-sm') : state === 'active' ? icon('loader-circle', 'icon-sm spin') : ''), h('div', h('strong', title), h('small', note)));
    }));
  }
  async function create() {
    const policy = buildPolicy();
    const body = { ...normalizeMetadata(draft), name: draft.name.trim(), symbol: draft.symbol.trim().toUpperCase(), pair: draft.pair, quoteAsset: selectedAsset()?.id ?? draft.quoteAsset, firstBuy: payNative() ? '0' : String(draft.firstBuy), feeCurrency:draft.feeCurrency, reward: ctx.state?.wallet ?? '' };
    if (payNative() && Number(draft.nativeBuy) > 0) { body.firstBuyPayment = 'native'; body.nativeBuy = String(draft.nativeBuy); }
    if(!solana())body.tax=taxPolicy({buy:draft.taxBuy,sell:draft.taxSell,recipients:draft.recipients,owner:ctx.state?.wallet});
    if (v4Chosen()) { body.model = V4_MODEL; delete body.tax; delete body.firstBuyPayment; delete body.nativeBuy; }
    if (solanaLL()) { body.model = 'launchlab'; body.tier = tierId(); body.pair = ['usdc', 'xstock'].includes(draft.pair) ? draft.pair : 'native'; if (body.pair === 'xstock') body.quoteAsset = selectedAsset()?.address ?? ''; body.feeCurrency = 'native'; delete body.tax;
      if (policy.mode === 'holders') body.holderRewards = { version: 1, asset: llPaidIn(), thresholdUsd: Number(draft.thresholdUsd ?? 20), minimumHoldingUsd: Number(draft.minimumHoldingUsd || 0), minimumHolding: Number(policy.minimumHolding || 0) };
      else body.creatorSplit = policy.recipients; }
    if (v2Chosen()) { body.model = V2_MODEL; body.feeBps = draft.feeBps ?? V2.defaultFeeBps; delete body.tax; if (!solana()) { body.tier = tierId(); if (tierFeeUsd() === 0) body.feeCurrency = 'native'; } }
    if (draft.chain === 'local' && (draft.pair === 'token' || draft.pair === 'xstock')) body.quoteToken = body.quoteAsset;
    if (draft.chain === 'local') body.rewardPolicy = policy;
    else if (v2Strategies() && policy.mode === 'exclusive') { const rows = policy.recipients.map(r => ({ kind: r.kind, target: r.target, bps: recipientBps(r) })); if (rows.some(r => r.kind !== 'wallet')) { body.rewardIdentities = rows; delete body.reward; } else if (rows.length > 1) { body.rewardSplit = rows.map((r, i) => ({ wallet: r.target || (i === 0 ? ctx.wallet.address : ''), bps: r.bps })); delete body.reward; } else body.reward = rows[0].target || ctx.wallet.address; }
    else if (v2Strategies() && ['holders', 'paired'].includes(policy.mode)) { body.rewardStrategy = { mode: policy.mode, threshold: String(policy.threshold), thresholdUsd: String(draft.thresholdUsd ?? '20'), minimumHolding: String(policy.minimumHolding), minimumHoldingUsd: String(policy.minimumHoldingUsd ?? '0'), vestingDays: policy.vestingDays, rewardAsset: policy.rewardToken ?? null }; delete body.reward; }
    else if (v2Splits() && policy.recipients.length > 1) { body.rewardSplit = policy.recipients.map((r, i) => ({ wallet: r.target || (i === 0 ? ctx.wallet.address : ''), bps: recipientBps(r) })); delete body.reward; }
    else body.reward = policy.recipients[0].target || ctx.wallet.address;
    phase = 'submitting'; statusState = { step: ctx.mode === 'local' ? 'submit' : STATUS_STEPS()[0][0], error: null, done: false }; draw();
    const onProgress = message => {
      statusState.message=message;
      if (/conver/i.test(message)) statusState.step = 'convert';
      else if (/approv/i.test(message)) statusState.step = 'approve';
      else if (/submitted|waiting/i.test(message)) statusState.step = 'submit';
      else if (/confirm|sign|publishing/i.test(message)) statusState.step = 'wallet';
      draw();
    };
    try {
      result = await ctx.run('launch', body, { quiet: true, onProgress });
      statusState = { step: 'confirm', done: true }; phase = 'done'; clearDraft(); draw();
    } catch (error) {
      statusState.error = errorText(error); phase = 'failed'; draw();
    }
  }

  /* ---------- Rendering ---------- */
  const builders = [detailsStep, networkStep, rewardsStep, purchaseStep, reviewStep];
  let current = null;
  function go(i) {
    if (phase !== 'edit' && phase !== 'failed') return;
    if (i > step && !current?.validate()) return;
    if (i > step && STEPS[i].key === 'review' && buyRequired() && !hasFirstBuy()) {
      i = STEPS.findIndex(s => s.key === 'purchase');
    }
    phase = 'edit'; statusState = null;
    step = i; maxStep = Math.max(maxStep, i); draw();
    panel.querySelector('h2')?.focus();
  }
  function draw() {
    drawStepper(); drawPreview();
    if (phase === 'done') {
      panel.replaceChildren(h('div.success.panel', h('div.lk-icon-preview', artwork('image')), h('h2', { tabindex: '-1' }, `${draft.symbol.toUpperCase()} is live`),
        h('p', v2Chosen() && solana() ? `${draft.name} is trading on its Elpida curve on ${net()?.name}, at a ${feePercent()}% fee shared five ways (ELPIDA V2${net()?.mainnet ? ' mainnet beta' : ' test, not audited'}). When the curve completes it moves to ${draft.pair === 'xstock' ? 'Elpida\u2019s locked pool' : 'a locked DEX pool'}, and the fee continues. Share it with your community.` : v2Chosen() ? `${draft.name} is trading in its Uniswap v4 pool on ${net()?.name}, liquidity locked from the first trade, at a ${feePercent()}% fee ${threeWay() ? 'shared with traders, you and Elpida' : 'shared five ways'}${net()?.mainnet ? '' : ' on a test network'}. Share it with your community.` : v4Chosen() ? `${draft.name} is trading in its Uniswap v4 pool on ${net()?.name}, with its liquidity locked from the first trade (Model 11 test, not audited). Share it with your community; creator fees follow the reward settings you chose.` : `${draft.name} is trading on its bonding curve${draft.chain === 'local' ? ' in the local simulation' : ` on ${net()?.name}`}. Share it with your community; creator fees follow the reward settings you chose.`),
        result?.metadataPublished ? h('p.small',result.metadataStorage==='elpida-hosted' ? 'Token details are hosted by Elpida, with their content reference recorded on-chain. Public IPFS pinning is not configured.' : 'Token details published and linked on-chain.') : null,
        h('div.actions', result?.token ? h('a.btn.btn-primary', { href: `#/token/${result.token}` }, 'View token') : null, ctx.txLink(result?.hash) ? h('a.btn.btn-secondary', { href: ctx.txLink(result.hash).href, target: '_blank', rel: 'noopener noreferrer' }, 'View transaction', icon('external-link', 'icon-sm')) : null,
          h('button.btn.btn-ghost', { type: 'button', on: { click: () => { Object.assign(draft, blankDraft(), { chain: launchChain() }); step = 0; maxStep = 0; phase = 'edit'; result = null; draw(); } } }, 'Create another'))));
      panel.querySelector('h2').focus();
      return;
    }
    const s = STEPS[step];
    const lead = s.key === 'purchase' && !buyRequired()
      ? 'You can enter zero to skip the first purchase in Simulation.'
      : s.lead;
    pricingRefresh=()=>drawPreview();
    current = builders[step]();
    const nav = h('div.step-nav',
      h('span.lk-saved', icon('check', 'icon-xs'), 'Draft saved in this browser'),
      step > 0 ? h('button.btn.btn-secondary', { type: 'button', disabled: phase === 'submitting', on: { click: () => go(step - 1) } }, icon('chevron-left', 'icon-sm'), 'Back') : h('a.btn.btn-ghost', { href: '#/' }, 'Cancel'),
      step < STEPS.length - 1 ? h('button.btn.btn-primary', { type: 'button', on: { click: () => go(step + 1) } }, 'Continue', icon('chevron-right', 'icon-sm'))
        : h('button.btn.btn-primary.btn-lg', { type: 'button', 'data-busy-disable': '', disabled: phase === 'submitting', on: { click: () => { if (current.validate()) create(); } } }, phase === 'failed' ? 'Try again' : 'Create token'));
    const status = statusState ? h('div.panel', { class: 'stack' }, h('h3', phase === 'failed' ? 'Your token was not created' : 'Creating your token'), statusView(),statusState.message?h('p.small',statusState.message):null,
      statusState.error ? callout('error', 'circle-alert', statusState.error, ' Your draft is saved, so you can adjust it and try again.') : null) : null;
    panel.replaceChildren(...[h('header.lk-sec-head', h('span.lk-ico', icon(STEP_ICONS[s.key] ?? 'sparkles')), h('div', h('span.step-kicker', `Step ${step + 1} of ${STEPS.length}`), h('h2', { tabindex: '-1' }, s.title), h('p', lead))), h('div.step-body', current.body), status, nav].filter(Boolean));
  }
  draw();
  loadRewards();
  return { root, update: () => { const chain = launchChain(); if(phase==='edit'&&draft.chain!==chain){draft.chain=chain;draft.pair='native';draft.quoteAsset='';draft.feeCurrency='native';draft.buyWith='pair';maxStep=Math.min(maxStep,1);step=Math.min(step,1);networkError='Chain changed. Review the trading pair and reward availability before continuing. Your token details and reward draft are preserved.';save();draw();return;}  if (phase === 'edit' && STEPS[step].key === 'network') draw(); else if(phase==='edit'&&STEPS[step].key==='review')draw();else { drawStepper(); drawPreview();pricingRefresh(); } loadRewards(); } };
}
