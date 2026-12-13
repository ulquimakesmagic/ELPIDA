import { nowSeconds } from './clock.mjs';
import { isOfficialToken, OFFICIAL_LABEL } from './official-tokens.mjs';
/** Elpida's own token (packages/core/official-tokens.mjs, Malik, 8 December 2026). */
export const isOfficial = t => isOfficialToken(t?.network, t?.address);
export { OFFICIAL_LABEL };
/** Kept for callers that read it; display no longer drops an old reference (6 November 2026). */
export const DISPLAY_MAX_AGE = 3600;
/**
 * The dollar rate to display. Market cap, liquidity and price are only ever shown in dollars (Malik, 6 November 2026),
 * so the latest real reference is used however old it is; the token page names its source and when it was set. Null
 * only when the pair asset has never had a reference. Launches and trades never use this: contracts verify their own.
 */
export function freshUsd(token,now=nowSeconds()){const p=token?.usdReference;return p&&p.status!=='unavailable'&&Number.isFinite(p.usd)&&p.usd>0?p.usd:null;}
/**
 * Dollar references for tokens paired with another listed token (a graduated Elpida token as the pair asset): the pair
 * asset's own market price times its dollar rate. Returns the tokens, with references filled in where possible.
 */
export function pairTokenReferences(tokens){
  const byKey=new Map(tokens.map(t=>[`${t.network??'local'}:${String(t.address).toLowerCase()}`,t]));
  return tokens.map(t=>{
    if(freshUsd(t)!==null||t.pair!=='token'||!t.quoteAddress)return t;
    const q=byKey.get(`${t.network??'local'}:${String(t.quoteAddress).toLowerCase()}`),rate=q?freshUsd(q):null,price=Number(q?.spotPrice);
    if(rate===null||!(price>0))return t;
    return {...t,usdReference:{status:q.usdReference.status,usd:price*rate,updatedAt:q.usdReference.updatedAt,maxAge:q.usdReference.maxAge,source:`${q.symbol} market price × ${q.usdReference.source??'its USD reference'}`}};
  });
}
export function discoveryTokens(tokens,{query='',category='all'}={},now=nowSeconds()){
  const items=tokens.filter(t=>`${t.name} ${t.symbol}`.toLowerCase().includes(query.trim().toLowerCase())).filter(t=>category==='migrating'?t.complete&&!t.graduated:category==='graduated'?t.graduated:true);
  const identity=t=>`${t.network??'local'}:${t.address}`;
  return items.sort((a,b)=>{
    if(category==='new')return (b.created??0)-(a.created??0)||identity(a).localeCompare(identity(b));
    const rateA=freshUsd(a,now),rateB=freshUsd(b,now);
    if(rateA===null||rateB===null){if(rateA!==rateB)return rateA===null?1:-1;}
    const cap=t=>Number(t.spotPrice??0)*Number(t.supply??0);
    return cap(b)*(rateB??0)-cap(a)*(rateA??0)||identity(a).localeCompare(identity(b));
  });
}
/**
 * Price change for the cards, from confirmed executions in the pair asset (never current USD FX or an invented launch
 * price): the latest trade against the last trade at least 24 hours old. A token younger than that, or whose trades
 * are all within the last day, is compared with its first trade ("since launch"). The latest trade is the current
 * price however long ago it happened, so every traded token has a change.
 */
