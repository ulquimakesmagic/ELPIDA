// Raydium's liquidity-locking program ("Burn & Earn"), which holds the LP that a graduated LaunchLab pool keeps for its
// platform: 10% of Elpida's pools' LP, locked, with a Fee Key NFT that may collect that LP's share of trading fees
// (Malik, 17 December 2026: collected through Squads proposals, since the Fee Key NFTs sit in the Squads vault).
// Layouts and accounts follow raydium-io/raydium-cpi (programs/locking-cpi: states.rs, context.rs CollectCpFee).
// Works in Node and the browser: pass in the @solana/web3.js v1 module.

export const LOCK_PROGRAM_ID = Object.freeze({ mainnet: 'LockrWmn6K5twhz3y9w1dQERbmgSaRkfnTeTKbpofwE', devnet: 'DRay25Usp3YJAi7beckgpGUC7mGJ2cR1AVPxhYfwVCUX' });
export const MEMO_PROGRAM_ID = 'MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr';
const TOKEN_PROGRAM = 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA', TOKEN_2022_PROGRAM = 'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb';
const ATA_PROGRAM = 'ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL';
const COLLECT_CP_FEES = Uint8Array.of(8, 30, 51, 199, 209, 184, 247, 133);
const LOCKED_CP_DISCRIMINATOR = Uint8Array.of(25, 10, 238, 197, 207, 234, 73, 22);
export const LOCKED_CP_LEN = 8 + 4 * 8 + 16 + 8 + 32 * 4 + 8 * 8;
/** collect_cp_fees takes the LP amount to collect fees for; the program's own docs say to pass u64::MAX. */
export const ALL_FEES = 0xffff_ffff_ffff_ffffn;

/** A LockedCpLiquidityState account, or null if it is not one. */
export function decodeLockedCp(data, toKey = k => k) {
  const b = data instanceof Uint8Array ? data : new Uint8Array(data ?? []);
  if (b.length < LOCKED_CP_LEN || !b.subarray(0, 8).every((x, i) => x === LOCKED_CP_DISCRIMINATOR[i])) return null;
  const dv = new DataView(b.buffer, b.byteOffset, b.byteLength), u64 = o => dv.getBigUint64(o, true), key = o => toKey(b.subarray(o, o + 32));
  return { lockedLp: u64(8), claimedLp: u64(16), unclaimedLp: u64(24), lastLp: u64(32), poolId: key(64), feeNftMint: key(96), lockedOwner: key(128), lpMint: key(160) };
}

export function createRaydiumLock(web3, { cluster = 'mainnet' } = {}) {
  const { PublicKey, TransactionInstruction } = web3;
  const key = v => (v instanceof PublicKey ? v : new PublicKey(v));
  const program = new PublicKey(LOCK_PROGRAM_ID[cluster === 'mainnet-beta' ? 'mainnet' : cluster]);
  const enc = s => new TextEncoder().encode(s);
  const authority = PublicKey.findProgramAddressSync([enc('lock_cp_authority_seed')], program)[0];
  const lockedLiquidity = feeNftMint => PublicKey.findProgramAddressSync([enc('locked_liquidity'), key(feeNftMint).toBytes()], program)[0];
  const ata = (owner, mint, tokenProgram = TOKEN_PROGRAM) => PublicKey.findProgramAddressSync([key(owner).toBytes(), key(tokenProgram).toBytes(), key(mint).toBytes()], new PublicKey(ATA_PROGRAM))[0];
  /**
   * `collect_cp_fees`: the Fee Key NFT's owner collects the fees earned by its locked LP into any token accounts of the
   * pool's two mints. `pool` is a decoded CPMM pool (cpmm.mjs, PublicKey keys); `cpmm` its client.
   */
  function collectCpFees({ cpmm, poolId, pool, locked, feeNftOwner, feeNftAccount, recipient0, recipient1, amount = ALL_FEES }) {
    const meta = (pubkey, isWritable = false, isSigner = false) => ({ pubkey: key(pubkey), isWritable, isSigner });
    const data = new Uint8Array(16); data.set(COLLECT_CP_FEES, 0); new DataView(data.buffer).setBigUint64(8, BigInt(amount), true);
    return new TransactionInstruction({ programId: program, data: typeof Buffer !== 'undefined' ? Buffer.from(data) : data,
      keys: [meta(authority), meta(feeNftOwner, false, true), meta(feeNftAccount), meta(locked, true), meta(cpmm.programId), meta(cpmm.authority),
        meta(poolId, true), meta(pool.lpMint, true), meta(recipient0, true), meta(recipient1, true), meta(pool.vault0, true), meta(pool.vault1, true),
        meta(pool.mint0), meta(pool.mint1), meta(ata(authority, pool.lpMint), true), meta(TOKEN_PROGRAM), meta(TOKEN_2022_PROGRAM), meta(MEMO_PROGRAM_ID)] });
  }
  return { programId: program, authority, lockedLiquidity, ata, collectCpFees };
}
