// Moving coins between a user's own wallets (split, consolidate) and out to another address (withdraw). This file
// moves native coins (tokens: token-movers.mjs): ETH/BNB/HYPE/… on the EVM chains and SOL on Solana. Every plan is shown to the user and confirmed before
// `execute` runs; each transfer is sent one after another and reported, so a failure part-way says what already went.
import { getAddress, isAddress, Wallet } from 'ethers';
import { PublicKey, Keypair, SystemProgram, Transaction, sendAndConfirmTransaction, LAMPORTS_PER_SOL } from '@solana/web3.js';
import { base58Encode } from './base58.mjs';

export const EVM_TRANSFER_GAS = 21_000n;
export const SOL_FEE = 5_000n;               // lamports per signature
export const SOL_RENT_FLOOR = 890_880n;       // a system account must keep rent-exempt minimum or be emptied fully
export const MAX_SPLIT_TARGETS = 20;

export function checkEvmAddress(text) {
  const v = String(text ?? '').trim();
  if (!isAddress(v)) throw new Error('That is not an EVM address (0x followed by 40 hex characters).');
  return getAddress(v);
}
export function checkSolanaAddress(text) {
  const v = String(text ?? '').trim();
  try { const k = new PublicKey(v); if (!PublicKey.isOnCurve(k.toBytes())) throw new Error(); return k.toBase58(); }
  catch { throw new Error('That is not a Solana wallet address.'); }
}

/** Waits for a sent EVM transaction, at most `waitMs` when given. An error carries its hash: it may still go through. */
export async function confirmed(tx, waitMs) {
  try { return await (waitMs ? tx.wait(1, waitMs) : tx.wait()); } catch (error) { throw Object.assign(error, { hash: tx.hash }); }
}
/** Sends a Solana transaction and waits for it. An error after it was signed carries its signature, as `confirmed` does. */
export async function sendSolana(connection, tx, signers) {
  try { return await sendAndConfirmTransaction(connection, tx, signers, { commitment: 'confirmed' }); }
  catch (error) {
    if (/^Transaction \S+ failed \(/.test(String(error?.message ?? ''))) throw Object.assign(new Error('The transfer failed on chain.'), { hash: base58Encode(tx.signature) });
    throw tx.signature && error?.name !== 'SendTransactionError' ? Object.assign(error, { hash: base58Encode(tx.signature) }) : error;
  }
}

/** EVM chain adapter: `provider` is an ethers provider for `net`. */
export class EvmMover {
  /** A random address that holds nothing, standing in for a wallet not made yet. */
  static freshAddress() { return Wallet.createRandom().address; }
  constructor(net, provider) { this.net = net; this.provider = provider; this.symbol = net.nativeCurrency.symbol; this.decimals = net.nativeCurrency.decimals ?? 18; }
  balance(address) { return this.provider.getBalance(address); }
  async feePerTransfer() { const f = await this.provider.getFeeData(); return (f.maxFeePerGas ?? f.gasPrice ?? 0n) * EVM_TRANSFER_GAS; }
  /** Sends `value` from `signer` (connected to this provider) to `to`. Returns the transaction hash once confirmed. */
  async send(signer, to, value, { waitMs } = {}) {
    const tx = await signer.sendTransaction({ to, value, gasLimit: EVM_TRANSFER_GAS });
    const r = await confirmed(tx, waitMs);
    if (!r || r.status !== 1) throw Object.assign(new Error('The transfer failed on chain.'), { hash: tx.hash });
    return tx.hash;
  }
  /** Everything but the fee, for a sweep. */
  async sweepable(address) { const [b, fee] = await Promise.all([this.balance(address), this.feePerTransfer()]); const keep = fee * 12n / 10n; return b > keep ? b - keep : 0n; }
}

/** Solana adapter: `connection` is a web3.js Connection. */
export class SolanaMover {
  static freshAddress() { return Keypair.generate().publicKey.toBase58(); }
  constructor(connection) { this.connection = connection; this.symbol = 'SOL'; this.decimals = 9; }
  async balance(address) { return BigInt(await this.connection.getBalance(new PublicKey(address), 'confirmed')); }
  async feePerTransfer() { return SOL_FEE; }
  async send(keypair, to, value) {
    const tx = new Transaction().add(SystemProgram.transfer({ fromPubkey: keypair.publicKey, toPubkey: new PublicKey(to), lamports: value }));
    return sendSolana(this.connection, tx, [keypair]);
  }
  /** Several payments from one wallet in one transaction (one network fee): rows of { to, lamports }. */
  async sendMany(keypair, rows) {
    const tx = new Transaction();
    for (const r of rows) if (r.lamports > 0n) tx.add(SystemProgram.transfer({ fromPubkey: keypair.publicKey, toPubkey: new PublicKey(r.to), lamports: r.lamports }));
    return sendAndConfirmTransaction(this.connection, tx, [keypair], { commitment: 'confirmed' });
  }
  /** A sweep empties the account fully (balance minus the fee), which needs no rent reserve. */
  async sweepable(address) { const b = await this.balance(address); return b > SOL_FEE ? b - SOL_FEE : 0n; }
  /** Whether `to` would be left below the rent-exempt minimum after receiving `value` (Solana refuses that). */
  async belowRent(to, value) { const b = await this.balance(to); return b + value < SOL_RENT_FLOOR; }
}
export const lamportsPerSol = BigInt(LAMPORTS_PER_SOL);

/**
 * A split: `amountEach` from `source` to each target. Checks the source covers amounts plus fees. Returns
 * { rows: [{ to, value }], total, fees } or throws.
 */
export async function planSplit(mover, source, targets, amountEach) {
  if (!targets.length) throw new Error('Choose at least one wallet to split into.');
  if (targets.length > MAX_SPLIT_TARGETS) throw new Error(`Split into at most ${MAX_SPLIT_TARGETS} wallets at a time.`);
  if (amountEach <= 0n) throw new Error('Enter an amount above zero.');
  if (targets.some(t => t === source)) throw new Error('The source wallet cannot also receive.');
  const fee = await mover.feePerTransfer(), balance = await mover.balance(source);
  const total = amountEach * BigInt(targets.length), fees = fee * BigInt(targets.length);
  if (balance < total + fees) throw Object.assign(new Error('not enough'), { short: true, balance, total, fees });
  if (mover instanceof SolanaMover) for (const to of targets) if (await mover.belowRent(to, amountEach)) throw new Error('Each Solana wallet must end up with at least 0.00089 SOL. Send a bit more to each.');
  return { rows: targets.map(to => ({ to, value: amountEach })), total, fees, balance };
}

/** A consolidation: every source's sweepable balance to `destination`. Sources with nothing to move are skipped. */
export async function planConsolidate(mover, sources, destination) {
  const rows = [];
  for (const from of sources) {
    if (from === destination) continue;
    const value = await mover.sweepable(from);
    if (value > 0n) rows.push({ from, value });
  }
  if (!rows.length) throw new Error('None of the other wallets has enough to move after fees.');
  if (mover instanceof SolanaMover) { const total = rows.reduce((a, r) => a + r.value, 0n); if (await mover.belowRent(destination, total)) throw new Error('The destination would stay below 0.00089 SOL, the minimum a Solana wallet must hold.'); }
  return { rows, total: rows.reduce((a, r) => a + r.value, 0n) };
}