export function indexedChange(db,token,now=Math.floor(Date.now()/1000)){
  const solana = db.prepare('PRAGMA table_info(trades)').all().some(c => c.name === 'mint');
  const address = solana ? token.address : String(token.address).toLowerCase();
  const column = solana ? 'mint' : 'address', block = solana ? 'slot' : 'height';
  const last = db.prepare(`SELECT data FROM trades WHERE ${column}=? AND timestamp<=?
    ORDER BY timestamp DESC, ${block} DESC, idx DESC, rowid DESC LIMIT 1`);
  const latest = last.get(address, now);
  if (!latest) return null;
  const dayOld = last.get(address, now - 86400);
  const base = dayOld ?? db.prepare(`SELECT data FROM trades WHERE ${column}=? AND timestamp<=?
    ORDER BY timestamp, ${block}, idx, rowid LIMIT 1`).get(address, now);
  const old=JSON.parse(base.data),next=JSON.parse(latest.data);
  if(!(old.priceQuote>0)||!(next.priceQuote>0))return null;
  return {changeQuote:next.priceQuote-old.priceQuote,percent:(next.priceQuote/old.priceQuote-1)*100,interval:dayOld?'24h':'since launch',basis:dayOld?'24h change: confirmed execution prices in the trading pair, including trader fees':'Change since the first trade: confirmed execution prices in the trading pair, including trader fees',from:old.timestamp,to:next.timestamp};
}

const EMPTY_ACTIVITY = Object.freeze({ volume24h: 0, trades24h: 0, buys24h: 0, sells24h: 0, lastTradeAt: null, lastBuyAt: null });
/**
 * Trading activity per token from an index database: volume over the last 24 hours (in the pair
 * asset, including trader fees), trade counts, and the latest trade and buy times (seconds).
 * One pass over the last day plus two grouped queries, so a listing of every token stays cheap.
 */
/**
 * A block can be stamped a little after this server's clock (validator clock skew, or a local test chain that runs ahead:
 * CI on 7 December 2026 dropped every trade of a fresh launch). On a live read (no `now` given), trades up to this many
 * seconds "in the future" count as now; a read at a fixed `now` stays strict.
 */
export const CLOCK_SKEW_SECONDS = 600;
export function indexedActivity(db, now) {
  const upper = now === undefined ? Math.floor(Date.now() / 1000) + CLOCK_SKEW_SECONDS : now;
  now ??= Math.floor(Date.now() / 1000);
  const column = db.prepare('PRAGMA table_info(trades)').all().some(c => c.name === 'mint') ? 'mint' : 'address';
  const map = new Map();
  const get = key => { let row = map.get(key); if (!row) { row = { ...EMPTY_ACTIVITY }; map.set(key, row); } return row; };
  for (const row of db.prepare(`SELECT ${column} AS token, data FROM trades WHERE timestamp > ? AND timestamp <= ?`).iterate(now - 86400, upper)) {
    const trade = JSON.parse(row.data);
    if (trade.side !== 'buy' && trade.side !== 'sell') continue;
    const entry = get(row.token);
    entry.volume24h += Math.max(0, Number(trade.quoteAmount) || 0); entry.trades24h++;
    if (trade.side === 'buy') entry.buys24h++; else entry.sells24h++;
  }
  for (const row of db.prepare(`SELECT ${column} AS token, MAX(timestamp) AS last FROM trades WHERE timestamp <= ? GROUP BY ${column}`).all(upper)) get(row.token).lastTradeAt = row.last;
  for (const row of db.prepare(`SELECT ${column} AS token, MAX(timestamp) AS last FROM trades WHERE timestamp <= ? AND json_extract(data, '$.side') = 'buy' GROUP BY ${column}`).all(upper)) get(row.token).lastBuyAt = row.last;
  return map;
}
/** The activity fields for one token (zeros when it has never traded). */
export function activityOf(map, address) { return { ...(map.get(address) ?? map.get(String(address).toLowerCase()) ?? EMPTY_ACTIVITY) }; }

