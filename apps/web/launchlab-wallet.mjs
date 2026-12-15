// Solana launches and trades through Raydium LaunchLab, with Elpida as the platform (Malik, 15 December 2026).
// SolanaWallet (solana-wallet.mjs) calls these when the network has a LaunchLab record (`net.launchlab`, from
// deployments/solana-<cluster>-launchlab.json). Tokens on Elpida's platform are listed, quoted, launched, bought and
// sold here; curves graduate into a Raydium CPMM pool by themselves, and a graduated token trades on Raydium.
import { createLaunchLab, decodeTokenMetadata, initialReserves, quoteBuy, quoteSell, elpidaCurve, curveMarketCaps, curveProblems, ELPIDA_PRESETS, STATUS, TOKEN_DECIMALS, TOKEN_SUPPLY, WSOL_MINT, LAUNCH_COMPUTE_UNITS, TRADE_COMPUTE_UNITS, FEE_DENOM } from '/launchlab.mjs';
import { parseAmount, formatAmount, parsePriceUpdate, SOL_USD_PRICE_ACCOUNT, SOL_USD_FEED_ID, PYTH_RECEIVER } from '/elpida-solana.mjs';

const SOL_DECIMALS = 9;
/** SOL kept back for fees and new accounts when a whole balance is spent. */
const GAS_RESERVE = 10_000_000n;
const PRICE_MAX_AGE = 120, PRICE_MAX_CONF_BPS = 200;
const nowSeconds = () => Date.now() / 1000;
const chunks = (list, size) => Array.from({ length: Math.ceil(list.length / size) }, (_, i) => list.slice(i * size, i * size + size));

/** Reads Elpida's platform and the SOL global config once per wallet; null when the network has no LaunchLab record. */
export async function launchlabSetup(w, web3) {
  if (w._ll) return w._ll;
  const rec = w.net?.launchlab;
  if (!rec) return null;
  const ll = createLaunchLab(web3, { cluster: w.net.mainnet ? 'mainnet' : 'devnet', programId: rec.programId });
  const platformId = new web3.PublicKey(rec.platformId), configId = new web3.PublicKey(rec.globalConfigs.SOL);
  const [platformInfo, configInfo] = await w.connection.getMultipleAccountsInfo([platformId, configId]);
  if (!platformInfo?.owner.equals(ll.programId) || !configInfo?.owner.equals(ll.programId)) throw new Error(`Elpida's Raydium LaunchLab platform could not be read on ${w.net.name}. Refresh and try again.`);
  const platform = ll.decodePlatformConfig(platformInfo.data), config = ll.decodeGlobalConfig(configInfo.data);
  w._ll = { ll, rec, platformId, configId, platform, config, pools: new Map(),
    rates: { protocolFeeRate: config.tradeFeeRate, platformFeeRate: platform.feeRate, creatorFeeRate: platform.creatorFeeRate, shareFeeRate: 0n } };
  return w._ll;
}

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
export const raydiumSwapUrl = mint => `https://raydium.io/swap/?inputMint=sol&outputMint=${mint}`;
export const raydiumLaunchUrl = mint => `https://raydium.io/launchpad/token/?mint=${mint}`;

/** One site token from a LaunchLab pool. */
export function tokenFromPool({ pool, poolId, meta, balance = 0n, rates, price, addressUrl = a => a }) {
  const address = pool.mintA.toBase58(), spot = priceOf(pool);
  const complete = pool.status !== STATUS.fund, graduated = pool.status === STATUS.trade;
  const remainingBuy = complete ? 0n : quoteBuy(pool, 2n ** 63n, rates).amountB;
  return {
    address, pool: poolId.toBase58(), name: meta?.name || address.slice(0, 6), symbol: meta?.symbol || '???', creator: pool.creator.toBase58(), reward: pool.creator.toBase58(),
    created: null, metadata: meta?.uri ? { uri: meta.uri } : {}, pair: 'native', url: addressUrl(address), decimals: TOKEN_DECIMALS, quoteSymbol: 'SOL', quoteDecimals: SOL_DECIMALS,
    launchlab: true, dex: 'Raydium', venue: graduated ? 'Raydium' : 'Raydium LaunchLab', usdReference: price,
    reserve: formatAmount(pool.realB, SOL_DECIMALS), sold: formatAmount(pool.realA, TOKEN_DECIMALS), circulatingSupply: formatAmount(pool.realA, TOKEN_DECIMALS),
    saleCap: formatAmount(pool.totalSellA, TOKEN_DECIMALS), supply: formatAmount(pool.supply ?? TOKEN_SUPPLY, TOKEN_DECIMALS), balance: formatAmount(balance, TOKEN_DECIMALS),
    spotPrice: spot, marketCap: spot * Number(pool.supply ?? TOKEN_SUPPLY) / 10 ** TOKEN_DECIMALS,
    progress: graduated ? 1 : Math.min(1, Number(pool.realB) / Number(pool.totalFundRaisingB)), remainingBuy: formatAmount(remainingBuy, SOL_DECIMALS),
    feeBps: feeBpsOf(rates), antiSnipeActive: false, complete, graduated, migrationPending: pool.status === STATUS.migrate,
    raised: formatAmount(pool.realB, SOL_DECIMALS), raiseTarget: formatAmount(pool.totalFundRaisingB, SOL_DECIMALS),
    creatorFees: '0', protocolFees: formatAmount(pool.platformFee, SOL_DECIMALS), liquidityLocked: true,
    ...(graduated ? { dexUrl: raydiumSwapUrl(address) } : {}),
  };
}

