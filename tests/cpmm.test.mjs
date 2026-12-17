// Raydium CPMM (packages/solana/cpmm.mjs), for trading Elpida's graduated LaunchLab tokens in the app. Offsets were
// checked on 16 December 2026 against a graduated LaunchLab pool on mainnet (mints, vaults, decimals, config, 0.25% fee
// and the observation account all matched Raydium's API); the quote follows raydium-cp-swap's calculator and fees.
import test from 'node:test';
import assert from 'node:assert/strict';
import * as web3 from '@solana/web3.js';
import { createCpmm, decodeCpmmPool, decodeCpmmConfig, cpmmQuoteIn, cpmmReserves, swapEnabled, CPMM_PROGRAM_ID, CREATOR_FEE_ON, POOL_LEN, CONFIG_LEN } from '../packages/solana/cpmm.mjs';

const k = () => web3.Keypair.generate().publicKey;
function poolBytes(p) {
  const b = Buffer.alloc(POOL_LEN);
  Buffer.from([247, 237, 227, 245, 215, 195, 222, 70]).copy(b, 0);
  [[p.ammConfig, 8], [p.poolCreator, 40], [p.vault0, 72], [p.vault1, 104], [p.lpMint, 136], [p.mint0, 168], [p.mint1, 200], [p.program0, 232], [p.program1, 264], [p.observation, 296]].forEach(([key, o]) => key.toBuffer().copy(b, o));
  b[329] = p.status ?? 0; b[331] = 9; b[332] = 6;
  b.writeBigUInt64LE(p.protocolFees0 ?? 0n, 341); b.writeBigUInt64LE(p.protocolFees1 ?? 0n, 349); b.writeBigUInt64LE(p.fundFees0 ?? 0n, 357); b.writeBigUInt64LE(p.fundFees1 ?? 0n, 365);
  b.writeBigUInt64LE(p.openTime ?? 0n, 373); b[389] = p.creatorFeeOn ?? 0; b[390] = p.enableCreatorFee ? 1 : 0;
  b.writeBigUInt64LE(p.creatorFees0 ?? 0n, 397); b.writeBigUInt64LE(p.creatorFees1 ?? 0n, 405);
  return b;
}
function configBytes({ trade = 2500n, protocol = 120000n, fund = 40000n, creator = 500n } = {}) {
  const b = Buffer.alloc(CONFIG_LEN);
  Buffer.from([218, 244, 33, 104, 203, 203, 43, 111]).copy(b, 0);
  b.writeBigUInt64LE(trade, 12); b.writeBigUInt64LE(protocol, 20); b.writeBigUInt64LE(fund, 28); b.writeBigUInt64LE(creator, 108);
  return b;
}
const TOKEN = new web3.PublicKey('TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA');
const keys = () => ({ ammConfig: k(), poolCreator: k(), vault0: k(), vault1: k(), lpMint: k(), mint0: k(), mint1: k(), program0: TOKEN, program1: TOKEN, observation: k() });

test('decodes a pool and its config; anything else is not one', () => {
  const p = keys(), pool = decodeCpmmPool(poolBytes({ ...p, protocolFees0: 7n, creatorFees1: 3n, enableCreatorFee: true, creatorFeeOn: 2, openTime: 5n }), b => new web3.PublicKey(b));
  assert.ok(pool.mint0.equals(p.mint0) && pool.vault1.equals(p.vault1) && pool.observation.equals(p.observation) && pool.ammConfig.equals(p.ammConfig));
  assert.deepEqual([pool.protocolFees0, pool.creatorFees1, pool.enableCreatorFee, pool.creatorFeeOn, pool.openTime, pool.decimals0, pool.decimals1], [7n, 3n, true, 2, 5n, 9, 6]);
  assert.equal(decodeCpmmPool(Buffer.alloc(POOL_LEN)), null);
  assert.equal(decodeCpmmPool(null), null);
  assert.deepEqual(decodeCpmmConfig(configBytes()), { index: 0, tradeFeeRate: 2500n, protocolFeeRate: 120000n, fundFeeRate: 40000n, creatorFeeRate: 500n });
  assert.equal(decodeCpmmConfig(Buffer.alloc(CONFIG_LEN)), null);
  assert.equal(swapEnabled({ status: 0, openTime: 5n }, 10), true);
  assert.equal(swapEnabled({ status: 4, openTime: 5n }, 10), false, 'the swap bit is set: disabled');
  assert.equal(swapEnabled({ status: 0, openTime: 50n }, 10), false, 'not open yet');
});

