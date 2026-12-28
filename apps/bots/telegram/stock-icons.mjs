// The real token icons of Elpida's tokenized stocks for the Telegram emoji pack (Malik, 21 Dec 2026: "use the actual
// token icons in the case of tokenized stocks"). Each stock's emoji is the icon Elpida's own site shows for it, read from
// the running Elpida server, so the bot and the site always match and the issuers' rules stay in one place:
// - /api/public/stock-icon/<TICKER>on.png: Ondo's icon for the company (Ondo's catalog, cdn.ondo.finance);
// - /api/public/coinbase-stock-icon/<TICKER>c.png: Coinbase's icon for its Base token (Ondo's for the company first);
// - /api/public/robinhood-stock-icon/<address>.png: Robinhood's icon for its token (Ondo's for the company first, since
//   Robinhood's own logo is its feather for every token, Malik 24 Nov 2026).
// A stock with no icon from any of them keeps Elpida's ticker badge, and the draw script names it.
import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { underlying } from '../core/icons.mjs';
import { sniffImage } from '../../api/coinbase-stocks.mjs';

const MAX_ICON_BYTES = 1024 * 1024;
const ISSUERS = { 'base-mainnet': 'coinbase', 'robinhood-mainnet': 'robinhood' };

/** ticker → [{ issuer, symbol, address }] for every stock in config/stocks/*.json. */
export function stockIssuers(dir = fileURLToPath(new URL('../../../config/stocks/', import.meta.url))) {
  const out = new Map();
  let files = []; try { files = readdirSync(dir).filter(f => f.endsWith('.json')).sort(); } catch { return out; }
  for (const f of files) {
    let doc = {}; try { doc = JSON.parse(readFileSync(`${dir}/${f}`, 'utf8')); } catch { continue; }
    const issuer = ISSUERS[doc.network] ?? 'ondo';
    for (const x of doc.stocks ?? []) {
      const t = underlying(x?.symbol); if (!t) continue;
      if (!out.has(t)) out.set(t, []);
      out.get(t).push({ issuer, symbol: String(x.symbol), address: String(x.address ?? '') });
    }
  }
  return out;
}

/** The site paths to try for a ticker, best first: Ondo's icon for the company, then each issuer's own route. */
export function stockIconPaths(ticker, tokens = []) {
  const t = String(ticker ?? ''); if (!/^[A-Z0-9.]{1,10}$/.test(t)) return [];
  const paths = [{ path: `/api/public/stock-icon/${t}on.png`, source: 'Ondo' }];
  for (const x of tokens) {
    if (x.issuer === 'coinbase' && /^[A-Z.]{1,8}c$/.test(x.symbol)) paths.push({ path: `/api/public/coinbase-stock-icon/${x.symbol}.png`, source: 'Coinbase' });
    if (x.issuer === 'robinhood' && /^0x[0-9a-fA-F]{40}$/.test(x.address)) paths.push({ path: `/api/public/robinhood-stock-icon/${x.address.toLowerCase()}.png`, source: 'Robinhood' });
  }
  return paths.filter((p, i, all) => all.findIndex(q => q.path === p.path) === i);
}

/**
 * Reads each ticker's icon from the Elpida server at `site`. Returns { icons: Map(ticker → { bytes, source }), missing:
 * [tickers], unreachable } where unreachable is true when the server could not be reached at all.
 */
export async function fetchStockIcons({ site, tickers, issuers = stockIssuers(), fetchImpl = fetch, timeoutMs = 15_000 }) {
  const base = String(site ?? '').replace(/\/+$/, '');
  if (!/^https?:\/\/[^/\s]+$/.test(base)) throw new Error('Give the Elpida server as a plain address, like http://127.0.0.1:3000 or https://elpida.fun.');
  const icons = new Map(), missing = [];
  let reached = false;
  const one = async ticker => {
    let found = null;
    for (const { path, source } of stockIconPaths(ticker, issuers.get(ticker) ?? [])) {
      let r; try { r = await fetchImpl(`${base}${path}`, { redirect: 'error', signal: AbortSignal.timeout(timeoutMs) }); } catch { continue; }
      reached = true;
      if (!r.ok) continue;
      const bytes = Buffer.from(await r.arrayBuffer());
      if (bytes.length < 64 || bytes.length > MAX_ICON_BYTES || !sniffImage(bytes)) continue;
      found = { bytes, source }; break;
    }
    return found;
  };
  // Four at a time: about 500 stocks (Ulquiorra, 28 Dec 2026) one by one would take minutes.
  for (let i = 0; i < tickers.length; i += 4) {
    const part = tickers.slice(i, i + 4), got = await Promise.all(part.map(one));
    part.forEach((t, k) => { if (got[k]) icons.set(t, got[k]); else missing.push(t); });
  }
  return { icons, missing, unreachable: !reached && tickers.length > 0 };
}