/* ---------- Explore model (pure; shared by the web app and tests) ---------- */
export const EXPLORE_TABS = ['trending', 'marketcap', 'new', 'lastsale', 'koth'];
/** King of the Hill (5 November 2026): tokens whose curve is at least 80% sold and that have not graduated yet. */
export const KOTH_PROGRESS = 0.8;
export const PAIR_FILTERS = ['all', 'native', 'usdc', 'xstock'];
export const PER_PAGE = 8;
/** With the Live feed hidden the list shows up to four compact cards per row: three full rows. */
export const PER_PAGE_WIDE = 12;
const identityOf = t => `${t.network ?? 'local'}:${t.address}`;
const capQuote = t => Number(t.spotPrice ?? 0) * Number(t.supply ?? 0);
const progress = t => { const cap = Number(t.saleCap ?? t.supply); return cap > 0 ? Math.min(1, Number(t.sold ?? 0) / cap) : 0; };
/** How much of the curve has sold, 0 to 1 (a completed curve counts as 1). */
export const curveProgress = t => t?.complete ? 1 : progress(t);
/** A King of the Hill contender: 80% or more of its curve sold and not graduated. */
export const isKothContender = t => !t?.graduated && curveProgress(t) >= KOTH_PROGRESS;
/**
 * The King of the Hill: the contender still trading on its curve that is closest to graduating (most of its curve
 * sold, then the higher market cap). Curves already complete are about to graduate and leave the hill.
 */
export function kingOfTheHill(tokens, now = nowSeconds()) {
  return (tokens ?? []).filter(t => isKothContender(t) && !t.complete)
    .sort((a, b) => progress(b) - progress(a) || desc(marketCapUsd(a, now), marketCapUsd(b, now)) || capQuote(b) - capQuote(a) || identityOf(a).localeCompare(identityOf(b)))[0] ?? null;
}
/** 24h volume in dollars, or null when the pair asset has no fresh dollar reference. */
export function volumeUsd(token, now = nowSeconds()) { const rate = freshUsd(token, now); return rate === null ? null : Number(token.volume24h ?? 0) * rate; }
/** Market cap (price × the full supply) in dollars, or null without a fresh dollar reference. */
export function marketCapUsd(token, now = nowSeconds()) { const rate = freshUsd(token, now); return rate === null ? null : capQuote(token) * rate; }
/** Name, ticker, token address (prefix) or creator address (exact) match. */
export function matchesQuery(token, query) {
  const q = String(query ?? '').trim().toLowerCase();
  if (!q) return true;
  if (`${token.name ?? ''} ${token.symbol ?? ''} ${token.metadata?.name ?? ''} ${token.metadata?.symbol ?? ''}`.toLowerCase().includes(q)) return true;
  if (q.length >= 4 && String(token.address ?? '').toLowerCase().startsWith(q)) return true;
  return q.length >= 32 && String(token.creator ?? '').toLowerCase() === q;
}
const pairOf = t => PAIR_FILTERS.includes(t.pair) ? t.pair : 'native';
// Higher first; nulls (unknown) after every known value.
const desc = (a, b) => (a === null || a === undefined) && (b === null || b === undefined) ? 0 : a === null || a === undefined ? 1 : b === null || b === undefined ? -1 : b - a;
/**
 * Order for the "Trending" tab and strip: dollar volume over 24 hours; tokens whose pair has no dollar
 * reference follow, by their trade count; tokens that did not trade follow by latest trade, then age.
 */
function trendingOrder(now) {
  return (a, b) => {
    const va = Number(a.volume24h) > 0, vb = Number(b.volume24h) > 0;
    if (va !== vb) return va ? -1 : 1;
    return desc(volumeUsd(a, now), volumeUsd(b, now)) || (b.trades24h ?? 0) - (a.trades24h ?? 0) || desc(a.lastTradeAt, b.lastTradeAt) || (b.created ?? 0) - (a.created ?? 0);
  };
}
const ORDERS = {
  trending: trendingOrder,
  marketcap: now => (a, b) => desc(marketCapUsd(a, now), marketCapUsd(b, now)) || capQuote(b) - capQuote(a),
  new: () => (a, b) => (b.created ?? 0) - (a.created ?? 0),
  lastsale: () => (a, b) => desc(a.lastBuyAt, b.lastBuyAt) || (b.created ?? 0) - (a.created ?? 0),
  // King of the Hill: the closest to graduating first (curves still trading), then curves waiting to migrate.
  koth: () => (a, b) => Number(!!a.complete) - Number(!!b.complete) || progress(b) - progress(a),
};
/**
 * Filters and orders Explore. Returns the ordered list plus chip counts: pair counts honour the chain
 * filter and search, chain counts honour the pair filter and search, so each chip says what it would show.
 */
