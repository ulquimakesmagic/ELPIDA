// Dollar prices of the Ondo stocks Elpida pairs with on Solana (16 December 2026, "we need all stocks on solana").
// One Ondo token is worth Ondo's share multiplier (its Token-2022 ScaledUiAmount, read on chain) times the share's
// price. The share price is Pyth's regular-session US equity feed (Equity.US.<TICKER>/USD, from Hermes; 338 of Ondo's
// stocks had one on 16 December); a stock Pyth does not cover falls back to the same stock's Ondo price feed on an EVM
// chain we already read, which Ondo publishes per token. A stock with neither has no price, and its pair stays off.
// Reads only, once a minute, for the stocks in the platform record (not all of Ondo's).
import { stockMintCheck, pythFeedFor, issuerOf, stockTicker } from '../../packages/solana/stock-quotes.mjs';
import { hermesJson, latestUpdate, pythHex, PYTH_ID } from './pyth-hermes.mjs';

/** Ondo's stock feeds and Pyth's equity feeds both allow four days (weekends and holidays). */
export const STOCK_MAX_AGE = 345_600;
/** A Pyth reading whose confidence is wider than 2% of its price is not used. */
const MAX_CONF_BPS = 200n;
/** Pyth × multiplier further than 2% from Ondo's own EVM reading of the same token: Ondo's reading is used. */
export const MAX_GAP_BPS = 200;
const FEED_LIST_MS = 24 * 3_600_000;

