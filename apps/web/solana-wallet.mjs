import { ensureSolanaLibrary } from './vendor-loader.mjs';
import { nowSeconds } from './clock.mjs';
import { createElpidaSolana, v2Owed, ownFeeBps, validV2Symbol, V2, quoteBuy, quoteSell, poolStats, parseAmount, formatAmount, explainError, TOKEN_DECIMALS, TOKEN_SUPPLY, parsePriceUpdate, parseTestStockPrice, mintMultiplierE12, stockVirtualQuote, usdToQuote, virtualQuoteForFdv, PYTH_RECEIVER, POOL_SIZE, STATUS_GRADUATED, STATUS_MIGRATED, STATUS_LOCKED, tradeFeeBps, lockedPoolVenue, mintControls, testConversionOut, decodeTestConversion, STATUS_TRADING, MIGRATE_COMPUTE_UNITS, HARVEST_COMPUTE_UNITS, PUMPSWAP_COMPUTE_UNITS, PUMPSWAP_FEES, WSOL_MINT, harvestNow, withdrawOut, VENUE_RAYDIUM, RAYDIUM_MIGRATE_COMPUTE_UNITS, raydiumQuote, raydiumCreationCost, raydiumBuybackAmount } from '/elpida-solana.mjs';
import {normalizeMetadata,withSavedMetadata} from './metadata.mjs';
import {prepareUploadProof} from './upload-proof.mjs';
import { PAIR_LIMITS, SOLANA_LAUNCH_KINDS, usdReferenceFor } from '/pairs.mjs';
import { withWalletTimeout, walletErrorText } from './wallet.mjs';
import { pendingConversion } from './launch-conversion.mjs';
import { launchlabSetup, launchlabTokens, launchlabPrice, launchlabQuote, launchlabTrade, launchlabLaunch, launchlabHas, launchlabTiers, launchlabPairOptions, launchlabQuoteBalances, refreshStocks, launchlabFirstBuyConversionQuote, launchlabNativeQuote, launchlabNativeTrade } from './launchlab-wallet.mjs';

import { injectedSolanaWallets, standardSolanaWallets, standardSolanaProvider } from './wallet-discovery.mjs';
const SOL_CHOICE = 'elpida:solana-wallet';
/** Where an issuer-controlled stock pair trades after its curve completes. */
const LOCKED_POOL_VENUE = 'Elpida locked pool';
/** Installed Solana signing wallets; standard adapters take precedence. */
export function solanaWallets(chain='solana:devnet') {
 const list=injectedSolanaWallets(typeof window==='undefined'?{}:window);
 const standard=standardSolanaWallets(chain);
 return [...standard,...list.filter(w=>!standard.some(a=>a.name.toLowerCase()===w.name.toLowerCase()))];
}
export function chosenSolanaWallet() { try { return localStorage.getItem(SOL_CHOICE); } catch { return null; } }
function solanaProvider(id = chosenSolanaWallet(),chain='solana:devnet') {
  if(id?.startsWith('standard:'))return standardSolanaProvider(id,globalThis.solanaWeb3,chain);
  const list=injectedSolanaWallets(typeof window==='undefined'?{}:window);
  if(id)return list.find(w=>w.id===id)?.provider??null;
  return list.length===1?list[0].provider:null;
}
import {readMetadataCache,writeMetadataCache} from './metadata-cache.mjs';
const metadataKey=(program,mint)=>`elpida:solana-metadata:${program}:${mint}`;
// What this browser saved at launch, or null. (It used to return an empty object when nothing was saved, which hid the
// server's image on every other device.)
const readSaved=async key=>{try{return await readMetadataCache(key)??null;}catch{return null;}};
const readMetadata=async key=>withSavedMetadata({},await readSaved(key));

// The Solana web3 library is loaded on first use (vendor-loader.mjs), not with every page. `web3` follows it.
let web3 = globalThis.solanaWeb3 ?? null;
/** Loads the Solana library if needed; every Solana action runs after this (app.mjs calls it when Solana becomes active). */
export async function ensureSolanaWeb3() { await ensureSolanaLibrary(); web3 = globalThis.solanaWeb3 ?? null; if (!web3) throw new Error('The Solana library could not load. Refresh and retry.'); return web3; }

// Browser-wallet flow for the Elpida Solana program, model 3 (Phantom, Solflare or Backpack).
// Same surface as TestnetWallet so the UI can treat every chain alike. Pricing is native: launches pair
// with SOL by default, curves are sized in SOL and every launch pays its creation fee in SOL, at the
// values the team sets in config/native-pricing.json. The anti-snipe fee starts at 90% and decays to the
// base fee over the first minute, with the surplus locked into the token's liquidity. A complete curve
// migrates (anyone can trigger it) into a DEX pool whose LP stays locked by the program: Raydium CPMM (1% fee tier)
// for SOL pairs, PumpSwap for the others. LP fee growth is harvested 50/50 to the treasury and the creator reward wallet. Pools always trade through
// the config they were launched with.
const MAX_U64 = (1n << 64n) - 1n;
// Quote with a clock two seconds early: a slightly higher anti-snipe fee, so slippage limits stay safe.
const chainNow = () => Math.floor(nowSeconds()) - 2;
export class SolanaWallet {
  constructor(config, onProgress) {
    this.config = config; this.net = config.solana; this.onProgress = onProgress;
    this.launches = new Map();
    // Mainnet uses the server's RPC proxy (a relative URL), so the provider key stays server-side.
  }
  /** Made on first use, once the Solana library has loaded; null before that. */
  get connection() {
    if (this._connection === undefined) { if (!web3) return null; this._connection = new web3.Connection(new URL(this.net.rpcUrl, location.origin).href, 'confirmed'); }
    return this._connection;
  }
  set connection(value) { this._connection = value; }
  select(key) {
    if (key !== this.net.key) throw new Error('That Solana network is not available.');
    return this.net;
  }
  get deployment() { return this.net.deployment ?? null; }
  get provider() { return this._provider ?? solanaProvider(undefined,this.net.mainnet?'solana:mainnet':'solana:devnet'); }
  get walletName() { return solanaWallets(this.net.mainnet?'solana:mainnet':'solana:devnet').find(w => w.id === (this.walletId ?? chosenSolanaWallet()))?.name ?? 'your Solana wallet'; }
  get client() {
    if (!this.deployment) throw new Error('The Solana program is not deployed yet. Run npm run solana:deploy once (see docs/LOCALHOST_AND_TESTNET.md).');
    return (this._client ??= createElpidaSolana(web3, this.deployment.programId, { cluster: this.net.mainnet ? 'mainnet' : 'devnet' }));
  }
  txUrl(signature) { return `${this.net.explorer}/tx/${signature}${this.clusterQuery}`; }
  addressUrl(address) { return `${this.net.explorer}/address/${address}${this.clusterQuery}`; }
  get clusterQuery() { return this.net.cluster === 'localnet' ? `?cluster=custom&customUrl=${encodeURIComponent(this.net.rpcUrl)}` : this.net.mainnet ? '' : `?cluster=${this.net.cluster}`; }
  /** Beta launch gate for the connected wallet: { enabled, allowed }. Launches are open without a gate. */
  async loadBeta() {
    const [gate, entry] = await this.connection.getMultipleAccountsInfo([this.client.betaGatePda, this.client.betaCreatorPda(this.publicKey)]);
    const state = this.client.decodeBetaGate(gate?.owner.equals(this.client.programId) ? gate.data : null);
    this.beta = { enabled: !!state?.enabled, allowed: !state?.enabled || !!entry?.owner.equals(this.client.programId) };
    return this.beta;
  }

