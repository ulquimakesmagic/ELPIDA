// Display identity for tokenized stocks: the underlying company or fund and the issuer, read from the token symbol
// (Ondo appends "on", xStocks "x"; Elpida's test stand-ins start with "t"). Display only: it never decides what can be
// launched or how anything is priced. Ondo stocks show Ondo's own token icon, served through this site
// (/api/public/stock-icon, apps/api/stock-catalog.mjs); anything without one shows its ticker on a colour of its own.
// Company names come from Ondo's catalog when it is loaded (`catalog`), else from the short list below.

export const STOCK_UNDERLYINGS = Object.freeze({
  // `tone` is a colour slot (0-7, see styles.css), set by hand so stocks shown together never share a colour.
  AAPL: { company: 'Apple Inc.', type: 'Stock', tone: 7 },
  AMD: { company: 'Advanced Micro Devices', type: 'Stock', tone: 3 },
  AMZN: { company: 'Amazon.com, Inc.', type: 'Stock', tone: 6 },
  COIN: { company: 'Coinbase Global, Inc.', type: 'Stock', tone: 0 },
  CRCL: { company: 'Circle Internet Group', type: 'Stock', tone: 2 },
  DELL: { company: 'Dell Technologies', type: 'Stock', tone: 6 },
  GOOGL: { company: 'Alphabet Inc. (Class A)', type: 'Stock', tone: 5 },
  HOOD: { company: 'Robinhood Markets, Inc.', type: 'Stock', tone: 2 },
  INTC: { company: 'Intel Corporation', type: 'Stock', tone: 5 },
  META: { company: 'Meta Platforms, Inc.', type: 'Stock', tone: 7 },
  MSFT: { company: 'Microsoft Corporation', type: 'Stock', tone: 5 },
  MSTR: { company: 'Strategy Inc.', type: 'Stock', tone: 1 },
  NFLX: { company: 'Netflix, Inc.', type: 'Stock', tone: 4 },
  NVDA: { company: 'NVIDIA Corporation', type: 'Stock', tone: 2 },
  ORCL: { company: 'Oracle Corporation', type: 'Stock', tone: 0 },
  PLTR: { company: 'Palantir Technologies', type: 'Stock', tone: 1 },
  TSLA: { company: 'Tesla, Inc.', type: 'Stock', tone: 4 },
  QQQ: { company: 'Invesco QQQ Trust', type: 'ETF', tone: 3 },
  SGOV: { company: 'iShares 0-3 Month Treasury Bond ETF', type: 'ETF', tone: 1 },
  SPY: { company: 'SPDR S&P 500 ETF Trust', type: 'ETF', tone: 0 },
});

/** Tickers with an operator-supplied logo at /assets/stocks/<TICKER>.png, used where the issuer has no icon. */
export const STOCK_LOGOS = new Set([]);

/** The issuer icon URL for an Ondo stock (a test stand-in uses the stock it imitates), or null. */
export function stockIconUrl(symbol) {
  const m = String(symbol ?? '').match(/^t?([A-Z0-9.]{1,12})on$/);
  return m ? `/api/public/stock-icon/${m[1]}on.png` : null;
}

const TONES = 8;

/** A stable colour slot (0..7) for a ticker, so the same stock always gets the same tile. */
export function stockTone(ticker) {
  let n = 0;
  for (const c of String(ticker)) n = (n * 31 + c.charCodeAt(0)) >>> 0;
  return n % TONES;
}

/**
 * Identity of a stock token from its symbol. `provider` is the token's own declaration where it has one
 * (`ondo-test` for Elpida's Ondo-style stand-in). Unknown tickers still get a tile; they just have no company name.
 */
