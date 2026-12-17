// A Solana wallet's trading history on Elpida, by token (17 December 2026, "Solana portfolio PnL"): every token it
// traded, closed positions included, with the same position math as the holder terminal (packages/core/position.mjs:
// weighted-average cost, realized on sales, open P&L at the current price, gas excluded). The Portfolio page showed
// P&L only for tokens still held, so a wallet that had sold out showed "—".
//
// The balance is read on chain (all of the wallet's token accounts, one call), so tokens moved in or out by transfer
// make the basis unknown rather than wrong: a wallet that sells tokens it received, or holds a different amount than
// its trades add up to, gets no P&L for that token, and says why.
import { positionSummary } from '../../packages/core/position.mjs';

const fmt6 = raw => { const s = BigInt(raw).toString().padStart(7, '0'); return `${s.slice(0, -6)}.${s.slice(-6)}`.replace(/\.?0+$/, '') || '0'; };
const dec = v => { const n = Number(v); return Number.isFinite(n) ? n : 0; };

/**
 * `db`: the Solana index database (trades: mint, slot, idx, timestamp, data JSON with account/side/tokenAmount/
 * quoteAmount); `tokenOf(mint)`: the listed token or null; `balances`: Map mint → raw balance (6 decimals) held now.
 */
export function walletHistory({ db, wallet, tokenOf, balances = new Map(), limit = 200 }) {
  const byMint = new Map();
  for (const r of db.prepare("SELECT mint, timestamp, data FROM trades WHERE json_extract(data,'$.account')=? ORDER BY slot, idx").iterate(wallet)) {
    const t = JSON.parse(r.data);
    if (!byMint.has(r.mint)) byMint.set(r.mint, []);
    byMint.get(r.mint).push({ ...t, timestamp: r.timestamp });
  }
  const rows = [];
  for (const [mint, trades] of byMint) {
    const token = tokenOf(mint);
    if (!token) continue;
    const balance = fmt6(balances.get(mint) ?? 0n);
    const position = positionSummary({ trades, balance, price: String(token.spotPrice ?? '0'), supply: String(token.supply ?? '1000000000') });
    const bought = trades.filter(t => t.side === 'buy').reduce((a, t) => a + dec(t.quoteAmount), 0), sold = trades.filter(t => t.side === 'sell').reduce((a, t) => a + dec(t.quoteAmount), 0);
    rows.push({
      token: { address: mint, name: token.name, symbol: token.symbol, network: token.network, quoteSymbol: token.quoteSymbol ?? 'SOL', spotPrice: token.spotPrice ?? null,
        launchlab: !!token.launchlab, graduated: !!token.graduated, metadata: token.metadata?.image ? { image: token.metadata.image } : undefined, usdReference: token.usdReference ?? null },
      trades: trades.length, buys: trades.filter(t => t.side === 'buy').length, sells: trades.filter(t => t.side === 'sell').length,
      firstAt: trades[0].timestamp, lastAt: trades.at(-1).timestamp, boughtQuote: String(bought), soldQuote: String(sold), balance, position,
    });
  }
  return rows.sort((a, b) => b.lastAt - a.lastAt).slice(0, limit);
}

/** Totals in each quote asset: realized, open and lifetime P&L over the tokens whose basis is known. */
export function historyTotals(rows) {
  const out = {};
  for (const r of rows) {
    const q = r.token.quoteSymbol, p = r.position, t = out[q] ??= { realized: 0, open: 0, total: 0, invested: 0, counted: 0, unknown: 0 };
    if (p?.realizedQuote == null) { t.unknown++; continue; }
    t.realized += dec(p.realizedQuote); t.open += dec(p.unrealizedQuote ?? 0); t.total += dec(p.totalQuote ?? 0); t.invested += dec(p.investedQuote ?? 0); t.counted++;
  }
  return out;
}