/** Every token on Elpida's platform, newest pools first as the RPC returns them. */
export async function launchlabTokens(w, web3, { readOnly = false } = {}) {
  const s = await launchlabSetup(w, web3);
  if (!s) return [];
  const [accounts, unlisted] = await Promise.all([w.connection.getProgramAccounts(s.ll.programId, { filters: s.ll.poolFilters(s.platformId) }), unlistedLaunches(w)]);
  const pools = accounts.map(({ pubkey, account }) => ({ pubkey, pool: s.ll.decodePool(account.data) }))
    .filter(({ pool }) => pool.mintB.toBase58() === WSOL_MINT && pool.platformId.equals(s.platformId) && !unlisted.has(pool.mintA.toBase58()));
  const many = async keys => (await Promise.all(chunks(keys, 100).map(c => w.connection.getMultipleAccountsInfo(c)))).flat();
  const metas = pools.length ? await many(pools.map(({ pool }) => s.ll.metadata(pool.mintA))) : [];
  const owned = !readOnly && w.publicKey && pools.length ? await many(pools.map(({ pool }) => s.ll.ata(w.publicKey, pool.mintA))) : [];
  const price = w.price?.usd ? w.price : await launchlabPrice(w, web3).catch(() => null);
  s.pools.clear();
  const tokens = pools.map(({ pubkey, pool }, i) => {
    s.pools.set(pool.mintA.toBase58(), { poolId: pubkey, pool });
    const data = owned[i]?.data, balance = data && data.length >= 72 ? new DataView(data.buffer, data.byteOffset).getBigUint64(64, true) : 0n;
    return tokenFromPool({ pool, poolId: pubkey, meta: metas[i] ? decodeTokenMetadata(metas[i].data) : null, balance, rates: s.rates, price, addressUrl: a => w.addressUrl?.(a) ?? a });
  });
  await Promise.all(tokens.map(async t => { const details = await tokenDetails(w, t.metadata?.uri); if (details) t.metadata = { ...details, uri: t.metadata.uri }; }));
  return tokens;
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
  const poolId = known?.poolId ?? s.ll.pool(new web3.PublicKey(token), WSOL_MINT);
  const info = await w.connection.getAccountInfo(poolId);
  if (!info?.owner.equals(s.ll.programId)) throw new Error('Token not found. Refresh the launchpad.');
  const pool = s.ll.decodePool(info.data);
  if (!pool.platformId.equals(s.platformId)) throw new Error('This token was not launched on Elpida.');
  s.pools.set(String(token), { poolId, pool });
  return { s, poolId, pool };
}

const slippageBps = body => {
  const percent = Number(body?.slippage ?? 1);
  if (!Number.isFinite(percent) || percent < 0.1 || percent > 5) throw new Error('Slippage must be between 0.1% and 5%.');
  return BigInt(Math.round(percent * 100));
};