test('quotes like the program: fees ceil-rounded, output floored, booked fees out of the reserves', () => {
  const config = decodeCpmmConfig(configBytes());
  const pool = { enableCreatorFee: false, creatorFeeOn: 0, protocolFees0: 100n, fundFees0: 0n, creatorFees0: 0n, protocolFees1: 0n, fundFees1: 0n, creatorFees1: 0n };
  assert.deepEqual(cpmmReserves(pool, 1_000_100n, 5_000n), [1_000_000n, 5_000n]);
  assert.throws(() => cpmmReserves(pool, 50n, 5_000n), /less than its booked fees/);
  // 1 SOL in against 100 SOL / 1B tokens, 0.25% fee: fee = ceil(1e9 * 2500 / 1e6) = 2,500,000.
  const q = cpmmQuoteIn({ pool, config, reserve0: 100_000_000_000n, reserve1: 1_000_000_000_000_000n, amountIn: 1_000_000_000n, zeroForOne: true });
  const less = 1_000_000_000n - 2_500_000n;
  assert.equal(q.tradeFee, 2_500_000n);
  assert.equal(q.amountOut, less * 1_000_000_000_000_000n / (100_000_000_000n + less));
  assert.equal(q.feeBps, 25);
  assert.equal(cpmmQuoteIn({ pool, config, reserve0: 100n, reserve1: 100n, amountIn: 3n, zeroForOne: true }).tradeFee, 1n, 'rounded up');
  // Creator fee on, taken on the input (both tokens): one ceil-rounded total, split by rate.
  const onIn = cpmmQuoteIn({ pool: { ...pool, enableCreatorFee: true, creatorFeeOn: CREATOR_FEE_ON.both }, config, reserve0: 1_000_000n, reserve1: 1_000_000n, amountIn: 10_000n, zeroForOne: true });
  assert.equal(onIn.tradeFee + onIn.creatorFee, 30n); assert.equal(onIn.creatorFee, 5n); assert.equal(onIn.feeBps, 30);
  // Creator fee on token 1 only, selling token 0: taken from the output, rounded up.
  const onOut = cpmmQuoteIn({ pool: { ...pool, enableCreatorFee: true, creatorFeeOn: CREATOR_FEE_ON.token1 }, config, reserve0: 1_000_000n, reserve1: 1_000_000n, amountIn: 10_000n, zeroForOne: true });
  const swapped = (10_000n - 25n) * 1_000_000n / (1_000_000n + 10_000n - 25n);
  assert.equal(onOut.creatorFee, (swapped * 500n + 999_999n) / 1_000_000n); assert.equal(onOut.amountOut, swapped - onOut.creatorFee);
  assert.throws(() => cpmmQuoteIn({ pool, config, reserve0: 1n, reserve1: 1n, amountIn: 0n, zeroForOne: true }), /above zero/);
});

