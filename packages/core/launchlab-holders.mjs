// Share fees with holders on Solana (Malik, 17 and 21 December 2026): who qualifies for a round and what each is paid.
// Pure functions; apps/api/launchlab-keeper.mjs reads the chain and sends.
//
// Rules Malik chose: the creator's whole 30% goes to holders; payouts are pushed by the keeper; a holder who needs a
// token account opened pays its rent out of their own share, and a share smaller than that rent is carried to the
// token's next round. A wallet counts only if it held the token in the last two daily snapshots (the smaller balance
// counts), so buying just before a snapshot earns nothing.
export const HOLDER_ROUND_RULES = Object.freeze({
  snapshotsNeeded: 2,
  /** Snapshots kept per token (days). */
  keepDays: 4,
  /** Rent of a token account (165 bytes), in lamports. */
  tokenAccountRent: 2_039_280n,
  /** The least a new system account can hold, in lamports: a SOL payout below this to an empty wallet would fail. */
  rentExemptMinimum: 890_880n,
  /** Recipients per round (largest holders first): a round is a few dozen transactions at most. */
  maxRecipients: 500,
});

/**
 * Wallets paid in a round: owners present in both snapshots (`latest`, `previous`: Map owner → amount) with the smaller
 * of their two balances, at least `minimum`, ordinary wallets only (`isWallet`: false for program-owned accounts such as
 * the curve, pools and vaults), and none in `excluded`. Largest first, at most `max`. Returns Map owner → amount.
 */
export function eligibleHolders({ latest, previous, minimum = 0n, excluded = new Set(), isWallet = () => true, max = HOLDER_ROUND_RULES.maxRecipients }) {
  const out = [];
  for (const [owner, now] of latest) {
    if (excluded.has(owner) || !previous.has(owner) || !isWallet(owner)) continue;
    const before = previous.get(owner), held = now < before ? now : before;
    if (held > 0n && held >= minimum) out.push([owner, held]);
  }
  out.sort((a, b) => (a[1] === b[1] ? (a[0] < b[0] ? -1 : 1) : a[1] > b[1] ? -1 : 1));
  return new Map(out.slice(0, max));
}

/**
 * A round's payouts: `pool` (payout asset units) shared by balance. `costOf(owner)`: what opening that holder's account
 * costs, in payout units (0 if it exists); it comes out of their share. `floorOf(owner)`: the least that can be sent to
 * them (SOL to an empty wallet: the rent-exempt minimum). A share that would be at or below its cost, or below its floor,
 * is not paid and stays in the pool for the next round.
 * Returns { payouts: Map owner → amount sent, charged (rent kept back), carried (unpaid, for the next round) }.
 */
export function holderPayouts({ holders, pool, costOf = () => 0n, floorOf = () => 1n }) {
  const total = [...holders.values()].reduce((a, v) => a + v, 0n), payouts = new Map();
  let charged = 0n, sent = 0n;
  if (total <= 0n || pool <= 0n) return { payouts, charged, carried: pool > 0n ? pool : 0n };
  for (const [owner, balance] of holders) {
    const share = pool * balance / total, cost = costOf(owner), floor = floorOf(owner) > 1n ? floorOf(owner) : 1n;
    const net = share - cost;
    if (net < floor) continue;
    payouts.set(owner, net); charged += cost; sent += net;
  }
  return { payouts, charged, carried: pool - sent - charged };
}

/** Raw token amount a USD minimum holding stands for at `tokenUsd` per whole token (rounded up); null without a price. */
export function minimumFromUsd(minimumHoldingUsd, tokenUsd, decimals) {
  if (!(Number(minimumHoldingUsd) > 0)) return 0n;
  if (!(Number(tokenUsd) > 0)) return null;
  return BigInt(Math.ceil(Number(minimumHoldingUsd) / Number(tokenUsd) * 10 ** decimals));
}
