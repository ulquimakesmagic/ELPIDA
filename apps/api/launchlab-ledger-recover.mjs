// Recovers the Solana LaunchLab keeper's ledger from the chain (Malik, 21 December 2026, option 2). Oracle's keeper made
// claims and payouts after the data copy Altare loaded, so Altare's keeper halted (reconcile(): LAUNCHLAB_RECONCILE)
// rather than pay anything twice. This reads each transaction the claim wallet signed that the ledger does not know and
// turns it into the row the keeper itself would have written:
//  - a fee claim (a LaunchLab instruction that took tokens out of a fee vault): a `claims` row, split 20/30/50;
//  - a payment to the treasury: the `treasury_sig` of the claim whose treasury share is exactly that amount;
//  - a payment to anyone else: a `creator_payouts` row for the one token allocation whose claimable amount at that
//    moment was exactly that amount (or the creator reserve, when that was smaller);
//  - anything else the wallet signed (an unwrap, closing an account): a `reconciled` row, so the check knows it.
// Nothing is written while any transaction stays unexplained. The plan is shown first (scripts/launchlab-ledger-recover.mjs).
import { splitClaim, creatorShare, CLAIM_MARGIN_SECONDS } from './launchlab-keeper.mjs';
import { creatorOnly } from '../../packages/core/creator-split-doc.mjs';

const str = k => String(k?.pubkey ?? k ?? '');
const big = v => BigInt(v ?? 0);

/**
 * What a parsed transaction did with the claim wallet: when, whether it failed, whether it called LaunchLab, the token
 * amounts that left accounts the wallet does not own (a fee vault being swept), and what the wallet sent and to whom.
 */
export function readMoves(tx, { wallet, programId }) {
  const keys = tx.transaction.message.accountKeys.map(str), meta = tx.meta ?? {};
  const pre = new Map((meta.preTokenBalances ?? []).map(b => [b.accountIndex, b])), post = new Map((meta.postTokenBalances ?? []).map(b => [b.accountIndex, b]));
  const vaultOut = [];
  for (const [i, b] of pre) {
    if (b.owner === wallet) continue;
    const delta = big(b.uiTokenAmount?.amount) - big(post.get(i)?.uiTokenAmount?.amount);
    if (delta > 0n) vaultOut.push({ account: keys[i], mint: b.mint, amount: delta });
  }
  const tokenAccounts = new Map([...pre, ...post].map(([i, b]) => [keys[i], b]));
  const all = [...tx.transaction.message.instructions, ...(meta.innerInstructions ?? []).flatMap(x => x.instructions)];
  const sends = [];
  for (const ix of all) {
    const p = ix.parsed, info = p?.info ?? {};
    if (ix.program === 'system' && p?.type === 'transfer' && info.source === wallet) {
      // Rent for a token account opened in this transaction is not a payment.
      if (tokenAccounts.has(info.destination)) continue;
      sends.push({ to: info.destination, mint: null, amount: big(info.lamports) });
    }
    if ((ix.program === 'spl-token') && ['transfer', 'transferChecked'].includes(p?.type) && (info.authority ?? info.multisigAuthority) === wallet) {
      const dest = tokenAccounts.get(info.destination);
      sends.push({ to: dest?.owner ?? null, account: info.destination, mint: dest?.mint ?? info.mint ?? null, amount: big(info.amount ?? info.tokenAmount?.amount) });
    }
  }
  const launchlab = tx.transaction.message.instructions.some(ix => str(ix.programId) === programId);
  return { at: tx.blockTime ?? 0, failed: !!meta.err, launchlab, vaultOut, sends };
}

/** What a transaction is: a claim, a single payment, or something that moved no fees. Anything else is left unexplained. */
export function classify(moves) {
  const { launchlab, vaultOut, sends } = moves;
  if (launchlab && vaultOut.length === 1 && !sends.length) return { kind: 'claim', ...vaultOut[0] };
  if (!launchlab && !vaultOut.length && sends.length === 1) return { kind: 'send', ...sends[0] };
  if (!vaultOut.length && !sends.length) return { kind: 'other' };
  return { kind: 'unexplained', reason: launchlab ? 'a LaunchLab call that did not sweep exactly one vault' : sends.length > 1 ? 'several payments in one transaction (an airdrop batch?)' : 'tokens left an account the wallet does not own' };
}

/**
 * The rows to add. `keeper`: a LaunchLabKeeper on the ledger and index (it never signs here). `txs`: [{ signature, tx }]
 * for the unknown signatures, any order. Returns { claims, treasury, payouts, acknowledged, unexplained }.
 */
