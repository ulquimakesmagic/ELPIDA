// Raydium CPMM, where Elpida's LaunchLab tokens trade after graduation (16 December 2026: "in-app trading after
// graduation"). A graduated curve's liquidity moves into a CPMM pool whose address is the program's PDA
// ["pool", amm config, token 0 mint, token 1 mint] (mints in byte order; checked against Raydium's API for two
// graduated LaunchLab pools on 16 December). This module reads the pool and its fee config, quotes a swap the way the
// program does (raydium-io/raydium-cp-swap, curve/calculator.rs, fees.rs: ceil-rounded fees, floor-rounded output)
// and builds `swap_base_input`.
// Works in Node and the browser: pass in the @solana/web3.js v1 module.

export const CPMM_PROGRAM_ID = Object.freeze({ mainnet: 'CPMMoo8L3F4NbTegBCKVNunggL7H1ZpdTHKxQB5qKP1C', devnet: 'DRaycpLY18LhpbydsBWbVJtxpNv9oXPgjRSfpF2bWpYb' });
const AUTH_SEED = 'vault_and_lp_mint_auth_seed';
const SWAP_BASE_INPUT = Uint8Array.of(143, 190, 90, 218, 196, 30, 51, 222);
const POOL_DISCRIMINATOR = Uint8Array.of(247, 237, 227, 245, 215, 195, 222, 70);
const CONFIG_DISCRIMINATOR = Uint8Array.of(218, 244, 33, 104, 203, 203, 43, 111);
export const POOL_LEN = 637, CONFIG_LEN = 236;
export const FEE_DENOMINATOR = 1_000_000n;
/** Pool status bits: a set bit turns the action off. */
const SWAP_DISABLED_BIT = 1 << 2;
/** Where the creator fee is taken (CreatorFeeOn). */
export const CREATOR_FEE_ON = Object.freeze({ both: 0, token0: 1, token1: 2 });

const same = (a, b) => a.length === b.length && a.every((x, i) => x === b[i]);
function reader(data) {
  const b = data instanceof Uint8Array ? data : new Uint8Array(data);
  const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
  return { b, key: o => b.subarray(o, o + 32), u8: o => b[o], u16: o => dv.getUint16(o, true), u64: o => dv.getBigUint64(o, true) };
}

/** A CPMM PoolState account (keys as raw 32-byte arrays; pass `toKey` to get PublicKeys). Null if it is not one. */
export function decodeCpmmPool(data, toKey = k => k) {
  const r = reader(data ?? []);
  if (r.b.length < POOL_LEN || !same(r.b.subarray(0, 8), POOL_DISCRIMINATOR)) return null;
  return {
    ammConfig: toKey(r.key(8)), poolCreator: toKey(r.key(40)), vault0: toKey(r.key(72)), vault1: toKey(r.key(104)), lpMint: toKey(r.key(136)),
    mint0: toKey(r.key(168)), mint1: toKey(r.key(200)), program0: toKey(r.key(232)), program1: toKey(r.key(264)), observation: toKey(r.key(296)),
    authBump: r.u8(328), status: r.u8(329), lpDecimals: r.u8(330), decimals0: r.u8(331), decimals1: r.u8(332), lpSupply: r.u64(333),
    protocolFees0: r.u64(341), protocolFees1: r.u64(349), fundFees0: r.u64(357), fundFees1: r.u64(365), openTime: r.u64(373),
    creatorFeeOn: r.u8(389), enableCreatorFee: r.u8(390) === 1, creatorFees0: r.u64(397), creatorFees1: r.u64(405),
  };
}

/** A CPMM AmmConfig account: its rates in millionths. Null if it is not one. */
export function decodeCpmmConfig(data) {
  const r = reader(data ?? []);
  if (r.b.length < CONFIG_LEN || !same(r.b.subarray(0, 8), CONFIG_DISCRIMINATOR)) return null;
  return { index: r.u16(10), tradeFeeRate: r.u64(12), protocolFeeRate: r.u64(20), fundFeeRate: r.u64(28), creatorFeeRate: r.u64(108) };
}

export const swapEnabled = (pool, now = Math.floor(Date.now() / 1000)) => (pool.status & SWAP_DISABLED_BIT) === 0 && BigInt(now) >= pool.openTime;

const ceilDiv = (a, n, d) => (a * n + d - 1n) / d;

/**
 * Reserves the curve trades against: each vault's balance minus the fees booked on the pool (vault_amount_without_fee).
 */
export function cpmmReserves(pool, vault0Amount, vault1Amount) {
  const r0 = BigInt(vault0Amount) - pool.protocolFees0 - pool.fundFees0 - pool.creatorFees0;
  const r1 = BigInt(vault1Amount) - pool.protocolFees1 - pool.fundFees1 - pool.creatorFees1;
  if (r0 < 0n || r1 < 0n) throw new Error('The pool\'s vaults hold less than its booked fees.');
  return [r0, r1];
}

