// Split and consolidate for any token a wallet holds, not only the native coin (Malik, 21 Dec 2026: "make it that sol
// isn't the only thing capable of being split/consolidated but also launched tokens or tokenized stocks or just
// generally any asset the chain supports"). ERC-20s on the EVM chains; SPL and Token-2022 tokens on Solana (xStocks are
// Token-2022). Every transfer still pays its network fee in the native coin, so each plan checks the sending wallet's
// native balance as well as its token balance, and a consolidation skips (and names) wallets with nothing to pay it.
import { Contract, getAddress } from 'ethers';
import { PublicKey, SystemProgram, Transaction, TransactionInstruction, sendAndConfirmTransaction } from '@solana/web3.js';
import { EvmMover, SolanaMover, MAX_SPLIT_TARGETS, SOL_FEE } from './transfers.mjs';

export const ERC20_TRANSFER_GAS = 90_000n;   // a transfer to a new holder costs about 50,000 to 65,000; this leaves room
export const TOKEN_PROGRAM = 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA';
export const TOKEN_2022_PROGRAM = 'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb';
export const ATA_PROGRAM = 'ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL';
export const MAX_ASSETS_SHOWN = 8;
/** Well-known Solana mints with no metadata lookup needed. */
export const SOLANA_KNOWN = Object.freeze({ EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v: 'USDC', Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB: 'USDT', '2u1tszSeqZ3qBWF3uNGPFc8TzMk2tdiwknnRMWGWjGWH': 'USDG' });
const ERC20 = ['function balanceOf(address) view returns(uint256)', 'function transfer(address,uint256) returns(bool)', 'function symbol() view returns(string)', 'function decimals() view returns(uint8)'];
const cleanSymbol = s => String(s ?? '').replace(/[^A-Za-z0-9.$_-]/g, '').slice(0, 12) || null;
const short = a => `${String(a).slice(0, 4)}…${String(a).slice(-4)}`;

/** An ERC-20's symbol and decimals, or throws when the address is not a token. */
export async function evmTokenInfo(provider, address) {
  const c = new Contract(getAddress(address), ERC20, provider);
  let decimals;
  try { decimals = Number(await c.decimals()); } catch { throw new Error('That address is not a token on this network.'); }
  if (!Number.isInteger(decimals) || decimals < 0 || decimals > 36) throw new Error('That address is not a token on this network.');
  const symbol = cleanSymbol(await c.symbol().catch(() => null)) ?? short(address);
  return { address: getAddress(address), symbol, decimals };
}

/** A Solana mint's program and decimals, or throws when it is not a token mint. */
export async function solanaTokenInfo(connection, mint, names = {}) {
  let key; try { key = new PublicKey(mint); } catch { throw new Error('That is not a Solana token address.'); }
  const info = await connection.getParsedAccountInfo(key, 'confirmed');
  const program = info?.value?.owner?.toBase58?.(), parsed = info?.value?.data?.parsed;
  if (![TOKEN_PROGRAM, TOKEN_2022_PROGRAM].includes(program) || parsed?.type !== 'mint') throw new Error('That address is not a Solana token.');
  const address = key.toBase58();
  // A Token-2022 mint can take a fee on every transfer; a classic one cannot.
  const fee = (parsed.info.extensions ?? []).find(x => x?.extension === 'transferFeeConfig')?.state?.newerTransferFee?.transferFeeBasisPoints;
  return { address, program, taxBps: Number(fee ?? 0), decimals: Number(parsed.info.decimals), symbol: SOLANA_KNOWN[address] ?? cleanSymbol(names[address]) ?? short(address) };
}

