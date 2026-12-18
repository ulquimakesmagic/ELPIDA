// Checks a Jupiter swap transaction before the wallet is asked to sign it (Solana swap, 18 December 2026): it must be
// a version 0 transaction paid for and signed only by the visitor, and every instruction must call one of the programs a
// Jupiter Metis swap uses. Anything else is refused and nothing is signed.
export const JUPITER_PROGRAM = 'JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4';
export const SWAP_PROGRAMS = Object.freeze([
  JUPITER_PROGRAM,
  'ComputeBudget111111111111111111111111111111',
  '11111111111111111111111111111111',
  'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA',
  'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb',
  'ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL',
  // Lighthouse: assertions Jupiter may add to protect the swap; it only checks state and moves nothing.
  'L2TExMFKdjpN9kozasaurPirfHy9P8sbXoAN1qA3S95',
]);

/** Problems with `bytes` (a serialized transaction) as a swap for `taker`; an empty list means it may be signed. */
export function swapTransactionProblems(web3, bytes, taker) {
  let tx;
  try { tx = web3.VersionedTransaction.deserialize(bytes); } catch { return ['the swap transaction could not be read']; }
  const m = tx.message, problems = [];
  if (m.version !== 0) problems.push('unexpected transaction version');
  const keys = m.staticAccountKeys.map(k => k.toBase58());
  if (keys[0] !== String(taker)) problems.push('someone else pays for it');
  if (m.header.numRequiredSignatures !== 1) problems.push('it needs another signer');
  const called = new Set(m.compiledInstructions.map(ix => keys[ix.programIdIndex] ?? '?'));
  if (!called.has(JUPITER_PROGRAM)) problems.push('it does not call Jupiter');
  for (const p of called) if (!SWAP_PROGRAMS.includes(p)) problems.push(`it calls an unexpected program (${p.slice(0, 4)}…${p.slice(-4)})`);
  return problems;
}

/** Kept back from a 100% SOL swap: network fees and rent for new token accounts. */
export const SOL_RESERVE = 20_000_000n;

/** Base units → text with at most `places` decimals (no float rounding of the units themselves). */
export function fromUnits(units, decimals) {
  const v = BigInt(units), d = 10n ** BigInt(decimals), whole = v / d, frac = (v % d).toString().padStart(decimals, '0').replace(/0+$/, '');
  return frac ? `${whole}.${frac}` : String(whole);
}
/** Human amount → base units, or null when it is not a positive number with at most `decimals` places. */
export function toUnitsText(text, decimals) {
  const s = String(text ?? '').trim().replace(/\.$/, '');
  if (!/^\d*\.?\d+$/.test(s)) return null;
  const [w, f = ''] = s.split('.');
  if (f.length > decimals) return null;
  const v = BigInt(w || '0') * 10n ** BigInt(decimals) + BigInt((f + '0'.repeat(decimals)).slice(0, decimals) || '0');
  return v > 0n ? v : null;
}
/** A share of a balance; SOL keeps a reserve for fees at any share. */
export function solanaPortion(balance, pct, sol = false) {
  const b = BigInt(balance ?? 0); if (b <= 0n) return 0n;
  const part = b * BigInt(pct) / 100n;
  if (!sol) return part;
  const cap = b > SOL_RESERVE ? b - SOL_RESERVE : 0n;
  return part > cap ? cap : part;
}