export function planRecovery({ keeper, txs }) {
  const wallet = keeper.payer.publicKey.toBase58(), treasuryWallet = keeper.treasury.toBase58(), programId = String(keeper.launchlab.programId);
  const plan = { claims: [], treasury: [], payouts: [], acknowledged: [], unexplained: [] };
  const existingClaims = keeper.db.prepare('SELECT signature, at, lamports, treasury, creators, treasury_sig, asset FROM claims').all();
  const existingPayouts = keeper.db.prepare('SELECT mint, idx, lamports, at, asset FROM creator_payouts').all();
  const claimsAt = (symbol, t) => [...existingClaims, ...plan.claims].filter(c => c.asset === symbol && c.at <= t);
  const payoutsAt = (mint, t) => [...existingPayouts, ...plan.payouts].filter(p => p.mint === mint && p.at <= t);
  const mints = keeper.index.db.prepare("SELECT DISTINCT mint FROM trades WHERE json_extract(data,'$.launchlab')=1").all().map(r => r.mint);
  // A token's allocations and what each could claim at time t, the way creatorFees() counts it now.
  const allocationsAt = (mint, t) => {
    const q = keeper.tokenQuote(mint), claims = claimsAt(q.symbol, t);
    const last = claims.length ? Math.max(...claims.map(c => c.at)) : null, bound = last === null ? -Infinity : last - CLAIM_MARGIN_SECONDS;
    let swept = 0n;
    for (const r of keeper.index.db.prepare("SELECT timestamp, json_extract(data,'$.feeRaw') AS fee FROM trades WHERE mint=? AND json_extract(data,'$.launchlab')=1 AND timestamp >= ?").all(mint, keeper.creatorsSince))
      if (r.timestamp <= bound) swept += big(r.fee);
    const lp = keeper.db.prepare('SELECT amount, at FROM lp_income WHERE mint=? AND asset=?').all(mint, q.symbol).filter(r => r.at <= t).reduce((a, r) => a + big(r.amount), 0n);
    const earned = creatorShare(swept) + creatorShare(lp);
    const cached = keeper.cachedSplit(mint), creator = keeper.tokenCreator(mint) ?? '', split = cached?.split ?? creatorOnly(creator);
    if (split.holders) return { q, rows: [] };
    const bindings = new Map(keeper.db.prepare('SELECT idx, wallet FROM split_bindings WHERE mint=?').all(mint).map(r => [r.idx, r.wallet]));
    const paid = new Map(); for (const p of payoutsAt(mint, t)) paid.set(p.idx, (paid.get(p.idx) ?? 0n) + big(p.lamports));
    const rows = split.rows.map((r, idx) => {
      const rowEarned = earned * BigInt(r.bps) / 10_000n, p = paid.get(idx) ?? 0n;
      const payee = (!cached || cached.source === 'creator') ? creator : r.kind === 'wallet' ? r.target : bindings.get(idx) ?? null;
      return { idx, payee, claimable: rowEarned > p ? rowEarned - p : 0n };
    });
    return { q, rows };
  };
  const reserveAt = (symbol, t) => claimsAt(symbol, t).reduce((a, c) => a + big(c.creators), 0n)
    - [...existingPayouts, ...plan.payouts].filter(p => p.asset === symbol && p.at <= t).reduce((a, p) => a + big(p.lamports), 0n);

  const ordered = [...txs].sort((a, b) => (a.tx.blockTime ?? 0) - (b.tx.blockTime ?? 0) || a.tx.slot - b.tx.slot);
  for (const { signature, tx } of ordered) {
    const moves = readMoves(tx, { wallet, programId }), c = classify(moves), at = moves.at;
    if (moves.failed) { plan.acknowledged.push({ signature, at, note: 'failed on chain' }); continue; }
    if (c.kind === 'other') { plan.acknowledged.push({ signature, at, note: 'moved no fees (an unwrap or account change)' }); continue; }
    if (c.kind === 'unexplained') { plan.unexplained.push({ signature, at, reason: c.reason }); continue; }
    if (c.kind === 'claim') {
      const q = keeper.quoteOfMint(c.mint);
      if (!q) { plan.unexplained.push({ signature, at, reason: `a claim in an asset Elpida does not use (${c.mint})` }); continue; }
      const own = keeper.ll.platformFeeVault(keeper.platformId, q.mint).toBase58();
      const { treasury, creators, airdrop } = splitClaim(c.amount);
      plan.claims.push({ signature, at, lamports: String(c.amount), treasury: String(treasury), creators: String(creators), airdrop: String(airdrop), vault: c.account === own ? null : c.account, asset: q.symbol });
      continue;
    }
    const q = c.mint === null ? keeper.sol : keeper.quoteOfMint(c.mint);
    if (!q) { plan.unexplained.push({ signature, at, reason: `a payment in an asset Elpida does not use (${c.mint})` }); continue; }
    if (c.to === treasuryWallet) {
      const paidAlready = new Set(plan.treasury.map(t => t.claim));
      const claim = claimsAt(q.symbol, at).filter(x => !x.treasury_sig && !paidAlready.has(x.signature) && big(x.treasury) === c.amount).sort((a, b) => a.at - b.at)[0];
      if (claim) { plan.treasury.push({ signature, at, claim: claim.signature, amount: String(c.amount), asset: q.symbol }); continue; }
      // The keeper records the amount it read in the vault just before claiming; fees that arrive in between are swept
      // too but stay in the wallet unsplit (claim()). So a treasury payment can be 20% of less than the claim swept: the
      // recovered claim then takes the amount the keeper used (21 Dec 2026: 0.0027875 SOL for a 0.0178875 SOL sweep).
      const recorded = c.amount * 5n;
      const partial = plan.claims.filter(x => x.asset === q.symbol && !x.recorded && !paidAlready.has(x.signature) && x.at <= at && at - x.at <= 600 && big(x.lamports) > recorded)
        .sort((a, b) => b.at - a.at)[0];
      if (partial && splitClaim(recorded).treasury === c.amount) {
        const { treasury, creators, airdrop } = splitClaim(recorded);
        Object.assign(partial, { swept: partial.lamports, lamports: String(recorded), treasury: String(treasury), creators: String(creators), airdrop: String(airdrop), recorded: true,
          note: `recorded as ${recorded} (the amount the keeper read before claiming); ${big(partial.lamports) - recorded} more was swept and stays in the wallet unsplit` });
        plan.treasury.push({ signature, at, claim: partial.signature, amount: String(c.amount), asset: q.symbol });
        continue;
      }
      plan.unexplained.push({ signature, at, reason: `${c.amount} ${q.symbol} to the treasury matches no claim's treasury share` });
      continue;
    }
    const reserve = reserveAt(q.symbol, at), exact = [], capped = [];
    for (const mint of mints) {
      const a = allocationsAt(mint, at); if (a.q.symbol !== q.symbol) continue;
      for (const r of a.rows) if (r.payee === c.to) { if (r.claimable === c.amount) exact.push({ mint, idx: r.idx }); else if (r.claimable > c.amount && c.amount === reserve) capped.push({ mint, idx: r.idx }); }
    }
    const pick = exact.length === 1 ? exact[0] : !exact.length && capped.length === 1 ? capped[0] : null;
    if (pick) plan.payouts.push({ signature, at, mint: pick.mint, idx: pick.idx, wallet: c.to, lamports: String(c.amount), asset: q.symbol });
    else plan.unexplained.push({ signature, at, reason: `${c.amount} ${q.symbol} to ${c.to}: ${exact.length + capped.length ? `${exact.length + capped.length} allocations could match` : 'no allocation of that wallet could claim exactly that'}` });
  }
  return plan;
}