/** The token holdings of some Solana wallets, summed per mint: [{ address, program, decimals, symbol, amount }]. */
export async function solanaHoldings(connection, owners, names = {}) {
  const found = new Map();
  await Promise.all(owners.flatMap(owner => [TOKEN_PROGRAM, TOKEN_2022_PROGRAM].map(async program => {
    const r = await connection.getParsedTokenAccountsByOwner(new PublicKey(owner), { programId: new PublicKey(program) }, 'confirmed').catch(() => ({ value: [] }));
    for (const a of r.value ?? []) {
      const t = a.account?.data?.parsed?.info, amount = BigInt(t?.tokenAmount?.amount ?? 0);
      if (!t?.mint || amount <= 0n) continue;
      const prev = found.get(t.mint);
      found.set(t.mint, { address: t.mint, program, decimals: Number(t.tokenAmount.decimals), symbol: SOLANA_KNOWN[t.mint] ?? cleanSymbol(names[t.mint]) ?? short(t.mint), amount: (prev?.amount ?? 0n) + amount });
    }
  })));
  return [...found.values()].sort((a, b) => a.symbol.localeCompare(b.symbol));
}

/**
 * The ERC-20 holdings of some EVM wallets among `candidates` (token addresses: the user's launched and traded tokens,
 * the chain's tokenized stocks), summed per token. At most `maxCalls` balance reads, so a long list stays quick.
 */
export async function evmHoldings(provider, owners, candidates, { maxCalls = 300 } = {}) {
  const list = [...new Set(candidates.map(a => { try { return getAddress(a); } catch { return null; } }).filter(Boolean))].slice(0, Math.max(1, Math.floor(maxCalls / Math.max(1, owners.length))));
  const out = [];
  await Promise.all(list.map(async address => {
    const c = new Contract(address, ERC20, provider);
    let amount = 0n;
    for (const o of owners) amount += await c.balanceOf(o).catch(() => 0n);
    if (amount <= 0n) return;
    const info = await evmTokenInfo(provider, address).catch(() => null);
    if (info) out.push({ ...info, amount });
  }));
  return out.sort((a, b) => a.symbol.localeCompare(b.symbol));
}

/** Moves an ERC-20; fees are paid in the chain's native coin. */
export class EvmTokenMover {
  constructor(net, provider, token) { Object.assign(this, { net, provider, token, symbol: token.symbol, decimals: token.decimals, native: new EvmMover(net, provider) }); }
  balance(address) { return new Contract(this.token.address, ERC20, this.provider).balanceOf(address); }
  gas(address) { return this.native.balance(address); }
  async feeTo() { const f = await this.provider.getFeeData(); return (f.maxFeePerGas ?? f.gasPrice ?? 0n) * ERC20_TRANSFER_GAS; }
  async send(signer, to, value) {
    const tx = await new Contract(this.token.address, ERC20, signer).transfer(to, value), r = await tx.wait();
    if (!r || r.status !== 1) throw Object.assign(new Error('The transfer failed on chain.'), { hash: tx.hash });
    return tx.hash;
  }
}