export function stockIdentity(symbol, { provider = null, name = null, catalog = null, address = null } = {}) {
  const raw = String(symbol ?? '').trim();
  if (raw === 'TEST-STOCK') return { symbol: raw, ticker: 'TEST', company: 'Simulated stock', type: 'Stock', issuer: 'Test', test: true, tone: 'test', logo: null };
  let ticker = raw, issuer = null, test = provider === 'ondo-test';
  const ondo = raw.match(/^(t?)([A-Z.]{1,6})on$/);
  const xstock = raw.match(/^([A-Z.]{1,6})x$/);
  // Coinbase Tokenized Stocks on Base (AAPLc): /api/public/coinbase-stock-icon serves Ondo's icon for the same company, else
  // Coinbase's (apps/api/server.mjs). `?v=2` replaces URLs that browsers and the CDN cached as 404 before #331.
  const coinbase = provider === 'coinbase' || /\(Coinbase\)/.test(String(name ?? '')) ? raw.match(/^([A-Z.]{1,8})c$/) : null;
  // Robinhood's own stock tokens on Robinhood Chain (TSLA, named "Tesla (Robinhood)" in the verified list): Robinhood's
  // logo, served through this site by token address (/api/public/robinhood-stock-icon, apps/api/robinhood-stock-icons.mjs).
  const robinhood = provider === 'robinhood' || /\(Robinhood\)/.test(String(name ?? '')) ? raw.match(/^([A-Z.]{1,8})$/) : null;
  if (ondo) { ticker = ondo[2]; test = test || ondo[1] === 't'; issuer = 'Ondo'; }
  else if (robinhood) { ticker = robinhood[1]; issuer = 'Robinhood'; }
  else if (coinbase) { ticker = coinbase[1]; issuer = 'Coinbase'; }
  else if (xstock) { ticker = xstock[1]; issuer = 'xStocks'; }
  const known = STOCK_UNDERLYINGS[ticker], listed = issuer === 'Ondo' ? catalog?.get?.(`${ticker}on`) : null;
  return {
    symbol: raw, ticker, issuer: test ? `${issuer ?? 'Stock'} (test)` : issuer, test,
    company: listed?.name ?? known?.company ?? (name || null), type: listed?.type ?? known?.type ?? 'Stock',
    tone: known?.tone ?? stockTone(ticker),
    logo: issuer === 'Ondo' ? stockIconUrl(raw) : issuer === 'Robinhood' && /^0x[0-9a-fA-F]{40}$/.test(String(address ?? '')) ? `/api/public/robinhood-stock-icon/${String(address).toLowerCase()}.png?v=2` : issuer === 'Coinbase' ? `/api/public/coinbase-stock-icon/${ticker}c.png?v=2` : issuer === 'xStocks' ? `/api/public/xstock-icon/${ticker}x.png` : STOCK_LOGOS.has(ticker) ? `/assets/stocks/${ticker}.png` : null,
  };
}

/** True when a symbol reads as a tokenized stock (used where the pair kind is not at hand). */
export function looksLikeStock(symbol) {
  const s = String(symbol ?? '');
  if (s === 'TEST-STOCK') return true;
  const m = s.match(/^t?([A-Z.]{1,6})on$/) ?? s.match(/^([A-Z.]{1,6})x$/);
  return !!m && !!STOCK_UNDERLYINGS[m[1]];
}

/** Ondo's catalog (from /api/public/stock-catalog) as a Map by symbol, for `stockIdentity`. */
export function catalogMap(summary) {
  return new Map((summary?.assets ?? []).filter(a => a && typeof a.symbol === 'string').map(a => [a.symbol, a]));
}

/** Filters stocks for a search box: symbol, ticker or company, case-insensitive; exact symbol/ticker first. */
export function searchStocks(items, query) {
  const q = String(query ?? '').trim().toLowerCase();
  if (!q) return items;
  const score = it => { const s = it.symbol.toLowerCase(), t = (it.ticker ?? '').toLowerCase(), c = (it.company ?? '').toLowerCase();
    return s === q || t === q ? 0 : s.startsWith(q) || t.startsWith(q) ? 1 : c.split(/\s+/).some(w => w.startsWith(q)) ? 2 : s.includes(q) || t.includes(q) || c.includes(q) ? 3 : 9; };
  return items.map(it => [score(it), it]).filter(([n]) => n < 9).sort((a, b) => a[0] - b[0] || a[1].symbol.localeCompare(b[1].symbol)).map(([, it]) => it);
}
