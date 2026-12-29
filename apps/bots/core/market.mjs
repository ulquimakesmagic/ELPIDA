// Trending, runners and search in the chat bots (Malik, 21 December 2026, from Cove's bot): Elpida's own launches,
// ranked from the server's indexed trades over 5 minutes to 24 hours, with a chain filter. Read-only. The server passes
// `rows()`, which lists every indexed Elpida token with its market activity (apps/api/market-activity.mjs windows);
// this module caches it for 30 seconds and ranks it.
import { chainIcon, rankIcon, quoteIcon } from './icons.mjs';
import { carryUnit } from './numbers.mjs';

export const WINDOWS = Object.freeze(['5m', '1h', '6h', '24h']);
export const MARKET_TTL_MS = 30_000, MARKET_ROWS = 10;
const esc = s => String(s ?? '').replace(/[*`{}]/g, '');

export class MarketFeed {
  constructor(rows, { now = () => Date.now(), ttlMs = MARKET_TTL_MS } = {}) { Object.assign(this, { source: rows, now, ttlMs }); this.cache = null; }
  async rows() {
    if (this.cache && this.now() - this.cache.at < this.ttlMs) return this.cache.rows;
    const rows = (await this.source()).filter(r => r && r.address && r.symbol && r.chain);
    this.cache = { at: this.now(), rows };
    return rows;
  }
}

const volume = w => (Number(w?.buyVolume) || 0) + (Number(w?.sellVolume) || 0);
const trades = w => (Number(w?.buys) || 0) + (Number(w?.sells) || 0);
/** Trending: most traders in the window, then most trades, then volume. Runners: the biggest price rise. */
export function rank(rows, { kind, window, chain = 'all', limit = MARKET_ROWS }) {
  const inChain = rows.filter(r => chain === 'all' || r.chain === chain);
  if (kind === 'runners') return inChain.filter(r => Number.isFinite(r.market?.[window]?.change) && r.market[window].change > 0 && trades(r.market[window]) > 0)
    .sort((a, b) => b.market[window].change - a.market[window].change).slice(0, limit);
  return inChain.filter(r => trades(r.market?.[window]) > 0)
    .sort((a, b) => (b.market[window].traders ?? 0) - (a.market[window].traders ?? 0) || trades(b.market[window]) - trades(a.market[window]) || volume(b.market[window]) - volume(a.market[window]))
    .slice(0, limit);
}

/** Tokens whose ticker, name or address matches the query: exact ticker or address first. */
export function search(rows, query, limit = 8) {
  const q = String(query ?? '').trim().replace(/^\$/, '').toLowerCase();
  if (!q) return [];
  const score = r => {
    const sym = String(r.symbol).toLowerCase(), name = String(r.name ?? '').toLowerCase(), addr = String(r.address).toLowerCase();
    if (addr === q || sym === q) return 3;
    if (sym.startsWith(q) || name.startsWith(q)) return 2;
    if (q.length >= 2 && (sym.includes(q) || name.includes(q))) return 1;
    return 0;
  };
  return rows.map(r => ({ r, s: score(r) })).filter(x => x.s > 0).sort((a, b) => b.s - a.s || volume(b.r.market?.['24h']) - volume(a.r.market?.['24h'])).slice(0, limit).map(x => x.r);
}

export function compact(n) {
  const v = Number(n);
  if (!Number.isFinite(v) || v <= 0) return '0';
  for (const [d, s] of [[1e9, 'B'], [1e6, 'M'], [1e3, 'K']]) if (v >= d) return carryUnit(`${(v / d).toFixed(v / d >= 100 ? 0 : 1).replace(/\.0$/, '')}${s}`);
  return v >= 1 ? v.toFixed(2).replace(/\.?0+$/, '') : v.toPrecision(2);
}
const signed = c => `${c >= 0 ? '+' : ''}${Math.abs(c) >= 1000 ? Math.round(c).toLocaleString('en-US') : c.toFixed(1)}%`;
/** Market cap in the quote coin: spot price (quote per token) times supply. */
export const marketCap = r => (Number(r.spotPrice) || 0) * (Number(r.supply) || 1_000_000_000);

/** One line per token for a list. */
export function marketLine(r, i, window) {
  const w = r.market?.[window] ?? {}, qi = quoteIcon(r.quoteSymbol), q = `${qi ? `{e:${qi}} ` : ''}${esc(r.quoteSymbol ?? '')}`;
  const rank = rankIcon(i) ? `{e:${rankIcon(i)}}` : `**${i + 1}.**`;
  const parts = [`${rank} **$${esc(r.symbol)}** · {e:${chainIcon(r.chain)}} ${esc(r.chainName)}`];
  if (Number.isFinite(w.change)) parts.push(`{e:${w.change >= 0 ? 'up' : 'down'}} ${signed(w.change)}`);
  parts.push(`${trades(w)} trades`);
  if (volume(w) > 0) parts.push(`{e:volume} ${compact(volume(w))} ${q}`);
  if (marketCap(r) > 0) parts.push(`{e:mcap} ${compact(marketCap(r))} ${q}`);
  return parts.join(' · ');
}

export function installMarketTools(Engine) {
  const P = Engine.prototype;
  P.marketOn = function () { return !!this.market; };
  /** Trending or runners for one window and chain; each EVM row gets a Buy button. */
  P.showMarket = async function (userId, io, { kind = 'trending', window = '1h', chain = 'all', replace = false } = {}) {
    if (!this.marketOn()) return io.send({ text: 'Market lists are not available on this server right now.' });
    if (!WINDOWS.includes(window)) window = '1h';
    const all = await this.market.rows(), list = rank(all, { kind, window, chain });
    const s = this.session(userId); s.marketList = list.map(r => ({ chain: r.chain, address: r.address, symbol: r.symbol }));
    const title = kind === 'runners' ? `{e:runners} **Runners** · ${window}` : `{e:trending} **Trending on Elpida** · ${window}`;
    const where = chain === 'all' ? 'All chains' : this.chainName(chain);
    const body = list.length ? list.map((r, i) => marketLine(r, i, window)) : [kind === 'runners' ? `No Elpida token is up over the last ${window} on ${where === 'All chains' ? 'any chain' : where}.` : `No Elpida trades in the last ${window} on ${where === 'All chains' ? 'any chain' : where}.`];
    const short = kind === 'runners' ? 'r' : 't';
    const chains = [...new Set(all.map(r => r.chain))];
    const buttons = [WINDOWS.map(w => ({ label: w, data: `mk:${short}:${w}:${chain}:r`, ...(w === window ? { style: 'primary' } : {}) }))];
    // The chosen window and chain are blue rather than marked in the label, so every label fits three to a row.
    const filter = [{ label: 'All', data: `mk:${short}:${window}:all:r`, icon: 'chains', ...(chain === 'all' ? { style: 'primary' } : {}) }, ...chains.slice(0, 8).map(c => ({ label: String(this.chainName(c)).replace(/ Chain$/, ''), data: `mk:${short}:${window}:${c}:r`, icon: chainIcon(c), ...(c === chain ? { style: 'primary' } : {}) }))];
    for (let i = 0; i < filter.length; i += 3) buttons.push(filter.slice(i, i + 3));
    const buys = list.map((r, i) => ({ r, i })).filter(({ r }) => this.canTrade(r.chain)).slice(0, 6).map(({ r, i }) => ({ label: `$${esc(r.symbol).slice(0, 7)}`, data: `qb:${i}`, icon: 'buy', style: 'success' }));
    if (buys.length) buttons.push(buys.slice(0, 3), ...(buys.length > 3 ? [buys.slice(3)] : []));
    buttons.push([{ label: kind === 'runners' ? 'Trending' : 'Runners', data: `mk:${kind === 'runners' ? 't' : 'r'}:${window}:${chain}:r`, icon: kind === 'runners' ? 'trending' : 'runners' }, { label: 'Refresh', data: `mk:${short}:${window}:${chain}:r`, icon: 'refresh' }, { label: 'Home', data: 'menu', icon: 'home' }]);
    return this.show(io, { text: [title, `${where} · ranked from Elpida's own trades`, '', ...body, ...(list.some(r => this.canTrade(r.chain)) ? ['', '{e:buy} Tap a green ticker to buy it.'] : [])].join('\n'), buttons }, replace);
  };
  P.searchTokens = async function (userId, io, query) {
    if (!this.marketOn()) return io.send({ text: 'Search is not available on this server right now.' });
    const q = String(query ?? '').trim();
    if (!q) { const s = this.session(userId); s.flow = 'search'; s.step = 'query'; s.draft = {}; return io.send({ text: '{e:search} Send a ticker, name or contract address to search Elpida tokens.', input: { label: 'Ticker, name or address', max: 64 } }); }
    this.reset(userId);
    const list = search(await this.market.rows(), q.slice(0, 64));
    const s = this.session(userId); s.marketList = list.map(r => ({ chain: r.chain, address: r.address, symbol: r.symbol }));
    if (!list.length) return io.send({ text: `No Elpida token matches “${esc(q).slice(0, 40)}”.`, buttons: [[{ label: 'Search again', data: 'go:search', icon: 'search' }, { label: 'Trending', data: 'mk:t:1h:all', icon: 'trending' }]] });
    const lines = list.map((r, i) => `${marketLine(r, i, '24h')}\n   \`${r.address}\``);
    const buys = list.map((r, i) => ({ r, i })).filter(({ r }) => this.canTrade(r.chain)).slice(0, 6).map(({ r, i }) => ({ label: `$${esc(r.symbol).slice(0, 7)}`, data: `qb:${i}`, icon: 'buy', style: 'success' }));
    const rows = []; for (let i = 0; i < buys.length; i += 3) rows.push(buys.slice(i, i + 3));
    rows.push([{ label: 'Search again', data: 'go:search', icon: 'search' }, { label: 'Home', data: 'menu', icon: 'home' }]);
    return io.send({ text: [`{e:search} **Results for “${esc(q).slice(0, 40)}”** · last 24h`, '', ...lines].join('\n'), buttons: rows });
  };
  /** Starts a buy of a listed token: the network and token are already chosen. */
  P.quickBuy = async function (userId, io, index) {
    const pick = this.session(userId).marketList?.[Number(index)];
    if (!pick || !this.canTrade(pick.chain)) throw new Error('That list has changed. Open it again.');
    return this.startTokenFlow(userId, io, 'buy', pick.address, pick.chain);
  };
}