/** Moves an SPL or Token-2022 token; creates the receiver's token account when it has none (the sender pays its rent). */
export class SolanaTokenMover {
  constructor(connection, token) { Object.assign(this, { connection, token, symbol: token.symbol, decimals: token.decimals, native: new SolanaMover(connection), mint: new PublicKey(token.address), program: new PublicKey(token.program) }); }
  ata(owner) { return PublicKey.findProgramAddressSync([new PublicKey(owner).toBuffer(), this.program.toBuffer(), this.mint.toBuffer()], new PublicKey(ATA_PROGRAM))[0]; }
  async balance(owner) { try { return BigInt((await this.connection.getTokenAccountBalance(this.ata(owner), 'confirmed')).value.amount); } catch { return 0n; } }
  gas(owner) { return this.native.balance(owner); }
  /** The fee in lamports to send to `to`: the signature, plus the rent of its token account when it has none yet. */
  async feeTo(to, from) {
    if (await this.connection.getAccountInfo(this.ata(to), 'confirmed')) return SOL_FEE;
    const size = from ? (await this.connection.getAccountInfo(this.ata(from), 'confirmed'))?.data?.length ?? 165 : 165;
    return SOL_FEE + BigInt(await this.connection.getMinimumBalanceForRentExemption(size));
  }
  async send(keypair, to, value) {
    return sendAndConfirmTransaction(this.connection, new Transaction().add(...this.instructions(keypair.publicKey, to, value)), [keypair], { commitment: 'confirmed' });
  }
  /** Create the receiver's token account if it has none (idempotent), then TransferChecked. */
  instructions(owner, to, value) {
    const dest = new PublicKey(to), toAta = this.ata(to);
    const create = new TransactionInstruction({ programId: new PublicKey(ATA_PROGRAM), data: Buffer.from([1]), keys: [
      { pubkey: owner, isSigner: true, isWritable: true }, { pubkey: toAta, isSigner: false, isWritable: true }, { pubkey: dest, isSigner: false, isWritable: false },
      { pubkey: this.mint, isSigner: false, isWritable: false }, { pubkey: SystemProgram.programId, isSigner: false, isWritable: false }, { pubkey: this.program, isSigner: false, isWritable: false }] });
    const data = Buffer.alloc(10); data[0] = 12; data.writeBigUInt64LE(BigInt(value), 1); data[9] = this.decimals;   // TransferChecked
    const transfer = new TransactionInstruction({ programId: this.program, data, keys: [
      { pubkey: this.ata(owner.toBase58()), isSigner: false, isWritable: true }, { pubkey: this.mint, isSigner: false, isWritable: false },
      { pubkey: toAta, isSigner: false, isWritable: true }, { pubkey: owner, isSigner: true, isWritable: false }] });
    return [create, transfer];
  }
}

/** A token split: `each` to every target. The source must hold the tokens and the native coin for every fee. */
export async function planTokenSplit(mover, source, targets, each) {
  if (!targets.length) throw new Error('Choose at least one wallet to split into.');
  if (targets.length > MAX_SPLIT_TARGETS) throw new Error(`Split into at most ${MAX_SPLIT_TARGETS} wallets at a time.`);
  if (each <= 0n) throw new Error('Enter an amount above zero.');
  if (targets.includes(source)) throw new Error('The source wallet cannot also receive.');
  const [balance, gas] = await Promise.all([mover.balance(source), mover.gas(source)]);
  const fees = (await Promise.all(targets.map(t => mover.feeTo(t, source)))).reduce((a, b) => a + b, 0n), total = each * BigInt(targets.length);
  if (balance < total) throw Object.assign(new Error('not enough tokens'), { short: 'token', balance, total, fees });
  if (gas < fees) throw Object.assign(new Error('not enough for fees'), { short: 'gas', gas, total, fees });
  return { rows: targets.map(to => ({ to, value: each })), total, fees, balance, gas };
}

/** A token consolidation: every source's whole balance to `destination`. Sources with no coin for the fee are skipped. */
export async function planTokenConsolidate(mover, sources, destination) {
  const rows = [], skipped = [];
  let first = true;
  for (const from of sources) {
    if (from === destination) continue;
    const value = await mover.balance(from);
    if (value <= 0n) continue;
    // Only the first transfer can have to open the destination's token account.
    const fee = first ? await mover.feeTo(destination, from) : (mover instanceof SolanaTokenMover ? SOL_FEE : await mover.feeTo(destination, from));
    if (await mover.gas(from) < fee) { skipped.push({ from, value, fee }); continue; }
    rows.push({ from, value, fee }); first = false;
  }
  if (!rows.length) throw new Error(skipped.length ? `The wallets holding ${mover.symbol} have no ${mover.native.symbol} for the network fee. Send a little ${mover.native.symbol} to them first.` : `None of the other wallets holds ${mover.symbol}.`);
  return { rows, skipped, total: rows.reduce((a, r) => a + r.value, 0n), fees: rows.reduce((a, r) => a + r.fee, 0n) };
}