/** A buy or sell quote on the curve, in the site's quote shape. */
export async function launchlabQuote(w, web3, { token, side, amount }) {
  const { s, pool } = await freshPool(w, web3, token);
  if (pool.status !== STATUS.fund) return { out: '0', fee: '0', venue: 'Raydium', graduated: true, dexUrl: raydiumSwapUrl(token), feeBps: feeBpsOf(s.rates) };
  const feeBps = feeBpsOf(s.rates);
  if (side === 'buy') {
    const q = quoteBuy(pool, parseAmount(amount, SOL_DECIMALS), s.rates);
    const fee = q.fees.platformFee + q.fees.creatorFee + q.fees.protocolFee + q.fees.shareFee;
    return { out: formatAmount(q.amountA, TOKEN_DECIMALS), fee: formatAmount(fee, SOL_DECIMALS), spend: formatAmount(q.amountB, SOL_DECIMALS), completesCurve: q.capped || q.amountA === pool.totalSellA - pool.realA, feeBps, antiSnipeActive: false };
  }
  const q = quoteSell(pool, parseAmount(amount, TOKEN_DECIMALS), s.rates);
  const fee = q.fees.platformFee + q.fees.creatorFee + q.fees.protocolFee + q.fees.shareFee;
  return { out: formatAmount(q.amountB, SOL_DECIMALS), fee: formatAmount(fee, SOL_DECIMALS), feeBps, antiSnipeActive: false };
}

