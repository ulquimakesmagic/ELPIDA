// Solana launches and trades through Raydium LaunchLab, with Elpida as the platform (Malik, 15 December 2026).
// SolanaWallet (solana-wallet.mjs) calls these when the network has a LaunchLab record (`net.launchlab`, from
// deployments/solana-<cluster>-launchlab.json). Tokens on Elpida's platform are listed, quoted, launched, bought and
// sold here; curves graduate into a Raydium CPMM pool by themselves, and a graduated token trades on Raydium.
// Pairs (16 December 2026): SOL, or USDC where the platform record lists Raydium's USDC global config. A USDC token is
// bought and sold in USDC (no wrapping); its launch fee is still paid in SOL, like every LaunchLab launch.
import { createLaunchLab, TOKEN_PROGRAM, decodeTokenMetadata, initialReserves, quoteBuy, quoteSell, elpidaCurve, curveMarketCaps, curveProblems, launchlabQuotes, ELPIDA_PRESETS, STATUS, TOKEN_DECIMALS, TOKEN_SUPPLY, WSOL_MINT, LAUNCH_COMPUTE_UNITS, TRADE_COMPUTE_UNITS, FEE_DENOM } from '/launchlab.mjs';
import { stockMintCheck } from '/stock-quotes.mjs';
import { splitFromRecipients, singleWallet } from '/creator-split-doc.mjs';
import { createCpmm, decodeCpmmPool, decodeCpmmConfig, cpmmReserves, cpmmQuoteIn, swapEnabled } from '/cpmm.mjs';
import { parseAmount, formatAmount, parsePriceUpdate, SOL_USD_PRICE_ACCOUNT, SOL_USD_FEED_ID, PYTH_RECEIVER } from '/elpida-solana.mjs';
import { swapTransactionProblems } from './solana-swap-check.mjs';

const SOL_DECIMALS = 9;
/** SOL kept back for fees and new accounts when a whole balance is spent. */
const GAS_RESERVE = 10_000_000n;
const PRICE_MAX_AGE = 120, PRICE_MAX_CONF_BPS = 200;
const nowSeconds = () => Date.now() / 1000;
const chunks = (list, size) => Array.from({ length: Math.ceil(list.length / size) }, (_, i) => list.slice(i * size, i * size + size));

/** Reads Elpida's platform and its quote assets' global configs once per wallet; null when the network has no LaunchLab record. */
export async function launchlabSetup(w, web3) {
  if (w._ll) return w._ll;
  const rec = w.net?.launchlab;
  if (!rec) return null;
  const ll = createLaunchLab(web3, { cluster: w.net.mainnet ? 'mainnet' : 'devnet', programId: rec.programId });
  const platformId = new web3.PublicKey(rec.platformId);
  const listed = launchlabQuotes(rec, w.net.mainnet ? 'mainnet' : 'devnet');
  const [platformInfo, ...configInfos] = await w.connection.getMultipleAccountsInfo([platformId, ...listed.map(q => new web3.PublicKey(q.configId))]);
  if (!platformInfo?.owner.equals(ll.programId) || !configInfos[0]?.owner.equals(ll.programId)) throw new Error(`Elpida's Raydium LaunchLab platform could not be read on ${w.net.name}. Refresh and try again.`);
  const platform = ll.decodePlatformConfig(platformInfo.data);
  // A quote whose config cannot be read is left out (SOL is always first and required above).
  const quotes = listed.map((q, i) => (configInfos[i]?.owner.equals(ll.programId) ? (() => {
    const config = ll.decodeGlobalConfig(configInfos[i].data);
    return { ...q, configKey: new web3.PublicKey(q.configId), config,
      rates: { protocolFeeRate: config.tradeFeeRate, platformFeeRate: platform.feeRate, creatorFeeRate: platform.creatorFeeRate, shareFeeRate: 0n } };
  })() : null)).filter(Boolean);
  const sol = quotes[0];
  w._ll = { ll, rec, platformId, configId: sol.configKey, platform, config: sol.config, quotes, pools: new Map(), rates: sol.rates };
  await refreshStocks(w, web3, w._ll).catch(() => {});
  return w._ll;
}

/**
 * Tokenized stock quotes (Ondo's and xStocks' Token-2022 mints): read each mint and its dollar price again. A stock is usable only
 * with no mint problems (paused, hook, frozen accounts, unreviewed extension) and a fresh Ondo feed price; otherwise
 * `q.problems` says why and its pair stays off. `only` limits the read to one quote (before a launch or a trade).
 */
export async function refreshStocks(w, web3, s, only = null) {
  const stocks = s.quotes.filter(q => q.stock && (!only || q === only));
  if (!stocks.length) return s;
  const [infos, prices] = await Promise.all([w.connection.getMultipleAccountsInfo(stocks.map(q => new web3.PublicKey(q.mint))),
    typeof fetch === 'function' ? fetch('/api/solana-stock-prices', { cache: 'no-store' }).then(r => (r.ok ? r.json() : {})).catch(() => ({})) : {}]);
  stocks.forEach((q, i) => {
    const check = infos[i] ? stockMintCheck(infos[i].data, infos[i].owner.toBase58(), undefined, q.issuer) : { problems: ['mint account not found'], multiplier: null };
    const p = prices?.[q.mint], age = nowSeconds() - Number(p?.updatedAt);
    const fresh = p?.status === 'fresh' && Number(p.usd) > 0 && age <= Number(p.maxAge ?? 0);
    Object.assign(q, { problems: [...check.problems, ...(fresh ? [] : ['no fresh price'])], multiplier: check.multiplier,
      usd: fresh ? Number(p.usd) : null, priceRef: fresh ? { symbol: q.symbol, usd: Number(p.usd), status: 'fresh', source: p.source, updatedAt: Number(p.updatedAt), maxAge: Number(p.maxAge) } : null });
  });
  return s;
}
/** A quote's dollar price: SOL's from `solUsd`, USDC $1, a stock's from its Ondo feed (null when not fresh). */
export const quoteUsdOf = (q, solUsd) => (q.wsol ? solUsd : q.stock ? q.usd ?? null : 1);
/** Why a stock quote cannot be used right now, as a sentence; '' when it can (or it is not a stock). */
const stockBlocked = q => (q?.stock && q.problems?.length ? `${q.symbol} pairs are paused: ${q.problems.join(', ')}.` : '');
/** A quote asset by symbol or mint ('SOL' when not given). */
export const quoteOf = (s, key = 'SOL') => s.quotes.find(q => q.symbol === key || q.mint === String(key) || q.pair === key) ?? null;

/** Total trading fee in basis points (Raydium + Elpida + creator). */
export const feeBpsOf = rates => Number((rates.protocolFeeRate + rates.platformFeeRate + rates.creatorFeeRate) * 10_000n / FEE_DENOM);