export class SolanaStockPrices {
  /**
   * `entries()`: the record's stock quotes ({ mint, symbol }); `connection`/`web3`: Solana mainnet; `fetchImpl`: for
   * Hermes; `evm(symbol)`: the same stock's EVM feed reading ({ usd, updatedAt, maxAge, status }) or null.
   */
  constructor({ entries = () => [], connection = null, web3 = null, fetchImpl = globalThis.fetch, evm = () => null, refreshMs = 60_000, now = () => Math.floor(Date.now() / 1000), log = () => {} } = {}) {
    Object.assign(this, { entries, connection, web3, fetchImpl, evm, refreshMs, now, log });
    this.values = new Map();
    this.feeds = null; this.feedsAt = 0;
  }
  /** Hermes' equity feed list, by upper-case symbol (refreshed daily). */
  async feedIndex() {
    if (this.feeds && Date.now() - this.feedsAt < FEED_LIST_MS) return this.feeds;
    const list = await hermesJson(this.fetchImpl, '/v2/price_feeds?asset_type=equity');
    const map = new Map();
    for (const f of Array.isArray(list) ? list : []) if (typeof f?.attributes?.symbol === 'string' && PYTH_ID.test(String(f.id ?? ''))) map.set(f.attributes.symbol.toUpperCase(), pythHex(f.id));
    this.feeds = map; this.feedsAt = Date.now();
    return map;
  }
  async refresh() {
    const stocks = this.entries();
    if (!stocks.length || !this.connection || !this.web3) return 0;
    // Ondo's multiplier, and the mint's state, for each stock.
    const infos = [];
    for (let i = 0; i < stocks.length; i += 100) infos.push(...await this.connection.getMultipleAccountsInfo(stocks.slice(i, i + 100).map(s => new this.web3.PublicKey(s.mint))));
    const feeds = await this.feedIndex().catch(error => { this.log({ event: 'solana_stock_feeds_failed', error: String(error?.message ?? error).slice(0, 160) }); return new Map(); });
    const ids = new Map(stocks.map(s => [s.mint, pythFeedFor(s.symbol, feeds, s.provider ?? 'Ondo')]));
    const wanted = [...new Set([...ids.values()].filter(Boolean))], readings = new Map();
    for (let i = 0; i < wanted.length; i += 100) {
      try { for (const [id, p] of (await latestUpdate(wanted.slice(i, i + 100), { fetchImpl: this.fetchImpl })).parsed) readings.set(id, p); }
      catch (error) { this.log({ event: 'solana_stock_pyth_failed', error: String(error?.message ?? error).slice(0, 160) }); }
    }
    let updated = 0;
    stocks.forEach((s, i) => {
      const check = infos[i] ? stockMintCheck(infos[i].data, infos[i].owner.toBase58(), undefined, issuerOf(s)) : null;
      if (!check?.multiplier) return;
      // xStocks (18 December 2026): Pyth × the mint's own multiplier only; the EVM fallback is Ondo's feed for Ondo's token.
      const provider = s.provider ?? 'Ondo', p = readings.get(ids.get(s.mint)), e = provider === 'Ondo' ? this.evm(s.symbol) : null;
      if (p && p.price > 0n && p.conf * 10_000n <= p.price * MAX_CONF_BPS) {
        const share = Number(p.price) * 10 ** p.expo;
        // Ondo (17 December 2026): a token's price on Solana is the same as on EVM, whose Chainlink feed reads Ondo's
        // synthetic shares oracle. So when Ondo's own EVM reading is fresh and ours differs from it by more than
        // MAX_GAP_BPS, Ondo's is used.
        if (e?.usd > 0 && Math.abs(share * check.multiplier - e.usd) * 10_000 > e.usd * MAX_GAP_BPS) {
          this.log({ event: 'solana_stock_price_gap', symbol: s.symbol, pyth: share * check.multiplier, ondo: e.usd });
          this.values.set(s.mint, { symbol: s.symbol, usd: e.usd, updatedAt: e.updatedAt, maxAge: e.maxAge ?? STOCK_MAX_AGE, source: e.source ?? `${s.symbol} Ondo price feed` });
          updated++;
          return;
        }
        this.values.set(s.mint, { symbol: s.symbol, usd: share * check.multiplier, share, multiplier: check.multiplier, updatedAt: p.publishTime, maxAge: STOCK_MAX_AGE,
          source: `Pyth Equity.US.${stockTicker(s.symbol, provider)}/USD × ${provider} multiplier ${check.multiplier}` });
        updated++;
        return;
      }
      if (e?.usd > 0) { this.values.set(s.mint, { symbol: s.symbol, usd: e.usd, updatedAt: e.updatedAt, maxAge: e.maxAge ?? STOCK_MAX_AGE, source: e.source ?? `${s.symbol} Ondo price feed` }); updated++; }
    });
    return updated;
  }
  start() { const run = () => this.refresh().catch(error => this.log({ event: 'solana_stock_prices_failed', error: String(error?.message ?? error).slice(0, 160) })); run(); this.timer = setInterval(run, this.refreshMs); this.timer.unref?.(); return this; }
  stop() { clearInterval(this.timer); }
  /** Prices by mint for the record's stocks: { symbol, usd, updatedAt, maxAge, status, source }. */
  snapshot() {
    const now = this.now(), live = new Set(this.entries().map(s => s.mint)), out = {};
    for (const [mint, v] of this.values) {
      if (!live.has(mint)) continue;
      const age = now - v.updatedAt;
      out[mint] = { symbol: v.symbol, usd: v.usd, updatedAt: v.updatedAt, maxAge: v.maxAge, status: age >= -300 && age <= v.maxAge ? 'fresh' : 'stale', source: v.source };
    }
    return out;
  }
  /** A LaunchLab listing paired with a stock, given the stock's price; other rows unchanged. */
  decorate(t) {
    if (!t?.launchlab || t.pair !== 'xstock') return t;
    const p = this.snapshot()[t.quoteAddress];
    const provider = this.entries().find(s => s.mint === t.quoteAddress)?.provider ?? 'Ondo';
    return { ...t, stock: { ...(t.stock ?? {}), provider, symbol: t.quoteSymbol, real: true, ...(p ? { price: p.usd, updatedAt: p.updatedAt, maxAge: p.maxAge } : {}) } };
  }
}