/**
 * Output of `swap_base_input` for `amountIn` of token 0 (`zeroForOne`) or token 1, exactly as the program computes it:
 * the trade fee (and the creator fee when it is taken on the input) is ceil-rounded from the input; the creator fee on
 * the output is ceil-rounded from the swapped amount. Token-2022 transfer fees are not modelled (none of our quotes have one).
 */
export function cpmmQuoteIn({ pool, config, reserve0, reserve1, amountIn, zeroForOne }) {
  const input = BigInt(amountIn);
  if (input <= 0n) throw new Error('Enter an amount above zero.');
  const [x, y] = zeroForOne ? [BigInt(reserve0), BigInt(reserve1)] : [BigInt(reserve1), BigInt(reserve0)];
  const trade = BigInt(config.tradeFeeRate), creatorRate = pool.enableCreatorFee ? BigInt(config.creatorFeeRate) : 0n;
  const onInput = pool.creatorFeeOn === CREATOR_FEE_ON.both || (pool.creatorFeeOn === CREATOR_FEE_ON.token0 && zeroForOne) || (pool.creatorFeeOn === CREATOR_FEE_ON.token1 && !zeroForOne);
  let lessFees, tradeFee, creatorFee = 0n;
  if (onInput) {
    const total = ceilDiv(input, trade + creatorRate, FEE_DENOMINATOR);
    creatorFee = trade + creatorRate > 0n ? total * creatorRate / (trade + creatorRate) : 0n;
    tradeFee = total - creatorFee;
    lessFees = input - total;
  } else {
    tradeFee = ceilDiv(input, trade, FEE_DENOMINATOR);
    lessFees = input - tradeFee;
  }
  const swapped = lessFees * y / (x + lessFees);
  let out = swapped;
  if (!onInput) { creatorFee = ceilDiv(swapped, creatorRate, FEE_DENOMINATOR); out = swapped - creatorFee; }
  if (out <= 0n) throw new Error('This amount is too small to trade.');
  return { amountOut: out, tradeFee, creatorFee, feeBps: Number((trade + creatorRate) * 10_000n / FEE_DENOMINATOR) };
}

/** The client: PDAs and the `swap_base_input` instruction. */
export function createCpmm(web3, { cluster = 'mainnet', programId = null } = {}) {
  const { PublicKey, TransactionInstruction } = web3;
  const key = v => (v instanceof PublicKey ? v : new PublicKey(v));
  const program = key(programId ?? CPMM_PROGRAM_ID[cluster === 'mainnet-beta' ? 'mainnet' : cluster]);
  const enc = s => new TextEncoder().encode(s);
  const authority = PublicKey.findProgramAddressSync([enc(AUTH_SEED)], program)[0];
  /** The pool of two mints under an AMM config (mints in byte order, as the program sorts them). */
  const poolAddress = (ammConfig, mintA, mintB) => {
    let [a, b] = [key(mintA), key(mintB)];
    const ab = a.toBytes(), bb = b.toBytes();
    for (let i = 0; i < 32; i++) { if (ab[i] !== bb[i]) { if (ab[i] > bb[i]) [a, b] = [b, a]; break; } }
    return PublicKey.findProgramAddressSync([enc('pool'), key(ammConfig).toBytes(), a.toBytes(), b.toBytes()], program)[0];
  };
  const u64 = v => { const out = new Uint8Array(8); new DataView(out.buffer).setBigUint64(0, BigInt(v), true); return out; };
  /**
   * `swap_base_input`: spend `amountIn` of the input mint for at least `minimumOut` of the other. `pool` is decoded with
   * PublicKey keys; `inputIsToken0` picks the direction; the user's token accounts are given.
   */
  function swapBaseInput({ poolId, pool, payer, inputIsToken0, userInput, userOutput, amountIn, minimumOut }) {
    const [inVault, outVault, inProgram, outProgram, inMint, outMint] = inputIsToken0
      ? [pool.vault0, pool.vault1, pool.program0, pool.program1, pool.mint0, pool.mint1]
      : [pool.vault1, pool.vault0, pool.program1, pool.program0, pool.mint1, pool.mint0];
    const meta = (pubkey, isWritable = false, isSigner = false) => ({ pubkey: key(pubkey), isWritable, isSigner });
    const data = new Uint8Array(24); data.set(SWAP_BASE_INPUT, 0); data.set(u64(amountIn), 8); data.set(u64(minimumOut), 16);
    return new TransactionInstruction({ programId: program, data: typeof Buffer !== 'undefined' ? Buffer.from(data) : data,
      keys: [meta(payer, false, true), meta(authority), meta(pool.ammConfig), meta(poolId, true), meta(userInput, true), meta(userOutput, true),
        meta(inVault, true), meta(outVault, true), meta(inProgram), meta(outProgram), meta(inMint), meta(outMint), meta(pool.observation, true)] });
  }
  return { programId: program, authority, poolAddress, swapBaseInput };
}
