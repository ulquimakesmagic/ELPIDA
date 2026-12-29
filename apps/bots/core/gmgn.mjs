// GMGN's token security data for the (i) info card, through its official OpenAPI (github.com/GMGNAI/gmgn-skills, read
// 28 Dec 2026). GMGN's terms (13.2) ask for its written consent before commercial use; Ulquiorra says GMGN allowed it for
// their projects (28 Dec 2026). Off unless the server has GMGN_API_KEY. It fills only what the other sources left empty.
import { randomUUID } from 'node:crypto';

const HOST = 'https://openapi.gmgn.ai';
export const GMGN_CHAINS = Object.freeze({ solana: 'sol', 'ethereum-mainnet': 'eth', 'bnb-mainnet': 'bsc', 'base-mainnet': 'base', 'arbitrum-mainnet': 'arbitrum', 'robinhood-mainnet': 'robinhood', 'hyperevm-mainnet': 'hyperevm' });
// The free plan allows 5 requests a second: 4 are used, and a card that would wait over 3 seconds goes without.
const GAP_MS = 250, MAX_WAIT_MS = 3_000;

// A 0 may be "none" or "not measured" (GMGN does not say which), so only a figure above 0 is used: it is never shown as a pass.
const above0 = (v, max) => { if (v == null || v === '' || typeof v === 'boolean') return null; const n = Number(v); return Number.isFinite(n) && n > 0 && n <= max ? n : null; };
const percent = v => { const n = above0(v, 1); return n == null ? null : n * 100; }; // GMGN's rates run from 0 to 1

/** GMGN's /v1/token/security answer as the card uses it; null in a field means not measured. */
export function readSecurity(d, chain) {
  if (!d || typeof d !== 'object') return null;
  const pot = chain === 'solana' ? null : { yes: true, no: false }[String(d.is_honeypot ?? '').toLowerCase()] ?? null;
  return { honeypot: pot, renounced: chain === 'solana' ? null : { yes: true, no: false }[String(d.owner_renounced ?? '').toLowerCase()] ?? null, sellTax: percent(d.sell_tax), lpBurned: d.burn_status === 'burn' ? true : null, top10: percent(d.top_10_holder_rate),
    insiders: percent(d.suspected_insider_hold_rate), bundledVolume: percent(d.bundler_trader_amount_rate), sniperWallets: above0(d.sniper_count, 1e6) };
}

const text = (v, n) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, n) : null);
/** /v1/token/info as the card uses it. Its texts are written by whoever made the token. */
export function readInfo(d) {
  if (!d || typeof d !== 'object') return null;
  return { description: text(d.link?.description, 600), liquidity: above0(d.pool?.liquidity ?? d.liquidity, 1e15), athPrice: above0(d.ath_price, 1e15), holders: above0(d.holder_count, 1e10),
    website: text(d.link?.website, 300), twitter: text(d.link?.twitter_username, 60), telegram: text(d.link?.telegram, 300) };
}
/** /v1/market/token_top_holders as [{ address, pct }], wallets only. */
export function readHolders(d) {
  const rows = (Array.isArray(d?.list) ? d.list : []).filter(x => x && Number(x.addr_type) !== 2 && /^(0x[0-9a-fA-F]{40}|[1-9A-HJ-NP-Za-km-z]{32,44})$/.test(String(x.address ?? '')) && !/^0x0{36}(0000|dead)$/i.test(x.address));
  const out = rows.map(x => ({ address: x.address, pct: percent(x.amount_percentage) })).filter(x => x.pct != null).slice(0, 10);
  return out.length ? out : null;
}

/**
 * Asks GMGN, one request a token. Every request during a cooldown makes GMGN's ban longer, so after a rate limit nothing
 * is asked until it ends. `why` holds the last failure in plain words, for the admin's Data sources screen.
 */
export class GmgnSource {
  constructor({ key, fetchImpl = fetch, now = () => Date.now(), log = () => {}, sleep = ms => new Promise(r => setTimeout(r, ms)) }) { Object.assign(this, { fetchImpl, now, log, sleep, until: 0, next: 0, why: null, keep: new Map() }); Object.defineProperty(this, 'key', { value: key, enumerable: false }); }
  /** Honeypot flag, taxes and holder shares. */
  security(address, chain) { return this.ask('/v1/token/security', { address, chain }, readSecurity); }
  /** Description, main pool liquidity, all-time high and links. */
  info(address, chain) { return this.kept('/v1/token/info', { address, chain }, readInfo); }
  /** The ten largest wallets with their share, pools and exchanges left out. It costs five requests' worth. */
  holders(address, chain) { return this.kept('/v1/market/token_top_holders', { address, chain, extra: { limit: '30', order_by: 'amount_percentage', direction: 'desc' } }, readHolders, 5); }
  /** An answer kept for a minute, so Refresh does not spend the plan's requests on what hardly moves. */
  async kept(path, o, read, weight) {
    const key = `${path}:${o.chain}:${o.address}`, hit = this.keep.get(key);
    if (hit && this.now() - hit.at < 60_000) return hit.value;
    const value = await this.ask(path, o, read, weight);
    if (value) { if (this.keep.size > 500) this.keep.clear(); this.keep.set(key, { at: this.now(), value }); }
    return value;
  }
  async ask(path, { address, chain, extra = {} }, read, weight = 1) {
    const id = GMGN_CHAINS[chain];
    if (!this.key || !id || this.now() < this.until) return null;
    // A heavy request needs the plan's whole allowance free, so it also waits for the ones before it to drain.
    const slot = Math.max(this.now(), this.next + (weight - 1) * GAP_MS), wait = slot - this.now();
    if (wait > MAX_WAIT_MS) return null;
    this.next = slot + GAP_MS * weight;
    if (wait) { await this.sleep(wait); if (this.now() < this.until) return null; }
    try {
      const q = new URLSearchParams({ chain: id, address, timestamp: String(Math.floor(this.now() / 1000)), client_id: randomUUID(), ...extra });
      const r = await this.fetchImpl(`${HOST}${path}?${q}`, { redirect: 'error', signal: AbortSignal.timeout(6_000), headers: { accept: 'application/json', 'X-APIKEY': this.key } });
      const j = await r.json().catch(() => null);
      if (r.status === 429) {
        const reset = Number(r.headers.get('x-ratelimit-reset') ?? j?.reset_at) * 1000;
        this.until = Math.min(Math.max(Number.isFinite(reset) ? reset : 0, this.now() + 5_000), this.now() + 600_000);
      }
      const out = r.ok && j?.code === 0 ? read(j.data, chain) : null;
      this.why = out ? null : r.status === 429 ? 'rate limit, waiting' : r.status === 401 || r.status === 403 ? `refused (${r.status}): check the key, and that this server reaches GMGN over IPv4` : `HTTP ${r.status}`;
      if (!out) this.log({ event: 'bot_gmgn_error', status: r.status });
      return out;
    } catch { this.why = 'no answer'; this.log({ event: 'bot_gmgn_error', status: null }); return null; }
  }
}
