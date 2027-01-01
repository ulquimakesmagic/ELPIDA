// Buy and sell any token from chat, not only Elpida launches (Malik, 21 Dec 2026: "buy any token too, and also on
// tokens that are not elpida's own there's an extra 1percent trade fee"). Paste a contract address anywhere in the bot
// and it shows a token card (name, network, market cap, liquidity, your balance) with quick buy and sell buttons.
// - Which network: 0x… is EVM, base58 is Solana. For EVM, DexScreener's pairs say where it trades, and a contract check
//   on each network covers what DexScreener does not list; the bot asks only when the token is on several.
// - Elpida's own tokens keep their own trading (the launchpad router on EVM, its fees unchanged).
// - Every other token trades through the aggregators the site's Swap already uses: KyberSwap on EVM (apps/api/swap.mjs,
//   router address checked) and Jupiter's Metis router on Solana (the site's transaction check, apps/web/solana-swap-check.mjs).
// - Fee on those: 1% (OUTSIDE_FEE_BPS) to the same treasury the launchpad pays: net.v2.shared.treasury on EVM, taken by
//   Kyber in the native coin; the LaunchLab launch-fee treasury on Solana, sent in SOL after the swap lands. With no
//   treasury configured the bot refuses the trade rather than trade without the fee.
import { MIN_SLIPPAGE_BPS, MAX_SLIPPAGE_BPS } from './amounts.mjs';
import { Contract, getAddress, isAddress } from 'ethers';
import * as web3 from '@solana/web3.js';
import { createSwap, NATIVE, KYBER_CHAINS, KYBER_ROUTER } from '../../api/swap.mjs';
import { swapTransactionProblems } from '../../web/solana-swap-check.mjs';
import { SolanaMover } from './transfers.mjs';
import { quoteIcon, STOCK_ICON_NAMES } from './icons.mjs';

export const OUTSIDE_FEE_BPS = 100;
/** The bot's fee on Elpida's own tokens: 1%, like other tokens (Malik, 28 Dec 2026: "also make fees of elpida's token as
 * 1% aswell"; it was 0.45% from 21 Dec 2026). It comes on top of the token's own trading fee, which the launchpad
 * contract charges and the bot does not change. */
export const ELPIDA_BOT_FEE_BPS = 100;
export const SOL_MINT = 'So11111111111111111111111111111111111111112';
export const JUPITER_API = 'https://api.jup.ag';
const DEX_API = 'https://api.dexscreener.com/latest/dex/tokens/';
/** DexScreener's chain ids for Elpida's networks. */
export const DEX_CHAINS = Object.freeze({ 'base-mainnet': 'base', 'bnb-mainnet': 'bsc', 'ethereum-mainnet': 'ethereum', 'arbitrum-mainnet': 'arbitrum', 'hyperevm-mainnet': 'hyperevm', 'robinhood-mainnet': 'robinhood', 'ink-mainnet': 'ink', solana: 'solana' });
const BASE58 = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const ERC20 = ['function balanceOf(address) view returns(uint256)', 'function decimals() view returns(uint8)', 'function symbol() view returns(string)', 'function name() view returns(string)',
  'function allowance(address,address) view returns(uint256)', 'function approve(address,uint256) returns(bool)'];

/** 'evm' for 0x and 40 hex characters, 'solana' for a valid base58 public key, otherwise null. */
export function addressKind(text) {
  const t = String(text ?? '').trim();
  if (/^0x[0-9a-fA-F]{40}$/.test(t)) return 'evm';
  if (BASE58.test(t)) { try { new web3.PublicKey(t); return 'solana'; } catch { return null; } }
  return null;
}
const clean = (s, n = 24) => String(s ?? '').replace(/[^\p{L}\p{N} .$_()-]/gu, '').trim().slice(0, n);

/** A token picture's address from a data source: plain https on a public host, or null. */
export function iconUrl(v) {
  let u; try { u = new URL(String(v ?? '')); } catch { return null; }
  if (u.protocol !== 'https:' || u.username || u.password || u.port || /^(localhost|\d+\.\d+\.\d+\.\d+|\[.*\])$/i.test(u.hostname) || !u.hostname.includes('.')) return null;
  return u.href.length <= 500 ? u.href : null;
}
const tradesOf = tx => Object.fromEntries(['m5', 'h1'].map(k => { const b = tx?.[k]?.buys, s = tx?.[k]?.sells; return [k, Number.isInteger(b) && Number.isInteger(s) && b >= 0 && s >= 0 ? { buys: b, sells: s } : null]; }));
const addTrades = (a, b) => Object.fromEntries(['m5', 'h1'].map(k => [k, a?.[k] && b?.[k] ? { buys: a[k].buys + b[k].buys, sells: a[k].sells + b[k].sells } : a?.[k] ?? b?.[k] ?? null]));
const POOL_ID = /^(0x[0-9a-fA-F]{40}|[1-9A-HJ-NP-Za-km-z]{32,44})$/;
const isStock = (symbol, chain) => STOCK_ICON_NAMES.includes(quoteIcon(symbol, chain));
/**
 * The coins and dollars whose own price is beyond doubt, by address (a symbol can be copied): each network's coin, its
 * wrapped form and its main dollars. A pool paired with one of these says what a token is worth.
 */