/** Writes a plan in one transaction. Refuses a plan with anything unexplained. */
export function applyRecovery(db, plan) {
  if (plan.unexplained.length) throw new Error('Some transactions are unexplained; nothing was written.');
  db.exec('BEGIN');
  try {
    db.exec('CREATE TABLE IF NOT EXISTS reconciled (signature TEXT PRIMARY KEY, kind TEXT NOT NULL, at INTEGER NOT NULL, note TEXT)');
    const claim = db.prepare('INSERT INTO claims(signature, at, lamports, treasury, creators, airdrop, treasury_sig, vault, asset) VALUES(?,?,?,?,?,?,NULL,?,?)');
    for (const c of plan.claims) claim.run(c.signature, c.at, c.lamports, c.treasury, c.creators, c.airdrop, c.vault, c.asset);
    const paid = db.prepare('UPDATE claims SET treasury_sig=? WHERE signature=? AND treasury_sig IS NULL');
    for (const t of plan.treasury) if (paid.run(t.signature, t.claim).changes !== 1) throw new Error(`Claim ${t.claim} already has its treasury payment.`);
    const payout = db.prepare('INSERT INTO creator_payouts(mint, wallet, lamports, at, signature, asset, idx) VALUES(?,?,?,?,?,?,?)');
    for (const p of plan.payouts) payout.run(p.mint, p.wallet, p.lamports, p.at, p.signature, p.asset, p.idx);
    const ack = db.prepare('INSERT OR IGNORE INTO reconciled(signature, kind, at, note) VALUES(?,?,?,?)');
    for (const a of plan.acknowledged) ack.run(a.signature, 'recovered', a.at, a.note);
    db.exec('COMMIT');
  } catch (error) { db.exec('ROLLBACK'); throw error; }
}