/** Pyth SOL/USD read straight from its on-chain price account, checked for feed, age and confidence. */
export async function launchlabPrice(w, web3) {
  const onChain = await pythPrice(w, web3).catch(() => ({ status: 'unavailable', source: 'Pyth SOL/USD (on-chain)' }));
  if (onChain.status === 'fresh') return onChain;
  // LaunchLab checks no price on chain: the price only sizes the curve and the launch fee. When Pyth's on-chain SOL/USD
  // account goes stale (devnet's stopped updating on 15 December 2026), the server's fresh reference price is used.
  const ref = await serverPrice(w);
  return ref ?? onChain;
}

async function pythPrice(w, web3) {
  const info = await w.connection.getAccountInfo(new web3.PublicKey(SOL_USD_PRICE_ACCOUNT));
  const o = info?.owner.toBase58() === PYTH_RECEIVER ? parsePriceUpdate(info.data) : null;
  if (!o || o.feedId !== SOL_USD_FEED_ID) return { status: 'unavailable', source: 'Pyth SOL/USD (on-chain)' };
  const usd = Number(o.price) * 10 ** o.exponent, age = nowSeconds() - o.publishTime;
  const fresh = age <= PRICE_MAX_AGE && Number(o.conf) * 10_000 <= Number(o.price) * PRICE_MAX_CONF_BPS;
  return { symbol: 'SOL', usd, updatedAt: o.publishTime, source: 'Pyth SOL/USD (verified on-chain)', maxAge: PRICE_MAX_AGE, status: fresh ? 'fresh' : 'stale' };
}

/** The server's SOL/USD reference price for this network (/api/prices), when fresh; otherwise null. */
async function serverPrice(w) {
  if (typeof fetch !== 'function' || !w.net?.key) return null;
  const all = await fetch('/api/prices', { cache: 'no-store' }).then(r => (r.ok ? r.json() : null)).catch(() => null);
  const p = all?.[w.net.key];
  const usd = Number(p?.usd), updatedAt = Number(p?.updatedAt), maxAge = Number(p?.maxAge ?? 180);
  if (p?.status !== 'fresh' || !(usd > 0) || !(nowSeconds() - updatedAt <= maxAge)) return null;
  return { symbol: 'SOL', usd, updatedAt, source: `${p.source ?? 'Reference'} SOL/USD via Elpida (Pyth on-chain is stale)`, maxAge, status: 'fresh', fallback: true };
}

/** Quote per whole token, from a pool's reserves (SOL pools: 9 quote decimals, 6 token decimals). */
const priceOf = (pool, quoteDecimals = SOL_DECIMALS) => {
  const a = Number(BigInt(pool.virtualA) - BigInt(pool.realA)), b = Number(BigInt(pool.virtualB) + BigInt(pool.realB));
  return b / a * 10 ** (TOKEN_DECIMALS - quoteDecimals);
};
export const raydiumSwapUrl = (mint, q = null) => `https://raydium.io/swap/?inputMint=${!q || q.wsol ? 'sol' : q.mint}&outputMint=${mint}`;
export const raydiumLaunchUrl = mint => `https://raydium.io/launchpad/token/?mint=${mint}`;

/** One site token from a LaunchLab pool (`quote`: its pool's quote asset; SOL when not given). */
export function tokenFromPool({ pool, poolId, meta, balance = 0n, rates, price, addressUrl = a => a, quote = null }) {
  const q = quote ?? { symbol: 'SOL', pair: 'native', mint: WSOL_MINT, decimals: SOL_DECIMALS, wsol: true }, D = q.decimals;
  const address = pool.mintA.toBase58(), spot = priceOf(pool, D);
  // USDC is priced at $1; SOL at the SOL/USD price.
  const usdReference = q.wsol ? price : q.stock ? q.priceRef ?? { symbol: q.symbol, status: 'unavailable', source: `${q.symbol} Ondo price feed` }
    : { symbol: 'USDC', usd: 1, status: 'fresh', source: 'USDC', updatedAt: Math.floor(nowSeconds()) };
  const complete = pool.status !== STATUS.fund, graduated = pool.status === STATUS.trade;
  const remainingBuy = complete ? 0n : quoteBuy(pool, 2n ** 63n, rates).amountB;
  return {
    address, pool: poolId.toBase58(), name: meta?.name || address.slice(0, 6), symbol: meta?.symbol || '???', creator: pool.creator.toBase58(), reward: pool.creator.toBase58(),
    created: null, metadata: meta?.uri ? { uri: meta.uri } : {}, pair: q.pair, url: addressUrl(address), decimals: TOKEN_DECIMALS, quoteSymbol: q.symbol, quoteDecimals: D, quoteAddress: q.mint,
    launchlab: true, dex: 'Raydium', venue: graduated ? 'Raydium' : 'Raydium LaunchLab', usdReference, ...(q.stock ? { stock: { provider: q.stock.provider ?? 'Ondo', symbol: q.symbol, real: true,
      ...(q.priceRef ? { price: q.priceRef.usd, updatedAt: q.priceRef.updatedAt, maxAge: q.priceRef.maxAge } : {}) } } : {}),
    reserve: formatAmount(pool.realB, D), sold: formatAmount(pool.realA, TOKEN_DECIMALS), circulatingSupply: formatAmount(pool.realA, TOKEN_DECIMALS),
    saleCap: formatAmount(pool.totalSellA, TOKEN_DECIMALS), supply: formatAmount(pool.supply ?? TOKEN_SUPPLY, TOKEN_DECIMALS), balance: formatAmount(balance, TOKEN_DECIMALS),
    spotPrice: spot, marketCap: spot * Number(pool.supply ?? TOKEN_SUPPLY) / 10 ** TOKEN_DECIMALS,
    progress: graduated ? 1 : Math.min(1, Number(pool.realB) / Number(pool.totalFundRaisingB)), remainingBuy: formatAmount(remainingBuy, D),
    feeBps: feeBpsOf(rates), antiSnipeActive: false, complete, graduated, migrationPending: pool.status === STATUS.migrate,
    raised: formatAmount(pool.realB, D), raiseTarget: formatAmount(pool.totalFundRaisingB, D),
    creatorFees: '0', protocolFees: formatAmount(pool.platformFee, D), liquidityLocked: true,
    ...(graduated ? { dexUrl: raydiumSwapUrl(address, q) } : {}),
  };
}