const ANCHORS = new Set(['0x0000000000000000000000000000000000000000', SOL_MINT, 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v', 'Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB', '2u1tszSeqZ3qBWF3uNGPFc8TzMk2tdiwknnRMWGWjGWH',
  '0xc02aaa39b223fe8d0a0e5c4f27ead9083c756cc2', '0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48', '0xdac17f958d2ee523a2206206994597c13d831ec7',   // Ethereum
  '0x4200000000000000000000000000000000000006', '0x833589fcd6edb6e08f4c7c32d4f71b54bda02913',   // Base (WETH also on Ink)
  '0xbb4cdb9cbd36b01bd1cbaebf2de08d9173bc095c', '0x8ac76a51cc950d9822d68b83fe1ad97b32cd580d', '0x55d398326f99059ff775485246999027b3197955',   // BNB Chain
  '0x0bd7d308f8e1639fab988df18a8011f41eacad73', '0x5fc5360d0400a0fd4f2af552add042d716f1d168',   // Robinhood Chain
  '0x82af49447d8a07e3bd95bd0d56f35241523fbab1', '0xaf88d065e77c8cc2239327c5edb3a432268e5831', '0x5555555555555555555555555555555555555555'].map(a => a.toLowerCase()));   // Arbitrum, HyperEVM
/** Two prices of one token further apart than this are not the same price; trading between pools keeps real ones within a few percent. */
export const PRICE_APART = 1.5;
/** Whether two known prices disagree. */
export const pricesApart = (a, b, by = PRICE_APART) => a > 0 && b > 0 && (a / b > by || b / a > by);
/** The pools with a known coin or dollar decide a token's price from this much on their coin side, both sides counted. */
const ANCHOR_MIN_USD = 1_000;
/**
 * A token's price as its pools agree on it: { price, sure }. It is the middle price, weighted by what the coin side of
 * each pool is worth, of the pools paired with a known coin or dollar; of all pools when those hold next to nothing.
 * On 29 Dec 2026 a STONK pool against a small coin was quoted at $1,264 with $22M of liquidity, against $0.063 in every
 * other pool: its liquidity is its own wrong price times its tokens, so neither its price nor its size can be trusted.
 */
