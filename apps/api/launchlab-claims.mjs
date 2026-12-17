// Creator fee claims for Elpida's Raydium LaunchLab tokens (Malik, 15 December 2026: creators claim per token).
//
// The token page shows what a token has earned for its creator (30% of Elpida's 1% fee on its curve trades). The
// creator signs one message with their wallet; the server checks it and asks the keeper to pay that token's fees. The
// keeper always pays the creator recorded in the token's pool on chain, so a valid signature only decides who may
// start a payout, never where the money goes. A signature is accepted once and for five minutes.
import { solanaSigned } from './admin-auth.mjs';

const BASE58 = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const WINDOW_MS = 5 * 60_000;

/**
 * The text a recipient signs to claim its share of a token's creator fees. Row 0 of a token without a split is its
 * creator (the text from before splits); other rows name their allocation (16 Dec 2026: creator splits on Solana).
 */
export const creatorClaimMessage = ({ network, mint, signedAt, row = 0 }) => Number(row) === 0
  ? `Elpida: claim my creator fees for token ${mint} on ${network}.\nSigned at ${new Date(signedAt).toISOString()}.\nThe fees are paid to the token's creator wallet.`
  : `Elpida: claim allocation ${Number(row) + 1} of the creator fees for token ${mint} on ${network}.\nSigned at ${new Date(signedAt).toISOString()}.\nThe fees are paid to this allocation's wallet.`;

const fail = (status, error, code) => Object.assign(new Error(error), { status, code });
const ERRORS = {
  LAUNCHLAB_NOTHING_TO_CLAIM: [409, 'Nothing to claim yet. Fees count once the keeper sweeps them, about every hour, and a payout is at least 0.001 SOL.'],
  LAUNCHLAB_KEEPER_LOW_BALANCE: [503, 'The fee keeper cannot pay right now. Nothing was sent. Try again later.'],
  LAUNCHLAB_TX_PENDING: [409, 'Your last claim is still confirming. Check again in a minute.'],
  LAUNCHLAB_TX_FAILED: [502, 'The payout failed on chain. Nothing was sent. Try again.'],
  LAUNCHLAB_NOT_ELPIDA: [404, 'This is not an Elpida LaunchLab token.'],
  LAUNCHLAB_NOT_VERIFIED: [409, 'This allocation is held until its owner verifies it.'],
  LAUNCHLAB_NO_ROW: [404, 'That allocation does not exist.'],
  LAUNCHLAB_SPLIT_UNAVAILABLE: [503, 'The token\'s allocations cannot be read right now. Nothing was sent. Try again in a minute.'],
};

export class LaunchLabClaims {
  /** `keeper` returns the LaunchLab keeper or null; `token(mint)` the indexed token. */
  constructor({ network, keeper, token, now = () => Date.now() }) {
    Object.assign(this, { network, keeper, token, now });
    this.used = new Map();
  }

  /** What the token page shows: the creator and, with the keeper running, the token's creator fees. */
  async view(mint) {
    if (!BASE58.test(String(mint ?? ''))) throw fail(400, 'Invalid token address.');
    const t = this.token(mint);
    if (!t?.launchlab) throw fail(404, 'This is not an Elpida LaunchLab token.');
    const keeper = this.keeper();
    if (keeper) await keeper.splitOf(mint).catch(() => null); // fixed at launch; read once, then kept
    return { network: this.network, mint, creator: t.creator, enabled: !!keeper, ...(keeper ? keeper.creatorFees(mint) : {}) };
  }

  /** Checks the creator's signed request, then has the keeper pay the token's creator fees. */
  async claim({ network, mint, wallet, signedAt, signature, row = 0 }) {
    if (network !== this.network) throw fail(400, 'Switch to the network this token is on.');
    if (!BASE58.test(String(mint ?? '')) || !BASE58.test(String(wallet ?? ''))) throw fail(400, 'Invalid request.');
    const keeper = this.keeper();
    if (!keeper) throw fail(503, 'Creator fee claims are not open on this network yet.');
    const t = this.token(mint);
    if (!t?.launchlab) throw fail(404, 'This is not an Elpida LaunchLab token.');
    const idx = Number(row);
    if (!Number.isInteger(idx) || idx < 0 || idx > 7) throw fail(400, 'Invalid allocation.');
    // The signer must be the wallet this allocation pays (the creator, a split wallet or a verified owner's wallet).
    let payee = null;
    try { await keeper.splitOf(mint); payee = keeper.creatorFees(mint).rows?.[idx]?.wallet ?? null; }
    catch (error) { const [status, message] = ERRORS[error.code] ?? [503, 'The token\'s allocations cannot be read right now.']; throw fail(status, message, error.code); }
    if (!payee) throw fail(409, ERRORS.LAUNCHLAB_NOT_VERIFIED[1], 'LAUNCHLAB_NOT_VERIFIED');
    if (payee !== wallet) throw fail(403, idx === 0 ? 'Only the wallet that created this token can claim its fees.' : 'Only the wallet of this allocation can claim it.');
    const at = Number(signedAt), now = this.now();
    if (!Number.isFinite(at) || Math.abs(now - at) > WINDOW_MS) throw fail(400, 'The signature expired. Claim again.');
    for (const [s, expires] of this.used) if (expires < now) this.used.delete(s);
    if (this.used.has(String(signature))) throw fail(409, 'This signature was already used. Claim again.');
    if (!solanaSigned(creatorClaimMessage({ network, mint, signedAt: at, row: idx }), signature, wallet)) throw fail(403, 'The wallet signature does not match.');
    this.used.set(String(signature), now + 2 * WINDOW_MS);
    try {
      return await keeper.payCreator(mint, idx);
    } catch (error) {
      const [status, message] = ERRORS[error.code] ?? [502, 'The claim could not be completed. Try again; a payout is never sent twice.'];
      throw fail(status, message, error.code);
    }
  }
}
