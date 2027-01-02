// A token's real price history for a trade replay (Ulquiorra, 26 Dec 2026: "show the trade played out from buy-in to
// like ath"). Codex first (the bots' token data source), then GeckoTerminal's public API. Prices are never made up:
// with too few candles from either, there is no replay.
import { CODEX_NETWORKS } from './any-token.mjs';

/** Candle sizes: Codex's name, seconds, and GeckoTerminal's timeframe and aggregate (its public API has none under a minute). */
export const CANDLES = Object.freeze([
  { codex: '1S', s: 1 }, { codex: '5S', s: 5 }, { codex: '15S', s: 15 }, { codex: '30S', s: 30 },
  { codex: '1', s: 60, gecko: ['minute', 1] }, { codex: '5', s: 300, gecko: ['minute', 5] }, { codex: '15', s: 900, gecko: ['minute', 15] },
  { codex: '60', s: 3600, gecko: ['hour', 1] }, { codex: '240', s: 14_400, gecko: ['hour', 4] }, { codex: '720', s: 43_200, gecko: ['hour', 12] }, { codex: '1D', s: 86_400, gecko: ['day', 1] }]);
export const MAX_CANDLES = 260, MIN_CANDLES = 6;
const GECKO = 'https://api.geckoterminal.com/api/v2', GECKO_NETWORKS = { solana: 'solana', 'base-mainnet': 'base', 'bnb-mainnet': 'bsc', 'ethereum-mainnet': 'eth', 'arbitrum-mainnet': 'arbitrum', 'hyperevm-mainnet': 'hyperevm' };
const DAY = 86_400;

/** The candle sizes to try for from..to (seconds), best first: about 60 to 260 candles, and coarser when that is empty. */
export function candleSizes(from, to, now) {
  const fits = CANDLES.filter(c => (to - from) / c.s <= MAX_CANDLES && (c.s >= 60 || now - from < DAY));
  const list = fits.length ? fits : [CANDLES.at(-1)];
  // The finest that fits, then one-minute candles when that was a sub-minute size (kept for a day only, and not by every plan).
  return [list[0], ...(list[0].s < 60 ? list.filter(c => c.s === 60) : list.slice(1, 2))];
}
const clean = (rows, from, to, s) => {
  const out = new Map();
  for (const [t, o, h, l, c] of rows) if ([t, o, h, l, c].every(v => v != null && Number.isFinite(Number(v)) && Number(v) > 0) && t >= from - s && t <= to + s) out.set(Number(t), { t: Number(t), o: Number(o), h: Number(h), l: Number(l), c: Number(c) });
  return [...out.values()].sort((a, b) => a.t - b.t);
};
async function json(fetchImpl, url, init = {}) {
  try { const r = await fetchImpl(url, { redirect: 'error', signal: AbortSignal.timeout(10_000), ...init }); return r.ok ? await r.json() : null; } catch { return null; }
}
/** GeckoTerminal allows about 5 calls a minute: a refused one waits and tries again, twice. */
async function gecko(fetchImpl, path, wait) {
  let busy = false;
  const seen = async (...a) => { const r = await fetchImpl(...a); busy = r.status === 429; return r; };
  for (const ms of [4000, 9000, 0]) {
    const d = await json(seen, `${GECKO}/networks/${path}`, { headers: { accept: 'application/json' } });
    if (d || !busy || !ms) return d;
    busy = false; await wait(ms);
  }
}
const sleep = ms => new Promise(r => { setTimeout(r, ms); });
export async function codexBars({ chain, address, from, to, size, apiKey, fetchImpl = fetch }) {
  if (!apiKey || !CODEX_NETWORKS[chain]) return [];
  const query = 'query($symbol:String!,$from:Int!,$to:Int!,$resolution:String!){getBars(symbol:$symbol,from:$from,to:$to,resolution:$resolution,symbolType:TOKEN,currencyCode:"USD",removeEmptyBars:true){t o h l c}}';
  const d = (await json(fetchImpl, 'https://graph.codex.io/graphql', { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json', Authorization: apiKey }, body: JSON.stringify({ query, variables: { symbol: `${address}:${CODEX_NETWORKS[chain]}`, from: from - size.s, to, resolution: size.codex } }) }))?.data?.getBars;
  return Array.isArray(d?.t) ? clean(d.t.map((t, i) => [t, d.o?.[i], d.h?.[i], d.l?.[i], d.c?.[i]]), from, to, size.s) : [];
}
export async function geckoBars({ chain, address, from, to, size, pool = null, fetchImpl = fetch, wait = sleep }) {
  const net = GECKO_NETWORKS[chain]; if (!net || !size.gecko) return { pool, bars: [] };
  pool ??= (await gecko(fetchImpl, `${net}/tokens/${address}/pools?page=1`, wait))?.data?.[0]?.attributes?.address ?? null;
  if (!/^[A-Za-z0-9]{32,66}$/.test(String(pool ?? ''))) return { pool: null, bars: [] };
  const [frame, aggregate] = size.gecko, q = new URLSearchParams({ aggregate, before_timestamp: Math.ceil(to), limit: Math.min(1000, Math.ceil((to - from) / size.s) + 3), currency: 'usd', token: address });
  const d = await gecko(fetchImpl, `${net}/pools/${pool}/ohlcv/${frame}?${q}`, wait);
  return { pool, bars: clean(d?.data?.attributes?.ohlcv_list ?? [], from, to, size.s) };
}
/** { bars: [{ t, o, h, l, c }] in dollars, seconds, source: 'codex' | 'geckoterminal' } for from..to (seconds), or null. */
export async function priceHistory({ chain, address, from, to, now, codexKey = null, fetchImpl = fetch, wait = sleep }) {
  const sizes = candleSizes(from, to, now);
  for (const size of sizes) {
    const bars = await codexBars({ chain, address, from, to, size, apiKey: codexKey, fetchImpl });
    if (bars.length >= MIN_CANDLES) return { bars, seconds: size.s, source: 'codex' };
  }
  let pool = null;
  for (const size of sizes.filter(c => c.gecko)) {
    const r = await geckoBars({ chain, address, from, to, size, pool, fetchImpl, wait }); pool = r.pool;
    if (r.bars.length >= MIN_CANDLES) return { bars: r.bars, seconds: size.s, source: 'geckoterminal' };
    if (!pool) break;
  }
  return null;
}