/** Every token on Elpida's platform, newest pools first as the RPC returns them. */
export async function launchlabTokens(w, web3, { readOnly = false } = {}) {
  const s = await launchlabSetup(w, web3);
  if (!s) return [];
  const [accounts, unlisted] = await Promise.all([w.connection.getProgramAccounts(s.ll.programId, { filters: s.ll.poolFilters(s.platformId) }), unlistedLaunches(w)]);
  const pools = accounts.map(({ pubkey, account }) => ({ pubkey, pool: s.ll.decodePool(account.data) }))
    .map(x => ({ ...x, quote: quoteOf(s, x.pool.mintB.toBase58()) }))
    .filter(({ pool, quote }) => quote && pool.platformId.equals(s.platformId) && !unlisted.has(pool.mintA.toBase58()));
  const many = async keys => (await Promise.all(chunks(keys, 100).map(c => w.connection.getMultipleAccountsInfo(c)))).flat();
  const metas = pools.length ? await many(pools.map(({ pool }) => s.ll.metadata(pool.mintA))) : [];
  const owned = !readOnly && w.publicKey && pools.length ? await many(pools.map(({ pool }) => s.ll.ata(w.publicKey, pool.mintA))) : [];
  const price = w.price?.usd ? w.price : await launchlabPrice(w, web3).catch(() => null);
  s.pools.clear();
  const tokens = pools.map(({ pubkey, pool, quote }, i) => {
    s.pools.set(pool.mintA.toBase58(), { poolId: pubkey, pool, quote });
    const data = owned[i]?.data, balance = data && data.length >= 72 ? new DataView(data.buffer, data.byteOffset).getBigUint64(64, true) : 0n;
    return tokenFromPool({ pool, poolId: pubkey, meta: metas[i] ? decodeTokenMetadata(metas[i].data) : null, balance, rates: quote.rates, price, quote, addressUrl: a => w.addressUrl?.(a) ?? a });
  });
  await Promise.all(tokens.map(async t => { const details = await tokenDetails(w, t.metadata?.uri); if (details) t.metadata = { ...details, uri: t.metadata.uri }; }));
  // Graduated tokens (16 Dec 2026): price, market cap and liquidity from their Raydium CPMM pool, not the closed curve.
  await Promise.all(pools.map(async ({ pool, quote }, i) => {
    if (pool.status !== STATUS.trade) return;
    const g = await graduatedPool(w, web3, s, pool, quote).catch(() => null);
    if (g) Object.assign(tokens[i], cpmmMarket(g, quote));
  }));
  return tokens;
}

/** A graduated token's price (quote per whole token), market cap and liquidity from its CPMM reserves. */
export function cpmmMarket(g, quote) {
  const [rq, rt] = g.quoteIsToken0 ? [g.reserve0, g.reserve1] : [g.reserve1, g.reserve0];
  if (rt <= 0n) return {};
  const spotPrice = Number(rq) / Number(rt) * 10 ** (TOKEN_DECIMALS - quote.decimals);
  return { spotPrice, marketCap: spotPrice * Number(TOKEN_SUPPLY) / 10 ** TOKEN_DECIMALS, reserve: formatAmount(rq, quote.decimals), dexPool: g.poolId.toBase58(), venue: 'Raydium CPMM' };
}

/** Launches the server's index leaves out of the listings (no launch fee paid); empty when it can't say. */
async function unlistedLaunches(w) {
  if (typeof fetch !== 'function' || !w.net?.launchlab?.launchFee) return new Set();
  const list = await fetch(`/api/public/launchlab/unlisted?network=${encodeURIComponent(w.net.key)}`).then(r => (r.ok ? r.json() : [])).catch(() => []);
  return new Set(Array.isArray(list) ? list : []);
}