/** Buy or sell on the curve: one transaction, SOL wrapped for the trade and unwrapped after. */
export async function launchlabTrade(w, web3, action, body) {
  const { s, poolId, pool } = await freshPool(w, web3, body.token);
  if (pool.status === STATUS.migrate) throw new Error('This curve is complete and Raydium is moving it into its pool. Trading opens there in a moment.');
  if (pool.status === STATUS.trade) throw new Error(`This token has graduated. Trade it on Raydium: ${raydiumSwapUrl(body.token)}`);
  const bps = slippageBps(body), owner = w.publicKey, symbol = body.symbol ?? 'the token';
  let ixs;
  if (action === 'buy') {
    const spend = parseAmount(body.amount, SOL_DECIMALS);
    const q = quoteBuy(pool, spend, s.rates);
    if (q.amountA <= 0n) throw new Error('This amount is too small to buy any tokens.');
    const lamports = BigInt(await w.connection.getBalance(owner));
    if (lamports < q.amountB + GAS_RESERVE) throw new Error(`Not enough SOL on ${w.net.name}.${w.net.mainnet ? '' : ' Get devnet SOL at faucet.solana.com.'}`);
    ixs = [s.ll.computeBudget(TRADE_COMPUTE_UNITS), ...s.ll.wrapSol(owner, q.amountB), s.ll.createAtaIdempotent(owner, owner, pool.mintA),
      s.ll.buyExactIn({ poolId, poolState: pool, owner, amountB: q.amountB, minAmountA: q.amountA * (10_000n - bps) / 10_000n }), s.ll.unwrapSol(owner)];
  } else if (action === 'sell') {
    const tokens = parseAmount(body.amount, TOKEN_DECIMALS);
    const q = quoteSell(pool, tokens, s.rates);
    ixs = [s.ll.computeBudget(TRADE_COMPUTE_UNITS), s.ll.createAtaIdempotent(owner, owner, WSOL_MINT),
      s.ll.sellExactIn({ poolId, poolState: pool, owner, amountA: tokens, minAmountB: q.amountB * (10_000n - bps) / 10_000n }), s.ll.unwrapSol(owner)];
  } else throw new Error('Unknown action.');
  const signature = await w.sendInstructions(ixs, [], 'Confirm the trade in your wallet…');
  return { hash: signature, message: `${action === 'buy' ? 'Bought' : 'Sold'} ${symbol} on ${w.net.name}.` };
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

export function launchlabTiers(s, priceUsd) {
  return Object.values(ELPIDA_PRESETS).map(p => {
    const curve = priceUsd ? elpidaCurve(p.id, { quoteUsd: priceUsd, migrateFee: s.config.migrateFee }) : null;
    const short = usd => (usd >= 1000 ? `$${Number((usd / 1000).toFixed(2))}K` : `$${usd}`);
    const fee = launchFeeLamports(s.rec.launchFee, priceUsd);
    return { id: p.id, label: p.label, graduationLabel: short(p.graduationMcapUsd), startUsd: p.startMcapUsd, graduationUsd: p.graduationMcapUsd,
      launchFeeUsd: s.rec.launchFee?.usd ?? 0, launchFeeLamports: fee, launchFeeSol: fee === null ? null : Number(fee) / 1e9, curve,
      problems: curve ? curveProblems(curve, s.config) : ['SOL price unavailable'] };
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
  if (tier.problems.length) throw new Error(`The ${tier.label} launchpad does not fit Raydium's limits at today's SOL price (${tier.problems.join('; ')}). Nothing was submitted.`);
  const firstBuy = parseAmount(body.firstBuy || '0', SOL_DECIMALS, true);
  if (firstBuy < 0n) throw new Error('Enter zero or a positive creator buy.');
  const owner = w.publicKey;
  const fee = tier.launchFeeLamports ?? 0n, feeUsd = s.rec.launchFee?.usd ?? 0;
  const lamports = BigInt(await w.connection.getBalance(owner));
  if (lamports < firstBuy + fee + 50_000_000n) throw new Error(`Not enough SOL on ${w.net.name}: ${fee ? `the $${feeUsd} launch fee (${Number(fee) / 1e9} SOL) and ` : ''}about 0.05 SOL for the new accounts and fees on top of your first buy.`);
  const published = await publishMetadata({ name, symbol });
  const mint = web3.Keypair.generate();
  const { instruction, poolId } = s.ll.initializeV2({ payer: owner, creator: owner, configId: s.configId, platformId: s.platformId, mintA: mint.publicKey, name, symbol, uri: published.uri, curve: tier.curve });
  // With a first buy the transaction has eight instructions, whose default budget (200K units each) already covers
  // LAUNCH_COMPUTE_UNITS; leaving the compute budget instruction out keeps room under Solana's 1,232 bytes for the fee.
  const ixs = firstBuy > 0n ? [instruction] : [s.ll.computeBudget(LAUNCH_COMPUTE_UNITS), instruction];
  // The launch fee goes to the treasury in the same transaction: a launch without it is not listed on Elpida.
  if (fee > 0n) ixs.push(web3.SystemProgram.transfer({ fromPubkey: owner, toPubkey: new web3.PublicKey(s.rec.launchFee.treasury), lamports: fee }));
  if (firstBuy > 0n) {
    const { virtualA, virtualB } = initialReserves({ ...tier.curve, migrateFee: s.config.migrateFee });
    const fresh = { virtualA, virtualB, realA: 0n, realB: 0n, totalSellA: tier.curve.totalSellA, totalFundRaisingB: tier.curve.totalFundRaisingB, mintA: mint.publicKey,
      mintB: new web3.PublicKey(WSOL_MINT), configId: s.configId, platformId: s.platformId, creator: owner,
      vaultA: s.ll.vault(poolId, mint.publicKey), vaultB: s.ll.vault(poolId, WSOL_MINT) };
    const q = quoteBuy(fresh, firstBuy, s.rates);
    ixs.push(...s.ll.wrapSol(owner, q.amountB), s.ll.createAtaIdempotent(owner, owner, mint.publicKey),
      s.ll.buyExactIn({ poolId, poolState: fresh, owner, amountB: q.amountB, minAmountA: q.amountA * 9_950n / 10_000n }), s.ll.unwrapSol(owner));
  }
  const caps = curveMarketCaps(tier.curve, { migrateFee: s.config.migrateFee });
  const signature = await w.sendInstructions(ixs, [mint], `Confirm your token launch in your wallet (starts at about $${Math.round(caps.start / 1e9 * price.usd).toLocaleString('en-US')}, ${fee ? `$${feeUsd} launch fee` : 'no launch fee'})…`);
  return { hash: signature, token: mint.publicKey.toBase58(), metadataPublished: true, metadataStorage: published.storage,
    message: `Your token is live on ${w.net.name} through Raydium LaunchLab. It graduates into a Raydium pool at about $${tier.graduationUsd.toLocaleString('en-US')}.` };
}

/** The launch form's SOL pair for a LaunchLab tier: the curve in whole units, for its first-buy estimate. */
export function launchlabPairOptions(tier, rates) {
  const unavailable = 'Raydium LaunchLab launches on Elpida pair with SOL.';
  const none = { assets: [], unavailable };
  if (!tier?.curve) return { native: { assets: [], unavailable: 'The SOL price is unavailable right now. Refresh in a moment.' }, usdc: none, xstock: none, token: none };
  const { virtualA, virtualB } = initialReserves(tier.curve);
  return {
    native: { assets: [{ id: 'launchlab-sol', symbol: 'SOL', name: 'SOL (wrapped automatically)', decimals: SOL_DECIMALS, wsol: true, launchlab: true, feeAmount: String(tier.launchFeeSol ?? 0), feeSymbol: 'SOL', usdPriced: true,
      curve: { vq: Number(virtualB) / 1e9, vt: Number(virtualA) / 10 ** TOKEN_DECIMALS, cap: Number(tier.curve.totalSellA) / 10 ** TOKEN_DECIMALS, feeBps: feeBpsOf(rates) } }] },
    usdc: none, xstock: none, token: none,
  };
}
