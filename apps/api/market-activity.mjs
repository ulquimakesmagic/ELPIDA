const WINDOWS = { '5m': 300, '1h': 3600, '6h': 21600, '24h': 86400 };
// Trades stamped a little after the server clock: see CLOCK_SKEW_SECONDS in apps/web/discovery.mjs.
import { CLOCK_SKEW_SECONDS } from '../web/discovery.mjs';
export { CLOCK_SKEW_SECONDS };

/** Summarize indexed executions once per token, with a price baseline at or before each window. */
export function marketActivity(db, address, { solana = false, now, skew } = {}) {
  // A live read (no `now` given) allows the clock skew; a read at a fixed `now` stays strict.
  const live = now === undefined;
  now ??= Math.floor(Date.now() / 1000);
  const upper = now + (skew ?? (live ? CLOCK_SKEW_SECONDS : 0));
  const tokenColumn = solana ? 'mint' : 'address';
  const orderColumn = solana ? 'slot' : 'height';
  const oldest = now - WINDOWS['24h'];
  const previous = db.prepare(`
    SELECT data FROM trades WHERE ${tokenColumn} = ? AND timestamp <= ?
    ORDER BY timestamp DESC, ${orderColumn} DESC, idx DESC, rowid DESC LIMIT 1
  `).get(address, oldest);
  let lastPrice = executionPrice(previous && JSON.parse(previous.data));
  const windows = Object.entries(WINDOWS).map(([label, seconds]) => ({
    label, cutoff: now - seconds, baseline: lastPrice, close: null,
    buy: { count: 0, volume: 0, accounts: new Set() },
    sell: { count: 0, volume: 0, accounts: new Set() }
  }));
  const rows = db.prepare(`
    SELECT timestamp, data FROM trades WHERE ${tokenColumn} = ? AND timestamp > ? AND timestamp <= ?
    ORDER BY timestamp, ${orderColumn}, idx, rowid
  `).iterate(address, oldest, upper);
  for (const { timestamp, data } of rows) {
    const trade = JSON.parse(data), price = executionPrice(trade);
    if (trade.side !== 'buy' && trade.side !== 'sell') continue;
    const quote = Number(trade.quoteAmount);
    const account = typeof trade.account === 'string' && trade.account && !/^0x0+$/i.test(trade.account)
      ? (solana ? trade.account : trade.account.toLowerCase()) : null;
    for (const window of windows) {
      if (timestamp <= window.cutoff) {
        window.baseline = price ?? window.baseline;
        continue;
      }
      window.baseline ??= price;
      window.close = price ?? window.close;
      const side = window[trade.side];
      side.count++;
      if (Number.isFinite(quote) && quote >= 0) side.volume += quote;
      if (account) side.accounts.add(account);
    }
  }
  return Object.fromEntries(windows.map(({ label, baseline, close, buy, sell }) => [
    label, {
      change: baseline && close ? (close / baseline - 1) * 100 : null,
      buys: buy.count, sells: sell.count, buyVolume: buy.volume, sellVolume: sell.volume,
      buyers: buy.accounts.size, sellers: sell.accounts.size,
      traders: new Set([...buy.accounts, ...sell.accounts]).size
    }
  ]));
}

function executionPrice(trade) {
  const price = Number(trade?.priceQuote);
  return Number.isFinite(price) && price > 0 ? price : null;
}
