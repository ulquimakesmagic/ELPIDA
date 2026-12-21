// Swaps for holder rounds on Solana (Malik, 21 December 2026: holders paid in USDC by default, or SOL): when a token's
// fees are in one asset and its holders are paid in the other, the LaunchLab keeper swaps the round's amount through
// Jupiter (the same API and key as Swap, apps/api/solana-swap.mjs) with its claim wallet.
//
// The claim wallet holds every creator's and every trader's share, so a swap is checked on balances, not on trust:
// before signing, the transaction is simulated and the wallet may lose at most the round's amount of the input asset
// (plus a little SOL for fees and rent), must not lose anything else, and must receive at least Jupiter's minimum
// output; the swap must also be worth at least 97% of the reference price where both sides have one. Jupiter's
// transaction must call only the programs a swap uses and be paid and signed by the claim wallet alone. Each swap is
// journaled by its signature before it is sent, so a restart asks the chain instead of swapping twice.
import { swapTransactionProblems } from '../web/solana-swap-check.mjs';
import { TOKEN_PROGRAM } from '../../packages/solana/launchlab.mjs';

export const TOKEN_2022 = 'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb';
export const WSOL = 'So11111111111111111111111111111111111111112';
/** SOL the wallet may spend beyond the swap itself: network fees and temporary account rent. */
export const SOL_ALLOWANCE = 10_000_000n;
/** The least a swap may be worth against the reference price. */
export const MIN_VALUE_BPS = 9_700n;
const B58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
const base58 = bytes => { let n = 0n; for (const b of bytes) n = n * 256n + BigInt(b); let out = ''; while (n > 0n) { out = B58[Number(n % 58n)] + out; n /= 58n; } for (const b of bytes) { if (b !== 0) break; out = '1' + out; } return out; };
const amountOf = data => (data && data.length >= 72 ? Buffer.from(data).readBigUInt64LE(64) : 0n);
const mintOf = (web3, data) => new web3.PublicKey(Buffer.from(data).subarray(0, 32)).toBase58();

/**
 * Problems with a simulated swap, from the wallet's balances before (`pre`) and after (`post`):
 * { lamports, tokens: Map(account → { mint, amount }) } each; an empty list means it may be signed.
 */
export function balanceProblems({ pre, post, inputMint, outputMint, amountIn, minOut }) {
  const problems = [], sol = m => m === WSOL;
  let inSpent = 0n, outGot = 0n, wsolDelta = 0n;
  for (const [account, before] of pre.tokens) {
    const after = post.tokens.get(account) ?? { mint: before.mint, amount: 0n }, delta = after.amount - before.amount;
    if (sol(before.mint)) { wsolDelta += delta; continue; }
    if (before.mint === inputMint) inSpent -= delta;
    else if (delta < 0n) problems.push(`it takes ${before.mint.slice(0, 4)}… the round does not spend`);
    if (before.mint === outputMint && delta > 0n) outGot += delta;
  }
  for (const [account, after] of post.tokens) if (!pre.tokens.has(account) && after.mint === outputMint && !sol(outputMint)) outGot += after.amount;
  const lamports = post.lamports - pre.lamports + wsolDelta;
  if (sol(inputMint)) inSpent += -lamports;
  else if (!sol(outputMint) && lamports < -SOL_ALLOWANCE) problems.push('it spends more SOL than fees');
  if (sol(outputMint)) outGot += lamports;
  if (inSpent > amountIn + (sol(inputMint) ? SOL_ALLOWANCE : 0n)) problems.push('it spends more than the round');
  if (outGot + (sol(outputMint) ? SOL_ALLOWANCE : 0n) < minOut) problems.push('it pays out less than the quoted minimum');
  return problems;
}

/**
 * The keeper's swapper: ({ inputMint, outputMint, amount, key }) → { signature, outAmount }. `swap`: createSolanaSwap's
 * order/execute. `usdOf(mint)`: dollars per whole unit, or null (no value check for that pair).
 */
