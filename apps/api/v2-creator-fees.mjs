// A V2 token's lifetime creator fees for /api/creator-fees: owed plus paid to the creator in the hook's fee ledger, in
// the pair asset. The older creatorFeeTotals reads curve events only, so Portfolio showed "Unavailable" for every V2
// token (Malik, 30 Nov 2026). Returns null for any other model, so the caller falls back to the older reader.
import { formatUnits, parseUnits } from 'ethers';

export function v2CreatorLifetime(token, net) {
  if (token?.model !== 'v2-hook' || !token.feeLedgers) return null;
  const decimals = Number(token.quoteDecimals ?? 18);
  let total = 0n;
  for (const side of ['owed', 'paid']) {
    try { total += parseUnits(String(token.feeLedgers[side]?.creator ?? '0'), decimals); } catch { /* an unreadable side counts as zero */ }
  }
  const native = token.pair === 'native' || !token.quoteAddress || /^0x0{40}$/i.test(String(token.quoteAddress));
  const symbol = native ? (net?.nativeCurrency?.symbol ?? 'ETH') : (token.quoteSymbol ?? 'quote');
  return { status: 'ready', indexedBlock: token.indexedBlock ?? 'latest', assets: [{ symbol, amount: formatUnits(total, decimals) }] };
}