function agreedPrice(rows) {
  const priced = rows.filter(x => x.priceUsd > 0), solid = priced.filter(x => x.anchored && x.solidUsd > 0), total = list => list.reduce((a, x) => a + (x.solidUsd ?? 0), 0);
  const sure = total(solid) >= ANCHOR_MIN_USD, list = (sure ? solid : priced).map(x => ({ p: x.priceUsd, w: x.solidUsd ?? 0 })).sort((a, b) => a.p - b.p);
  const half = list.reduce((a, x) => a + x.w, 0) / 2; let at = 0;
  for (const x of list) { at += x.w; if (at >= half && half > 0) return { price: x.p, sure }; }
  return { price: null, sure: false };
}
/** What a pool's liquidity is worth going by its coin side alone, doubled, and never more than the source says. */
function solidUsd(p, liquidityUsd) {
  const usd = Number(p.priceUsd), per = Number(p.priceNative), coins = Number(p.liquidity?.quote ?? NaN);
  return liquidityUsd == null ? null : usd > 0 && per > 0 && Number.isFinite(coins) ? Math.min(liquidityUsd, 2 * coins * usd / per) : liquidityUsd;
}
/** DexScreener's view of a token: [{ chain (Elpida key), symbol, name, priceUsd, mcap, liquidityUsd, url }], best pair per chain. */
export async function dexLookup(address, { fetchImpl = fetch } = {}) {
  let json = null;
  try { const r = await fetchImpl(`${DEX_API}${address}`, { redirect: 'error', signal: AbortSignal.timeout(8_000), headers: { accept: 'application/json' } }); json = r.ok ? await r.json() : null; } catch { json = null; }
  const rows = dexRows(json?.pairs, address);
  return json ? rows : Object.assign(rows, { failed: true });
}
/** DexScreener's pairs of one token as rows, best pair per chain (see dexLookup). */
export function dexRows(pairs, address) {
  const byChain = new Map(), stocks = new Map(), found = new Map(), keyOf = Object.fromEntries(Object.entries(DEX_CHAINS).map(([k, v]) => [v, k])), a = String(address).toLowerCase();
  for (const p of Array.isArray(pairs) ? pairs : []) {
    const chain = keyOf[p?.chainId]; if (!chain || String(p.baseToken?.address ?? '').toLowerCase() !== a) continue;
    const row = { chain, symbol: clean(p.baseToken.symbol, 12), name: clean(p.baseToken.name), priceUsd: Number(p.priceUsd) || null, mcap: Number(p.marketCap ?? p.fdv) || null,
      // DexScreener leaves liquidity out for some pools (bonding curves, some v4 pools): unknown, not $0 (Malik, 21 Dec
      // 2026: "some tokens show as $0 liquidity even when they have liquidity").
      liquidityUsd: Number.isFinite(Number(p.liquidity?.usd)) && p.liquidity?.usd != null ? Number(p.liquidity.usd) : null, volume24Usd: p.volume?.h24 != null && Number.isFinite(Number(p.volume.h24)) ? Number(p.volume.h24) : null, url: /^https:\/\/dexscreener\.com\/[a-z0-9]+\/[A-Za-z0-9]+$/.test(String(p.url ?? '')) ? p.url : null, icon: iconUrl(p.info?.imageUrl),
      // The pool's DEX (where a migrated token trades now) and the token's own links and banner, for the info card (28 Dec 2026).
      dexId: clean(p.dexId, 24) || null, pool: POOL_ID.test(String(p.pairAddress ?? '')) ? p.pairAddress : null, trades: tradesOf(p.txns), quoteSymbol: clean(p.quoteToken?.symbol, 12) || null, quoteAddress: POOL_ID.test(String(p.quoteToken?.address ?? '')) ? p.quoteToken.address : null, header: iconUrl(p.info?.header), website: iconUrl((p.info?.websites ?? [])[0]?.url), twitter: iconUrl((p.info?.socials ?? []).find(x => x?.type === 'twitter')?.url), telegram: iconUrl((p.info?.socials ?? []).find(x => x?.type === 'telegram')?.url) };
    if (!found.has(chain)) found.set(chain, []);
    found.get(chain).push({ row, priceUsd: row.priceUsd, anchored: ANCHORS.has(String(p.quoteToken?.address ?? '').toLowerCase()), solidUsd: solidUsd(p, row.liquidityUsd) });
  }
  // A pool whose price is far from what the others agree on is left out whole: its price, market cap, liquidity and volume.
  const kept = [];
  for (const list of found.values()) {
    const { price, sure } = agreedPrice(list);
    for (const x of list) if (!pricesApart(x.priceUsd, price)) { if (sure) x.row.sure = true; kept.push(x.row); }
  }
  for (const row of kept) {
    const chain = row.chain, prev = byChain.get(chain); if (prev) row.trades = addTrades(prev.trades, row.trades);
    const sum = (a, b) => (a == null && b == null ? null : (a ?? 0) + (b ?? 0));
    if (isStock(row.quoteSymbol, chain)) (stocks.get(chain) ?? stocks.set(chain, []).get(chain)).push(row);
    // Liquidity is the main pool's, both sides, as DexScreener and other bots show it (Ulquiorra, 29 Dec 2026: "make sure
    // dex data is slways accurate"). It was a sum over every pool, which no trade can reach at once.
    if (!prev || (row.liquidityUsd ?? -1) > (prev.liquidityUsd ?? -1)) byChain.set(chain, { ...row, volume24Usd: sum(prev?.volume24Usd ?? null, row.volume24Usd), mcap: row.mcap ?? prev?.mcap ?? null, url: row.url ?? prev?.url ?? null, icon: row.icon ?? prev?.icon ?? null });
    else { prev.trades = row.trades; prev.volume24Usd = sum(prev.volume24Usd, row.volume24Usd); prev.icon ??= row.icon; }
  }
  // The tokenized stock it is paired with, in its main pool or beside it: the deepest such pool, when it is a real one.
  for (const [chain, rows] of stocks) {
    const best = rows.sort((a, b) => (b.liquidityUsd ?? 0) - (a.liquidityUsd ?? 0))[0], main = byChain.get(chain);
    if (best === main || best.pool === main.pool || (best.liquidityUsd ?? 0) >= Math.max(1_000, (main.liquidityUsd ?? 0) * 0.05)) main.stockPair = best.quoteSymbol;
  }
  return [...byChain.values()];
}

/** How many tokens one DexScreener request may ask for. */
export const DEX_BATCH = 30;
/**
 * Many tokens of one network in one DexScreener request (tokens/v1: 30 addresses a call, 300 calls a minute; checked
 * 29 Dec 2026), for the alerts: a Map of lower-case address → row. Null when DexScreener does not cover the network or
 * did not answer, so "no answer" is never read as "no such token".
 */
export async function dexMany(chain, addresses, { fetchImpl = fetch } = {}) {
  const id = DEX_CHAINS[chain], list = addresses.slice(0, DEX_BATCH); if (!id || !list.length) return null;
  try {
    const r = await fetchImpl(`https://api.dexscreener.com/tokens/v1/${id}/${list.join(',')}`, { redirect: 'error', signal: AbortSignal.timeout(8_000), headers: { accept: 'application/json' } });
    const pairs = r.ok ? await r.json() : null; if (!Array.isArray(pairs)) return null;
    const out = new Map();
    for (const a of list) { const row = dexRows(pairs, a).find(x => x.chain === chain); if (row) out.set(a.toLowerCase(), row); }
    return out;
  } catch { return null; }
}