export function jupiterSwapper(keeper, swap, { usdOf = async () => null, slippageBps = 100 } = {}) {
  const { web3, connection: c, payer, db } = keeper, me = payer.publicKey;
  const pending = db.prepare('SELECT signature, last_valid FROM pending WHERE key=?'), clear = db.prepare('DELETE FROM pending WHERE key=?');
  async function received(signature, outputMint) {
    const tx = await c.getTransaction(signature, { commitment: 'confirmed', maxSupportedTransactionVersion: 0 });
    if (!tx?.meta) throw Object.assign(new Error('The swap transaction is not readable yet.'), { code: 'LAUNCHLAB_TX_PENDING' });
    if (outputMint === WSOL) return BigInt(tx.meta.postBalances[0]) - BigInt(tx.meta.preBalances[0]) + BigInt(tx.meta.fee);
    const sum = list => (list ?? []).filter(b => b.owner === me.toBase58() && b.mint === outputMint).reduce((a, b) => a + BigInt(b.uiTokenAmount.amount), 0n);
    return sum(tx.meta.postTokenBalances) - sum(tx.meta.preTokenBalances);
  }
  async function balances() {
    const out = new Map();
    for (const program of [TOKEN_PROGRAM, TOKEN_2022]) {
      const r = await c.getTokenAccountsByOwner(me, { programId: new web3.PublicKey(program) }, 'confirmed');
      for (const a of r.value) out.set(a.pubkey.toBase58(), { mint: mintOf(web3, a.account.data), amount: amountOf(a.account.data) });
    }
    return { lamports: BigInt(await c.getBalance(me, 'confirmed')), tokens: out };
  }
  return async ({ inputMint, outputMint, amount, key }) => {
    const row = pending.get(key);
    if (row) {
      const { value: [status] } = await c.getSignatureStatuses([row.signature], { searchTransactionHistory: true });
      if (status && !status.err && ['confirmed', 'finalized'].includes(status.confirmationStatus)) { const outAmount = await received(row.signature, outputMint); clear.run(key); return { signature: row.signature, outAmount }; }
      if (!status?.err && await c.getBlockHeight('confirmed') <= row.last_valid) throw Object.assign(new Error('A holder swap is still in flight.'), { code: 'LAUNCHLAB_TX_PENDING' });
      clear.run(key);
    }
    const order = await swap.order({ inputMint, outputMint, amount: String(amount), slippageBps, taker: me.toBase58() });
    const bytes = Buffer.from(order.transaction, 'base64'), minOut = BigInt(order.otherAmountThreshold || order.outAmount);
    const shape = swapTransactionProblems(web3, bytes, me.toBase58());
    if (shape.length) throw Object.assign(new Error(`Refused Jupiter's swap: ${shape.join('; ')}.`), { code: 'LAUNCHLAB_SWAP_REFUSED' });
    // Worth at least 97% of the reference price (SOL ↔ USDC; skipped when a side has no price).
    const [inUsd, outUsd] = await Promise.all([usdOf(inputMint), usdOf(outputMint)]);
    const decimals = m => (m === WSOL ? 9 : Number(keeper.quotes.find(q => q.mint === m)?.decimals ?? 6));
    if (inUsd > 0 && outUsd > 0 && Number(minOut) / 10 ** decimals(outputMint) * outUsd < Number(amount) / 10 ** decimals(inputMint) * inUsd * Number(MIN_VALUE_BPS) / 10_000)
      throw Object.assign(new Error('Jupiter\'s price is more than 3% below the reference price; the round waits.'), { code: 'LAUNCHLAB_SWAP_PRICE' });
    // Simulate and compare the wallet's balances.
    const tx = web3.VersionedTransaction.deserialize(bytes), pre = await balances();
    const watched = [...pre.tokens.keys()];
    const outAta = outputMint === WSOL ? null : keeper.ll.ata(me, outputMint, keeper.program(keeper.quotes.find(q => q.mint === outputMint) ?? {})).toBase58();
    if (outAta && !pre.tokens.has(outAta)) watched.push(outAta);
    const sim = await c.simulateTransaction(tx, { sigVerify: false, replaceRecentBlockhash: true, commitment: 'confirmed', accounts: { encoding: 'base64', addresses: [me.toBase58(), ...watched] } });
    if (sim.value.err || !sim.value.accounts) throw Object.assign(new Error('Jupiter\'s swap fails in simulation; the round waits.'), { code: 'LAUNCHLAB_SWAP_REFUSED' });
    const [wallet, ...rest] = sim.value.accounts, post = { lamports: BigInt(wallet?.lamports ?? 0), tokens: new Map() };
    rest.forEach((a, i) => { if (!a) return; const data = Buffer.from(a.data[0], 'base64'); post.tokens.set(watched[i], { mint: mintOf(web3, data), amount: amountOf(data) }); });
    const problems = balanceProblems({ pre, post, inputMint, outputMint, amountIn: BigInt(amount), minOut });
    if (problems.length) throw Object.assign(new Error(`Refused Jupiter's swap: ${problems.join('; ')}.`), { code: 'LAUNCHLAB_SWAP_REFUSED' });
    // The failover lock (21 Dec 2026): a server on standby never signs.
    if (keeper.canSign && !keeper.canSign()) throw Object.assign(new Error('lease_lost: this server is on standby'), { code: 'lease_lost' });
    tx.sign([payer]);
    const signature = base58(tx.signatures[0]);
    db.prepare('INSERT INTO pending(key, signature, last_valid) VALUES(?,?,?)').run(key, signature, Number(order.lastValidBlockHeight || 0) || (await c.getBlockHeight('confirmed')) + 300);
    await swap.execute({ signedTransaction: Buffer.from(tx.serialize()).toString('base64'), requestId: order.requestId });
    const outAmount = await received(signature, outputMint);
    clear.run(key);
    keeper.log({ event: 'launchlab_holders_swapped', network: keeper.network?.key, inputMint, outputMint, amount: String(amount), out: String(outAmount), signature });
    return { signature, outAmount };
  };
}
