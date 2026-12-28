// GMGN's token security data for the (i) info card, through its official OpenAPI (github.com/GMGNAI/gmgn-skills, read
// 28 Dec 2026). GMGN's terms (13.2) ask for its written consent before commercial use; Ulquiorra says GMGN allowed it for
// their projects (28 Dec 2026). Off unless the server has GMGN_API_KEY. It fills only what the other sources left empty,
// and names GMGN each time.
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
  return { honeypot: pot, sellTax: percent(d.sell_tax), lpBurned: d.burn_status === 'burn' ? true : null, top10: percent(d.top_10_holder_rate),
    insiders: percent(d.suspected_insider_hold_rate), bundledVolume: percent(d.bundler_trader_amount_rate), sniperWallets: above0(d.sniper_count, 1e6) };
}

/**
 * Asks GMGN, one request a token. Every request during a cooldown makes GMGN's ban longer, so after a rate limit nothing
 * is asked until it ends. `why` holds the last failure in plain words, for the admin's Data sources screen.
 */
export class GmgnSource {
  constructor({ key, fetchImpl = fetch, now = () => Date.now(), log = () => {}, sleep = ms => new Promise(r => setTimeout(r, ms)) }) { Object.assign(this, { fetchImpl, now, log, sleep, until: 0, next: 0, why: null }); Object.defineProperty(this, 'key', { value: key, enumerable: false }); }
  async security(address, chain) {
    const id = GMGN_CHAINS[chain];
    if (!this.key || !id || this.now() < this.until) return null;
    const slot = Math.max(this.now(), this.next), wait = slot - this.now();
    if (wait > MAX_WAIT_MS) return null;
    this.next = slot + GAP_MS;
    if (wait) { await this.sleep(wait); if (this.now() < this.until) return null; }
    try {
      const q = new URLSearchParams({ chain: id, address, timestamp: String(Math.floor(this.now() / 1000)), client_id: randomUUID() });
      const r = await this.fetchImpl(`${HOST}/v1/token/security?${q}`, { redirect: 'error', signal: AbortSignal.timeout(6_000), headers: { accept: 'application/json', 'X-APIKEY': this.key } });
      const j = await r.json().catch(() => null);
      if (r.status === 429) {
        const reset = Number(r.headers.get('x-ratelimit-reset') ?? j?.reset_at) * 1000;
        this.until = Math.min(Math.max(Number.isFinite(reset) ? reset : 0, this.now() + 5_000), this.now() + 600_000);
      }
      const out = r.ok && j?.code === 0 ? readSecurity(j.data, chain) : null;
      this.why = out ? null : r.status === 429 ? 'rate limit, waiting' : r.status === 401 || r.status === 403 ? `refused (${r.status}): check the key, and that this server reaches GMGN over IPv4` : `HTTP ${r.status}`;
      if (!out) this.log({ event: 'bot_gmgn_error', status: r.status });
      return out;
    } catch { this.why = 'no answer'; this.log({ event: 'bot_gmgn_error', status: null }); return null; }
  }
}