/** Codex's network ids: EVM chain ids, and Solana's own. X Layer (196) and Ink (57073) are on Codex's network list (27 Dec 2026). */
export const CODEX_NETWORKS = Object.freeze({ 'base-mainnet': 8453, 'bnb-mainnet': 56, 'ethereum-mainnet': 1, 'arbitrum-mainnet': 42161, 'hyperevm-mainnet': 999, 'robinhood-mainnet': 4663, 'elysium-mainnet': 99901, 'xlayer-mainnet': 196, 'ink-mainnet': 57073, solana: 1399811149 });
const CODEX_API = 'https://graph.codex.io/graphql';
const BIG = 1e15;   // Codex returns 9223372036854775806 for a market cap it could not compute
/**
 * Codex's view of a token (Malik, 21 Dec 2026: "perhaps we need to use codex or something for more reliable token data"):
 * the same rows as dexLookup, from Codex's stats aggregated across pairs. Codex counts liquidity on one side of the pool
 * and over many pools, so its liquidity is used only when DexScreener has none. [] without a key or on error.
 */
export async function codexLookup(address, { apiKey, fetchImpl = fetch, chains = Object.keys(CODEX_NETWORKS) } = {}) {
  if (!apiKey) return [];
  const sol = addressKind(address) === 'solana', ids = chains.filter(c => (c === 'solana') === sol && CODEX_NETWORKS[c]).map(c => `${address}:${CODEX_NETWORKS[c]}`);
  if (!ids.length) return [];
  const query = 'query($tokens:[String]){filterTokens(tokens:$tokens,useAggregatedStats:true){results{liquidity marketCap priceUSD token{address name symbol networkId info{imageThumbUrl}}}}}';
  let json = null;
  try {
    const r = await fetchImpl(CODEX_API, { method: 'POST', redirect: 'error', signal: AbortSignal.timeout(8_000), headers: { 'content-type': 'application/json', accept: 'application/json', Authorization: apiKey }, body: JSON.stringify({ query, variables: { tokens: ids } }) });
    json = r.ok ? await r.json() : null;
  } catch { json = null; }
  const keyOf = Object.fromEntries(Object.entries(CODEX_NETWORKS).map(([k, v]) => [v, k])), num = v => { if (v == null || v === '') return null; const n = Number(v); return Number.isFinite(n) && n >= 0 && n < BIG ? n : null; };
  return (json?.data?.filterTokens?.results ?? []).filter(x => keyOf[Number(x?.token?.networkId)]).map(x => ({
    chain: keyOf[Number(x.token.networkId)], symbol: clean(x.token.symbol, 12), name: clean(x.token.name), priceUsd: num(x.priceUSD), mcap: num(x.marketCap), liquidityUsd: num(x.liquidity), url: null, icon: iconUrl(x.token.info?.imageThumbUrl), source: 'codex' }));
}
/** Codex first for price and market cap, DexScreener for the main pool's liquidity and the rest (and the chart link). */
export async function tokenLookup(address, { fetchImpl = fetch, codexKey = null } = {}) {
  const [dex, codex] = await Promise.all([dexLookup(address, { fetchImpl }), codexLookup(address, { apiKey: codexKey, fetchImpl })]);
  const out = new Map(dex.map(d => [d.chain, d]));
  for (const c of codex) {
    const d = out.get(c.chain);
    // The two disagree: DexScreener's price wins when pools with a known coin or dollar agree on it.
    if (d?.sure && pricesApart(c.priceUsd, d.priceUsd)) { out.set(c.chain, { ...d, icon: d.icon ?? c.icon ?? null }); continue; }
    out.set(c.chain, d ? { ...d, symbol: d.symbol || c.symbol, name: d.name || c.name, priceUsd: c.priceUsd ?? d.priceUsd, mcap: c.mcap ?? d.mcap, liquidityUsd: d.liquidityUsd ?? c.liquidityUsd, icon: d.icon ?? c.icon ?? null, source: 'codex' } : dex.failed ? { ...c, partial: true } : c);
  }
  return [...out.values()];
}

const DEX_ORDERS = 'https://api.dexscreener.com/orders/v1/';
/**
 * Whether a token's DexScreener profile was paid for: true once an order for its profile (or a community takeover of it)
 * is approved, false when there is none, null when DexScreener does not cover the network or did not answer.
 */