  /** Connects with the chosen Solana wallet (`walletId`), remembered for next time. */
  async connect(walletId, {silent=false}={}) {
    if (!web3) throw new Error('The Solana library did not load. Refresh the page.');
    if (walletId) { try { localStorage.setItem(SOL_CHOICE, walletId); } catch {} }
    const provider = solanaProvider(walletId ?? chosenSolanaWallet(),this.net.mainnet?'solana:mainnet':'solana:devnet');
    if (!provider) throw new Error('Install Phantom, Solflare or Backpack to use Solana Devnet.');
    this._provider = provider; this.walletId = walletId ?? chosenSolanaWallet();
    let result = null;
    // A wallet that is already connected to this site answers without a popup; asking again can stall.
    if (!(provider.isConnected && provider.publicKey)) {
      try { result = await withWalletTimeout(provider.connect(silent?{onlyIfTrusted:true}:undefined), this.walletName); }
      catch (error) { const text = walletErrorText(error, this.walletName); if (text) throw Object.assign(new Error(text), { code: error.code }); throw error; }
    }
    const key = result?.publicKey ?? provider.publicKey;
    if (!key) throw new Error('Your Solana wallet did not share an address.');
    this.publicKey = new web3.PublicKey(key.toString());
    this.address = this.publicKey.toBase58();
    return this.address;
  }
  checkWallet() {
    if (!this.publicKey) throw new Error('Connect your Solana wallet first.');
    const current = this.provider?.publicKey?.toString();
    if (current && current !== this.address) throw new Error('Your Solana wallet account changed. Connect again to refresh it.');
  }
  async deploy() {
    throw new Error('Solana programs are deployed from a terminal, not the browser: run npm run solana:deploy once, then restart npm run dev.');
  }
  /**
   * Loads every trading-pair config the deployment records (SOL and, on test networks, the test paired
   * token), each checked on-chain, with its quote mint's token program. USDC pairs require an explicit
   * deployed configuration and retain SOL for network gas.
   */
  async loadConfig() {
    if (this.programConfig) return this.programConfig;
    const c = this.client;
    const listed = (Array.isArray(this.deployment.pairs) && this.deployment.pairs.length ? this.deployment.pairs : [
      { kind: 'native', key: 'sol', symbol: 'SOL', name: 'SOL (wrapped automatically)', config: c.configFor(new web3.PublicKey(WSOL_MINT)).toBase58() },
    ]);
    // ELPIDA V2 SOL pair (docs/V2_0_SOLANA.md), when the deploy set it up: launched with `launch_v2`, never a Model 10 pick.
    const v2 = this.deployment.v2?.config ? [{ kind: 'native', key: 'sol-v2', symbol: 'SOL', name: 'SOL (wrapped automatically)', config: this.deployment.v2.config, v2: true },
      // V2 test stock pairs (15 November 2026, --v2-stocks): priced from their bound quote pricing at each launch.
      ...(this.deployment.v2.pairs ?? []).map(x => ({ kind: x.kind, key: `${x.key}-v2`, symbol: x.symbol, name: x.name, config: x.config, v2: true, test: x.test, faucet: x.faucet ?? listed.find(p => p.mint === x.mint)?.faucet ?? null })),
      ...(this.deployment.v2.stocks ?? []).map(x => ({ kind: 'xstock', key: `${x.key}-v2`, symbol: x.symbol, name: x.name, config: x.config, v2: true, test: x.test, faucet: listed.find(p => p.mint === x.mint)?.faucet ?? '25', quotePricing: x.quotePricing }))] : [];
    const listedAll = [...listed, ...v2];
    const infos = await this.connection.getMultipleAccountsInfo(listedAll.map(p => new web3.PublicKey(p.config)));
    this.configs = new Map();
    listedAll.forEach((p, i) => {
      const info = infos[i];
      if (!info?.owner.equals(c.programId)) return;
      const config = { address: new web3.PublicKey(p.config), ...c.decodeConfig(info.data), symbol: p.symbol, name: p.name ?? p.symbol, kind: p.kind, key: p.key, test: !!p.test, faucet: p.faucet ?? null };
      if (config.modelVersion !== (p.v2 ? V2.modelVersion : 3)) return;
      config.v2 = !!p.v2;
      config.quotePricingRecord = p.quotePricing ?? null;
      config.wsol = config.quoteMint.toBase58() === WSOL_MINT;
      this.configs.set(p.config, config);
    });
    if (!this.configs.size) throw new Error('The Solana SOL pair is not set up. Upgrade the program and run the deploy again (solana-upgrade.cmd, then npm.cmd run solana:deploy).');
    const mints = await this.connection.getMultipleAccountsInfo([...this.configs.values()].map(cfg => cfg.quoteMint));
    // Issuer-controlled quotes (Ondo stocks) complete into the program's own locked pool, in the completing buy.
    [...this.configs.values()].forEach((cfg, i) => { cfg.quoteTokenProgram = mints[i]?.owner ?? c.tokenProgram; cfg.lockedPool = lockedPoolVenue(mints[i]?.data, mints[i]?.owner?.toBase58()); cfg.controls = mintControls(mints[i]?.data, mints[i]?.owner?.toBase58(), b => new web3.PublicKey(b).toBase58()); cfg.multiplierE12 = mintMultiplierE12(mints[i]?.data, mints[i]?.owner?.toBase58(), nowSeconds()); });
    const all = [...this.configs.values()];
    const launch = all.find(cfg => cfg.kind === 'native' && !cfg.v2) ?? all[0];
    this.programConfig = launch; this.decimals = launch.quoteDecimals;
    return launch;
  }
  /** Tokens from the server's public Solana indexer: browsable without a wallet, persistent across restarts. */
  async indexedTokens() {
    const response = await fetch('/api/public/tokens?network=' + encodeURIComponent(this.net.key));
    if (!response.ok) throw new Error('Public Solana token discovery is unavailable.');
    const entries = await response.json();
    // Stock pairs carry their test USD reference (conversion pool × Pyth SOL/USD) when the configs and price are loaded.
    const stockRef = item => item.pair === 'xstock' ? [...(this.configs?.values() ?? [])].find(cfg => cfg.kind === 'xstock' && cfg.symbol === item.quoteSymbol)?.usdReference ?? null : undefined;
    return Promise.all(entries.map(async item => ({ ...item, ...(item.pair === 'xstock' ? { usdReference: stockRef(item) } : {}), metadata: withSavedMetadata(item.metadata, this.deployment ? await readSaved(metadataKey(this.deployment.programId, item.address)) : null) })));
  }
  /** USDC mint accepted for the $10 fee, when the deployment's USD pricing offers it. */
  get feeUsdc() { return this.deployment?.usdPricing?.usdcMint ?? null; }
  /**
   * Reads the SOL pair's on-chain pricing and the bound Pyth SOL/USD account, the same values the program
   * verifies at launch. Sets `price` (for the fee preview) and `usdPricing` ({ pricing, oracle }).
   */
  async loadPrice() {
    const configs = [...(this.configs?.values() ?? [])];
    this.usdPricing = null; this.price = null;
    if (!configs.length) return null;
    const infos = await this.connection.getMultipleAccountsInfo(configs.map(cfg => this.client.pricingPda(cfg.address)));
    configs.forEach((cfg, i) => { cfg.pricing = this.client.decodePricing(infos[i]?.data); });
    const bound = configs.find(cfg => cfg.pricing)?.pricing;
    if (!bound) return null;
    const info = await this.connection.getAccountInfo(bound.priceFeed);
    const oracle = info?.owner.toBase58() === PYTH_RECEIVER ? parsePriceUpdate(info.data) : null;
    if (!oracle || oracle.feedId !== bound.feedId) { this.price = { status: 'unavailable', source: 'Pyth SOL/USD (on-chain)' }; return null; }
    const usd = Number(oracle.price) * 10 ** oracle.exponent, age = nowSeconds() - oracle.publishTime;
    this.price = { symbol: 'SOL', usd, updatedAt: oracle.publishTime, source: 'Pyth SOL/USD (verified on-chain)', maxAge: bound.maxAgeSecs, status: age <= bound.maxAgeSecs && Number(oracle.conf) * 10000 <= Number(oracle.price) * bound.maxConfBps ? 'fresh' : 'stale' };
    this.usdPricing = { oracle, priceFeed: bound.priceFeed };
    await this.loadStockPrices().catch(() => {});
    await this.loadConversionPrices().catch(() => {});
    return this.usdPricing;
  }
  /**
   * Test networks: a stock pair's USD reference is the program's SOL/stock conversion pool price times Pyth SOL/USD,
   * labelled as a test price. None without a seeded pool (and never on mainnet, where Ondo's prices will come
   * from a real source), so values stay in the stock rather than show an invented dollar figure.
   */
  async loadConversionPrices() {
    const stocks = [...(this.configs?.values() ?? [])].filter(cfg => cfg.kind === 'xstock');
    for (const cfg of stocks) cfg.usdReference = null;
    if (this.net.mainnet || !stocks.length || !(this.price?.usd > 0)) return;
    // A test stock with a round test price (the V2 quote pricing every launch is sized from) is valued at that price,
    // so launches, trades and market caps agree; the conversion pool's drifting rate is used only without one.
    const tested = new Map(stocks.filter(cfg => cfg.stockPrice?.test && cfg.stockPrice.usd > 0).map(cfg => [cfg.quoteMint.toBase58(), cfg.stockPrice.usd]));
    const infos = await this.connection.getMultipleAccountsInfo(stocks.map(cfg => this.client.testConversionPda(cfg.quoteMint)));
    stocks.forEach((cfg, i) => {
      const round = tested.get(cfg.quoteMint.toBase58());
      if (round) { cfg.usdReference = { ...this.price, symbol: cfg.symbol, usd: round, source: `Devnet round test price: ${cfg.symbol} $${round} (no monetary value)` }; return; }
      const conv = decodeTestConversion(infos[i]?.data);
      if (!conv || conv.solReserve <= 0n || conv.quoteReserve <= 0n) return;
      const solPerStock = Number(conv.solReserve) / 1e9 / (Number(conv.quoteReserve) / 10 ** cfg.quoteDecimals);
      cfg.usdReference = { ...this.price, symbol: cfg.symbol, usd: solPerStock * this.price.usd, source: `Devnet test price: ${cfg.symbol}/SOL conversion pool × Pyth SOL/USD (no monetary value)` };
    });
  }
  /** The SOL fee and virtual reserve a launch on `cfg` will use at the current on-chain price. */
  launchTerms(cfg) {
    const priced = cfg.pricing && this.usdPricing && cfg.pricing.priceFeed.equals(this.usdPricing.priceFeed) ? cfg.pricing : null;
    const oracle = this.usdPricing?.oracle;
    return {
      priced: !!priced, priceFeed: priced?.priceFeed ?? null, usdcMint: priced && !priced.usdcMint.equals(web3.PublicKey.default) ? priced.usdcMint : null, usdcFee: priced?.feeUsdE6 ?? 0n,
      fee: priced ? usdToQuote(priced.feeUsdE6, oracle, 9) : cfg.launchFee,
      virtualQuote: cfg.v2 && cfg.kind === 'xstock' ? (cfg.stockPrice?.fresh ? stockVirtualQuote(cfg.quotePricing.startFdvUsdE6, cfg.stockPrice, cfg.multiplierE12 ?? 1_000_000_000_000n, cfg.quoteDecimals, cfg.virtualToken) : null)
        : priced && priced.startFdvUsdE6 > 0n ? virtualQuoteForFdv(priced.startFdvUsdE6, oracle, cfg.virtualToken) : cfg.virtualQuote,
      stockPriceFeed: cfg.v2 && cfg.kind === 'xstock' && cfg.stockPrice?.fresh ? cfg.quotePricing.priceFeed : null,
    };
  }
  /**
   * V2 stock pairs: each one's bound quote pricing and its price account (a test build's round test price, or Pyth),
   * read the way `stock_start_quote` reads them, so the launch preview starts where the program will.
   */
  async loadStockPrices() {
    const stocks = [...(this.configs?.values() ?? [])].filter(cfg => cfg.v2 && cfg.kind === 'xstock');
    if (!stocks.length) return;
    const qps = await this.connection.getMultipleAccountsInfo(stocks.map(cfg => this.client.quotePricingFor(cfg.address)));
    stocks.forEach((cfg, i) => { cfg.quotePricing = this.client.decodePricing(qps[i]?.data); cfg.stockPrice = null; });
    const bound = stocks.filter(cfg => cfg.quotePricing);
    if (!bound.length) return;
    const infos = await this.connection.getMultipleAccountsInfo(bound.map(cfg => cfg.quotePricing.priceFeed));
    bound.forEach((cfg, i) => {
      const info = infos[i], owner = info?.owner.toBase58();
      const px = owner === PYTH_RECEIVER ? parsePriceUpdate(info.data) : owner === this.client.programId.toBase58() ? parseTestStockPrice(info.data, nowSeconds()) : null;
      if (!px || px.feedId !== cfg.quotePricing.feedId) return;
      const fresh = nowSeconds() - px.publishTime <= cfg.quotePricing.maxAgeSecs;
      cfg.stockPrice = { ...px, usd: Number(px.price) * 10 ** px.exponent, fresh, source: px.test ? `${cfg.symbol} round test price (no value)` : `Pyth ${cfg.symbol} (on-chain)` };
    });
  }
  /**
   * The creator vault a V2 launch asks for, or null for a single creator wallet: `rewardSplit` (wallets),
   * `rewardIdentities` (wallets, X accounts, websites) or `rewardStrategy` (holders; a reward asset), as the launch form
   * sends them. Thresholds are set in USD and fixed in the pair asset at today's price, as on EVM.
   */
  creatorVaultPlan(body, config) {
    const split = Array.isArray(body.rewardSplit) && body.rewardSplit.length > 1, ids = Array.isArray(body.rewardIdentities) && body.rewardIdentities.length, strategy = body.rewardStrategy;
    if (!split && !ids && !strategy) return null;
    if (!this.deployment?.v2?.creatorVaults) throw new Error(`Creator splits, allocations and holder strategies need the upgraded Solana program on ${this.net.name}. Nothing was submitted.`);
    const key = (value, what) => { try { return new web3.PublicKey(String(value || this.address).trim()); } catch { throw new Error(`Enter a valid Solana wallet for ${what}.`); } };
    if (split || ids) {
      const rows = (ids ? body.rewardIdentities.map(r => ({ kind: r.kind, target: r.target, bps: r.bps })) : body.rewardSplit.map(r => ({ kind: 'wallet', target: r.wallet, bps: r.bps })))
        .map((r, i) => r.kind === 'wallet' ? { kind: 0, label: '', wallet: key(r.target, `allocation ${i + 1}`), shareBps: Number(r.bps) } : { kind: r.kind === 'x' ? 1 : 2, label: `${r.kind === 'x' ? 'x' : 'domain'}:${String(r.target).toLowerCase()}`, shareBps: Number(r.bps) });
      if (rows.length > 8) throw new Error('A Solana allocation has at most 8 rows.');
      return { mode: 0, rows };
    }
    const mode = strategy.mode === 'holders' ? 1 : strategy.mode === 'paired' ? 2 : null;
    if (mode === null) throw new Error('Choose a holder strategy. Nothing was submitted.');
    const usd = config.wsol ? this.price?.usd : config.kind === 'usdc' ? 1 : config.kind === 'xstock' ? config.stockPrice?.usd : config.kind === 'token' ? 50 / 500_000 : null;
    if (!(usd > 0)) throw new Error(`No current ${config.symbol} price, so the distribution threshold cannot be fixed. Nothing was submitted.`);
    const thresholdUsd = Number(strategy.thresholdUsd ?? 20), minimumHoldingUsd = Number(strategy.minimumHoldingUsd ?? 0);
    if (!(thresholdUsd > 0) || thresholdUsd > 1_000_000 || !(minimumHoldingUsd >= 0) || minimumHoldingUsd > 100_000) throw new Error('Enter a threshold from $0.01 to $1,000,000.');
    const threshold = BigInt(Math.ceil(thresholdUsd / usd * 10 ** config.quoteDecimals));
    return { mode, payoutMint: mode === 2 ? key(strategy.rewardAsset, 'the reward asset') : config.quoteMint, threshold, minimumHolding: parseAmount(String(strategy.minimumHolding ?? '0'), 6),
      thresholdUsdE6: BigInt(Math.round(thresholdUsd * 1e6)), minimumHoldingUsdE6: BigInt(Math.round(minimumHoldingUsd * 1e6)) };
  }
  /** Launchable trading assets by kind, the same structure as every other network (packages/core/pairs.mjs). */
  pairOptions(tierId) {
    // Raydium LaunchLab: SOL (15 December 2026) and USDC (16 December), on the chosen tier's curves.
    if (this.launchlab && this.llTiers) return launchlabPairOptions(this.llTiers.find(t => t.id === tierId) ?? this.llTiers[0], this._ll.rates, this._ll);
    // Where ELPIDA V2 is set up it is the only launch model (9 November 2026), so its pairs are the ones offered.
    const v2 = !!this.deployment?.v2?.config, all = [...(this.configs?.values() ?? [])].filter(cfg => !!cfg.v2 === v2);
    const asset = cfg => {
      const d = cfg.quoteDecimals, id = cfg.address.toBase58();
      // The creation fee is always lamports (SOL), whatever the pair.
      // Oracle-priced SOL pair: the $10 fee in SOL and the $-sized virtual reserve at the current Pyth price.
      const terms = this.launchTerms(cfg);
      return { id, symbol: cfg.symbol, name: cfg.name, decimals: d, test: cfg.test, wsol: cfg.wsol, ...(cfg.kind === 'xstock' ? { stock: { provider: cfg.test ? 'ondo-test' : 'ondo' }, lockedPool: true } : {}), feeAmount: formatAmount(terms.fee, 9), feeSymbol: 'SOL', usdPriced: terms.priced,
        ...(cfg.stockPrice ? { stockPrice: { usd: cfg.stockPrice.usd, source: cfg.stockPrice.source, test: !!cfg.stockPrice.test } } : {}),
        curve: { vq: Number(terms.virtualQuote ?? 0n) / 10 ** d, vt: Number(cfg.virtualToken) / 10 ** TOKEN_DECIMALS, cap: Number(cfg.curveSupply) / 10 ** TOKEN_DECIMALS, feeBps: cfg.baseFeeBps },
        faucet: cfg.test && cfg.faucet ? { label: `Get ${Number(cfg.faucet).toLocaleString()} ${cfg.symbol}`, action: 'faucet', body: { asset: id } } : cfg.wsol && this.net.gasFaucet ? { label: 'Get devnet SOL', href: this.net.gasFaucet } : null };
    };
    const group = kind => {
      // V2 offers every pair the deploy set up (--v2-pairs: USDC and the test paired token); Model 10 stays SOL or stocks.
      if (!SOLANA_LAUNCH_KINDS.includes(kind) && !(v2 && all.some(cfg => cfg.kind === kind))) return { assets: [], unavailable: PAIR_LIMITS.solana[kind] };
      // Stock pairs: only issuer-controlled mints the program completes into its locked pool, and only while the
      // issuer has not paused the stock or switched on a transfer hook (either would make every trade fail).
      const usable = cfg => kind !== 'xstock' || (cfg.lockedPool && !cfg.controls?.paused && !cfg.controls?.hookProgram);
      const listed = all.filter(cfg => cfg.kind === kind);
      const assets = listed.filter(usable).sort((a, b) => Number(b.test) - Number(a.test)).map(asset);
      if (assets.length) return { assets };
      if (kind === 'xstock') return { assets: [], unavailable: listed.some(cfg => cfg.controls?.paused) ? 'Its issuer has paused the approved stock on Solana. Stock launches return when it resumes.'
        : listed.some(cfg => cfg.controls?.hookProgram) ? 'The stock\u2019s issuer switched on a transfer hook, which Elpida does not support yet. Stock launches are off until it does.'
        : `No tokenized stock is approved on ${this.net.name} yet. Stocks are approved one at a time in the operator panel.` };
      return { assets: [], unavailable: PAIR_LIMITS.solana[kind] ?? (!this.deployment ? 'The Solana program is not deployed yet.' : this.net.mainnet ? `No ${kind === 'token' ? 'paired token' : 'asset of this kind'} is approved on mainnet yet.` : `Not set up on ${this.net.name} yet. Run solana-upgrade.cmd to add the SOL, USDC and test-token pairs.`) };
    };
    return { native: group('native'), usdc: group('usdc'), xstock: group('xstock'), token: group('token') };
  }
  /** The config a pool was launched with (null for pools of unknown configs). */
  configOf(pool) { return this.configs?.get(pool.config.toBase58()) ?? null; }
  refsOf(config) { return { address: config.address, quoteMint: config.quoteMint, treasury: config.treasury, quoteTokenProgram: config.quoteTokenProgram }; }
  /** Spendable balance of a config's quote asset; for SOL pairs that is wallet SOL plus any wrapped SOL. */
  async quoteBalance(owner = this.publicKey, config = null) {
    config ??= await this.loadConfig();
    const held = this.client.tokenAmount((await this.connection.getAccountInfo(this.client.quoteAta(owner, config)))?.data);
    return config.wsol ? held + BigInt(await this.connection.getBalance(owner)) : held;
  }
  /** Wraps exactly what a SOL-pair instruction will spend (beyond wrapped SOL already held). */
  async wrapFor(config, amount) {
    if (!config.wsol) return [];
    const held = this.client.tokenAmount((await this.connection.getAccountInfo(this.client.quoteAta(this.publicKey, config)))?.data);
    return this.client.wrapSol(this.publicKey, amount > held ? amount - held : 0n);
  }
  /**
   * The buy that completes a curve and the PumpSwap migration go in ONE transaction: if the migration fails, the buy
   * fails with it and the curve keeps trading, so it is never left closed waiting for someone to migrate or reopen it.
   * For SOL pairs, wrapping (and unwrapping) move to their own transactions only if everything does not fit in one.
   */
  async completeAndMigrate({ config, refs, mint, wrap, buyIx, spend = 0n, symbol = null }) {
    const dex = this.venueOf(config), lent = this.migrationAdvance(config);
    const available = config.wsol ? await this.quoteBalance(this.publicKey, config) - spend : BigInt(await this.connection.getBalance(this.publicKey));
    if (available < lent + SolanaWallet.SOL_HEADROOM) throw new Error(`This buy completes the curve and opens its ${dex} pool in the same transaction, which needs about ${formatAmount(lent, 9)} SOL in your wallet for the moment (${config.wsol ? 'it all comes back in the same transaction: the raised SOL pays Raydium\'s fee and rent' : 'pool rent; most of it comes back'}). Add SOL and try again. Nothing was sent.`);
    const core = [this.client.computeBudget((config.wsol ? RAYDIUM_MIGRATE_COMPUTE_UNITS : MIGRATE_COMPUTE_UNITS) + 200_000), buyIx, this.migrateIx(config, refs, mint)];
    const unwrap = config.wsol ? [this.client.unwrapSol(this.publicKey)] : [];
    const message = `Confirm the final buy. It completes the curve and opens the ${dex} pool in the same transaction…`;
    let signature;
    if (!wrap.length && !unwrap.length) signature = await this.sendInstructions(core, [], message);
    else if (await this.fitsOneTransaction([...wrap, ...core, ...unwrap])) signature = await this.sendInstructions([...wrap, ...core, ...unwrap], [], message);
    else {
      if (wrap.length) await this.sendInstructions(wrap, [], 'Step 1: confirm wrapping SOL for the final buy…');
      signature = await this.sendInstructions(core, [], 'Step 2: ' + message);
      if (unwrap.length) await this.sendInstructions(unwrap, [], 'Step 3: confirm returning the unused wrapped SOL…').catch(() => {});
    }
    // Name the launched token, not the pair asset (`config.symbol` is SOL or USDC).
    return { hash: signature, message: `The curve is complete and ${symbol ?? 'the token'} now trades on ${dex}. The liquidity is locked for good.` };
  }
  /** Where a pair graduates: Raydium CPMM for SOL, PumpSwap for every other pair. */
  venueOf(config) { return config?.lockedPool ? LOCKED_POOL_VENUE : config?.wsol ? 'Raydium' : 'PumpSwap'; }
  /** SOL the migrating wallet lends for the instruction: Raydium's fee and rent (all repaid), or PumpSwap rent (mostly refunded). */
  migrationAdvance(config) { return config.wsol ? raydiumCreationCost() + 10_000_000n : SolanaWallet.MIGRATION_RENT; }
  migrateIx(config, refs, mint) { return config.wsol ? this.client.migrateToRaydium({ payer: this.publicKey, config: refs, mint }) : this.client.migrateToPumpswap({ payer: this.publicKey, config: refs, mint }); }
  /** Rent the PumpSwap migration advances (most of it is refunded in the same transaction). */
  static MIGRATION_RENT = 60_000_000n;
  /** Rent and fees a SOL-pair transaction needs on top of the trade (new accounts, priority-free fee). */
  static SOL_HEADROOM = 30_000_000n;
  /** Public discovery: the server's indexer first (persistent, with history), else a direct read-only chain scan. */
  async publicTokens(){
    try{const indexed=await this.indexedTokens();if(indexed.length)return indexed.map(t=>({...t,usdReference:usdReferenceFor({...t,usdReference:null},this.price)}));}catch{}
    return (await this.state({readOnly:true})).tokens;
  }
  async state({readOnly=false}={}) {
    if(!readOnly)this.checkWallet();
    // Raydium LaunchLab only (mainnet: no Elpida program of its own): Elpida's platform tokens.
    if (!this.deployment && this.launchlab) return this.launchlabState({ readOnly });
    if (!this.deployment) return { wallet: this.address, balance: '0', balanceSymbol: 'SOL', nativeSymbol: 'SOL', tokens: [], activity: [], treasuryBalance: '0', undeployed: true };
    const launchConfig = await this.loadConfig();
    await this.loadPrice().catch(() => { this.price = { status: 'unavailable', source: 'Pyth SOL/USD (on-chain)' }; });
    if(!readOnly)await this.loadBeta();
    const accounts = await this.client.poolAccounts(this.connection);
    const pools = accounts.filter(({ account }) => this.client.isPool(account.data)).map(({ pubkey, account }) => ({ pubkey, ...this.client.decodePool(account.data) })).filter(pool => this.configOf(pool));
    const holdings = !readOnly&&pools.length ? await this.connection.getMultipleAccountsInfo(pools.map(pool => this.client.ata(this.publicKey, pool.mint))) : [];
    this.launches.clear();
    const now = chainNow();
    const migrated = await this.pumpStates(pools.filter(pool => pool.status === STATUS_MIGRATED));
    const tokens = await Promise.all(pools.map(async (pool, index) => {
      const address = pool.mint.toBase58();
      this.launches.set(address, pool);
      const config = this.configOf(pool), d = config.quoteDecimals;
      const stats = poolStats(pool, d);
      const complete = pool.status === STATUS_GRADUATED || pool.status === STATUS_MIGRATED || pool.status === STATUS_LOCKED;
      const feeBps = tradeFeeBps(config, pool, now);
      // Cost to finish the curve at the base fee (what it costs once the anti-snipe minute is over).
      const remainingBuy = complete ? 0n : quoteBuy(pool, MAX_U64, ownFeeBps(config, pool), ownFeeBps(config, pool)).gross;
      const token = {
        address, pool: pool.pubkey.toBase58(), config: pool.config.toBase58(), name: pool.name, symbol: pool.symbol, creator: pool.creator.toBase58(), reward: pool.reward.toBase58(),
        created: Number(pool.createdAt)*1000, metadata:await readMetadata(metadataKey(this.deployment.programId,address)), migrationPending:false, pair: config.kind ?? 'native', url: this.addressUrl(address), decimals: TOKEN_DECIMALS, quoteSymbol: config.symbol, quoteDecimals: d, dex: this.venueOf(config), usdReference: config.wsol ? this.price : config.usdReference ?? usdReferenceFor({ pair: config.kind ?? 'native' }, null),
        reserve: formatAmount(pool.realQuote, d), liquidityBonus: formatAmount(pool.liquidityBonus, d), lockedLiquidity: formatAmount(stats.lockedLiquidity, d),
        sold: formatAmount(pool.sold, TOKEN_DECIMALS), circulatingSupply: formatAmount(pool.sold, TOKEN_DECIMALS), saleCap: formatAmount(pool.curveSupply, TOKEN_DECIMALS),
        supply: formatAmount(TOKEN_SUPPLY, TOKEN_DECIMALS), balance: formatAmount(this.client.tokenAmount(holdings[index]?.data), TOKEN_DECIMALS),
        spotPrice: stats.price, marketCap: stats.marketCap, progress: stats.progress, remainingBuy: formatAmount(remainingBuy, d),
        feeBps: Number(feeBps), antiSnipeActive: !complete && feeBps > BigInt(ownFeeBps(config, pool)),
        // Live anti-snipe schedule for the trade panel's fee window countdown.
        launchedAt: Number(pool.createdAt), feeSchedule: { base: Number(ownFeeBps(config, pool)), start: Number(config.snipeStartBps), window: Number(config.snipeWindowSecs) },
        // `complete`: the curve sold out; `graduated`: its liquidity is now in the locked PumpSwap pool.
        complete, graduated: pool.status === STATUS_MIGRATED || pool.status === STATUS_LOCKED, lockedPool: pool.status === STATUS_LOCKED, completedAt: Number(pool.graduatedAt),
        // ELPIDA V2 pools keep a five-way fee ledger instead: the creator's 30% owed, and everything else owed.
        ...(pool.v2 ? (() => { const owed = v2Owed(pool.v2).map(x => (x > 0n ? x : 0n)); return { v2: true, solanaV2: true, network: this.net.key, v2FeeBps: Number(ownFeeBps(config, pool)), creatorFees: formatAmount(owed[0], d), protocolFees: formatAmount(owed.slice(1).reduce((a, b) => a + b, 0n), d) }; })()
          : { protocolFees: formatAmount(pool.protocolFees, d), creatorFees: formatAmount(pool.creatorFees, d) }), liquidityLocked: true,
        // Early-partner tier fixed at launch, and tokens its buybacks burned on the curve (LP-fee burns added below).
        buybackBps: pool.buybackBps, burned: formatAmount(pool.buybackBurned, TOKEN_DECIMALS),
      };
      const m = migrated.get(address);
      if (m) {
        const priceQ = Number(m.state.quote) / 10 ** d, priceT = Number(m.state.base) / 10 ** TOKEN_DECIMALS;
        const out = withdrawOut(m.harvestable, m.state);
        Object.assign(token, {
          venue: m.venue, dex: m.venue, pumpPool: m.pumpPool, dexPool: m.pumpPool, dexUrl: this.dexUrl(m.pumpPool, m.venue, address), lpFeeBps: m.venue === 'Raydium' ? 84 : PUMPSWAP_FEES.lpFeeBps,
          tradeFeeBps: m.venue === 'Raydium' ? 100 : null, pendingBuyback: formatAmount(m.migration.pendingBuyback, d), burned: formatAmount(pool.buybackBurned + m.migration.baseBurned + m.migration.buybackBurned, TOKEN_DECIMALS),
          spotPrice: priceQ / priceT, marketCap: priceQ / priceT * Number(TOKEN_SUPPLY) / 10 ** TOKEN_DECIMALS,
          reserve: formatAmount(m.state.quote, d), lockedLiquidity: formatAmount(m.migration.quoteMigrated, d),
          lpLocked: m.migration.lpLocked.toString(), harvestableQuote: formatAmount(out.quote, d), harvestableTokens: formatAmount(out.base, TOKEN_DECIMALS),
          harvestedQuote: formatAmount(m.migration.harvestedQuote, d), harvestedTokens: formatAmount(m.migration.harvestedBase, TOKEN_DECIMALS),
        });
      }
      return token;
    }));
    // Devnet also lists the tokens launched through Elpida's Raydium LaunchLab platform.
    if (this.launchlab) { try { tokens.push(...await launchlabTokens(this, web3, { readOnly })); await this.launchlabTiers(); } catch {} }
    // 24h buys, sells and change come from the server's index (the chain alone has no recent-trade counts).
    try {
      const listed = await fetch(`/api/public/tokens?network=${encodeURIComponent(this.net.key)}`, { cache: 'no-store' }).then(r => (r.ok ? r.json() : []));
      const byAddress = new Map((Array.isArray(listed) ? listed : []).map(t => [t.address, t]));
      for (const t of tokens) { const x = byAddress.get(t.address); if (x) Object.assign(t, { buys24h: x.buys24h, sells24h: x.sells24h, volume24hUsd: x.volume24hUsd, priceChange24h: x.priceChange24h }); }
    } catch {}
    if(readOnly)return {tokens,balance:'0',nativeBalance:'0',disconnected:true};
    const [treasury, lamports] = await Promise.all([this.connection.getBalance(launchConfig.treasury), this.connection.getBalance(this.publicKey)]);
    const pairBalances = {};
    for (const cfg of this.configs.values()) pairBalances[cfg.address.toBase58()] = formatAmount(await this.quoteBalance(this.publicKey, cfg), cfg.quoteDecimals);
    const sol = formatAmount(BigInt(lamports), 9);
    // Live native pricing of the SOL pair (set by the team with scripts/native-pricing.mjs).
    const start = poolStats({ ...launchConfig, realQuote: 0n, sold: 0n, liquidityBonus: 0n, status: 0 }, launchConfig.quoteDecimals);
    const terms = this.launchTerms(launchConfig);
    const pricing = { launchFee: formatAmount(terms.fee, 9), usdPriced: terms.priced, usdcFee: terms.usdcMint ? formatAmount(terms.usdcFee, 6) : null, startFdv: String(poolStats({ ...launchConfig, virtualQuote: terms.virtualQuote, realQuote: 0n, sold: 0n, liquidityBonus: 0n, status: 0 }, launchConfig.quoteDecimals).marketCap), symbol: 'SOL', matches: true, owner: false, price: this.price };
    return { wallet: this.address, balance: sol, balanceSymbol: 'SOL', pairBalances, nativeBalance: sol, nativeSymbol: 'SOL', tokens, activity: [], pricing, treasuryBalance: formatAmount(BigInt(treasury), 9) };
  }
  /** Elpida's Raydium LaunchLab platform on this network (deployments/solana-<cluster>-launchlab.json), or null. */
  get launchlab() { return this.net?.launchlab ?? null; }
  /** LaunchLab's launchpads ($3K and $20K starts) at the current SOL price, for the launch form. */
  async launchlabTiers() {
    const s = await launchlabSetup(this, web3);
    if (!s) return [];
    // Stock quotes: their mints and Ondo prices are read again, so a pause or a stale price shows in the form.
    [this.price] = await Promise.all([launchlabPrice(this, web3).catch(() => ({ status: 'unavailable' })), refreshStocks(this, web3, s).catch(() => {})]);
    return (this.llTiers = launchlabTiers(s, this.price.status === 'fresh' ? this.price.usd : null));
  }
  async launchlabState({ readOnly = false } = {}) {
    this.price = await launchlabPrice(this, web3).catch(() => ({ status: 'unavailable', source: 'Pyth SOL/USD (on-chain)' }));
    const tokens = await launchlabTokens(this, web3, { readOnly });
    await this.launchlabTiers().catch(() => {});
    try {
      const listed = await fetch(`/api/public/tokens?network=${encodeURIComponent(this.net.key)}`, { cache: 'no-store' }).then(r => (r.ok ? r.json() : []));
      const byAddress = new Map((Array.isArray(listed) ? listed : []).map(t => [t.address, t]));
      for (const t of tokens) { const x = byAddress.get(t.address); if (x) Object.assign(t, { created: x.created ?? t.created, metadata: { ...t.metadata, ...(x.metadata ?? {}) }, buys24h: x.buys24h, sells24h: x.sells24h, volume24hUsd: x.volume24hUsd, priceChange24h: x.priceChange24h }); }
    } catch {}
    if (readOnly) return { tokens, balance: '0', nativeBalance: '0', disconnected: true, launchlab: true };
    const sol = formatAmount(BigInt(await this.connection.getBalance(this.publicKey)), 9);
    // USDC for USDC pairs: keyed by its mint (token page) and by the launch form's asset id.
    const pairBalances = await launchlabQuoteBalances(this, web3).catch(() => ({}));
    return { wallet: this.address, balance: sol, balanceSymbol: 'SOL', nativeBalance: sol, nativeSymbol: 'SOL', tokens, activity: [], launchlab: true, pairBalances,
      pricing: { launchFee: String(this.llTiers?.[0]?.launchFeeSol ?? 0), usdPriced: true, startFdv: null, symbol: 'SOL', matches: true, owner: false, price: this.price }, treasuryBalance: '0' };
  }
  /** Stages a launch's details the way every Elpida launch does; returns { uri, storage, metadata }. */
  async publishLaunchMetadata(body, { name, symbol, creatorSplit = null, holderRewards = null }) {
    const metadata = normalizeMetadata(body);
    this.onProgress?.('Publishing token details for the launch…');
    const payload = JSON.stringify({ network: this.net.key, name, symbol, ...metadata, ...(creatorSplit ? { creatorSplit } : {}), ...(holderRewards ? { holderRewards } : {}) }), proof = await prepareUploadProof(payload);
    const staged = await fetch('/api/metadata/stage', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Elpida-Token': this.config.csrf, ...proof }, body: payload });
    const published = await staged.json();
    if (!staged.ok) throw new Error(published.error ?? 'Publishing token details failed. No launch was submitted.');
    if (!/^ipfs:\/\//.test(published.uri ?? '') || !['public-ipfs', 'elpida-hosted'].includes(published.storage)) throw new Error('Token details were not staged safely. No launch was submitted.');
    return { ...published, metadata: published.metadata ?? metadata };
  }
  dexUrl(pool, venue = 'PumpSwap', mint = null) {
    if (this.net.cluster === 'devnet' || this.net.cluster === 'localnet') return this.addressUrl(pool);
    return venue === 'Raydium' && mint ? `https://raydium.io/swap/?inputMint=sol&outputMint=${mint}` : `https://dexscreener.com/solana/${pool}`;
  }
  async manyAccounts(keys) {
    const infos = [];
    for (let i = 0; i < keys.length; i += 100) infos.push(...await this.connection.getMultipleAccountsInfo(keys.slice(i, i + 100)));
    return infos;
  }
  /**
   * Migration record, DEX reserves and harvestable LP for migrated pools. The record says where the liquidity went:
   * Raydium CPMM (SOL pairs from the Raydium build) or PumpSwap (other pairs, and SOL pairs migrated before it).
   */
  async pumpStates(pools) {
    const result = new Map();
    if (!pools.length) return result;
    const records = await this.manyAccounts(pools.map(pool => this.client.migrationPda(pool.mint)));
    const plans = pools.map((pool, i) => {
      if (!records[i]) return null;
      const migration = this.client.decodeMigration(records[i].data);
      if (migration.venue === VENUE_RAYDIUM) { const r = this.client.raydiumAccounts(pool.mint); return { pool, migration, venue: 'Raydium', keys: [r.pool, r.vault0, r.vault1] }; }
      const cfg = this.configOf(pool), p = this.client.pumpAccounts(pool.mint, cfg.quoteMint, cfg.quoteTokenProgram);
      return { pool, migration, venue: 'PumpSwap', keys: [p.pool, p.poolBase, p.poolQuote] };
    }).filter(Boolean);
    const infos = await this.manyAccounts(plans.flatMap(plan => plan.keys));
    plans.forEach(({ pool, migration, venue }, i) => {
      const [dexPool, a, b] = infos.slice(i * 3, i * 3 + 3);
      if (!dexPool || !a || !b) return;
      const state = venue === 'Raydium' ? this.client.raydiumState(dexPool.data, a.data, b.data, pool.mint) : this.client.pumpState(dexPool.data, a.data, b.data);
      result.set(pool.mint.toBase58(), { migration, state, venue, pumpPool: migration.pumpPool.toBase58(), harvestable: harvestNow(migration.lpLocked, migration.principal, state) });
    });
    return result;
  }
  /** The migrated token's DEX state (venue, reserves, record), or an error the user can act on. */
  async dexStateOf(pool) {
    const [state] = (await this.pumpStates([pool])).values();
    if (!state) throw new Error('The DEX pool for this token could not be read. Try again in a moment.');
    return state;
  }
  /** Raydium quote from the pool's reserves: what `swap_base_input` pays now, and the 1% fee. */
  raydiumQuoteFor(state, side, raw) {
    return side === 'buy' ? raydiumQuote(raw, state.state.quote, state.state.base) : raydiumQuote(raw, state.state.base, state.state.quote);
  }
  /** A trade on a graduated SOL-pair token's Raydium pool: wrap, swap and unwrap in one transaction, simulated first. */
  async raydiumTrade({ pool, config, action, body, state }) {
    const { raw, slippageBps } = this.pumpSwapInput({ config, side: action, amount: body.amount, slippage: body.slippage });
    if (BigInt(chainNow()) < state.state.openTime) throw new Error('The Raydium pool opens for trading a few seconds after migration. Try again in a moment.');
    if (action === 'sell') {
      const held = this.client.tokenAmount((await this.connection.getAccountInfo(this.client.ata(this.publicKey, pool.mint)))?.data);
      if (held < raw) throw new Error(`You hold ${formatAmount(held, TOKEN_DECIMALS)} ${pool.symbol}.`);
    } else if (await this.quoteBalance(this.publicKey, config) < raw + SolanaWallet.SOL_HEADROOM) throw new Error(`Not enough SOL on ${this.net.name}. Keep a little SOL for network fees and new accounts.`);
    const { out } = this.raydiumQuoteFor(state, action, raw);
    if (out <= 0n) throw new Error('This amount is too small to trade.');
    const minOut = out * BigInt(10_000 - slippageBps) / 10_000n;
    const signature = await this.sendInstructions(this.client.raydiumSwap({ user: this.publicKey, mint: pool.mint, side: action, amountIn: raw, minOut: minOut > 0n ? minOut : 1n }), [], `Confirm the ${action} on Raydium in your wallet…`);
    return { hash: signature, message: `${action === 'buy' ? 'Bought' : 'Sold'} ${pool.symbol} on Raydium.` };
  }
  /**
   * Paying in SOL for a stock pair (5 November 2026). On devnet the program's SOL/stock conversion pool stands in
   * for Jupiter (no devnet DEX accepts Ondo-shaped mints); on mainnet the route will be Jupiter, not switched on yet.
   * Returns the pool state, or null when this stock has none.
   */
  async conversionState(config) {
    if (this.net.mainnet || config?.kind !== 'xstock') return null;
    return decodeTestConversion((await this.connection.getAccountInfo(this.client.testConversionPda(config.quoteMint)))?.data);
  }
  conversionUnavailable(config) {
    return this.net.mainnet ? `Paying in SOL for ${config.symbol} routes through Jupiter on mainnet, which is not switched on yet. Trade in ${config.symbol}.`
      : `No SOL conversion pool for ${config.symbol} on ${this.net.name} yet. Trade in ${config.symbol}, from its faucet.`;
  }
  /** The launch form's preview of a SOL-paid first purchase: what the conversion pool delivers now. */
  async firstBuyConversionQuote({ quoteAsset, nativeAmount }) {
    // Raydium LaunchLab stock pairs (19 December 2026): SOL converts through Jupiter.
    if (this.launchlab && /^launchlab-|^Xs|ondo$/.test(String(quoteAsset)) && (await launchlabSetup(this, web3))?.quotes.some(q => q.stock && (q.mint === String(quoteAsset) || `launchlab-${q.symbol.toLowerCase()}` === String(quoteAsset))))
      return launchlabFirstBuyConversionQuote(this, web3, { quoteAsset, nativeAmount });
    await this.loadConfig();
    const config = this.configs.get(String(quoteAsset));
    if (!config || config.kind !== 'xstock') throw new Error('Paying the first purchase in SOL is for stock pairs.');
    const ckey = `elpida:launch-conversion:v1:${this.net.key}:${this.deployment.programId}:${this.address}:${config.quoteMint.toBase58()}`;
    const pending = pendingConversion(localStorage, ckey);
    const conv = await this.conversionState(config);
    if (!conv) throw new Error(this.conversionUnavailable(config));
    const out = testConversionOut(conv.solReserve, conv.quoteReserve, parseAmount(String(nativeAmount), 9));
    if (!out) throw new Error('This SOL amount cannot be converted right now.');
    const d = config.quoteDecimals;
    return { output: formatAmount(out, d), minimum: formatAmount(out * 99n / 100n, d), symbol: config.symbol, pending: pending === null ? null : formatAmount(pending, d) };
  }
  /** SOL in, stock-pair token out (buy), or the token in, SOL out (sell), as one transaction through the conversion pool. */
  async getNativePairTradeQuote({ token, side, amount }) {
    if (await launchlabHas(this, web3, token)) return launchlabNativeQuote(this, web3, { token, side, amount });
    await this.loadConfig();
    const { pool } = await this.freshPool(token);
    const config = this.configOf(pool);
    if (!config || config.wsol || config.kind !== 'xstock') throw new Error('Paying in SOL is for tokens paired with a tokenized stock.');
    if (![STATUS_TRADING, STATUS_LOCKED].includes(pool.status)) throw new Error('This curve is complete and waiting to graduate. Trade it again after graduation.');
    if (!['buy', 'sell'].includes(side)) throw new Error('Invalid trade side.');
    const conv = await this.conversionState(config);
    if (!conv) throw new Error(this.conversionUnavailable(config));
    const feeBps = tradeFeeBps(config, pool, chainNow()), d = config.quoteDecimals;
    if (side === 'buy') {
      const lamports = parseAmount(amount, 9);
      const converted = testConversionOut(conv.solReserve, conv.quoteReserve, lamports);
      if (!converted) throw new Error('Amount too small or too large for the conversion pool.');
      // 1% below the quoted conversion: the trade spends exactly this much stock; any extra stays in the wallet.
      const pairAmount = converted * 99n / 100n, q = quoteBuy(pool, pairAmount, feeBps, ownFeeBps(config, pool));
      if (q.graduates && !config.lockedPool) throw new Error('This buy would complete the curve. Pay in the stock to complete it.');
      if (q.tokens <= 0n) throw new Error('Trade amount is too small.');
      return { token, side, amount, lamports: String(lamports), pairAmount: String(q.gross), minimum: String(q.tokens * 99n / 100n), output: formatAmount(q.tokens, TOKEN_DECIMALS), quotedAt: Date.now(), via: `${config.symbol} conversion pool` };
    }
    const tokensIn = parseAmount(amount, TOKEN_DECIMALS), q = quoteSell(pool, tokensIn, feeBps, ownFeeBps(config, pool));
    const pairAmount = q.net * 99n / 100n, solOut = testConversionOut(conv.quoteReserve, conv.solReserve, pairAmount);
    if (!solOut) throw new Error('Amount too small or too large for the conversion pool.');
    return { token, side, amount, pairAmount: String(pairAmount), minimum: String(solOut * 99n / 100n), output: formatAmount(solOut, 9), quotedAt: Date.now(), via: `${config.symbol} conversion pool`, pairDecimals: d };
  }
  async tradeNativePair(body) {
    if (!Number.isFinite(body.quotedAt) || Date.now() - body.quotedAt > 60000 || body.quotedAt > Date.now()) throw new Error('Quote expired. Get a fresh quote.');
    const fresh = await this.getNativePairTradeQuote(body), minimum = BigInt(body.minimum);
    if (minimum <= 0n || BigInt(fresh.minimum) < minimum) throw new Error('The price moved. Get a fresh quote.');
    const { mint, pool } = await this.freshPool(body.token), config = this.configOf(pool), refs = this.refsOf(config);
    const conversion = { user: this.publicKey, quoteMint: config.quoteMint, quoteTokenProgram: config.quoteTokenProgram };
    const pairAmount = BigInt(body.pairAmount);
    const ixs = body.side === 'buy'
      ? [this.client.computeBudget(), this.client.testConversionSwap({ ...conversion, amountIn: BigInt(body.lamports), minOut: pairAmount, solIn: true }), this.client.buy({ buyer: this.publicKey, config: refs, mint, grossIn: pairAmount, minTokensOut: minimum })]
      : [this.client.computeBudget(), this.client.sell({ seller: this.publicKey, config: refs, mint, tokensIn: parseAmount(body.amount, TOKEN_DECIMALS), minQuoteOut: pairAmount }), this.client.testConversionSwap({ ...conversion, amountIn: pairAmount, minOut: minimum, solIn: false })];
    const signature = await this.sendInstructions(ixs, [], `Confirm the trade in your wallet: ${body.side === 'buy' ? `SOL → ${config.symbol} → ${pool.symbol}` : `${pool.symbol} → ${config.symbol} → SOL`}, one transaction…`);
    return { hash: signature, message: body.side === 'buy' ? `Bought ${pool.symbol} with SOL. Any ${config.symbol} left from the 1% margin stays in your wallet.` : `Sold ${pool.symbol} for SOL. Any ${config.symbol} left from the 1% margin stays in your wallet.` };
  }
  async freshPool(token) {
    const mint = new web3.PublicKey(token);
    const info = await this.connection.getAccountInfo(this.client.poolPda(mint));
    if (!info) throw new Error('Token not found. Refresh the launchpad.');
    return { mint, pool: this.client.decodePool(info.data) };
  }
  /** PumpSwap's official SDK (bundled vendor module), loaded only when a migrated token is traded. Injectable in tests. */
  async pumpSwap() {
    this.pumpSwapModule ??= await import('/vendor/pumpswap.mjs');
    return this.pumpSwapModule;
  }
  /** The migrated token's PumpSwap pool address, from its Elpida migration record. */
  async pumpPoolOf(pool) {
    const state = await this.dexStateOf(pool);
    if (state.venue === 'Raydium') throw new Error('This token trades on Raydium.');
    return new web3.PublicKey(state.pumpPool);
  }
  /** Amount, side and slippage checks shared by the PumpSwap quote and trade. */
  pumpSwapInput({ config, side, amount, slippage = '1' }) {
    if (side !== 'buy' && side !== 'sell') throw new Error('Unknown action.');
    const raw = parseAmount(amount, side === 'buy' ? config.quoteDecimals : TOKEN_DECIMALS);
    if (raw <= 0n) throw new Error('Enter an amount greater than zero.');
    const percent = Number(slippage);
    if (!Number.isFinite(percent) || percent < 0.1 || percent > 5) throw new Error('Slippage must be between 0.1% and 5%.');
    return { raw, slippageBps: Math.round(percent * 100) };
  }
  /**
   * After migration the token trades on its locked PumpSwap pool, from this page like any other trade. The wallet
   * still signs once: SOL is wrapped and unwrapped inside the same transaction, and it is simulated before signing.
   */
  async pumpSwapTrade({ pool, config, action, body }) {
    const { raw, slippageBps } = this.pumpSwapInput({ config, side: action, amount: body.amount, slippage: body.slippage });
    if (action === 'sell') {
      const held = this.client.tokenAmount((await this.connection.getAccountInfo(this.client.ata(this.publicKey, pool.mint)))?.data);
      if (held < raw) throw new Error(`You hold ${formatAmount(held, TOKEN_DECIMALS)} ${pool.symbol}.`);
    }
    const { pumpSwapTrade } = await this.pumpSwap();
    const trade = await pumpSwapTrade({ connection: this.connection, pool: await this.pumpPoolOf(pool), user: this.publicKey, side: action, amount: raw, slippageBps });
    // A PumpSwap buy takes an exact token amount and may charge up to the slippage limit, so that is what must be held.
    if (action === 'buy') {
      const held = await this.quoteBalance(this.publicKey, config);
      if (held < trade.limit + (config.wsol ? SolanaWallet.SOL_HEADROOM : 0n)) throw new Error(`Not enough ${config.symbol} on ${this.net.name}: this buy may charge up to ${formatAmount(trade.limit, config.quoteDecimals)} ${config.symbol} with your slippage setting.${config.wsol ? ' Keep a little SOL for network fees and new accounts.' : ''}`);
    }
    const signature = await this.sendInstructions([this.client.computeBudget(PUMPSWAP_COMPUTE_UNITS), ...trade.instructions], [], `Confirm the ${action} on PumpSwap in your wallet…`);
    return { hash: signature, message: `${action === 'buy' ? 'Bought' : 'Sold'} ${pool.symbol} on PumpSwap.` };
  }
  async getQuote({ token, side, amount }) {
    if (await launchlabHas(this, web3, token)) return launchlabQuote(this, web3, { token, side, amount });
    await this.loadConfig();
    const { pool } = await this.freshPool(token);
    const config = this.configOf(pool);
    if (!config) throw new Error('This token uses an unknown configuration.');
    const d = config.quoteDecimals;
    if (pool.status === STATUS_MIGRATED) {
      const { raw, slippageBps } = this.pumpSwapInput({ config, side, amount });
      const dex = await this.dexStateOf(pool);
      if (dex.venue === 'Raydium') {
        const q = this.raydiumQuoteFor(dex, side, raw);
        return side === 'buy'
          ? { out: formatAmount(q.out, TOKEN_DECIMALS), fee: formatAmount(q.fee, d), spend: formatAmount(raw, d), minOut: formatAmount(q.out * BigInt(10_000 - slippageBps) / 10_000n, TOKEN_DECIMALS), venue: 'Raydium' }
          : { out: formatAmount(q.out, d), fee: formatAmount(q.fee * dex.state.quote / (dex.state.base || 1n), d), venue: 'Raydium' };
      }
      const { pumpSwapQuote } = await this.pumpSwap();
      const q = await pumpSwapQuote({ connection: this.connection, pool: await this.pumpPoolOf(pool), user: this.publicKey ?? web3.PublicKey.default, side, amount: raw, slippageBps });
      // Fees come from PumpSwap's own fee schedule, as its SDK computes them for this pool now.
      return side === 'buy'
        ? { out: formatAmount(q.out, TOKEN_DECIMALS), fee: formatAmount(q.fee, d), spend: formatAmount(raw, d), maxSpend: formatAmount(q.limit, d), venue: 'PumpSwap' }
        : { out: formatAmount(q.out, d), fee: formatAmount(q.fee, d), venue: 'PumpSwap' };
    }
    const feeBps = tradeFeeBps(config, pool, chainNow());
    const extra = { feeBps: Number(feeBps), antiSnipeActive: feeBps > BigInt(ownFeeBps(config, pool)) };
    if (side === 'buy') {
      const q = quoteBuy(pool, parseAmount(amount, d), feeBps, ownFeeBps(config, pool));
      return { ...extra, out: formatAmount(q.tokens, TOKEN_DECIMALS), fee: formatAmount(q.fee, d), antiSnipeFee: formatAmount(q.antiSnipeFee, d), spend: formatAmount(q.gross, d), completesCurve: q.graduates };
    }
    const q = quoteSell(pool, parseAmount(amount, TOKEN_DECIMALS), feeBps, ownFeeBps(config, pool));
    return { ...extra, out: formatAmount(q.net, d), fee: formatAmount(q.fee, d), antiSnipeFee: formatAmount(q.antiSnipeFee, d) };
  }
  // Wallet signs first, then any extra signer (the new mint keypair), as Phantom recommends.
  /**
   * Whether the deployed program writes Metaplex metadata at launch (the D7/D11 upgrade). Detected once by
   * simulating `reopen_curve` on an empty pool address: an upgraded program fails on the missing account,
   * an older one with InstructionFallbackNotFound (101).
   */
  /** Whether the program has early-partner tiers (then launches pass the creator's `partner` account). */
  async supportsPartnerTiers() {
    this._partnerSupport ??= await this.client.supportsPartnerTiers(this.connection, this.publicKey);
    return this._partnerSupport;
  }
  async supportsMetadata() {
    this._metadataSupport ??= await this.client.supportsMetadata(this.connection, this.publicKey);
    return this._metadataSupport;
  }
  /** A reserved vanity mint (the server co-signs the launch after the wallet), or a fresh random keypair. */
  async mintFor() {
    const random = { mint: web3.Keypair.generate(), remote: null, vanityNote: '' };
    if (!this.config.vanity?.enabled) return random;
    const post = async (path, body) => {
      const response = await fetch('/api/' + path, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Elpida-Token': this.config.csrf }, body: JSON.stringify(body) });
      const data = await response.json(); if (!response.ok) throw new Error(data.error ?? 'Vanity mint request failed.'); return data;
    };
    let reserved;
    try { reserved = await post('solana/vanity-mint', { wallet: this.publicKey.toBase58() }); } catch { return { ...random, vanityNote: ' Its mint address is random (the address service is unavailable).' }; }
    if (!reserved.mint) return { ...random, vanityNote: reserved.reason ? ` ${reserved.reason}` : '' };
    const pubkey = new web3.PublicKey(reserved.mint), wallet = this.publicKey.toBase58();
    const toBase64 = bytes => btoa(String.fromCharCode(...new Uint8Array(bytes)));
    const fromBase64 = text => Uint8Array.from(atob(text), c => c.charCodeAt(0));
    return { mint: { publicKey: pubkey }, vanityNote: ` Its address ends in "${this.config.vanity.suffix}".`,
      remote: { pubkey, sign: async message => fromBase64((await post('solana/vanity-sign', { id: reserved.id, wallet, message: toBase64(message) })).signature) } };
  }
  /** `remoteSigners`: [{ pubkey, sign(messageBytes) → signature bytes }], applied after the wallet (vanity mint). */
  /** True when these instructions fit in one transaction and simulate cleanly. Nothing is signed or sent. */
  async fitsOneTransaction(instructions) {
    try {
      const { blockhash, lastValidBlockHeight } = await this.connection.getLatestBlockhash('confirmed');
      const tx = new web3.Transaction({ feePayer: this.publicKey, blockhash, lastValidBlockHeight }).add(...instructions);
      if (tx.serializeMessage().length + 1 + 64 * tx.compileMessage().header.numRequiredSignatures > 1232) return false;
      return !(await this.connection.simulateTransaction(tx)).value.err;
    } catch { return false; }
  }
  /** Signs a text message with the connected wallet (ownership checks); base64 of the ed25519 signature. */
  async signText(message) {
    this.checkWallet();
    if (!this.provider?.signMessage) throw new Error(`${this.walletName ?? 'This wallet'} cannot sign messages.`);
    const out = await withWalletTimeout(this.provider.signMessage(new TextEncoder().encode(message), 'utf8'), this.walletName);
    const sig = out?.signature ?? out;
    return btoa(String.fromCharCode(...new Uint8Array(sig)));
  }
  /** Bytes a legacy transaction of `instructions` takes with `signers` signatures (Solana's cap is 1,232). */
  txSize(instructions, signers = 1) {
    const tx = new web3.Transaction({ feePayer: this.publicKey, blockhash: '11111111111111111111111111111111', lastValidBlockHeight: 0 }).add(...instructions);
    return tx.serializeMessage().length + 1 + 64 * Math.max(signers, tx.compileMessage().header.numRequiredSignatures);
  }
  /**
   * Signs a version 0 transaction built elsewhere (a Jupiter swap) after `check(bytes)` returns no problems; returns the
   * signed transaction as base64. Nothing is sent from here.
   */
  async signVersioned(base64, check) {
    this.checkWallet();
    const bytes = Uint8Array.from(atob(base64), c => c.charCodeAt(0));
    const problems = check(bytes);
    if (problems.length) throw new Error(`This swap was refused before signing: ${problems.join('; ')}. Nothing was sent.`);
    try {
      let signed;
      if (typeof this.provider.signVersionedBytes === 'function') signed = await withWalletTimeout(this.provider.signVersionedBytes(bytes), this.walletName);
      else signed = (await withWalletTimeout(this.provider.signTransaction(web3.VersionedTransaction.deserialize(bytes)), this.walletName)).serialize();
      // The wallet may add its own priority fee, but the instructions must be the ones that were checked.
      const again = check(signed);
      if (again.length) throw new Error(`The wallet changed this swap: ${again.join('; ')}. Nothing was sent.`);
      let text = ''; for (const b of signed) text += String.fromCharCode(b);
      return btoa(text);
    } catch (error) {
      const text = walletErrorText(error, this.walletName);
      if (text) throw Object.assign(new Error(text), { code: error.code });
      throw error;
    }
  }
  async sendInstructions(instructions, extraSigners = [], message = 'Confirm the transaction in your wallet…', remoteSigners = []) {
    this.checkWallet();
    const { blockhash, lastValidBlockHeight } = await this.connection.getLatestBlockhash('confirmed');
    const tx = new web3.Transaction({ feePayer: this.publicKey, blockhash, lastValidBlockHeight }).add(...instructions);
    // Solana caps a transaction at 1,232 bytes: say so before asking the wallet to sign.
    const size = tx.serializeMessage().length + 1 + 64 * tx.compileMessage().header.numRequiredSignatures;
    if (size > 1232) throw new Error(`This transaction is too large for Solana (${size} of 1,232 bytes). Shorten the token name, or pay the launch fee in SOL instead of USDC, and try again. Nothing was submitted.`);
    try {
      const simulated = await this.connection.simulateTransaction(tx);
      if (simulated.value.err) throw Object.assign(new Error(`Simulation failed: ${JSON.stringify(simulated.value.err)}`), { logs: simulated.value.logs ?? [] });
      this.onProgress(message);
      const signed = await withWalletTimeout(this.provider.signTransaction(tx), this.walletName);
      for (const signer of extraSigners) signed.partialSign(signer);
      for (const remote of remoteSigners) signed.addSignature(remote.pubkey, await remote.sign(signed.serializeMessage()));
      const signature = await this.connection.sendRawTransaction(signed.serialize(), { preflightCommitment: 'confirmed' });
      this.onProgress('Transaction submitted. Waiting for confirmation…');
      for (;;) {
        const { value: [status] } = await this.connection.getSignatureStatuses([signature]);
        if (status?.err) throw new Error(`Transaction failed: ${JSON.stringify(status.err)}`);
        if (status?.confirmationStatus === 'confirmed' || status?.confirmationStatus === 'finalized') return signature;
        if (await this.connection.getBlockHeight('confirmed') > lastValidBlockHeight) throw new Error('The transaction expired before confirmation. Try again.');
        await new Promise(resolve => setTimeout(resolve, 500));
      }
    } catch (error) {
      const text = walletErrorText(error, this.walletName);
      if (text) throw Object.assign(new Error(text), { code: error.code });
      if (error.code === 'TIMEOUT') throw error;
      throw new Error(explainError(error));
    }
  }
  async transact(action, body) {
    // Raydium LaunchLab (Malik, 15 December 2026): launches on Elpida's platform, and trades on its curves.
    if (action === 'launch' && this.launchlab && (body?.model === 'launchlab' || !this.deployment)) {
      this.checkWallet();
      return launchlabLaunch(this, web3, body, { publishMetadata: details => this.publishLaunchMetadata(body, details) });
    }
    if ((action === 'buy' || action === 'sell') && await launchlabHas(this, web3, body?.token)) { this.checkWallet(); return launchlabTrade(this, web3, action, body); }
    if (action === 'trade-native-pair' && await launchlabHas(this, web3, body?.token)) { this.checkWallet(); return launchlabNativeTrade(this, web3, body); }
    let config = await this.loadConfig();
    let d = this.decimals;
    let refs = this.refsOf(config);
    if (action === 'trade-native-pair') return this.tradeNativePair(body);
    if (action === 'faucet') {
      const target = body?.asset ? this.configs.get(String(body.asset)) : config;
      if (!target?.test || !target.faucet) throw new Error('Get devnet SOL from faucet.solana.com.');
      const amount = parseAmount(target.faucet, target.quoteDecimals);
      const signature = await this.sendInstructions([this.client.testUsdcFaucet({ user: this.publicKey, mint: target.quoteMint, tokenProgram: target.quoteTokenProgram, amount })], [], `Confirm the free ${target.symbol} mint in your wallet…`);
      return { hash: signature, message: `Minted ${Number(formatAmount(amount, target.quoteDecimals)).toLocaleString()} ${target.symbol} (test asset, no value).` };
    }
    if (action === 'launch') {
      if (!(await this.loadBeta()).allowed) throw new Error('Launches are invite-only during the beta, and this wallet is not on the list yet. Ask the Elpida team to add it.');
      const kind = body.pair ?? 'native';
      const options = this.pairOptions()[kind];
      if (!options) throw new Error('Choose a trading pair.');
      if (!options.assets.length) throw new Error(options.unavailable);
      // ELPIDA V2 on Solana: the SOL pair and, on test networks, the V2 test stock pairs; the creator's own fee, a 3%
      // first-buy cap, any-case tickers.
      const v2Launch = body.model === 'v2-hook';
      config = this.configs.get(String(body.quoteAsset ?? '')) ?? this.configs.get(options.assets[0].id);
      if (v2Launch && !config?.v2) throw new Error(this.deployment?.v2?.config ? 'Choose a V2 trading pair.' : `ELPIDA V2 is not set up on ${this.net.name} yet.`);
      if (!v2Launch && config?.v2) throw new Error('This pair launches with ELPIDA V2.');
      if (config.kind !== kind) throw new Error('Choose an asset for this trading pair.');
      const v2Fee = v2Launch ? Number(body.feeBps ?? V2.defaultFeeBps) : null;
      if (v2Launch && !(Number.isInteger(v2Fee) && v2Fee >= config.baseFeeBps && v2Fee <= V2.maxFeeBps)) throw new Error(`Choose a trading fee from ${(config.baseFeeBps / 100).toFixed(2)}% to 4.00%.`);
      d = config.quoteDecimals; refs = this.refsOf(config);
      const metadata=normalizeMetadata(body);
      const name = String(body.name ?? '').trim(), symbol = v2Launch ? String(body.symbol ?? '').trim() : String(body.symbol ?? '').trim().toUpperCase();
      if (!name || new TextEncoder().encode(name).length > 32 || !(v2Launch ? validV2Symbol(symbol) : /^[A-Z0-9]{1,10}$/.test(symbol))) throw new Error('Use a name up to 32 characters and a symbol of 1–10 letters or numbers.');
      // First purchase paid in SOL (stock pairs, test networks): SOL is converted into the stock in its own
      // transaction first, then the launch spends exactly what arrived. A conversion whose launch then failed is
      // remembered in this browser and reused, so SOL is never converted twice.
      const payNative = body.firstBuyPayment === 'native' && Number(body.nativeBuy) > 0;
      if (payNative && (config.kind !== 'xstock' || this.net.mainnet)) throw new Error(this.net.mainnet ? this.conversionUnavailable(config) : 'Paying the first purchase in SOL is for stock pairs.');
      const ckey = `elpida:launch-conversion:v1:${this.net.key}:${this.deployment.programId}:${this.address}:${config.quoteMint.toBase58()}`;
      const pending = payNative ? pendingConversion(localStorage, ckey) : null, nativeLamports = payNative && pending === null ? parseAmount(String(body.nativeBuy), 9) : 0n;
      let conv = null;
      if (payNative && pending === null) { conv = await this.conversionState(config); if (!conv) throw new Error(this.conversionUnavailable(config)); }
      let firstBuy = !payNative ? parseAmount(body.firstBuy || '0', d, true) : pending ?? (testConversionOut(conv.solReserve, conv.quoteReserve, nativeLamports) ?? 0n) * 99n / 100n;
      if (payNative && firstBuy <= 0n) throw new Error('This SOL amount is too small to convert. Nothing was submitted.');
      if(firstBuy===0n&&!await this.client.supportsOptionalBuy(this.connection,this.publicKey))throw new Error('The Solana program needs the optional-buy upgrade before a zero-buy launch. Nothing was submitted.');
      if(firstBuy<0n)throw new Error('Enter zero or a positive creator buy.');
      let reward;
      try { reward = new web3.PublicKey(String(body.reward || this.address).trim()); } catch { throw new Error('Enter a valid Solana creator reward wallet.'); }
      // Price-aware terms read from chain just before signing: the program recomputes them at execution.
      await this.loadPrice();
      // A V2 stock launch is priced from the stock's bound price, read again now so a page left open still launches.
      if (v2Launch && config.kind === 'xstock') await this.loadStockPrices().catch(() => {});
      const terms = this.launchTerms(config), inUsdc = body.feeCurrency === 'usdc';
      if (!terms.priced) throw new Error(`USD pricing is not active for this pair on ${this.net.name} yet. The team turns it on with the Solana deploy script.`);
      if (this.price?.status !== 'fresh') throw new Error('The on-chain SOL/USD price is stale or uncertain right now. Wait a moment and refresh before launching.');
      if (v2Launch && config.kind === 'xstock' && !terms.stockPriceFeed) throw new Error(`The ${config.symbol} price is not available right now, so the launch cannot be priced. Nothing was submitted.`);
      if (inUsdc && !terms.usdcMint) throw new Error('Paying the fee in USDC is not available for this pair.');
      // Creator vault (16 November 2026): a split, X or website allocations, or a holder strategy for the creator's 30%.
      const vaultPlan = v2Launch ? this.creatorVaultPlan(body, config) : null;
      // A 1% cap above the quoted SOL fee: the launch fails instead of overcharging if SOL drops before it lands.
      const maxFee = inUsdc ? 0n : terms.fee * 101n / 100n + 1n;
      const fresh = { virtualQuote: terms.virtualQuote, virtualToken: config.virtualToken, curveSupply: config.curveSupply, realQuote: 0n, sold: 0n, liquidityBonus: 0n, status: 0 };
      // The creator's first buy pays only the base fee (no anti-snipe tax); a buy beyond the curve is capped.
      const launchFee = v2Launch ? v2Fee : config.baseFeeBps;
      let q = firstBuy===0n ? {tokens:0n,gross:0n,fee:0n} : quoteBuy(fresh, firstBuy, launchFee, launchFee);
      if (v2Launch && q.tokens * 10_000n > TOKEN_SUPPLY * BigInt(V2.firstBuyCapBps)) throw new Error('A first buy can receive at most 3% of the supply (30,000,000 tokens). Reduce your first purchase. Nothing was submitted.');
      // The buy that completes a curve also opens its PumpSwap pool in the same transaction, so a curve is never left
      // closed. That does not fit inside a launch transaction, so a creator buy cannot take the whole curve.
      // Stock pairs open their locked pool inside the launch itself, so a creator buy may complete their curve.
      if (q.graduates && !config.lockedPool) throw new Error(`A creator buy can take at most part of the curve: the buy that completes it must also open the PumpSwap pool, which does not fit in the launch transaction. Lower the first buy below ${formatAmount(q.gross, d)} ${config.symbol}. Nothing was submitted.`);
      // The SOL creation fee is paid from plain SOL; for SOL pairs the first buy is wrapped from it too.
      const solNeeded = maxFee + (config.wsol ? q.gross : 0n) + nativeLamports + SolanaWallet.SOL_HEADROOM;
      let usdc = null;
      if (inUsdc) {
        const mintInfo = await this.connection.getAccountInfo(terms.usdcMint);
        usdc = { mint: terms.usdcMint, tokenProgram: mintInfo?.owner };
        const held = this.client.tokenAmount((await this.connection.getAccountInfo(this.client.ata(this.publicKey, terms.usdcMint, usdc.tokenProgram)))?.data);
        const required=terms.usdcFee+(config.quoteMint.equals(terms.usdcMint)?q.gross:0n);
        if (held < required) throw new Error(`You need ${formatAmount(required, 6)} USDC for the creation fee and any USDC first buy.${this.net.mainnet ? '' : ' Get devnet USDC at faucet.circle.com (Solana Devnet).'}`);
      }
      const getSol = this.net.mainnet ? '' : ' Get devnet SOL at faucet.solana.com.';
      if (config.wsol) { if (await this.quoteBalance(this.publicKey, config) < solNeeded) throw new Error(`You need about ${formatAmount(solNeeded, 9)} SOL (creation fee, first buy and account rent).${getSol}`); }
      else {
        if (BigInt(await this.connection.getBalance(this.publicKey)) < solNeeded) throw new Error(`You need about ${formatAmount(solNeeded, 9)} SOL for the creation fee${nativeLamports ? ', the first purchase' : ''} and account rent.${getSol}`);
        if (pending !== null && await this.quoteBalance(this.publicKey, config) < pending) { localStorage.removeItem(ckey); throw new Error(`The ${formatAmount(pending, d)} ${config.symbol} converted earlier is no longer in this wallet. Press again to convert anew. Nothing was submitted.`); }
        if (!payNative && await this.quoteBalance(this.publicKey, config) < q.gross) throw new Error(`You need ${formatAmount(q.gross, d)} ${config.symbol} for the first buy.${config.test ? ' It is a test asset with no value; pay in SOL instead from the currency menu where offered.' : ''}`);
      }
      // Token details are published first: the program writes this IPFS URI into immutable Metaplex
      // metadata in the launch transaction (D11), so wallets and explorers show the name and image.
      // A program not yet upgraded to metadata support keeps the earlier launch (details in this browser).
      const withMetadata = await this.supportsMetadata(), partnerTiers = withMetadata && await this.supportsPartnerTiers();
      // Token details are always written in the launch transaction, never afterwards.
      if (!withMetadata) throw new Error(`The ${this.net.name} program does not write token details at launch yet, and Elpida launches only with details included. The team upgrades it with the Solana deploy script. Nothing was submitted.`);
      let published = { metadata, storage: null };
      if (withMetadata) {
        this.onProgress?.('Publishing token details for the launch…');
        const payload = JSON.stringify({ network: this.net.key, name, symbol, ...metadata }), proof = await prepareUploadProof(payload);
        const staged = await fetch('/api/metadata/stage', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Elpida-Token': this.config.csrf, ...proof }, body: payload });
        published = await staged.json();
        if (!staged.ok) throw new Error(published.error ?? 'Publishing token details failed. No launch was submitted.');
        if (!/^ipfs:\/\//.test(published.uri ?? '') || !['public-ipfs', 'elpida-hosted'].includes(published.storage)) throw new Error('Token details were not staged safely. No launch was submitted.');
      }
      if (payNative && pending === null) {
        const before = await this.quoteBalance(this.publicKey, config);
        await this.sendInstructions([this.client.testConversionSwap({ user: this.publicKey, quoteMint: config.quoteMint, quoteTokenProgram: config.quoteTokenProgram, amountIn: nativeLamports, minOut: firstBuy, solIn: true })], [],
          `Convert ${body.nativeBuy} SOL into ${config.symbol} for your first purchase: confirm the conversion in your wallet…`);
        firstBuy = await this.quoteBalance(this.publicKey, config) - before;
        if (firstBuy <= 0n) throw new Error(`The conversion confirmed but no ${config.symbol} arrived. Nothing else was submitted.`);
        try { localStorage.setItem(ckey, JSON.stringify({ amount: String(firstBuy), at: Date.now() })); } catch {}
        q = quoteBuy(fresh, firstBuy, launchFee, launchFee);
        this.onProgress?.(`Converted into ${formatAmount(firstBuy, d)} ${config.symbol}. It is your first purchase; continue with the launch…`);
      } else if (pending !== null) this.onProgress?.(`Using the ${formatAmount(pending, d)} ${config.symbol} you converted earlier. No new conversion is needed…`);
      // D9: a pre-ground mint address ending in "hope" when the server has one ready, else a random mint.
      const { mint, remote, vanityNote } = await this.mintFor();
      if (vaultPlan) reward = this.client.creatorVaultFor(mint.publicKey);
      const vaultIx = vaultPlan ? this.client.createCreatorVault({ creator: this.publicKey, config: refs, mint: mint.publicKey, ...vaultPlan }) : null;
      const launchIxs = [
        this.client.computeBudget(),
        ...await this.wrapFor(config, q.gross),
        v2Launch
          ? this.client.launchV2({ creator: this.publicKey, config: refs, mint: mint.publicKey, name, symbol, feeBps: v2Fee, firstBuy, minTokensOut: q.tokens * 9950n / 10000n, reward, uri: published.uri, priceUpdate: terms.priceFeed, maxFee, usdc, stockPriceUpdate: terms.stockPriceFeed })
          : this.client.launch({ creator: this.publicKey, config: refs, mint: mint.publicKey, name, symbol, firstBuy, minTokensOut: q.tokens * 9950n / 10000n, reward, uri: published.uri, legacy: !withMetadata, partnerTiers, priceUpdate: terms.priceFeed, maxFee, usdc }),
        ...(config.wsol ? [this.client.unwrapSol(this.publicKey)] : []),
      ];
      // The creator vault goes in the launch transaction when it fits Solana's 1,232 bytes; otherwise right after it,
      // in its own (only the creator can create it, and fees wait in its address until then).
      const withVault = vaultIx ? (config.wsol ? [...launchIxs.slice(0, -1), vaultIx, launchIxs.at(-1)] : [...launchIxs, vaultIx]) : launchIxs;
      const together = !!vaultIx && this.txSize(withVault, remote ? 1 : 2) <= 1232;
      const ixs = together ? withVault : launchIxs;
      const signature = await this.sendInstructions(ixs, remote ? [] : [mint], `Confirm your token launch in your wallet ($10 fee: ${inUsdc ? `${formatAmount(terms.usdcFee, 6)} USDC` : `${formatAmount(terms.fee, 9)} SOL, at most ${formatAmount(maxFee, 9)} SOL`})…`, remote ? [remote] : []);
      if (vaultIx && !together) {
        try { await this.sendInstructions([this.client.computeBudget(), vaultIx], [], 'Confirm your creator vault in your wallet (the split or strategy for your 30%)…'); }
        catch (error) { throw new Error(`Your token is live, but its creator vault was not created (${String(error.message).slice(0, 160)}). Its creator fees wait safely in the vault's address; finish it from the token page.`); }
      }
      if (payNative) try { localStorage.removeItem(ckey); } catch {}
      await writeMetadataCache(metadataKey(this.deployment.programId,mint.publicKey.toBase58()),published.metadata??metadata);
      return { hash: signature, token: mint.publicKey.toBase58(), metadataPublished: withMetadata, metadataStorage: published.storage,
        message: `Your token is live on ${this.net.name}.${vanityNote} ${!withMetadata ? 'Its details are saved in this browser (this network\'s program does not write token metadata yet).' : published.storage === 'public-ipfs' ? 'Its details are pinned to public IPFS and written into immutable token metadata.' : 'Its details are hosted by Elpida and written into immutable token metadata; public IPFS pinning is not configured.'}` };
    }
    // Creator vault allocation row: the allocated wallet initiates the claim in Elpida.
    if (action === 'creator-row-claim') {
      const mint = new web3.PublicKey(String(body.token)), v = this.client.decodeCreatorVault((await this.connection.getAccountInfo(this.client.creatorVaultFor(mint)))?.data);
      const row = v?.rows.find(r => r.index === Number(body.row));
      if (!row) throw new Error('That allocation was not found.');
      if (!row.wallet) throw new Error('This share is held until its owner verifies the X account or website.');
      if (!this.publicKey || !row.wallet.equals(this.publicKey)) throw new Error('Connect the allocated wallet to claim this share.');
      const quoteProgram = (await this.connection.getAccountInfo(v.quoteMint))?.owner ?? new web3.PublicKey(this.client.tokenProgram);
      // Fees still in the pool are paid into the vault first, so the row gets everything it is owed so far.
      const { pool } = await this.freshPool(body.token), config = this.configOf(pool), refs = config ? this.refsOf(config) : null;
      const collect = refs && pool.v2 && v2Owed(pool.v2).some(x => x > 0n) ? [this.client.withdrawV2Fees({ payer: this.publicKey, config: refs, mint, reward: pool.reward })] : [];
      const signature = await this.sendInstructions([this.client.computeBudget(), ...collect, this.client.claimCreatorRow({ payer: this.publicKey, mint, quoteMint: v.quoteMint, quoteProgram, row: row.index, wallet: row.wallet })], [], 'Confirm the payout in your wallet…');
      return { hash: signature, message: `Paid to ${row.wallet.toBase58().slice(0, 4)}…${row.wallet.toBase58().slice(-4)}.` };
    }
    const { mint, pool } = await this.freshPool(body.token);
    config = this.configOf(pool);
    if (!config) throw new Error('This token uses an unknown configuration.');
    d = config.quoteDecimals; refs = this.refsOf(config);
    if (action === 'reopen') {
      // D7 escape hatch: permissionless once a completed curve has waited 24 h without migrating.
      if (pool.status !== STATUS_GRADUATED) throw new Error('Only a completed curve that has not migrated can be reopened.');
      const signature = await this.sendInstructions([this.client.reopenCurve({ mint })], [], 'Confirm reopening the curve for trading in your wallet…');
      return { hash: signature, message: 'The curve is trading again. Holders can sell, and it graduates again once complete.' };
    }
    if (action === 'graduate') {
      const dex = this.venueOf(config);
      if (pool.status === STATUS_LOCKED || config.lockedPool) throw new Error(`This token trades in its ${LOCKED_POOL_VENUE}, opened when the curve completed. Nothing to migrate.`);
      if (pool.status === STATUS_MIGRATED) throw new Error(`This token already trades on ${(await this.dexStateOf(pool).catch(() => null))?.venue ?? dex}.`);
      if (pool.status !== STATUS_GRADUATED) throw new Error('The curve is not complete yet.');
      const lent = this.migrationAdvance(config);
      if (BigInt(await this.connection.getBalance(this.publicKey)) < lent + 10_000_000n) throw new Error(`Migrating needs about ${formatAmount(lent + 10_000_000n, 9)} SOL in your wallet for the moment. Add SOL and try again. Nothing was sent.`);
      const signature = await this.sendInstructions([this.client.computeBudget(config.wsol ? RAYDIUM_MIGRATE_COMPUTE_UNITS : MIGRATE_COMPUTE_UNITS), this.migrateIx(config, refs, mint)], [],
        config.wsol ? 'Confirm the Raydium migration in your wallet (you lend about 0.19 SOL for Raydium\'s fee and rent; the raised SOL repays all of it in the same transaction)…'
          : 'Confirm the PumpSwap migration in your wallet (you advance about 0.05 SOL of pool rent; the unused part comes straight back)…');
      return { hash: signature, message: `Migrated to ${dex}. The liquidity is locked for good; LP trading fees can be harvested from Rewards.` };
    }
    if (action === 'withdraw') {
      if (pool.v2 && (!this.publicKey || !pool.reward.equals(this.publicKey))) throw new Error('Connect the allocated wallet to claim this share.');
      // Curve fees and PumpSwap LP fee growth. When both are due they go in ONE transaction if it
      // fits and simulates; otherwise two, exactly as before. The check signs nothing.
      const hashes = [];
      // ELPIDA V2 pools: the five-way ledger (withdraw_v2_fees) and the V2 harvest (token side burned, SOL side shared).
      const v2 = !!pool.v2, v2Due = v2 && v2Owed(pool.v2).some(x => x > 0n);
      const curveFees = v2 ? (v2Due ? [this.client.withdrawV2Fees({ payer: this.publicKey, config: refs, mint, reward: pool.reward })] : [])
        : pool.protocolFees + pool.creatorFees > 0n ? [this.client.withdrawFees({ payer: this.publicKey, config: refs, mint, reward: pool.reward })] : [];
      let harvest = [], venue = 'PumpSwap';
      if (pool.status === STATUS_MIGRATED) {
        const [state] = (await this.pumpStates([pool])).values();
        venue = state?.venue ?? venue;
        const raydium = venue === 'Raydium';
        if (state?.harvestable > 0n) harvest = raydium ? this.client.harvestRaydiumFees({ payer: this.publicKey, config: refs, mint, reward: pool.reward, v2 }) : this.client.harvestLpFees({ payer: this.publicKey, config: refs, mint, reward: pool.reward, v2 });
        // Partner pools on Raydium: spend queued SOL (and what this harvest queues) on a buyback and burn, capped at 1% of depth.
        const queued = !v2 && state ? state.migration.pendingBuyback + (harvest.length ? withdrawOut(state.harvestable, state.state).quote * BigInt(pool.buybackBps) / 10_000n : 0n) : 0n;
        if (!v2 && raydium && raydiumBuybackAmount(queued, state.state.quote) > 0n) harvest = [...harvest, this.client.raydiumBuyback({ mint })];
      }
      const combined = curveFees.length && harvest.length ? [this.client.computeBudget(HARVEST_COMPUTE_UNITS + 100_000), ...curveFees, ...harvest] : null;
      if (combined && await this.fitsOneTransaction(combined)) {
        hashes.push(await this.sendInstructions(combined, [], `Confirm the curve fee distribution and ${venue} LP fee harvest (one transaction) in your wallet…`));
      } else {
        if (curveFees.length) hashes.push(await this.sendInstructions(curveFees, [], 'Confirm curve fee distribution in your wallet…'));
        if (harvest.length) hashes.push(await this.sendInstructions([this.client.computeBudget(HARVEST_COMPUTE_UNITS), ...harvest], [], `Confirm the ${venue} LP fee harvest in your wallet…`));
      }
      if (!hashes.length) throw new Error(`Nothing to distribute yet. LP fees become harvestable once ${venue} trading has earned at least 0.01% of the locked position.`);
      return { hash: hashes.at(-1), message: 'Fees claimed. Your creator share was paid to your reward wallet.' };
    }
    if (pool.status === STATUS_MIGRATED) {
      const dex = await this.dexStateOf(pool);
      return dex.venue === 'Raydium' ? this.raydiumTrade({ pool, config, action, body, state: dex }) : this.pumpSwapTrade({ pool, config, action, body });
    }
    const percent = Number(body.slippage);
    if (!Number.isFinite(percent) || percent < 0.1 || percent > 5) throw new Error('Slippage must be between 0.1% and 5%.');
    const bps = BigInt(Math.round(percent * 100));
    let instruction;
    if (pool.status === STATUS_GRADUATED) throw new Error(`This curve is complete. Migrate it to ${this.venueOf(config)} to continue trading.`);
    const feeBps = tradeFeeBps(config, pool, chainNow());
    if (action === 'buy') {
      const grossIn = parseAmount(body.amount, d);
      const q = quoteBuy(pool, grossIn, feeBps, ownFeeBps(config, pool));
      const held = await this.quoteBalance(this.publicKey, config);
      if (held < q.gross + (config.wsol ? 5_000_000n : 0n)) throw new Error(`Not enough ${config.symbol} on ${this.net.name}.${config.test ? ' It is a test asset with no value; pay in SOL instead from the currency menu where offered.' : config.wsol ? ' Get devnet SOL at faucet.solana.com.' : ''}`);
      // Only what the trade actually charges is wrapped; a partial final fill leaves the rest unspent.
      const wrap = await this.wrapFor(config, q.gross), buyIx = this.client.buy({ buyer: this.publicKey, config: refs, mint, grossIn: q.gross, minTokensOut: q.tokens * (10000n - bps) / 10000n });
      // A locked-pool pair opens its pool inside the completing buy itself: nothing to migrate.
      if (q.graduates && !config.lockedPool) return this.completeAndMigrate({ config, refs, mint, wrap, buyIx, spend: q.gross, symbol: pool.symbol });
      instruction = [...wrap, buyIx];
    } else if (action === 'sell') {
      const tokensIn = parseAmount(body.amount, TOKEN_DECIMALS);
      const q = quoteSell(pool, tokensIn, feeBps, ownFeeBps(config, pool));
      instruction = [this.client.sell({ seller: this.publicKey, config: refs, mint, tokensIn, minQuoteOut: q.net * (10000n - bps) / 10000n })];
    } else throw new Error('Unknown action.');
    // SOL pairs: close the wrapped-SOL account afterwards so proceeds and change arrive as plain SOL.
    const signature = await this.sendInstructions([...instruction, ...(config.wsol ? [this.client.unwrapSol(this.publicKey)] : [])], [], 'Confirm the trade in your wallet…');
    return { hash: signature, message: `Trade confirmed on ${this.net.name}.` };
  }
}
