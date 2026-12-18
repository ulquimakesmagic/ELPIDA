// xStocks' icons (Malik, 18 December 2026: "use proper icons to represent the tokens"). The server serves them from this
// origin (/api/public/xstock-icon/<TICKER>x.png): Ondo's icon for the same company first, as for Coinbase's and
// Robinhood's stocks (apps/api/server.mjs), then the icon Jupiter's verified token list gives the xStock itself, fetched
// by the server and checked to be a small PNG, JPEG or WebP. Only the xStocks the Solana swap lists (the platform
// record's) have a Jupiter icon here; any other symbol gets none, and the page shows its ticker tile.
import { sniffImage } from './coinbase-stocks.mjs';

const ICON_RETRY_MS = 3_600_000, MAX_ICON_BYTES = 1024 * 1024;

/** `iconUrl(symbol)`: the https icon URL Jupiter lists for that xStock, or null. */
export function createXStockIcons({ iconUrl = async () => null, fetchImpl = fetch, now = () => Date.now(), log = () => {} } = {}) {
  const icons = new Map(), failed = new Map();
  async function icon(symbol) {
    if (!/^[A-Z.]{1,8}x$/.test(String(symbol))) return null;
    if (icons.has(symbol)) return icons.get(symbol);
    if ((failed.get(symbol) ?? 0) > now()) return null;
    let url = null;
    try { const u = new URL(String(await iconUrl(symbol) ?? '')); if (u.protocol === 'https:') url = u.href; } catch { url = null; }
    if (!url) return null;
    try {
      const r = await fetchImpl(url, { redirect: 'follow', signal: AbortSignal.timeout(10_000) });
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      const bytes = Buffer.from(await r.arrayBuffer());
      const type = sniffImage(bytes);
      if (bytes.length < 64 || bytes.length > MAX_ICON_BYTES || !type) throw new Error('not a PNG, JPEG or WebP');
      const value = { bytes, type };
      icons.set(symbol, value); return value;
    } catch (e) { failed.set(symbol, now() + ICON_RETRY_MS); log({ event: 'xstock_icon_unavailable', symbol, error: String(e?.message ?? e).slice(0, 80) }); return null; }
  }
  return { icon };
}