export async function dexPaid(address, { chain, fetchImpl = fetch } = {}) {
  if (!DEX_CHAINS[chain]) return null;
  try {
    const r = await fetchImpl(`${DEX_ORDERS}${DEX_CHAINS[chain]}/${address}`, { redirect: 'error', signal: AbortSignal.timeout(6_000), headers: { accept: 'application/json' } });
    if (!r.ok) return null;
    const j = await r.json(), orders = Array.isArray(j) ? j : j?.orders;
    return Array.isArray(orders) ? orders.some(o => ['tokenProfile', 'communityTakeover'].includes(o?.type) && o.status === 'approved') : null;
  } catch { return null; }
}
// Codex (docs.codex.io, checked 26 Dec 2026): filterTokens has volume24 and top10HoldersPercent (pools, exchanges and
// burn addresses left out); token.risk has the buy and sell tax its contract takes, measured, as fractions (null when not
// measured; pool and launchpad fees are not in them). Its fee fields are whole dollars over 24 hours at the longest, so the
// card reads fees from getTokenBars instead (schema of @codex-data/sdk 2.7, 26 Dec 2026), where they are exact:
// - life: one bar a day from the token's first trade (1,500 days at most). Fees paid is what traders paid to get their
//   trades in: network and priority fees, tips to block builders (Jito's bribes) and a rollup's data fees. The pool's own
//   fee is left out (Ulquiorra, 29 Dec 2026: "94,752 sol paid for fees in the token which isn't accurate"): Codex's
//   totalFees has it inside, and it grows with volume alone, so for a much traded token it was nearly all of the figure.
//   Trading terminals' fees paid counts what is spent on landing trades. App, router and token tax fees are not in it.
//   In the network's coin too (Malik: "fees paid value should show in usd and in native chain"): each day's fees at
//   that day's coin price, which is the day's volume in dollars over its volume in the coin.
// - recent: hourly bars for the last 24 hours: the pool's fee (feeBreakdown.pool) and the token's own tax
//   (feeBreakdown.tokenTax, Token-2022 transfer fees included) over the volume they were taken on, which is what a trade
//   actually pays (Malik, 26 Dec 2026: "pool tax should be accurate"). Too little volume measures nothing.
export const MIN_TAX_VOLUME_USD = 50;
const DETAIL_PARTS = {
  stats: 'stats:filterTokens(tokens:$ids,useAggregatedStats:true){results{volume24 totalFees24 poolFees24}}',
  holders: 'holders:filterTokens(tokens:$ids,useAggregatedStats:true){results{top10HoldersPercent}}',
  risk: 'risk:token(input:{address:$address,networkId:$network}){risk{buyTax sellTax}}',
  life: 'life:getTokenBars(symbol:$symbol,from:0,to:$now,resolution:"1D",removeLeadingNullValues:true,countback:1500){t totalFees poolFees volume volumeNativeToken feeBreakdown{base priority l1Data tip}}',
  recent: 'recent:getTokenBars(symbol:$symbol,from:$day,to:$now,resolution:"60",removeEmptyBars:true){t volume volumeNativeToken totalFees poolFees feeBreakdown{pool tokenTax base priority l1Data tip}}',
};
// When the whole-history read is refused or comes back without fees (26 Dec 2026: the card showed the 24-hour figure
// live), the last three years of days without countback, which every plan answers.
const LIFE_ALT = 'lifeAlt:getTokenBars(symbol:$symbol,from:$past,to:$now,resolution:"1D",removeEmptyBars:true){t totalFees poolFees volume volumeNativeToken feeBreakdown{base priority l1Data tip}}';
const PART_VARS = { stats: ['ids'], holders: ['ids'], risk: ['address', 'network'], life: ['symbol', 'now'], recent: ['symbol', 'now', 'day'], lifeAlt: ['symbol', 'now', 'past'] };
const VAR_TYPES = { ids: '[String]', address: 'String!', network: 'Int!', symbol: 'String!', now: 'Int!', day: 'Int!', past: 'Int!' };
const QUERY_OF = { ...DETAIL_PARTS, lifeAlt: LIFE_ALT };
const valuesAt = (address, network, now) => { const t = Math.floor(now / 1000); return { ids: [`${address}:${network}`], address, network, symbol: `${address}:${network}`, now: t, day: t - 86_400, past: t - 3 * 365 * 86_400 }; };
const known = v => { if (v == null || v === '') return null; const n = Number(v); return Number.isFinite(n) && n >= 0 && n < BIG ? n : null; };
/**
 * What traders paid in a bar on top of the pool's fee, in dollars: 0 for a bar without fees, null when only a total is
 * known that cannot be split.
 */
export function paidByTraders(bars, i) {
  const b = bars?.feeBreakdown?.[i], parts = b ? [b.base, b.priority, b.l1Data, b.tip].map(known) : [];
  if (parts.some(v => v != null)) return parts.reduce((a, v) => a + (v ?? 0), 0);
  const total = known(bars?.totalFees?.[i]), pool = known(bars?.poolFees?.[i]);
  return !total ? 0 : pool == null ? null : Math.max(0, total - pool);
}
/** The same over all of a history's bars: null when it has no fees at all, or a bar that cannot be split. */
const paidOver = bars => { const all = (bars?.totalFees ?? []).map((_, i) => paidByTraders(bars, i)); return !hasFees(bars) || all.includes(null) ? null : all.reduce((a, b) => a + b, 0); };
const hasFees = bars => (bars?.totalFees ?? []).some(v => v != null && v !== '');
/**
 * Codex's figures for a token's card, null where unknown: { volume24, fees24, poolFees24, top10, buyTax, sellTax,
 * feesTotal, feesTotalNative, poolFeePct, tokenTaxPct }. Taxes, fee rates and top10 in percent; fees in dollars.
 */