export function exploreModel(tokens, { tab = 'trending', pair = 'all', chain = 'all', query = '' } = {}, now = nowSeconds()) {
  const searched = tokens.filter(t => matchesQuery(t, query));
  const inChain = t => chain === 'all' || (t.network ?? 'local') === chain;
  const inPair = t => pair === 'all' || pairOf(t) === pair;
  const pairs = Object.fromEntries(PAIR_FILTERS.map(k => [k, 0])), chains = { all: 0 };
  for (const t of searched) {
    if (inChain(t)) { pairs.all++; pairs[pairOf(t)]++; }
    if (inPair(t)) { chains.all++; const key = t.network ?? 'local'; chains[key] = (chains[key] ?? 0) + 1; }
  }
  const order = (ORDERS[tab] ?? ORDERS.trending)(now);
  // The official $ELPIDA is pinned first on every tab it appears in (Malik, 8 December 2026); King of the Hill keeps its
  // own rule, closest to graduating first.
  const pin = (a, b) => tab === 'koth' ? 0 : Number(isOfficial(b)) - Number(isOfficial(a));
  const items = searched.filter(t => inChain(t) && inPair(t) && (tab !== 'koth' || isKothContender(t)))
    .sort((a, b) => pin(a, b) || order(a, b) || identityOf(a).localeCompare(identityOf(b)));
  return { items, counts: { pair: pairs, chain: chains } };
}
/** One page of a list: page is clamped into range. */
export function pageOf(items, page = 1, perPage = PER_PAGE) {
  const pages = Math.max(1, Math.ceil(items.length / perPage)), at = Math.min(Math.max(1, Math.floor(Number(page) || 1)), pages);
  return { page: at, pages, from: items.length ? (at - 1) * perPage + 1 : 0, to: Math.min(items.length, at * perPage), items: items.slice((at - 1) * perPage, at * perPage) };
}
/** Page buttons with gaps: [1, '…', 4, 5, 6, '…', 34]. */
export function pageButtons(page, pages) {
  const keep = new Set([1, pages, page - 1, page, page + 1].filter(p => p >= 1 && p <= pages));
  if (page <= 3) [2, 3, 4].forEach(p => p <= pages && keep.add(p));
  if (page >= pages - 2) [pages - 1, pages - 2, pages - 3].forEach(p => p >= 1 && keep.add(p));
  const out = []; let last = 0;
  for (const p of [...keep].sort((a, b) => a - b)) { if (p - last > 1) out.push('…'); out.push(p); last = p; }
  return out;
}
/** Trending shows only once this many tokens traded in the last 24 hours (Malik, 7 December 2026): one or two is not a trend. */
export const TRENDING_MIN = 5;
/** Tokens that traded in the last 24 hours, in trending order. Empty (fewer than `min` traded) means the strip stays hidden. */
export function trendingTokens(tokens, limit = 10, now = nowSeconds(), { min = TRENDING_MIN } = {}) {
  const order = trendingOrder(now);
  const traded = tokens.filter(t => Number(t.volume24h) > 0);
  if (traded.length < min) return [];
  return traded.sort((a, b) => order(a, b) || identityOf(a).localeCompare(identityOf(b))).slice(0, limit);
}
/**
 * Creators ranked by the dollar volume their launches traded in the last 24 hours. Only volume with a
 * fresh dollar reference counts; `partial` marks creators with other volume left out of the total.
 */