/** The token's details (logo, banner, description, links) from its metadata URI, through the server; cached per wallet. */
async function tokenDetails(w, uri) {
  if (!/^ipfs:\/\//.test(uri ?? '') || typeof fetch !== 'function') return null;
  w._llDetails ??= new Map();
  if (!w._llDetails.has(uri)) w._llDetails.set(uri, fetch(`/api/metadata/resolve?uri=${encodeURIComponent(uri)}`).then(r => (r.ok ? r.json() : null)).catch(() => null));
  const details = await w._llDetails.get(uri);
  if (!details) w._llDetails.delete(uri);
  return details;
}

export const isLaunchlabToken = (w, token) => !!w._ll?.pools.has(String(token));
/** Whether `token` is on Elpida's LaunchLab platform (asks the chain when it was not listed yet). */
export async function launchlabHas(w, web3, token) {
  if (!w.net?.launchlab || !token) return false;
  if (isLaunchlabToken(w, token)) return true;
  try { await freshPool(w, web3, token); return true; } catch { return false; }
}

async function freshPool(w, web3, token) {
  const s = await launchlabSetup(w, web3);
  const known = s.pools.get(String(token));
  // Not listed yet: its pool is the SOL or the USDC one (only one exists).
  const ids = known ? [known.poolId] : s.quotes.map(q => s.ll.pool(new web3.PublicKey(token), q.mint));
  const infos = await w.connection.getMultipleAccountsInfo(ids);
  const at = infos.findIndex(i => i?.owner.equals(s.ll.programId));
  if (at < 0) throw new Error('Token not found. Refresh the launchpad.');
  const poolId = ids[at], pool = s.ll.decodePool(infos[at].data), quote = quoteOf(s, pool.mintB.toBase58());
  if (!pool.platformId.equals(s.platformId) || !quote) throw new Error('This token was not launched on Elpida.');
  s.pools.set(String(token), { poolId, pool, quote });
  return { s, poolId, pool, quote };
}

/** The wallet's balance of a quote asset (SOL: lamports; USDC: its token account). */
async function quoteHeld(w, s, q) {
  if (q.wsol) return BigInt(await w.connection.getBalance(w.publicKey));
  const info = await w.connection.getAccountInfo(s.ll.ata(w.publicKey, q.mint, q.tokenProgram ?? TOKEN_PROGRAM));
  return info?.data && info.data.length >= 72 ? new DataView(info.data.buffer, info.data.byteOffset).getBigUint64(64, true) : 0n;
}
/** Balances of the platform's non-SOL quote assets, keyed by mint and by the launch form's asset id. */
export async function launchlabQuoteBalances(w, web3) {
  const s = await launchlabSetup(w, web3), out = {};
  if (!s || !w.publicKey) return out;
  for (const q of s.quotes.filter(q => !q.wsol)) { const v = formatAmount(await quoteHeld(w, s, q), q.decimals); out[q.mint] = v; out[`launchlab-${q.symbol.toLowerCase()}`] = v; }
  return out;
}

const slippageBps = body => {
  const percent = Number(body?.slippage ?? 1);
  if (!Number.isFinite(percent) || percent < 0.1 || percent > 5) throw new Error('Slippage must be between 0.1% and 5%.');
  return BigInt(Math.round(percent * 100));
};

/** A buy or sell quote on the curve, in the site's quote shape. */
export async function launchlabQuote(w, web3, { token, side, amount }) {
  const { s, pool, quote } = await freshPool(w, web3, token), D = quote.decimals, rates = quote.rates;
  if (pool.status === STATUS.trade) {
    // Graduated (16 Dec 2026): quoted on its Raydium CPMM pool, as the program computes the swap.
    const g = await graduatedPool(w, web3, s, pool, quote);
    if (!g) return { out: '0', fee: '0', venue: 'Raydium', graduated: true, dexUrl: raydiumSwapUrl(token, quote), feeBps: feeBpsOf(rates) };
    const buy = side === 'buy', amountIn = parseAmount(amount, buy ? D : TOKEN_DECIMALS);
    const q = cpmmQuoteIn({ ...g, amountIn, zeroForOne: buy === g.quoteIsToken0 });
    // The fee in the quote asset: Raydium's pool fee (and its creator fee) at the pool's rate.
    const feeQuote = buy ? amountIn * BigInt(q.feeBps) / 10_000n : q.amountOut * BigInt(q.feeBps) / BigInt(10_000 - q.feeBps);
    return { out: formatAmount(q.amountOut, buy ? TOKEN_DECIMALS : D), fee: formatAmount(feeQuote, D),
      venue: 'Raydium CPMM', graduated: true, feeBps: q.feeBps, antiSnipeActive: false, ...(buy ? { spend: amount } : {}) };
  }
  if (pool.status !== STATUS.fund) return { out: '0', fee: '0', venue: 'Raydium', graduated: true, dexUrl: raydiumSwapUrl(token, quote), feeBps: feeBpsOf(rates) };
  const feeBps = feeBpsOf(rates);
  if (side === 'buy') {
    const q = quoteBuy(pool, parseAmount(amount, D), rates);
    const fee = q.fees.platformFee + q.fees.creatorFee + q.fees.protocolFee + q.fees.shareFee;
    return { out: formatAmount(q.amountA, TOKEN_DECIMALS), fee: formatAmount(fee, D), spend: formatAmount(q.amountB, D), completesCurve: q.capped || q.amountA === pool.totalSellA - pool.realA, feeBps, antiSnipeActive: false };
  }
  const q = quoteSell(pool, parseAmount(amount, TOKEN_DECIMALS), rates);
  const fee = q.fees.platformFee + q.fees.creatorFee + q.fees.protocolFee + q.fees.shareFee;
  return { out: formatAmount(q.amountB, D), fee: formatAmount(fee, D), feeBps, antiSnipeActive: false };
}

/** Buy or sell on the curve: one transaction, SOL wrapped for the trade and unwrapped after. */
export async function launchlabTrade(w, web3, action, body) {
  const { s, poolId, pool, quote } = await freshPool(w, web3, body.token), D = quote.decimals, rates = quote.rates;
  if (quote.stock) { await refreshStocks(w, web3, s, quote); const blocked = stockBlocked(quote); if (blocked && !quote.problems.every(p => p === 'no fresh price')) throw new Error(`${blocked} Nothing was submitted.`); }
  const program = quote.tokenProgram ?? TOKEN_PROGRAM;
  if (pool.status === STATUS.migrate) throw new Error('This curve is complete and Raydium is moving it into its pool. Trading opens there in a moment.');
  if (pool.status === STATUS.trade) return graduatedTrade(w, web3, s, pool, quote, action, body);
  const bps = slippageBps(body), owner = w.publicKey, symbol = body.symbol ?? 'the token';
  const lamports = BigInt(await w.connection.getBalance(owner)), faucet = w.net.mainnet ? '' : ' Get devnet SOL at faucet.solana.com.';
  let ixs;
  if (action === 'buy') {
    const spend = parseAmount(body.amount, D);
    const q = quoteBuy(pool, spend, rates);
    if (q.amountA <= 0n) throw new Error('This amount is too small to buy any tokens.');
    if (quote.wsol) {
      if (lamports < q.amountB + GAS_RESERVE) throw new Error(`Not enough SOL on ${w.net.name}.${faucet}`);
      ixs = [s.ll.computeBudget(TRADE_COMPUTE_UNITS), ...s.ll.wrapSol(owner, q.amountB), s.ll.createAtaIdempotent(owner, owner, pool.mintA),
        s.ll.buyExactIn({ poolId, poolState: pool, owner, amountB: q.amountB, minAmountA: q.amountA * (10_000n - bps) / 10_000n }), s.ll.unwrapSol(owner)];
    } else {
      if (await quoteHeld(w, s, quote) < q.amountB) throw new Error(`Not enough ${quote.symbol} on ${w.net.name}.`);
      if (lamports < GAS_RESERVE) throw new Error(`Keep a little SOL for network fees on ${w.net.name}.${faucet}`);
      ixs = [s.ll.computeBudget(TRADE_COMPUTE_UNITS), s.ll.createAtaIdempotent(owner, owner, pool.mintA),
        s.ll.buyExactIn({ poolId, poolState: pool, owner, amountB: q.amountB, minAmountA: q.amountA * (10_000n - bps) / 10_000n, quoteTokenProgram: program })];
    }
  } else if (action === 'sell') {
    const tokens = parseAmount(body.amount, TOKEN_DECIMALS);
    const q = quoteSell(pool, tokens, rates);
    if (!quote.wsol && lamports < GAS_RESERVE) throw new Error(`Keep a little SOL for network fees on ${w.net.name}.${faucet}`);
    ixs = [s.ll.computeBudget(TRADE_COMPUTE_UNITS), s.ll.createAtaIdempotent(owner, owner, quote.mint, program),
      s.ll.sellExactIn({ poolId, poolState: pool, owner, amountA: tokens, minAmountB: q.amountB * (10_000n - bps) / 10_000n, quoteTokenProgram: program }), ...(quote.wsol ? [s.ll.unwrapSol(owner)] : [])];
  } else throw new Error('Unknown action.');
  const signature = await w.sendInstructions(ixs, [], 'Confirm the trade in your wallet…');
  return { hash: signature, message: `${action === 'buy' ? 'Bought' : 'Sold'} ${symbol} on ${w.net.name}.` };
}

/**
 * A graduated token's Raydium CPMM pool: the pool at the platform's CPMM config and the two mints, its fee config and
 * reserves (vault balances minus the fees booked on the pool). Null when that pool is not there or cannot trade, so
 * the page links to Raydium instead.
 */
export async function graduatedPool(w, web3, s, pool, quote) {
  if (!s.rec?.cpConfigId) return null;
  const cp = s.cpmm ??= createCpmm(web3, { cluster: w.net.mainnet ? 'mainnet' : 'devnet' });
  const poolId = cp.poolAddress(s.rec.cpConfigId, pool.mintA, quote.mint);
  const [info] = await w.connection.getMultipleAccountsInfo([poolId]);
  const p = info?.owner.equals(cp.programId) ? decodeCpmmPool(info.data, b => new web3.PublicKey(b)) : null;
  if (!p || !swapEnabled(p)) return null;
  const [configInfo, v0, v1] = await w.connection.getMultipleAccountsInfo([p.ammConfig, p.vault0, p.vault1]);
  const config = configInfo?.owner.equals(cp.programId) ? decodeCpmmConfig(configInfo.data) : null;
  const amount = i => (i?.data?.length >= 72 ? new DataView(i.data.buffer, i.data.byteOffset).getBigUint64(64, true) : null);
  if (!config || amount(v0) === null || amount(v1) === null) return null;
  const [reserve0, reserve1] = cpmmReserves(p, amount(v0), amount(v1));
  return { cp, poolId, pool: p, config, reserve0, reserve1, quoteIsToken0: p.mint0.toBase58() === quote.mint };
}

/** Buy or sell a graduated token on its Raydium CPMM pool: one transaction, SOL wrapped for the trade and unwrapped after. */
async function graduatedTrade(w, web3, s, curvePool, quote, action, body) {
  const g = await graduatedPool(w, web3, s, curvePool, quote);
  if (!g) throw new Error(`This token has graduated, and its Raydium pool cannot be read here right now. Trade it on Raydium: ${raydiumSwapUrl(body.token, quote)}`);
  const bps = slippageBps(body), owner = w.publicKey, buy = action === 'buy', D = quote.decimals, symbol = body.symbol ?? 'the token';
  if (!buy && action !== 'sell') throw new Error('Unknown action.');
  const amountIn = parseAmount(body.amount, buy ? D : TOKEN_DECIMALS);
  const q = cpmmQuoteIn({ ...g, amountIn, zeroForOne: buy === g.quoteIsToken0 });
  const minimumOut = q.amountOut * (10_000n - bps) / 10_000n;
  const lamports = BigInt(await w.connection.getBalance(owner)), faucet = w.net.mainnet ? '' : ' Get devnet SOL at faucet.solana.com.';
  const quoteProgram = quote.tokenProgram ?? TOKEN_PROGRAM, tokenProgram = (g.quoteIsToken0 ? g.pool.program1 : g.pool.program0).toBase58();
  const quoteAta = s.ll.ata(owner, quote.mint, quoteProgram), tokenAta = s.ll.ata(owner, curvePool.mintA, tokenProgram);
  if (buy && quote.wsol && lamports < amountIn + GAS_RESERVE) throw new Error(`Not enough SOL on ${w.net.name}.${faucet}`);
  if (buy && !quote.wsol && await quoteHeld(w, s, quote) < amountIn) throw new Error(`Not enough ${quote.symbol} on ${w.net.name}.`);
  if (!quote.wsol && lamports < GAS_RESERVE) throw new Error(`Keep a little SOL for network fees on ${w.net.name}.${faucet}`);
  const swap = g.cp.swapBaseInput({ poolId: g.poolId, pool: g.pool, payer: owner, inputIsToken0: buy === g.quoteIsToken0,
    userInput: buy ? quoteAta : tokenAta, userOutput: buy ? tokenAta : quoteAta, amountIn, minimumOut });
  const ixs = [s.ll.computeBudget(TRADE_COMPUTE_UNITS),
    ...(buy ? [...(quote.wsol ? s.ll.wrapSol(owner, amountIn) : []), s.ll.createAtaIdempotent(owner, owner, curvePool.mintA, tokenProgram)]
      : [s.ll.createAtaIdempotent(owner, owner, quote.mint, quoteProgram)]),
    swap, ...(quote.wsol ? [s.ll.unwrapSol(owner)] : [])];
  const signature = await w.sendInstructions(ixs, [], 'Confirm the trade in your wallet…');
  return { hash: signature, message: `${buy ? 'Bought' : 'Sold'} ${symbol} on its Raydium pool.` };
}

/** Elpida's two launchpads on LaunchLab, priced at the current SOL price. */
/**
 * Elpida's launch fee in lamports at a SOL/USD price (Malik, 15 December 2026: $10, against spam launches and to cover
 * running costs), rounded up and never below the record's floor; 0n without a fee, null without a price.
 */
export function launchFeeLamports(fee, priceUsd) {
  if (!fee?.usd) return 0n;
  if (!(priceUsd > 0)) return null;
  const lamports = BigInt(Math.ceil(fee.usd / priceUsd * 1e9));
  return lamports > BigInt(fee.minLamports ?? 0) ? lamports : BigInt(fee.minLamports ?? 0);
}

/**
 * Elpida's two launchpads on LaunchLab. `curve` and `problems` are the SOL pair's, priced at the SOL price; `byQuote`
 * has each quote asset's (USDC is $1, so its curve needs no price, but the SOL launch fee still does).
 */
export function launchlabTiers(s, priceUsd) {
  return Object.values(ELPIDA_PRESETS).map(p => {
    const short = usd => (usd >= 1000 ? `$${Number((usd / 1000).toFixed(2))}K` : `$${usd}`);
    const fee = launchFeeLamports(s.rec.launchFee, priceUsd);
    const byQuote = Object.fromEntries((s.quotes ?? [{ symbol: 'SOL', wsol: true, decimals: SOL_DECIMALS, config: s.config }]).map(q => {
      const usd = quoteUsdOf(q, priceUsd);
      const curve = usd ? elpidaCurve(p.id, { quoteUsd: usd, quoteDecimals: q.decimals, migrateFee: q.config.migrateFee }) : null;
      return [q.symbol, { curve, problems: [...(curve ? curveProblems(curve, q.config) : [`${q.symbol} price unavailable`]), ...(q.stock && curve ? q.problems ?? [] : [])] }];
    }));
    return { id: p.id, label: p.label, graduationLabel: short(p.graduationMcapUsd), startUsd: p.startMcapUsd, graduationUsd: p.graduationMcapUsd,
      launchFeeUsd: s.rec.launchFee?.usd ?? 0, launchFeeLamports: fee, launchFeeSol: fee === null ? null : Number(fee) / 1e9, curve: byQuote.SOL.curve,
      problems: byQuote.SOL.problems, byQuote };
  });
}

/**
 * Launch on Elpida's platform: the token's details are staged first (as every Elpida launch), then one transaction
 * creates the mint, metadata and curve and, when asked, makes the creator's first buy.
 */
export async function launchlabLaunch(w, web3, body, { publishMetadata }) {
  const s = await launchlabSetup(w, web3);
  if (!s) throw new Error(`Raydium LaunchLab is not set up on ${w.net.name} yet.`);
  const name = String(body.name ?? '').trim(), symbol = String(body.symbol ?? '').trim();
  if (!name || new TextEncoder().encode(name).length > 32 || !/^[A-Za-z0-9]{1,10}$/.test(symbol)) throw new Error('Use a name up to 32 characters and a symbol of 1–10 letters or numbers.');
  const price = await launchlabPrice(w, web3);
  if (price.status !== 'fresh') throw new Error('No fresh SOL/USD price right now (on-chain or from Elpida). Wait a moment and try again. Nothing was submitted.');
  const tier = launchlabTiers(s, price.usd).find(t => t.id === (body.tier ?? 'lowcap'));
  if (!tier) throw new Error('Choose a starting market cap.');
  const quote = body.pair === 'xstock' ? s.quotes.find(q => q.stock && (q.mint === body.quoteAsset || q.symbol === body.quoteAsset)) ?? null : quoteOf(s, body.pair === 'usdc' ? 'USDC' : 'SOL');
  if (!quote) throw new Error(body.pair === 'xstock' ? `That stock pair is not available on ${w.net.name} yet. Choose SOL or USDC.` : `USDC pairs are not available on ${w.net.name} yet. Choose SOL.`);
  if (quote.stock) { await refreshStocks(w, web3, s, quote); if (quote.problems.length) throw new Error(`${stockBlocked(quote)} Nothing was submitted.`); }
  const program = quote.tokenProgram ?? TOKEN_PROGRAM;
  const pick = (quote.stock ? launchlabTiers(s, price.usd).find(t => t.id === tier.id) : tier).byQuote?.[quote.symbol] ?? { curve: tier.curve, problems: tier.problems }, D = quote.decimals;
  if (pick.problems.length) throw new Error(`The ${tier.label} launchpad does not fit Raydium's limits${quote.wsol ? ' at today\'s SOL price' : ''} (${pick.problems.join('; ')}). Nothing was submitted.`);
  let firstBuy = parseAmount(body.firstBuy || '0', D, true);
  if (firstBuy < 0n) throw new Error('Enter zero or a positive creator buy.');
  const owner = w.publicKey;
  const fee = tier.launchFeeLamports ?? 0n, feeUsd = s.rec.launchFee?.usd ?? 0;
  // A stock pair's first buy paid in SOL (19 December 2026): converted through Jupiter first, in its own confirmation.
  const payNative = !!quote.stock && body.firstBuyPayment === 'native' && Number(body.nativeBuy) > 0;
  if (payNative) firstBuy = await convertFirstBuy(w, web3, s, quote, body, fee + 50_000_000n);
  const lamports = BigInt(await w.connection.getBalance(owner));
  if (lamports < (quote.wsol ? firstBuy : 0n) + fee + 50_000_000n) throw new Error(`Not enough SOL on ${w.net.name}: ${fee ? `the $${feeUsd} launch fee (${Number(fee) / 1e9} SOL) and ` : ''}about 0.05 SOL for the new accounts and fees${quote.wsol ? ' on top of your first buy' : ''}.`);
  if (!quote.wsol && firstBuy > 0n && await quoteHeld(w, s, quote) < firstBuy) throw new Error(`You need ${formatAmount(firstBuy, D)} ${quote.symbol} for your first buy.`);
  // The creator split (16 Dec 2026): saved in the token's metadata, whose IPFS address the launch writes on chain. One
  // wallet at 100% that is the creator needs nothing saved: the creator is paid by default.
  let creatorSplit = null;
  if (Array.isArray(body.creatorSplit) && body.creatorSplit.length) {
    creatorSplit = splitFromRecipients(body.creatorSplit, owner.toBase58());
    if (singleWallet(creatorSplit) && creatorSplit.rows[0].target === owner.toBase58()) creatorSplit = null;
  }
  // Share fees with holders (21 Dec 2026): the payout asset and thresholds go into the metadata instead of a split.
  const holderRewards = body.holderRewards && typeof body.holderRewards === 'object' ? body.holderRewards : null;
  const published = await publishMetadata({ name, symbol, ...(holderRewards ? { holderRewards } : creatorSplit ? { creatorSplit } : {}) });
  const mint = web3.Keypair.generate();
  const { instruction, poolId } = s.ll.initializeV2({ payer: owner, creator: owner, quoteMint: quote.mint, quoteTokenProgram: program, configId: quote.configKey ?? s.configId, platformId: s.platformId, mintA: mint.publicKey, name, symbol, uri: published.uri, curve: pick.curve });
  // With a first buy the transaction has eight instructions, whose default budget (200K units each) already covers
  // LAUNCH_COMPUTE_UNITS; leaving the compute budget instruction out keeps room under Solana's 1,232 bytes for the fee.
  const ixs = firstBuy > 0n ? [instruction] : [s.ll.computeBudget(LAUNCH_COMPUTE_UNITS), instruction];
  // The launch fee goes to the treasury in the same transaction: a launch without it is not listed on Elpida.
  if (fee > 0n) ixs.push(web3.SystemProgram.transfer({ fromPubkey: owner, toPubkey: new web3.PublicKey(s.rec.launchFee.treasury), lamports: fee }));
  if (firstBuy > 0n) {
    const { virtualA, virtualB } = initialReserves({ ...pick.curve, migrateFee: quote.config?.migrateFee ?? s.config.migrateFee });
    const fresh = { virtualA, virtualB, realA: 0n, realB: 0n, totalSellA: pick.curve.totalSellA, totalFundRaisingB: pick.curve.totalFundRaisingB, mintA: mint.publicKey,
      mintB: new web3.PublicKey(quote.mint), configId: quote.configKey ?? s.configId, platformId: s.platformId, creator: owner,
      vaultA: s.ll.vault(poolId, mint.publicKey), vaultB: s.ll.vault(poolId, quote.mint) };
    const q = quoteBuy(fresh, firstBuy, quote.rates ?? s.rates);
    ixs.push(...(quote.wsol ? s.ll.wrapSol(owner, q.amountB) : []), s.ll.createAtaIdempotent(owner, owner, mint.publicKey),
      s.ll.buyExactIn({ poolId, poolState: fresh, owner, amountB: q.amountB, minAmountA: q.amountA * 9_950n / 10_000n, quoteTokenProgram: program }), ...(quote.wsol ? [s.ll.unwrapSol(owner)] : []));
  }
  const caps = curveMarketCaps(pick.curve, { migrateFee: quote.config?.migrateFee ?? s.config.migrateFee });
  const startUsd = caps.start / 10 ** D * quoteUsdOf(quote, price.usd);
  const signature = await w.sendInstructions(ixs, [mint], `Confirm your token launch in your wallet (${quote.symbol} pair, starts at about $${Math.round(startUsd).toLocaleString('en-US')}, ${fee ? `$${feeUsd} launch fee` : 'no launch fee'})…`);
  if (payNative) setPendingFirstBuy(w, quote, 0n);
  return { hash: signature, token: mint.publicKey.toBase58(), metadataPublished: true, metadataStorage: published.storage,
    message: `Your token is live on ${w.net.name} through Raydium LaunchLab. It graduates into a Raydium pool at about $${tier.graduationUsd.toLocaleString('en-US')}.` };
}

/**
 * The launch form's stock pairs: Ondo stocks with a Raydium config, a clean mint and a fresh price. Until Raydium
 * makes a config for one, the group explains that (16 December 2026: none yet).
 */
function stockGroup(tier, s, asset) {
  const stocks = (s?.quotes ?? []).filter(q => q.stock);
  if (!stocks.length) return { assets: [], unavailable: 'Tokenized stock pairs are waiting on Raydium: LaunchLab needs a config for each stock before Elpida can pair with it.' };
  const assets = stocks.filter(q => !q.problems?.length && tier.byQuote?.[q.symbol]?.curve && !tier.byQuote[q.symbol].problems.length)
    .map(q => asset(`launchlab-${q.symbol.toLowerCase()}`, q.symbol, q.stock.name, q.decimals, tier.byQuote[q.symbol].curve, q.rates, { address: q.mint, stock: { provider: String(q.stock.provider ?? 'Ondo').toLowerCase() }, usd: q.usd }));
  if (assets.length) return { assets };
  const why = stocks.map(stockBlocked).filter(Boolean)[0];
  return { assets: [], unavailable: why || 'Stock pairs do not fit Raydium\'s limits at today\'s prices.' };
}

/** The launch form's SOL and USDC pairs for a LaunchLab tier: each curve in whole units, for its first-buy estimate. */
export function launchlabPairOptions(tier, rates, s = null) {
  const none = { assets: [], unavailable: 'Raydium LaunchLab launches on Elpida pair with SOL or USDC.' };
  const usdcQuote = s?.quotes?.find(q => q.symbol === 'USDC') ?? null;
  const asset = (id, symbol, name, decimals, curve, r, extra = {}) => {
    const { virtualA, virtualB } = initialReserves(curve);
    return { id, symbol, name, decimals, launchlab: true, feeAmount: String(tier.launchFeeSol ?? 0), feeSymbol: 'SOL', usdPriced: true, ...extra,
      curve: { vq: Number(virtualB) / 10 ** decimals, vt: Number(virtualA) / 10 ** TOKEN_DECIMALS, cap: Number(curve.totalSellA) / 10 ** TOKEN_DECIMALS, feeBps: feeBpsOf(r) } };
  };
  if (!tier?.curve) return { native: { assets: [], unavailable: 'The SOL price is unavailable right now. Refresh in a moment.' }, usdc: none, xstock: none, token: none };
  const usdcCurve = tier.byQuote?.USDC?.curve;
  return {
    native: { assets: [asset('launchlab-sol', 'SOL', 'SOL (wrapped automatically)', SOL_DECIMALS, tier.curve, rates, { wsol: true })] },
    usdc: usdcQuote && usdcCurve && !tier.byQuote.USDC.problems.length
      ? { assets: [asset('launchlab-usdc', 'USDC', 'USDC', usdcQuote.decimals, usdcCurve, usdcQuote.rates, { address: usdcQuote.mint })] }
      : { assets: [], unavailable: 'USDC pairs are not available on this network yet.' },
    xstock: stockGroup(tier, s, asset), token: none,
  };
}

/*
 * Paying or receiving SOL on a token paired with another asset (Malik, 19 December 2026: "be able to choose buying with
 * native sol or tokenized stock ... as it is on evm chains"). SOL is swapped through Jupiter (the server's Solana swap,
 * apps/api/solana-swap.mjs, which holds the key and only builds Jupiter's own router), then the curve or Raydium pool
 * trades in the pair asset, so this takes two wallet confirmations. If the second step stops, the pair asset the first
 * step bought stays in the wallet. Mainnet only: Jupiter has no devnet.
 */
const SOL_MINT = 'So11111111111111111111111111111111111111112';
/** Jupiter's slippage for the SOL leg (1%). */
const ROUTE_SLIPPAGE_BPS = 100n;
const QUOTE_MAX_AGE_MS = 60_000;

async function jupiterOrder(w, { inputMint, outputMint, amount, taker = null }) {
  const q = new URLSearchParams({ inputMint, outputMint, amount: String(amount), slippageBps: String(ROUTE_SLIPPAGE_BPS), ...(taker ? { taker } : {}) });
  const r = await fetch(`/api/public/solana-swap/order?${q}`, { headers: { accept: 'application/json' } });
  let d = {}; try { d = await r.json(); } catch { d = {}; }
  if (!r.ok || !/^\d+$/.test(String(d.outAmount ?? ''))) throw new Error(d.error ?? 'Jupiter could not route this swap right now. Try again shortly.');
  return d;
}
/** The least a Jupiter order delivers: its slippage floor, or its quote when it has none. */
const orderFloor = o => BigInt(/^\d+$/.test(String(o.otherAmountThreshold ?? '')) ? o.otherAmountThreshold : o.outAmount);

/**
 * One Jupiter swap from the wallet: the server builds it with the wallet as taker, the page checks it (only Jupiter and
 * the token programs, paid and signed by the wallet alone) before and after the wallet signs, and the server relays it.
 */
async function jupiterSwap(w, web3, { inputMint, outputMint, amount, minOut = null, message }) {
  const order = await jupiterOrder(w, { inputMint, outputMint, amount, taker: w.address });
  if (!order.transaction || String(order.inAmount) !== String(amount)) throw new Error('Jupiter could not build this swap. Check your balance and try again.');
  if (minOut != null && BigInt(order.outAmount) < minOut) throw new Error('The price moved. Get a fresh quote.');
  w.onProgress?.(message);
  const signedTransaction = await w.signVersioned(order.transaction, bytes => swapTransactionProblems(web3, bytes, w.address));
  w.onProgress?.('Swap submitted. Waiting for it to land…');
  const r = await fetch('/api/solana-swap/execute', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Elpida-Token': w.config?.csrf ?? '' }, body: JSON.stringify({ signedTransaction, requestId: order.requestId }) });
  let d = {}; try { d = await r.json(); } catch { d = {}; }
  if (!r.ok || d.status !== 'Success') throw new Error(d.error ?? 'The swap did not go through. Check your wallet, then try again.');
  return { signature: d.signature };
}

/** A converted first-buy amount kept for the next launch attempt (base units), so a stopped launch never converts twice. */
const pendingKey = (w, quote) => `elpida:launchlab-first-buy:v1:${w.net.key}:${w.address}:${quote.mint}`;
function pendingFirstBuy(w, quote) {
  try { const v = globalThis.localStorage?.getItem(pendingKey(w, quote)); return /^\d+$/.test(String(v ?? '')) && BigInt(v) > 0n ? BigInt(v) : null; } catch { return null; }
}
function setPendingFirstBuy(w, quote, amount) {
  try { if (amount && amount > 0n) globalThis.localStorage?.setItem(pendingKey(w, quote), String(amount)); else globalThis.localStorage?.removeItem(pendingKey(w, quote)); } catch { /* the launch still goes ahead */ }
}
const stockQuoteOf = (s, quoteAsset) => s?.quotes.find(q => q.stock && (q.mint === String(quoteAsset) || `launchlab-${q.symbol.toLowerCase()}` === String(quoteAsset))) ?? null;
const routeAvailable = (w, quote) => {
  if (!w.net?.mainnet) throw new Error(`Paying in SOL routes through Jupiter, which runs on Solana mainnet only. Use ${quote.symbol} on ${w.net?.name ?? 'this network'}.`);
};

/** The launch form's preview of a first buy paid in SOL on a stock pair: what Jupiter delivers now. */
export async function launchlabFirstBuyConversionQuote(w, web3, { quoteAsset, nativeAmount }) {
  const s = await launchlabSetup(w, web3), quote = stockQuoteOf(s, quoteAsset);
  if (!quote) throw new Error('Paying the first purchase in SOL is for stock pairs.');
  routeAvailable(w, quote);
  const pending = w.address ? pendingFirstBuy(w, quote) : null, D = quote.decimals;
  const lamports = parseAmount(String(nativeAmount), SOL_DECIMALS);
  if (lamports <= 0n) throw new Error('Enter a SOL amount.');
  const o = await jupiterOrder(w, { inputMint: SOL_MINT, outputMint: quote.mint, amount: lamports });
  return { output: formatAmount(BigInt(o.outAmount), D), minimum: formatAmount(orderFloor(o), D), symbol: quote.symbol, pending: pending === null ? null : formatAmount(pending, D), via: 'Jupiter' };
}

/**
 * Before a stock-pair launch whose first buy is paid in SOL: swaps the SOL into the stock (or reuses what an earlier,
 * stopped attempt converted) and returns the stock amount to buy with, in base units.
 */
async function convertFirstBuy(w, web3, s, quote, body, solNeeded) {
  const pending = pendingFirstBuy(w, quote);
  if (pending !== null) return pending;
  routeAvailable(w, quote);
  const lamports = parseAmount(String(body.nativeBuy), SOL_DECIMALS);
  if (BigInt(await w.connection.getBalance(w.publicKey)) < lamports + solNeeded) throw new Error(`Not enough SOL on ${w.net.name} for ${body.nativeBuy} SOL to convert, the launch fee and about 0.05 SOL for the new accounts and fees.`);
  const before = await quoteHeld(w, s, quote);
  await jupiterSwap(w, web3, { inputMint: SOL_MINT, outputMint: quote.mint, amount: lamports,
    message: `Convert ${body.nativeBuy} SOL into ${quote.symbol} for your first purchase: confirm the conversion in your wallet…` });
  const got = await settledGain(w, s, quote, before);
  setPendingFirstBuy(w, quote, got);
  return got;
}

/** How much more of the pair asset the wallet holds than `before`, waiting a few seconds for the swap to show. */
async function settledGain(w, s, quote, before) {
  for (let i = 0; i < 10; i++) {
    const now = await quoteHeld(w, s, quote);
    if (now > before) return now - before;
    await new Promise(resolve => setTimeout(resolve, 1_000));
  }
  throw new Error(`The swap went through, but the new ${quote.symbol} has not shown in your wallet yet. Refresh in a moment and trade it in ${quote.symbol}.`);
}

/** The trade bar's SOL route on a token paired with another asset: SOL → pair asset → token, or token → pair asset → SOL. */
export async function launchlabNativeQuote(w, web3, { token, side, amount }) {
  const { pool, quote } = await freshPool(w, web3, token), D = quote.decimals;
  if (quote.wsol) throw new Error('This token already trades in SOL.');
  routeAvailable(w, quote);
  if (pool.status === STATUS.migrate) throw new Error('This curve is complete and Raydium is moving it into its pool. Trading opens there in a moment.');
  if (!['buy', 'sell'].includes(side)) throw new Error('Invalid trade side.');
  if (side === 'buy') {
    const lamports = parseAmount(amount, SOL_DECIMALS);
    if (lamports <= 0n) throw new Error('Enter an amount.');
    const o = await jupiterOrder(w, { inputMint: SOL_MINT, outputMint: quote.mint, amount: lamports });
    const pairAmount = orderFloor(o);
    const q = await launchlabQuote(w, web3, { token, side: 'buy', amount: formatAmount(pairAmount, D) });
    if (!(Number(q.out) > 0)) throw new Error('This amount is too small to buy any tokens.');
    return { token, side, amount, lamports: String(lamports), pairAmount: String(pairAmount), pairSymbol: quote.symbol, minimum: String(parseAmount(q.out, TOKEN_DECIMALS) * 99n / 100n),
      output: q.out, quotedAt: Date.now(), via: 'Jupiter', twoStep: true, launchlab: true };
  }
  const q = await launchlabQuote(w, web3, { token, side: 'sell', amount });
  const pairAmount = parseAmount(q.out, D) * 99n / 100n;
  if (pairAmount <= 0n) throw new Error('This amount is too small to sell.');
  const o = await jupiterOrder(w, { inputMint: quote.mint, outputMint: SOL_MINT, amount: pairAmount });
  return { token, side, amount, pairAmount: String(pairAmount), pairSymbol: quote.symbol, minimum: String(orderFloor(o)), output: formatAmount(BigInt(o.outAmount), SOL_DECIMALS),
    quotedAt: Date.now(), via: 'Jupiter', twoStep: true, launchlab: true };
}

/** Runs the SOL route the trade bar quoted: two confirmations, the Jupiter swap and the trade, in the order of the route. */
export async function launchlabNativeTrade(w, web3, body) {
  if (!Number.isFinite(body.quotedAt) || Date.now() - body.quotedAt > QUOTE_MAX_AGE_MS || body.quotedAt > Date.now()) throw new Error('Quote expired. Get a fresh quote.');
  const { s, pool, quote } = await freshPool(w, web3, body.token), D = quote.decimals, symbol = body.symbol ?? pool.symbol ?? 'the token';
  if (quote.wsol) throw new Error('This token already trades in SOL.');
  routeAvailable(w, quote);
  if (body.side === 'buy') {
    const lamports = BigInt(body.lamports);
    if (BigInt(await w.connection.getBalance(w.publicKey)) < lamports + GAS_RESERVE) throw new Error(`Not enough SOL on ${w.net.name}.`);
    const before = await quoteHeld(w, s, quote);
    await jupiterSwap(w, web3, { inputMint: SOL_MINT, outputMint: quote.mint, amount: lamports, minOut: BigInt(body.pairAmount),
      message: `Step 1 of 2: confirm the swap of ${formatAmount(lamports, SOL_DECIMALS)} SOL into ${quote.symbol} in your wallet…` });
    const got = await settledGain(w, s, quote, before);
    w.onProgress?.(`Step 2 of 2: confirm the buy of ${symbol} with ${formatAmount(got, D)} ${quote.symbol} in your wallet…`);
    try {
      const done = await launchlabTrade(w, web3, 'buy', { token: body.token, amount: formatAmount(got, D), slippage: '1', symbol });
      return { ...done, message: `Bought ${symbol} with SOL, through ${quote.symbol}.` };
    } catch (error) {
      throw new Error(`Your SOL became ${formatAmount(got, D)} ${quote.symbol}, which stays in your wallet, but the buy did not go through: ${error.message}`);
    }
  }
  if (body.side !== 'sell') throw new Error('Invalid trade side.');
  const before = await quoteHeld(w, s, quote);
  w.onProgress?.(`Step 1 of 2: confirm the sale of ${symbol} for ${quote.symbol} in your wallet…`);
  await launchlabTrade(w, web3, 'sell', { token: body.token, amount: body.amount, slippage: '1', symbol });
  const got = await settledGain(w, s, quote, before);
  // The SOL floor the visitor saw, scaled to what the sale actually returned.
  const quoted = BigInt(body.pairAmount), floor = BigInt(body.minimum);
  const minOut = got >= quoted ? floor : floor * got / quoted;
  try {
    const done = await jupiterSwap(w, web3, { inputMint: quote.mint, outputMint: SOL_MINT, amount: got, minOut,
      message: `Step 2 of 2: confirm the swap of ${formatAmount(got, D)} ${quote.symbol} into SOL in your wallet…` });
    return { hash: done.signature, message: `Sold ${symbol} for SOL, through ${quote.symbol}.` };
  } catch (error) {
    throw new Error(`You sold ${symbol} for ${formatAmount(got, D)} ${quote.symbol}, which stays in your wallet, but the swap into SOL did not go through: ${error.message}`);
  }
}