export async function codexDetails(address, { chain, apiKey, fetchImpl = fetch, log = () => {}, now = Date.now() } = {}) {
  const network = CODEX_NETWORKS[chain]; if (!apiKey || !network) return {};
  const values = valuesAt(address, network, now);
  const ask = async (parts, ms = 8_000) => {
    const vars = [...new Set(parts.flatMap(p => PART_VARS[p]))];
    const query = `query(${vars.map(v => `$${v}:${VAR_TYPES[v]}`).join(',')}){${parts.map(p => QUERY_OF[p]).join(' ')}}`;
    const r = await fetchImpl(CODEX_API, { method: 'POST', redirect: 'error', signal: AbortSignal.timeout(ms), headers: { 'content-type': 'application/json', accept: 'application/json', Authorization: apiKey }, body: JSON.stringify({ query, variables: Object.fromEntries(vars.map(v => [v, values[v]])) }) });
    const j = await r.json().catch(() => null);
    if (j?.errors?.length) log({ event: 'bot_codex_details_error', parts: parts.join(','), why: String(j.errors[0]?.message ?? '').replace(/[\u0000-\u001f]/g, ' ').slice(0, 120) });
    return j?.data ?? null;
  };
  const all = Object.keys(DETAIL_PARTS);
  const data = { ...(await ask(all).catch(() => null)) };
  // One refused or empty part (a plan without it, a slow whole-history read, an error that nulls only its own field) must
  // not take the others with it: each part that came back empty is asked again alone, the history with more time.
  const missing = all.filter(p => data[p] == null || (p === 'life' && !hasFees(data.life)));
  if (missing.length) {
    const each = await Promise.all(missing.map(p => ask([p], p === 'life' ? 15_000 : 8_000).catch(() => null)));
    each.forEach((x, i) => { if (x?.[missing[i]] != null) data[missing[i]] = x[missing[i]]; });
    const still = missing.filter(p => data[p] == null); if (still.length) log({ event: 'bot_codex_details_missing', parts: still.join(',') });
  }
  if (!hasFees(data.life)) { const alt = await ask(['lifeAlt'], 15_000).catch(() => null); if (hasFees(alt?.lifeAlt)) data.life = alt.lifeAlt; }
  const num = known;
  const sum = list => { const ns = (list ?? []).map(num).filter(n => n != null); return ns.length ? ns.reduce((a, b) => a + b, 0) : null; };
  const s = data.stats?.results?.[0], top = num(data.holders?.results?.[0]?.top10HoldersPercent), tax = v => { const n = num(v); return n == null || n > 1 ? null : n * 100; };
  const rc = data.recent, vol = sum(rc?.volume), volCoin = sum(rc?.volumeNativeToken), parts = rc?.feeBreakdown ?? [];
  const pool = parts.some(f => f) ? sum(parts.map((f, i) => f?.pool ?? rc?.poolFees?.[i])) : sum(rc?.poolFees), tokenTax = sum(parts.map(f => f?.tokenTax));
  const rate = v => (v != null && vol != null && vol >= MIN_TAX_VOLUME_USD ? Math.min(100, v / vol * 100) : null);
  // Fees in the coin: a day with fees but no volume to price them leaves the coin figure unknown rather than guessed.
  const lf = data.life, inCoin = (() => {
    let total = 0, any = false;
    for (const i of (lf?.totalFees ?? []).keys()) {
      const usd = paidByTraders(lf, i); if (usd == null) return null; if (!usd) continue;
      const v = num(lf.volume?.[i]), n = num(lf.volumeNativeToken?.[i]);
      if (!v || !n) return null;
      total += usd * n / v; any = true;
    }
    return any ? total : null;
  })();
  // The last day's fees in the coin, at the day's average coin price (its volume in dollars over its volume in the coin).
  const all24 = num(s?.totalFees24), pool24 = num(s?.poolFees24), fees24 = paidOver(rc) ?? (all24 != null && pool24 != null ? Math.max(0, all24 - pool24) : null), fees24Native = fees24 != null && vol && volCoin ? fees24 * volCoin / vol : null;
  return { volume24: num(s?.volume24), fees24, fees24Native, poolFees24: num(s?.poolFees24), top10: top != null && top <= 100 ? top : null,
    buyTax: tax(data.risk?.risk?.buyTax), sellTax: tax(data.risk?.risk?.sellTax), feesTotal: paidOver(data.life), feesTotalNative: inCoin, poolFeePct: rate(pool), tokenTaxPct: rate(tokenTax) };
}
/**
 * What Codex answers with this server's key, part by part, for the admin screen (26 Dec 2026: fees paid and pool tax
 * did not show live). [{ part, ok, why }] on wrapped SOL; why is Codex's own error, cut short, or what failed.
 */