export function topCreators(tokens, limit = 10, now = nowSeconds()) {
  const by = new Map();
  for (const t of tokens) {
    if (!t.creator || !(Number(t.volume24h) > 0)) continue;
    const solana = String(t.network ?? '').startsWith('solana'), key = solana ? t.creator : String(t.creator).toLowerCase();
    const row = by.get(key) ?? { creator: t.creator, network: t.network ?? 'local', volumeUsd: 0, tokens: 0, partial: false };
    const usd = volumeUsd(t, now);
    if (usd === null) row.partial = true; else row.volumeUsd += usd;
    row.tokens++; by.set(key, row);
  }
  return [...by.values()].filter(r => r.volumeUsd > 0).sort((a, b) => b.volumeUsd - a.volumeUsd || a.creator.localeCompare(b.creator)).slice(0, limit);
}
/** Recent buys joined to the listed token (for its market cap and pair); trades of unknown tokens drop out. */
export function feedRows(trades, tokens, limit = 20) {
  const index = new Map(tokens.map(t => [`${t.network ?? 'local'}:${String(t.address).toLowerCase()}`, t]));
  return (trades ?? []).filter(t => t.side === 'buy').map(trade => ({ trade, token: index.get(`${trade.network ?? 'local'}:${String(trade.address).toLowerCase()}`) }))
    .filter(row => row.token).slice(0, limit);
}
/** Reads and writes the Explore view state in the hash: #/?tab=new&pair=usdc&chain=solana-devnet&q=…&page=2. */
export function exploreStateFromHash(hash) {
  const params = new URLSearchParams(String(hash ?? '').split('?')[1] ?? '');
  const tab = params.get('tab'), pair = params.get('pair');
  // 'graduating' was the tab's name before King of the Hill (5 November 2026); old links still open it.
  return { tab: tab === 'graduating' ? 'koth' : EXPLORE_TABS.includes(tab) ? tab : 'trending', pair: PAIR_FILTERS.includes(pair) ? pair : 'all', chain: params.get('chain') || 'all', query: (params.get('q') ?? '').slice(0, 100), page: Math.max(1, Math.floor(Number(params.get('page')) || 1)) };
}
export function exploreHash({ tab = 'trending', pair = 'all', chain = 'all', query = '', page = 1 } = {}) {
  const params = new URLSearchParams();
  if (tab !== 'trending') params.set('tab', tab);
  if (pair !== 'all') params.set('pair', pair);
  if (chain !== 'all') params.set('chain', chain);
  if (query.trim()) params.set('q', query.trim());
  if (page > 1) params.set('page', String(page));
  const text = params.toString();
  return text ? `#/?${text}` : '#/';
}

/* ---------- Merging indexed listings with live wallet reads ---------- */
/** One key per token across every list the app merges (addresses compared case-insensitively). */
export const tokenKey = (network, address) => `${network}:${String(address).toLowerCase()}`;
const blank = v => v === undefined || v === null || v === '' || (typeof v === 'object' && !Array.isArray(v) && !Object.keys(v).length);
/**
 * Lays a live read (a wallet's chain read or a browser cache) over the indexed listing without erasing what only the
 * index knows: 24h activity, the price change and resolved metadata. A live field replaces the indexed one only when
 * it actually has a value; metadata merges field by field. (A refresh used to drop Solana tokens from Trending and
 * blank images because the live read carried no volume and an empty or partial metadata object.)
 */
export function overlayToken(indexed, live) {
  if (!indexed) return live;
  if (!live) return indexed;
  const out = { ...indexed };
  for (const [key, value] of Object.entries(live)) {
    if (key === 'metadata' || blank(value)) continue;
    out[key] = value;
  }
  const meta = { ...(indexed.metadata ?? {}) };
  for (const [key, value] of Object.entries(live.metadata ?? {})) if (!blank(value)) meta[key] = value;
  if (Object.keys(meta).length) out.metadata = meta;
  for (const key of ['volume24h', 'trades24h', 'buys24h', 'sells24h', 'lastTradeAt', 'lastBuyAt', 'priceChange24h']) if (indexed[key] !== undefined) out[key] = indexed[key];
  return out;
}
