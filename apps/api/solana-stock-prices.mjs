// Dollar prices of the tokenized stocks Elpida pairs with on Solana (16 December 2026, "we need all stocks on solana").
// 18 December 2026 (Malik: "Switch to Jupiter"): Pyth's Hermes needs a paid plan's key, so the price is Jupiter's Price
// API v3 (api.jup.ag/price/v3, the JUPITER_API_KEY the swap uses): the last swapped price of the token on Solana, after
// Jupiter's own checks, which leave out tokens it finds unreliable or that have not traded in 7 days. Elpida adds its own:
// the mint must still pass the issuer check, the token must have at least MIN_LIQUIDITY_USD of liquidity across its
// pools, and the last swap must be no older than STOCK_MAX_AGE (from Jupiter's block id against the current slot).
// For an Ondo stock, Ondo's own EVM price feed for the same token is the fallback, and it wins when Jupiter's price is
// more than MAX_GAP_BPS away from it. A stock with no price that passes stays off. Reads once a minute, for the stocks
// in the platform record only.
import { stockMintCheck, issuerOf } from '../../packages/solana/stock-quotes.mjs';

export const JUPITER_PRICE_API = 'https://api.jup.ag/price/v3';
/** A last swap up to four days old still counts (weekends and holidays, as Ondo's feeds allow). */
export const STOCK_MAX_AGE = 345_600;
/** Below this much liquidity (USD, across all pools) a last-swap price is too easy to move, so it is not used. */
export const MIN_LIQUIDITY_USD = 25_000;
/** Jupiter's price further than 2% from Ondo's own EVM reading of the same token: Ondo's reading is used. */
export const MAX_GAP_BPS = 200;
/** Solana slots are about 400 ms apart; a slot count is turned into seconds with this (an estimate, rounded up). */
const SLOT_SECONDS = 0.4;
const BASE58 = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;

/** Jupiter Price API v3 for up to 50 mints: Map(mint → { usdPrice, blockId, liquidity, decimals }), only entries it priced. */
export async function jupiterPrices(mints, { fetchImpl = fetch, apiKey } = {}) {
  const ids = [...new Set(mints)].filter(m => BASE58.test(String(m)));
  if (!ids.length) return new Map();
  if (ids.length > 50) throw new Error('Jupiter prices: up to 50 mints at a time');
  if (!apiKey) throw new Error('Jupiter prices: JUPITER_API_KEY is not set');
  const r = await fetchImpl(`${JUPITER_PRICE_API}?ids=${ids.join(',')}`, { redirect: 'error', signal: AbortSignal.timeout(15_000), headers: { accept: 'application/json', 'x-api-key': apiKey } });
  if (!r.ok) throw new Error(`Jupiter prices: HTTP ${r.status}`);
  const j = await r.json(), out = new Map();
  for (const id of ids) {
    const p = j?.[id];
    const usdPrice = Number(p?.usdPrice), blockId = Number(p?.blockId), liquidity = Number(p?.liquidity), decimals = Number(p?.decimals);
    if (Number.isFinite(usdPrice) && usdPrice > 0 && Number.isSafeInteger(blockId) && blockId > 0) out.set(id, { usdPrice, blockId, liquidity: Number.isFinite(liquidity) ? liquidity : 0, decimals });
  }
  return out;
}

export class SolanaStockPrices {
  /**
   * `entries()`: the record's stock quotes ({ mint, symbol, provider, ... }); `connection`/`web3`: Solana mainnet;
   * `jupiterKey`/`fetchImpl`: for Jupiter's Price API; `evm(symbol)`: the same Ondo stock's EVM feed reading
   * ({ usd, updatedAt, maxAge, source }) or null.
   */
  constructor({ entries = () => [], connection = null, web3 = null, fetchImpl = globalThis.fetch, jupiterKey = null, evm = () => null, refreshMs = 60_000, now = () => Math.floor(Date.now() / 1000), log = () => {} } = {}) {
    Object.assign(this, { entries, connection, web3, fetchImpl, jupiterKey, evm, refreshMs, now, log });
    this.values = new Map();
  }
  async refresh() {
    const stocks = this.entries();
    if (!stocks.length || !this.connection || !this.web3) return 0;
    // The mint's state (issuer, pause, hook) and multiplier, for each stock.
    const infos = [];
    for (let i = 0; i < stocks.length; i += 100) infos.push(...await this.connection.getMultipleAccountsInfo(stocks.slice(i, i + 100).map(s => new this.web3.PublicKey(s.mint))));
    const prices = new Map();
    let slot = null;
    if (this.jupiterKey) {
      try {
        slot = await this.connection.getSlot('confirmed');
        for (let i = 0; i < stocks.length; i += 50) for (const [m, p] of await jupiterPrices(stocks.slice(i, i + 50).map(s => s.mint), { fetchImpl: this.fetchImpl, apiKey: this.jupiterKey })) prices.set(m, p);
      } catch (error) { this.log({ event: 'solana_stock_jupiter_failed', error: String(error?.message ?? error).slice(0, 160) }); }
    }
    const now = this.now();
    let updated = 0;
    stocks.forEach((s, i) => {
      const issuer = issuerOf(s);
      const check = infos[i] ? stockMintCheck(infos[i].data, infos[i].owner.toBase58(), undefined, issuer) : null;
      if (!check?.multiplier || check.problems.some(p => p.startsWith('not minted by'))) return;
      const provider = s.provider ?? 'Ondo', j = prices.get(s.mint), e = provider === 'Ondo' ? this.evm(s.symbol) : null;
      const behind = j && Number.isSafeInteger(slot) ? Math.max(0, slot - j.blockId) : null;
      if (j && behind != null && j.liquidity >= MIN_LIQUIDITY_USD && (!Number.isFinite(j.decimals) || j.decimals === issuer.decimals)) {
        // Ondo (17 December 2026): a token's price on Solana is the same as on EVM, whose Chainlink feed reads Ondo's
        // synthetic shares oracle. So when Ondo's own EVM reading is fresh and Jupiter's differs from it by more than
        // MAX_GAP_BPS, Ondo's is used.
        if (e?.usd > 0 && Math.abs(j.usdPrice - e.usd) * 10_000 > e.usd * MAX_GAP_BPS) {
          this.log({ event: 'solana_stock_price_gap', symbol: s.symbol, jupiter: j.usdPrice, ondo: e.usd });
          this.values.set(s.mint, { symbol: s.symbol, usd: e.usd, updatedAt: e.updatedAt, maxAge: e.maxAge ?? STOCK_MAX_AGE, source: e.source ?? `${s.symbol} Ondo price feed` });
          updated++;
          return;
        }
        this.values.set(s.mint, { symbol: s.symbol, usd: j.usdPrice, multiplier: check.multiplier, updatedAt: now - Math.ceil(behind * SLOT_SECONDS), maxAge: STOCK_MAX_AGE,
          liquidity: j.liquidity, source: `Jupiter last swap price, ${Math.round(j.liquidity).toLocaleString('en-US')} USD liquidity` });
        updated++;
        return;
      }
      if (j && j.liquidity < MIN_LIQUIDITY_USD) this.log({ event: 'solana_stock_thin', symbol: s.symbol, liquidity: Math.round(j.liquidity) });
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