export async function codexProbe({ apiKey, fetchImpl = fetch, now = Date.now() } = {}) {
  const parts = ['lookup', ...Object.keys(QUERY_OF), 'bars'];
  if (!apiKey) return parts.map(part => ({ part, ok: false, why: 'CODEX_API_KEY is not set on this server' }));
  const address = SOL_MINT, network = CODEX_NETWORKS.solana, values = valuesAt(address, network, now), t = values.now;
  const queries = {
    lookup: ['query($ids:[String]){filterTokens(tokens:$ids,useAggregatedStats:true){results{marketCap priceUSD liquidity}}}', { ids: values.ids }],
    bars: ['query($symbol:String!,$from:Int!,$to:Int!){getBars(symbol:$symbol,from:$from,to:$to,resolution:"60",symbolType:TOKEN,currencyCode:"USD",removeEmptyBars:true){t c}}', { symbol: values.symbol, from: values.day, to: t }],
    ...Object.fromEntries(Object.keys(QUERY_OF).map(k => [k, [`query(${PART_VARS[k].map(v => `$${v}:${VAR_TYPES[v]}`).join(',')}){${QUERY_OF[k]}}`, Object.fromEntries(PART_VARS[k].map(v => [v, values[v]]))]])),
  };
  return Promise.all(parts.map(async part => {
    try {
      const [query, variables] = queries[part];
      const r = await fetchImpl(CODEX_API, { method: 'POST', redirect: 'error', signal: AbortSignal.timeout(8_000), headers: { 'content-type': 'application/json', accept: 'application/json', Authorization: apiKey }, body: JSON.stringify({ query, variables }) });
      const j = await r.json().catch(() => null), err = j?.errors?.[0]?.message;
      if (!r.ok || err || !j?.data) return { part, ok: false, why: String(err ?? `HTTP ${r.status}`).replace(/[\u0000-\u001f*`{}]/g, ' ').slice(0, 90) };
      return { part, ok: true, why: null };
    } catch (e) { return { part, ok: false, why: String(e.name === 'TimeoutError' ? 'no answer in 8 seconds' : e.message ?? e).slice(0, 90) }; }
  }));
}
/** Everything a card shows beyond price: Codex's figures and DexScreener's paid status. */
export async function tokenDetails(address, { chain, fetchImpl = fetch, codexKey = null, log } = {}) {
  const [codex, paid, launch] = await Promise.all([codexDetails(address, { chain, apiKey: codexKey, fetchImpl, log }).catch(() => ({})), dexPaid(address, { chain, fetchImpl }), codexLaunchpad(address, { chain, apiKey: codexKey, fetchImpl }).catch(() => null)]);
  return { ...codex, dexPaid: paid, launchpad: launch };
}
/**
 * The launchpad a token was launched on, as Codex knows it (Malik, 28 Dec 2026: "launchpad the coin was launched on ...
 * should also change when migrated"): { name, migrated }, or null when Codex has none or this plan does not carry it.
 */
export async function codexLaunchpad(address, { chain, apiKey, fetchImpl = fetch } = {}) {
  const network = CODEX_NETWORKS[chain]; if (!apiKey || !network) return null;
  const r = await fetchImpl(CODEX_API, { method: 'POST', redirect: 'error', signal: AbortSignal.timeout(8_000), headers: { 'content-type': 'application/json', accept: 'application/json', Authorization: apiKey },
    body: JSON.stringify({ query: 'query($address:String!,$network:Int!){token(input:{address:$address,networkId:$network}){launchpad{launchpadName launchpadProtocol migrated completed}}}', variables: { address, network } }) });
  const lp = (await r.json().catch(() => null))?.data?.token?.launchpad;
  const name = clean(lp?.launchpadName ?? lp?.launchpadProtocol ?? '', 24);
  return name ? { name, migrated: !!(lp.migrated || lp.completed) } : null;
}

/** An ERC-20's symbol, name and decimals on `provider`, or null when nothing token-like is there. */
export async function evmToken(provider, address) {
  const c = new Contract(getAddress(address), ERC20, provider);
  const decimals = await c.decimals().then(Number).catch(() => null);
  if (!Number.isInteger(decimals) || decimals > 36) return null;
  const [symbol, name] = await Promise.all([c.symbol().catch(() => '?'), c.name().catch(() => '')]);
  return { address: getAddress(address), symbol: clean(symbol, 12) || '?', name: clean(name), decimals };
}

/** Buys or sells an ERC-20 against the native coin through KyberSwap, Elpida's fee charged in the native coin. */
export function kyberFor(net, { fetchImpl = fetch, fee }) {
  if (!KYBER_CHAINS[net?.key]) throw new Error(`Trading outside tokens is not available on ${net?.name ?? 'this network'} yet.`);
  return (token) => createSwap({ fetchImpl, tokensFor: () => [{ address: NATIVE, kind: 'native' }, { address: token, kind: 'token' }], feeFor: () => fee });
}
export const defaultAnyTools = {
  lookup: (address, o = {}) => tokenLookup(address, o),
  price: (address, o = {}) => dexLookup(address, o),
  prices: (chain, addresses, o = {}) => dexMany(chain, addresses, o),
  dexPaid: (address, o = {}) => dexPaid(address, o),
  launchpad: (address, o = {}) => codexLaunchpad(address, o),
  details: (address, o = {}) => tokenDetails(address, o),
  evmToken,
  async evmQuote({ net, token, side, amountIn, fee, fetchImpl }) {
    const swap = kyberFor(net, { fetchImpl, fee })(token);
    const q = await swap.quote({ network: net.key, tokenIn: side === 'buy' ? NATIVE : token, tokenOut: side === 'buy' ? token : NATIVE, amountIn: String(amountIn) });
    return { out: BigInt(q.amountOut), routeSummary: q.routeSummary };
  },
  async evmTrade({ net, signer, token, side, amountIn, slippageBps, fee, fetchImpl, progress = () => {} }) {
    const swap = kyberFor(net, { fetchImpl, fee })(token);
    const q = await swap.quote({ network: net.key, tokenIn: side === 'buy' ? NATIVE : token, tokenOut: side === 'buy' ? token : NATIVE, amountIn: String(amountIn) });
    if (side === 'sell') {
      const erc = new Contract(token, ERC20, signer);
      if (await erc.balanceOf(signer.address) < amountIn) throw new Error('This wallet holds less than that. Nothing was sent.');
      if (await erc.allowance(signer.address, KYBER_ROUTER) < amountIn) { progress('Approving exactly this amount for the swap router…'); await (await erc.approve(KYBER_ROUTER, amountIn)).wait(); }
    }
    const b = await swap.build({ network: net.key, routeSummary: q.routeSummary, sender: signer.address, slippageBps: Math.min(MAX_SLIPPAGE_BPS, Math.max(MIN_SLIPPAGE_BPS, slippageBps)), maxSlippageBps: MAX_SLIPPAGE_BPS });
    if (String(b.to).toLowerCase() !== KYBER_ROUTER.toLowerCase()) throw new Error('Unexpected swap router; nothing was sent.');
    const tx = await signer.sendTransaction({ to: b.to, data: b.data, value: BigInt(b.value) }), r = await tx.wait();
    if (!r || r.status !== 1) throw Object.assign(new Error('The trade failed on chain.'), { hash: tx.hash });
    return { hash: tx.hash, out: BigInt(b.amountOut) };
  },
  /** Elpida's fee on a Solana trade, in SOL, to the treasury. */
  solTransfer: ({ connection, keypair, to, lamports }) => new SolanaMover(connection).send(keypair, to, lamports),
  /** The fee's treasury and rewards parts in one Solana transaction. */
  solPay: ({ connection, keypair, parts }) => new SolanaMover(connection).sendMany(keypair, parts),
  /** A Jupiter order (quote, and with `taker` the transaction to sign). */
  async solOrder({ apiKey, inputMint, outputMint, amount, slippageBps, taker, fetchImpl = fetch }) {
    if (!apiKey) throw new Error('Trading on Solana is not set up on this server yet (it needs JUPITER_API_KEY).');
    const q = new URLSearchParams({ inputMint, outputMint, amount: String(amount), slippageBps: String(slippageBps), excludeRouters: 'jupiterz,dflow,okx', maxSupportedTransactionVersion: '0', ...(taker ? { taker } : {}) });
    const r = await fetchImpl(`${JUPITER_API}/swap/v2/order?${q}`, { redirect: 'error', signal: AbortSignal.timeout(15_000), headers: { accept: 'application/json', 'x-api-key': apiKey } });
    const d = await r.json().catch(() => null);
    if (!r.ok || !d || String(d.inputMint) !== inputMint || String(d.outputMint) !== outputMint || !/^\d+$/.test(String(d.outAmount ?? ''))) throw new Error(/route/i.test(String(d?.error ?? '')) ? 'No route for this trade right now. Try a smaller amount.' : 'Solana trading is unavailable right now. Try again shortly.');
    if (taker && (d.router !== 'metis' || !d.transaction || !/^[A-Za-z0-9_-]{8,128}$/.test(String(d.requestId ?? '')))) throw new Error(Number(d.errorCode) === 1 ? 'Not enough balance for this trade.' : Number(d.errorCode) === 2 ? 'Not enough SOL for the network fee.' : 'Jupiter could not build this trade. Try again shortly.');
    // Jupiter's price impact is in percent, negative for a loss (developers.jup.ag, swap/order, read 29 Dec 2026).
    const impact = d.priceImpact == null ? NaN : Number(d.priceImpact);
    return { priceImpact: Number.isFinite(impact) ? Math.max(0, -impact) : null, out: BigInt(d.outAmount), transaction: d.transaction ?? null, requestId: d.requestId ?? null };
  },
  /** Checks Jupiter's transaction (paid and signed only by `keypair`, Jupiter's programs only), signs it and lands it. */
  async solExecute({ apiKey, keypair, order, fetchImpl = fetch }) {
    const bytes = Buffer.from(order.transaction, 'base64'), problems = swapTransactionProblems(web3, bytes, keypair.publicKey.toBase58());
    if (problems.length) throw new Error(`The trade was refused: ${problems[0]}. Nothing was sent.`);
    const tx = web3.VersionedTransaction.deserialize(bytes); tx.sign([keypair]);
    const r = await fetchImpl(`${JUPITER_API}/swap/v2/execute`, { method: 'POST', redirect: 'error', signal: AbortSignal.timeout(60_000), headers: { 'content-type': 'application/json', 'x-api-key': apiKey }, body: JSON.stringify({ signedTransaction: Buffer.from(tx.serialize()).toString('base64'), requestId: order.requestId }) });
    const d = await r.json().catch(() => ({}));
    if (!r.ok || d.status !== 'Success' || !/^[1-9A-HJ-NP-Za-km-z]{64,90}$/.test(String(d.signature ?? ''))) throw new Error('The trade did not go through. Nothing was taken except possibly the network fee.');
    return { signature: d.signature, out: BigInt(d.totalOutputAmount ?? d.outputAmountResult ?? 0) };
  },
};