test('the pool address is the program PDA over the config and the mints in byte order; swap_base_input names 13 accounts', () => {
  const cp = createCpmm(web3, { cluster: 'mainnet' });
  assert.equal(cp.programId.toBase58(), CPMM_PROGRAM_ID.mainnet);
  // A graduated LaunchLab pool on mainnet (Raydium's API, 16 Dec 2026).
  assert.equal(cp.poolAddress('D4FPEruKEHrG5TenZ2mpDGEfu1iUvTiqBxvpU8HLBvC2', 'Dz9mQ9NzkBcCsuGPFJ3r1bS4wgqKMHBPiVuniW8Mbonk', 'So11111111111111111111111111111111111111112').toBase58(), 'Q2sPHPdUWFMg7M7wwrQKLrn619cAucfRsmhVJffodSp');
  const p = keys(), payer = k(), a = k(), b = k(), poolId = k();
  const ix = cp.swapBaseInput({ poolId, pool: p, payer, inputIsToken0: false, userInput: a, userOutput: b, amountIn: 5n, minimumOut: 4n });
  assert.deepEqual([...ix.data.subarray(0, 8)], [143, 190, 90, 218, 196, 30, 51, 222]);
  assert.equal(ix.data.readBigUInt64LE(8), 5n); assert.equal(ix.data.readBigUInt64LE(16), 4n);
  assert.equal(ix.keys.length, 13);
  assert.deepEqual([ix.keys[0].isSigner, ix.keys[3].isWritable, ix.keys[12].isWritable], [true, true, true]);
  assert.ok(ix.keys[1].pubkey.equals(cp.authority));
  assert.ok(ix.keys[6].pubkey.equals(p.vault1) && ix.keys[7].pubkey.equals(p.vault0), 'token 1 in: its vault first');
  assert.ok(ix.keys[10].pubkey.equals(p.mint1) && ix.keys[11].pubkey.equals(p.mint0));
});

test('the index prices a graduated LaunchLab token by its CPMM pool; a missing pool leaves it to the curve', async () => {
  const { graduatedMarkets } = await import('../packages/indexer/launchlab-sync.mjs');
  const WSOL = new web3.PublicKey('So11111111111111111111111111111111111111112'), cpConfig = k(), mintA = k(), other = k();
  const cp = createCpmm(web3, { cluster: 'mainnet' }), poolId = cp.poolAddress(cpConfig, mintA, WSOL);
  const [m0, m1] = Buffer.compare(mintA.toBuffer(), WSOL.toBuffer()) < 0 ? [mintA, WSOL] : [WSOL, mintA];
  const p = { ...keys(), ammConfig: cpConfig, mint0: m0, mint1: m1, protocolFees0: 10n, protocolFees1: 10n };
  const vault = amount => { const d = Buffer.alloc(165); d.writeBigUInt64LE(amount, 64); return { data: d, owner: TOKEN }; };
  const solIs0 = m0.equals(WSOL);
  const accounts = new Map([[poolId.toBase58(), { data: poolBytes(p), owner: cp.programId }],
    [p.vault0.toBase58(), vault(solIs0 ? 50_000_000_010n : 500_000_000_000_010n)], [p.vault1.toBase58(), vault(solIs0 ? 500_000_000_000_010n : 50_000_000_010n)]]);
  const ix = { web3, network: { mainnet: true }, launchlab: { cpConfigId: cpConfig.toBase58() },
    connection: { getMultipleAccountsInfo: async keys2 => keys2.map(x => accounts.get(x.toBase58()) ?? null) } };
  const pools = [{ pool: { status: 2, mintA, mintB: WSOL } }, { pool: { status: 2, mintA: other, mintB: WSOL } }, { pool: { status: 0, mintA: k(), mintB: WSOL } }];
  const market = await graduatedMarkets(ix, pools, () => ({ decimals: 9 }));
  assert.deepEqual([...market.keys()], [mintA.toBase58()]);
  const m = market.get(mintA.toBase58());
  assert.equal(m.poolId, poolId.toBase58());
  assert.equal(m.quoteReserve, 50_000_000_000n, 'booked fees left out');
  assert.ok(Math.abs(m.price - 1e-7) < 1e-15, '50 SOL for 500M tokens (6 decimals): 0.0000001 SOL each');
  assert.equal((await graduatedMarkets({ ...ix, launchlab: {} }, pools, () => ({ decimals: 9 }))).size, 0, 'no CPMM config in the record');
});
