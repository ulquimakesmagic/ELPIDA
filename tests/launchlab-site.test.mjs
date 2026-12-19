// Solana launches and trades through Raydium LaunchLab on the site (Malik, 15 December 2026): the server's LaunchLab
// config, the browser wallet's quotes, trades and launches (the instructions it asks the wallet to sign), and the
// launch form's SOL pair. Bytes come from Raydium's SDK vectors (tests/fixtures/launchlab-sdk-vectors.json).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as web3 from '@solana/web3.js';
import './helpers/browser-modules.mjs';
import { DISCRIMINATORS, SOL_USD_FEED_ID, SOL_USD_PRICE_ACCOUNT, PYTH_RECEIVER } from '../packages/solana/client.mjs';
import { createLaunchLab, quoteBuy, quoteSell, initialReserves, elpidaCurve, decodePool, IX, POOL_PLATFORM_OFFSET, LAUNCHLAB_PROGRAM, WSOL_MINT, STATUS, launchlabQuotes } from '../packages/solana/launchlab.mjs';

globalThis.solanaWeb3 = web3;
const { SolanaWallet } = await import('../apps/web/solana-wallet.mjs');
const { launchlabTiers, launchlabPairOptions, tokenFromPool, launchlabSetup, launchFeeLamports, launchlabPrice } = await import('../apps/web/launchlab-wallet.mjs');
const { launchlabConfig, solanaConfig } = await import('../apps/api/server.mjs');

const vectors = JSON.parse(readFileSync(new URL('./fixtures/launchlab-sdk-vectors.json', import.meta.url)));
const bytes = name => Buffer.from(vectors.layouts[name].hex, 'hex');
const PROGRAM = new web3.PublicKey(LAUNCHLAB_PROGRAM.devnet);
const ll = createLaunchLab(web3, { cluster: 'devnet' });
const poolBytes = bytes('pool'), poolState = decodePool(poolBytes, b => new web3.PublicKey(b));
const configId = web3.Keypair.generate().publicKey;
const rec = { programId: LAUNCHLAB_PROGRAM.devnet, platformId: poolState.platformId.toBase58(), globalConfigs: { SOL: configId.toBase58() } };
const discriminatorIs = (ix, name) => Buffer.from(ix.data.subarray(0, 8)).equals(Buffer.from(IX[name]));

function priceData({ usd = 58, age = 5, confBps = 10 } = {}) {
  const data = Buffer.alloc(133); Buffer.from(DISCRIMINATORS.PriceUpdateV2).copy(data); data[40] = 1;
  Buffer.from(SOL_USD_FEED_ID, 'hex').copy(data, 41);
  const price = BigInt(Math.round(usd * 1e8));
  data.writeBigInt64LE(price, 73); data.writeBigUInt64LE(price * BigInt(confBps) / 10_000n, 81); data.writeInt32LE(-8, 89);
  data.writeBigInt64LE(BigInt(Math.floor(Date.now() / 1000) - age), 93);
  return data;
}

function wallet({ lamports = 5_000_000_000n, price = {}, pool = poolBytes, record = rec } = {}) {
  const log = { sent: [], published: [] };
  const w = Object.create(SolanaWallet.prototype);
  const me = web3.Keypair.generate().publicKey;
  const owned = (data, owner = PROGRAM) => ({ data, owner, lamports: 1, executable: false });
  Object.assign(w, {
    publicKey: me, address: me.toBase58(), net: { name: 'Solana Devnet', key: 'solana-devnet', cluster: 'devnet', launchlab: record, deployment: null }, onProgress: () => {},
    _connection: {
      getMultipleAccountsInfo: async keys => keys.map(k => k.equals(poolState.platformId) ? owned(bytes('platformConfig')) : k.equals(configId) ? owned(bytes('globalConfig')) : k.equals(ll.pool(poolState.mintA, WSOL_MINT)) ? owned(pool) : null),
      getAccountInfo: async k => k.toBase58() === SOL_USD_PRICE_ACCOUNT ? owned(priceData(price), new web3.PublicKey(PYTH_RECEIVER)) : k.equals(ll.pool(poolState.mintA, WSOL_MINT)) ? owned(pool) : null,
      getBalance: async () => Number(lamports),
    },
    sendInstructions: async (instructions, extra = [], message) => { log.sent.push({ instructions, extra, message }); return 'SIG'; },
  });
  return { w, log, me };
}
const rates = { protocolFeeRate: 2500n, platformFeeRate: 10000n, creatorFeeRate: 5000n, shareFeeRate: 0n }; // the vector platform and config

test('the server serves the LaunchLab record for its cluster, addresses and rates only', () => {
  const devnet = launchlabConfig('devnet');
  assert.deepEqual(Object.keys(devnet).sort(), ['claimFeeWallet', 'cpConfigId', 'creatorFeeRate', 'feeRate', 'feesChangedAt', 'globalConfigs', 'launchFee', 'platformId', 'platformScale', 'programId', 'quoteMints']);
  assert.deepEqual(devnet.launchFee, { usd: 10, treasury: 'FeUWFps7CYtrXNXosirwJCfFQM5Na6PamEV6hpFcKaH8', minLamports: '20000000', since: '2026-12-15T19:30:00.000Z' });
  assert.equal(devnet.platformId, '5VjhesfacnYSDaY1B36kQy8qrkzcGMkTrP93J4cUohQT');
  assert.equal(devnet.feesChangedAt, '2026-12-15T19:15:38.289Z', 'creators earn per token from this time');
  assert.deepEqual([devnet.feeRate, devnet.creatorFeeRate], ['10000', '0']);
  const mainnet = launchlabConfig('mainnet');
  assert.equal(mainnet.platformId, 'FZ6ZiEtBfCjK6i4rXyaqJUCEnkuBsYdW3xz6p55PM5QB', 'mainnet platform created 15 Dec 2026');
  assert.equal(mainnet.programId, 'LanMV9sAd7wArD4vJFi2qDdfnVhFxYSUg6eADduJ3uj');
  assert.equal(mainnet.claimFeeWallet, '9AxynqkQPL8DT3w7cZPp4NKMvcNADKAatuh8A1aY6FSu', 'the keeper, not the admin');
  assert.deepEqual([mainnet.feeRate, mainnet.creatorFeeRate], ['10000', '0']);
  assert.deepEqual(mainnet.launchFee, { usd: 10, treasury: 'Nf5y966JVW5ErRt5yuqGDsCbCmX53eCv3wkmeUPUY7E', minLamports: '20000000', since: '2026-12-15T21:42:10.192Z' }, 'the Squads vault');
  // 16 Dec 2026: USDC was missing from the served record, so the launch form said "USDC pairs are not available" on
  // mainnet and the index and keeper ignored USDC pools. The record now carries Raydium's USDC config and mint.
  assert.deepEqual(mainnet.globalConfigs, { SOL: '6s1xP3hpbAfFoNtUNF8mfHsjr2Bd97JxFJRWLbL6aHuX', USDC: '8gj14w8vkNZjJTPak6e96Uf1sY438WKheH4s5dHyxiRw' });
  assert.deepEqual(mainnet.quoteMints, { USDC: 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v' });
  assert.deepEqual(devnet.globalConfigs.USDC, '4wHbNkobu7iARU9MbCEqDSAq6JuQreGupG2Jsf2R3DFP');
  const mainnetQuotes = launchlabQuotes(mainnet, 'mainnet');
  assert.deepEqual(mainnetQuotes.slice(0, 2).map(q => [q.symbol, q.mint, q.configId]), [
    ['SOL', 'So11111111111111111111111111111111111111112', '6s1xP3hpbAfFoNtUNF8mfHsjr2Bd97JxFJRWLbL6aHuX'],
    ['USDC', 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v', '8gj14w8vkNZjJTPak6e96Uf1sY438WKheH4s5dHyxiRw']]);
  // 18 Dec 2026: the 25 xStocks with a constant-product LaunchLab config (scripts/launchlab-platform.mjs stocks --write).
  // No Ondo stock has a config yet, so every stock quote is an xStock with Backed's mint authority and 8 decimals.
  const stocks = mainnetQuotes.slice(2);
  assert.equal(stocks.length, 25);
  assert.equal(new Set(stocks.map(q => q.mint)).size, 25); assert.equal(new Set(stocks.map(q => q.configId)).size, 25);
  for (const q of stocks) {
    assert.equal(q.stock.provider, 'xStocks'); assert.match(q.mint, /^Xs/); assert.match(q.symbol, /x$/); assert.equal(q.decimals, 8);
    assert.deepEqual(q.issuer, { provider: 'xStocks', authority: '7pt9tkctJPK7PPNQJ77GKg8ZffSF6QxoMiCFYHxrtaCj', decimals: 8, permanentDelegate: true });
  }
  assert.deepEqual([stocks.find(q => q.symbol === 'TSLAx')].map(q => [q.mint, q.configId]),
    [['XsDoVfqeBukxuZHWhdvWHBhgEHjGNst4MLodqsJHzoB', 'Fny7wPYnkeR5AU285YLSJv9giQUbxDA2DpXQAinTe2nR']]);
  assert.deepEqual(launchlabQuotes(devnet, 'devnet').map(q => [q.symbol, q.mint]), [['SOL', 'So11111111111111111111111111111111111111112'], ['USDC', 'USDCoctVLVnvTXBEuP9s8hntucdJokbo17RwHuNXemT']]);
  const prev = process.env.ELPIDA_SOLANA_CLUSTER; delete process.env.ELPIDA_SOLANA_CLUSTER;
  try { assert.equal(solanaConfig().launchlab?.platformId, devnet.platformId); } finally { if (prev !== undefined) process.env.ELPIDA_SOLANA_CLUSTER = prev; }
});

test('pool filters find Elpida\'s pools by the platform id at its offset in PoolState', () => {
  const [size, platform] = ll.poolFilters(poolState.platformId);
  assert.equal(size.dataSize, poolBytes.length);
  assert.deepEqual(poolBytes.subarray(POOL_PLATFORM_OFFSET, POOL_PLATFORM_OFFSET + 32), Buffer.from(poolState.platformId.toBytes()));
  assert.equal(platform.memcmp.bytes, poolState.platformId.toBase58());
});

test('a buy wraps exactly what it spends, creates the token account, buys with slippage and unwraps; a sell unwraps its proceeds', async () => {
  const { w, log, me } = wallet();
  await launchlabSetup(w, web3);
  const bought = await w.transact('buy', { token: poolState.mintA.toBase58(), amount: '1.5', slippage: '1', symbol: 'HOPE' });
  assert.equal(bought.hash, 'SIG'); assert.match(bought.message, /Bought HOPE/);
  const ixs = log.sent[0].instructions, buy = ixs.find(ix => discriminatorIs(ix, 'buyExactIn'));
  const q = quoteBuy(poolState, 1_500_000_000n, rates);
  assert.equal(buy.data.readBigUInt64LE(8), q.amountB, 'spends the quoted SOL');
  assert.equal(buy.data.readBigUInt64LE(16), q.amountA * 9_900n / 10_000n, 'at least the quote less 1%');
  assert.equal(buy.keys[0].pubkey.toBase58(), me.toBase58()); assert.ok(buy.keys[0].isSigner);
  const transfer = ixs.find(ix => ix.programId.equals(web3.SystemProgram.programId));
  assert.equal(transfer.data.readBigUInt64LE(4), q.amountB, 'wraps exactly the spend');
  assert.equal(ixs.at(-1).data[0], 9, 'closes wrapped SOL at the end');

  await w.transact('sell', { token: poolState.mintA.toBase58(), amount: '1000', slippage: '0.5' });
  const sell = log.sent[1].instructions.find(ix => discriminatorIs(ix, 'sellExactIn'));
  assert.equal(sell.data.readBigUInt64LE(8), 1_000_000_000n);
  assert.equal(sell.data.readBigUInt64LE(16), quoteSell(poolState, 1_000_000_000n, rates).amountB * 9_950n / 10_000n);
});

test('quotes come from LaunchLab\'s curve with the total fee (Raydium + Elpida + creator)', async () => {
  const { w } = wallet();
  const q = await w.getQuote({ token: poolState.mintA.toBase58(), side: 'buy', amount: '2' });
  assert.equal(q.feeBps, 175); assert.equal(q.antiSnipeActive, false);
  assert.equal(q.out, String(Number(quoteBuy(poolState, 2_000_000_000n, rates).amountA) / 1e6));
});

test('trades are refused before the wallet is asked: not enough SOL, bad slippage, a completed or graduated curve', async () => {
  let { w, log } = wallet({ lamports: 100_000_000n });
  await assert.rejects(w.transact('buy', { token: poolState.mintA.toBase58(), amount: '1', slippage: '1' }), /Not enough SOL/);
  ({ w, log } = wallet());
  await assert.rejects(w.transact('buy', { token: poolState.mintA.toBase58(), amount: '1', slippage: '9' }), /Slippage/);
  for (const [status, message] of [[STATUS.migrate, /moving it into its pool/], [STATUS.trade, /graduated, and its Raydium pool cannot be read here right now\. Trade it on Raydium/]]) {
    const data = Buffer.from(poolBytes); data[17] = status;
    ({ w, log } = wallet({ pool: data }));
    await assert.rejects(w.transact('buy', { token: poolState.mintA.toBase58(), amount: '1', slippage: '1' }), message);
  }
  assert.equal(log.sent.length, 0);
});

test('a launch stages its details, then creates the curve and makes the first buy in one transaction signed by the new mint', async () => {
  const { w, log, me } = wallet();
  w.publishLaunchMetadata = async (body, details) => { log.published.push(details); return { uri: 'ipfs://bafyexample', storage: 'public-ipfs' }; };
  const result = await w.transact('launch', { model: 'launchlab', tier: 'lowcap', name: 'Hope Coin', symbol: 'HOPE', firstBuy: '0.5' });
  assert.deepEqual(log.published, [{ name: 'Hope Coin', symbol: 'HOPE' }]);
  const { instructions, extra } = log.sent[0];
  assert.equal(extra.length, 1, 'the new mint signs');
  assert.equal(result.token, extra[0].publicKey.toBase58());
  const init = instructions.find(ix => discriminatorIs(ix, 'initializeV2'));
  assert.ok(init.programId.equals(PROGRAM));
  assert.equal(init.keys[3].pubkey.toBase58(), rec.platformId, 'on Elpida\'s platform');
  assert.equal(init.keys[0].pubkey.toBase58(), me.toBase58());
  const curve = elpidaCurve('lowcap', { quoteUsd: 58 });
  const tail = init.data.subarray(init.data.length - 25 - 26, init.data.length - 25);
  assert.equal(tail.readBigUInt64LE(1), curve.supply); assert.equal(tail.readBigUInt64LE(9), curve.totalSellA); assert.equal(tail.readBigUInt64LE(17), curve.totalFundRaisingB);
  assert.equal(tail[25], 1, 'graduates into CPMM');
  const buy = instructions.find(ix => discriminatorIs(ix, 'buyExactIn'));
  const { virtualA, virtualB } = initialReserves(curve);
  const q = quoteBuy({ virtualA, virtualB, realA: 0n, realB: 0n, totalSellA: curve.totalSellA }, 500_000_000n, rates);
  assert.equal(buy.data.readBigUInt64LE(8), q.amountB); assert.equal(buy.data.readBigUInt64LE(16), q.amountA * 9_950n / 10_000n);
  assert.match(log.sent[0].message, /no launch fee/);
});

test('the $10 launch fee: priced from Pyth, rounded up, never below the floor; sent to the treasury inside the launch transaction', async () => {
  const launchFee = { usd: 10, treasury: web3.Keypair.generate().publicKey.toBase58(), minLamports: '20000000', since: '2026-12-15T19:30:00.000Z' };
  assert.equal(launchFeeLamports(launchFee, 58), 172_413_794n);
  assert.equal(launchFeeLamports(launchFee, 1_000), 20_000_000n, 'the floor');
  assert.equal(launchFeeLamports(launchFee, null), null);
  assert.equal(launchFeeLamports(null, 58), 0n);
  const { w, log, me } = wallet({ record: { ...rec, launchFee } });
  w.publishLaunchMetadata = async () => ({ uri: 'ipfs://bafkreigh2akiscaildcqabsyg3dfr6chu3fgpregiymsck7e7aqa4s52zy', storage: 'public-ipfs' });
  const s = await launchlabSetup(w, web3);
  assert.deepEqual(launchlabTiers(s, 58).map(t => [t.launchFeeUsd, t.launchFeeLamports]), [[10, 172_413_794n], [10, 172_413_794n]]);
  assert.equal(launchlabPairOptions(launchlabTiers(s, 58)[0], s.rates).native.assets[0].feeAmount, '0.172413794');
  await w.transact('launch', { model: 'launchlab', tier: 'lowcap', name: 'A token name of 32 characters!!', symbol: 'ABCDEFGHIJ', firstBuy: '0.5' });
  const { instructions, message } = log.sent[0];
  const fee = instructions.filter(ix => ix.programId.equals(web3.SystemProgram.programId) && ix.keys[1]?.pubkey.toBase58() === launchFee.treasury);
  assert.equal(fee.length, 1); assert.equal(fee[0].keys[0].pubkey.toBase58(), me.toBase58());
  assert.equal(fee[0].data.readBigUInt64LE(4), launchFeeLamports(launchFee, 58));
  assert.match(message, /\$10 launch fee/);
  assert.ok(w.txSize(instructions, 2) <= 1200, `launch with the fee and a first buy fits one transaction with room to spare (${w.txSize(instructions, 2)} bytes)`);
  // Not enough SOL for the fee: refused before anything is published.
  const poor = wallet({ record: { ...rec, launchFee }, lamports: 100_000_000n });
  let published = 0; poor.w.publishLaunchMetadata = async () => { published++; return { uri: 'ipfs://x', storage: 'public-ipfs' }; };
  await assert.rejects(poor.w.transact('launch', { model: 'launchlab', tier: 'lowcap', name: 'Hope', symbol: 'HOPE', firstBuy: '0' }), /\$10 launch fee/);
  assert.equal(published, 0);
});

test('a launch is refused before anything is published when the SOL price is stale or the name is invalid', async () => {
  const { w, log } = wallet({ price: { age: 600 } });
  w.publishLaunchMetadata = async () => { log.published.push(1); return { uri: 'ipfs://x', storage: 'public-ipfs' }; };
  await assert.rejects(w.transact('launch', { model: 'launchlab', tier: 'lowcap', name: 'Hope', symbol: 'HOPE', firstBuy: '0' }), /No fresh SOL\/USD price/);
  const fresh = wallet();
  fresh.w.publishLaunchMetadata = w.publishLaunchMetadata;
  await assert.rejects(fresh.w.transact('launch', { model: 'launchlab', tier: 'lowcap', name: 'Hope', symbol: 'HO PE', firstBuy: '0' }), /symbol/);
  assert.equal(log.published.length, 0);
});

test('a stale on-chain Pyth price falls back to the server\'s fresh reference price, never to a stale one', async () => {
  const { w } = wallet({ price: { age: 600 } });
  const real = globalThis.fetch, now = Math.floor(Date.now() / 1000);
  try {
    globalThis.fetch = async url => ({ ok: true, json: async () => (url === '/api/prices' ? { 'solana-devnet': { usd: 56.18, status: 'fresh', updatedAt: now - 10, maxAge: 180, source: 'CoinGecko' } } : null) });
    const p = await launchlabPrice(w, web3);
    assert.equal(p.status, 'fresh'); assert.equal(p.usd, 56.18); assert.equal(p.fallback, true); assert.match(p.source, /CoinGecko.*Pyth on-chain is stale/);
    globalThis.fetch = async () => ({ ok: true, json: async () => ({ 'solana-devnet': { usd: 56.18, status: 'fresh', updatedAt: now - 600, maxAge: 180 } }) });
    assert.equal((await launchlabPrice(w, web3)).status, 'stale', 'an old server price is not used');
    const fresh = wallet();
    globalThis.fetch = async () => { throw new Error('not asked'); };
    assert.match((await launchlabPrice(fresh.w, web3)).source, /verified on-chain/, 'a fresh Pyth price is used first');
  } finally { globalThis.fetch = real; }
});

test('the launch form\'s SOL pair estimates the first buy the way the curve fills it', async () => {
  const { w } = wallet();
  const s = await launchlabSetup(w, web3);
  const tiers = launchlabTiers(s, 58);
  assert.deepEqual(tiers.map(t => [t.id, t.label, t.graduationLabel, t.launchFeeUsd]), [['lowcap', '$3K', '$30K', 0], ['standard', '$20K', '$100K', 0]]);
  for (const tier of tiers) {
    const { curve } = launchlabPairOptions(tier, s.rates).native.assets[0];
    const buy = 1.25, net = buy * (1 - curve.feeBps / 10_000), estimate = curve.vt * net / (curve.vq + net);
    const { virtualA, virtualB } = initialReserves(tier.curve);
    const exact = quoteBuy({ virtualA, virtualB, realA: 0n, realB: 0n, totalSellA: tier.curve.totalSellA }, 1_250_000_000n, s.rates).amountA;
    assert.ok(Math.abs(estimate / (Number(exact) / 1e6) - 1) < 0.001, `${tier.id} estimate ${estimate} vs ${exact}`);
  }
  assert.match(launchlabPairOptions(launchlabTiers(s, null)[0], s.rates).native.unavailable, /SOL price/);
});

test('a LaunchLab pool becomes a site token: progress, market cap and the Raydium link after graduation', () => {
  const token = tokenFromPool({ pool: poolState, poolId: ll.pool(poolState.mintA, WSOL_MINT), meta: { name: 'Hope Coin', symbol: 'HOPE', uri: 'ipfs://x' }, rates, price: { usd: 58 } });
  assert.equal(token.symbol, 'HOPE'); assert.equal(token.launchlab, true); assert.equal(token.complete, false);
  assert.equal(token.progress, Number(poolState.realB) / Number(poolState.totalFundRaisingB));
  assert.equal(token.feeBps, 175);
  const graduated = tokenFromPool({ pool: { ...poolState, status: STATUS.trade }, poolId: ll.pool(poolState.mintA, WSOL_MINT), meta: null, rates, price: null });
  assert.equal(graduated.graduated, true); assert.equal(graduated.progress, 1);
  assert.match(graduated.dexUrl, /raydium\.io\/swap\/\?inputMint=sol&outputMint=/);
});

// 16 Dec 2026, USDC pairs: the launch form offers USDC, USDC tokens are bought and sold in USDC (no SOL wrapping), and a
// USDC launch uses Raydium's USDC config and USDC as the pool's quote, with its curve priced at $1 per USDC.
test('USDC pairs: offered in the launch form, traded in USDC without wrapping, launched on the USDC config', async () => {
  const { USDC_MINT } = await import('../packages/solana/launchlab.mjs');
  const USDC = new web3.PublicKey(USDC_MINT.devnet), usdcConfig = web3.Keypair.generate().publicKey;
  const usdcRec = { ...rec, globalConfigs: { ...rec.globalConfigs, USDC: usdcConfig.toBase58() } };
  const usdcPool = Buffer.from(poolBytes); USDC.toBuffer().copy(usdcPool, 237);
  const { w, log, me } = wallet({ record: usdcRec });
  const owned = (data, owner = PROGRAM) => ({ data, owner, lamports: 1, executable: false });
  const usdcHeld = Buffer.alloc(165); usdcHeld.writeBigUInt64LE(100_000_000n, 64); // 100 USDC
  const base = w._connection;
  // Raydium's mainnet USDC config: no minimum raise (minFundRaisingB = 1), unlike the SOL vector's 24 SOL.
  const usdcConfigBytes = Buffer.from(bytes('globalConfig')); usdcConfigBytes.writeBigUInt64LE(1n, 75);
  w._connection = { ...base,
    getMultipleAccountsInfo: async keys => keys.map(k => k.equals(poolState.platformId) ? owned(bytes('platformConfig')) : k.equals(configId) ? owned(bytes('globalConfig')) : k.equals(usdcConfig) ? owned(usdcConfigBytes)
      : k.equals(ll.pool(poolState.mintA, USDC)) ? owned(usdcPool) : null),
    getAccountInfo: async k => k.equals(ll.ata(me, USDC)) ? owned(usdcHeld, new web3.PublicKey('TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA')) : base.getAccountInfo(k),
  };
  const s = await launchlabSetup(w, web3);
  assert.deepEqual(s.quotes.map(q => q.symbol), ['SOL', 'USDC']);
  await w.launchlabTiers();
  const pairs = w.pairOptions('lowcap');
  const usdc = pairs.usdc.assets[0];
  assert.equal(usdc.id, 'launchlab-usdc'); assert.equal(usdc.symbol, 'USDC'); assert.equal(usdc.decimals, 6);
  assert.equal(usdc.feeSymbol, 'SOL', 'the launch fee stays in SOL');
  const usdcCurve = elpidaCurve('lowcap', { quoteUsd: 1, quoteDecimals: 6 });
  assert.equal(usdc.curve.vq, Number(initialReserves(usdcCurve).virtualB) / 1e6);
  assert.match(pairs.xstock.unavailable, /Tokenized stock pairs are waiting on Raydium/);

  await w.transact('buy', { token: poolState.mintA.toBase58(), amount: '25', slippage: '1', symbol: 'HOPE' });
  const ixs = log.sent[0].instructions, buy = ixs.find(ix => discriminatorIs(ix, 'buyExactIn'));
  assert.equal(buy.data.readBigUInt64LE(8), quoteBuy(poolState, 25_000_000n, rates).amountB, '25 USDC in USDC atoms');
  assert.equal(buy.keys[6].pubkey.toBase58(), ll.ata(me, USDC).toBase58(), 'pays from the USDC token account');
  assert.ok(!ixs.some(ix => ix.programId.equals(web3.SystemProgram.programId)), 'no SOL wrapped');
  assert.ok(discriminatorIs(ixs.at(-1), 'buyExactIn'), 'nothing to unwrap');
  await assert.rejects(w.transact('buy', { token: poolState.mintA.toBase58(), amount: '150', slippage: '1' }), /Not enough USDC/);
  await w.transact('sell', { token: poolState.mintA.toBase58(), amount: '1000', slippage: '1' });
  assert.ok(discriminatorIs(log.sent[1].instructions.at(-1), 'sellExactIn'), 'USDC proceeds stay USDC');

  w.publishLaunchMetadata = async () => ({ uri: 'ipfs://bafyexample', storage: 'public-ipfs' });
  const result = await w.transact('launch', { model: 'launchlab', tier: 'lowcap', pair: 'usdc', name: 'Hope Coin', symbol: 'HOPE', firstBuy: '20' });
  const sent = log.sent.at(-1), init = sent.instructions.find(ix => discriminatorIs(ix, 'initializeV2'));
  assert.equal(init.keys[2].pubkey.toBase58(), usdcConfig.toBase58(), 'Raydium\'s USDC config');
  assert.equal(init.keys[7].pubkey.toBase58(), USDC.toBase58(), 'USDC is the quote');
  const tail = init.data.subarray(init.data.length - 25 - 26, init.data.length - 25);
  assert.equal(tail.readBigUInt64LE(17), usdcCurve.totalFundRaisingB, 'curve priced in USDC');
  const firstBuy = sent.instructions.find(ix => discriminatorIs(ix, 'buyExactIn'));
  assert.ok(firstBuy && !sent.instructions.some(ix => ix.data?.[0] === 17 || ix.data?.[0] === 9 && ix.keys.length === 3), 'no wrapping for the USDC first buy');
  assert.match(sent.message, /USDC pair/);
  assert.ok(result.token);
});

// 16 Dec 2026, creator splits on Solana: the form's recipients become the split saved in the token's metadata; the
// creator alone at 100% saves nothing (the default).
test('a LaunchLab launch saves the creator split in the token metadata; the creator alone saves none', async () => {
  const friend = web3.Keypair.generate().publicKey.toBase58();
  const { w, log, me } = wallet();
  w.publishLaunchMetadata = async (body, details) => { log.published.push(details); return { uri: 'ipfs://bafkreiexample', storage: 'public-ipfs' }; };
  await w.transact('launch', { model: 'launchlab', tier: 'lowcap', name: 'Hope Coin', symbol: 'HOPE', firstBuy: '0.5',
    creatorSplit: [{ kind: 'wallet', target: '', bps: 7_000 }, { kind: 'wallet', target: friend, bps: 2_000 }, { kind: 'x', target: 'elpidadotfun', bps: 1_000 }] });
  assert.deepEqual(log.published[0].creatorSplit, { version: 1, rows: [{ kind: 'wallet', target: me.toBase58(), bps: 7_000 }, { kind: 'wallet', target: friend, bps: 2_000 }, { kind: 'x', target: 'elpidadotfun', bps: 1_000 }] });
  await w.transact('launch', { model: 'launchlab', tier: 'lowcap', name: 'Hope Coin', symbol: 'HOPE', firstBuy: '0.5', creatorSplit: [{ kind: 'wallet', target: '', bps: 10_000 }] });
  assert.deepEqual(log.published[1], { name: 'Hope Coin', symbol: 'HOPE' });
  await assert.rejects(w.transact('launch', { model: 'launchlab', tier: 'lowcap', name: 'Hope Coin', symbol: 'HOPE', firstBuy: '0.5', creatorSplit: [{ kind: 'wallet', target: '', bps: 5_000 }] }), /total 100%/);
  assert.equal(log.published.length, 2, 'a bad split stops the launch before anything is published');
});

// 16 Dec 2026, in-app trading after graduation: a graduated LaunchLab token is quoted and traded on its Raydium CPMM
// pool (the PDA at the platform's CPMM config), with SOL wrapped for the trade and unwrapped after.
test('a graduated token trades on its Raydium CPMM pool, quoted as the program computes it', async () => {
  const { createCpmm, cpmmQuoteIn, decodeCpmmConfig, POOL_LEN, CONFIG_LEN } = await import('../packages/solana/cpmm.mjs');
  const cpConfig = web3.Keypair.generate().publicKey, cp = createCpmm(web3, { cluster: 'devnet' });
  const graduated = Buffer.from(poolBytes); graduated[17] = STATUS.trade;
  const poolId = cp.poolAddress(cpConfig, poolState.mintA, WSOL_MINT);
  const [m0, m1] = Buffer.compare(poolState.mintA.toBuffer(), new web3.PublicKey(WSOL_MINT).toBuffer()) < 0 ? [poolState.mintA, new web3.PublicKey(WSOL_MINT)] : [new web3.PublicKey(WSOL_MINT), poolState.mintA];
  const vault0 = web3.Keypair.generate().publicKey, vault1 = web3.Keypair.generate().publicKey, observation = web3.Keypair.generate().publicKey;
  const TOKEN = new web3.PublicKey('TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA');
  const cpPool = Buffer.alloc(POOL_LEN); Buffer.from([247, 237, 227, 245, 215, 195, 222, 70]).copy(cpPool);
  [[cpConfig, 8], [vault0, 72], [vault1, 104], [m0, 168], [m1, 200], [TOKEN, 232], [TOKEN, 264], [observation, 296]].forEach(([k, o]) => k.toBuffer().copy(cpPool, o));
  const cfg = Buffer.alloc(CONFIG_LEN); Buffer.from([218, 244, 33, 104, 203, 203, 43, 111]).copy(cfg); cfg.writeBigUInt64LE(2500n, 12);
  const solIs0 = m0.toBase58() === WSOL_MINT, solReserve = 90_000_000_000n, tokenReserve = 200_000_000_000_000n;
  const vaultData = amount => { const d = Buffer.alloc(165); d.writeBigUInt64LE(amount, 64); return d; };
  const { w, log, me } = wallet({ pool: graduated, record: { ...rec, cpConfigId: cpConfig.toBase58() } });
  const base = w._connection, owned = (data, owner = cp.programId) => ({ data, owner, lamports: 1, executable: false });
  w._connection = { ...base,
    getMultipleAccountsInfo: async keys => Promise.all(keys.map(async k => k.equals(poolId) ? owned(cpPool) : k.equals(cpConfig) ? owned(cfg)
      : k.equals(vault0) ? owned(vaultData(solIs0 ? solReserve : tokenReserve), TOKEN) : k.equals(vault1) ? owned(vaultData(solIs0 ? tokenReserve : solReserve), TOKEN)
        : (await base.getMultipleAccountsInfo([k]))[0])) };
  const q = await w.getQuote({ token: poolState.mintA.toBase58(), side: 'buy', amount: '1' });
  const expect = cpmmQuoteIn({ pool: { enableCreatorFee: false, creatorFeeOn: 0 }, config: decodeCpmmConfig(cfg), reserve0: solIs0 ? solReserve : tokenReserve, reserve1: solIs0 ? tokenReserve : solReserve, amountIn: 1_000_000_000n, zeroForOne: solIs0 });
  assert.equal(q.venue, 'Raydium CPMM'); assert.equal(q.graduated, true); assert.equal(q.feeBps, 25);
  assert.equal(Math.round(Number(q.out) * 1e6), Number(expect.amountOut));
  await w.transact('buy', { token: poolState.mintA.toBase58(), amount: '1', slippage: '1', symbol: 'HOPE' });
  const ixs = log.sent[0].instructions, swap = ixs.find(ix => ix.programId.equals(cp.programId));
  assert.deepEqual([...swap.data.subarray(0, 8)], [143, 190, 90, 218, 196, 30, 51, 222], 'swap_base_input');
  assert.equal(swap.data.readBigUInt64LE(8), 1_000_000_000n);
  assert.equal(swap.data.readBigUInt64LE(16), expect.amountOut * 9_900n / 10_000n, '1% slippage');
  assert.ok(swap.keys[3].pubkey.equals(poolId));
  assert.ok(swap.keys[4].pubkey.equals(ll.ata(me, WSOL_MINT)) && swap.keys[5].pubkey.equals(ll.ata(me, poolState.mintA)), 'pays wrapped SOL, receives the token');
  assert.ok(ixs.some(ix => ix.data?.[0] === 17 && ix.keys.length === 1), 'SOL is wrapped for the trade');
  assert.ok(ixs.at(-1).data?.[0] === 9, 'and unwrapped after');
  await w.transact('sell', { token: poolState.mintA.toBase58(), amount: '1000', slippage: '1' });
  const sell = log.sent[1].instructions.find(ix => ix.programId.equals(cp.programId));
  assert.ok(sell.keys[4].pubkey.equals(ll.ata(me, poolState.mintA)) && sell.keys[5].pubkey.equals(ll.ata(me, WSOL_MINT)), 'sells the token for wrapped SOL');
  // The pool cannot be read: the page links to Raydium, and a trade says so instead of failing on chain.
  w._connection = { ...w._connection, getMultipleAccountsInfo: async keys => Promise.all(keys.map(async k => (k.equals(poolId) ? null : (await base.getMultipleAccountsInfo([k]))[0]))) };
  const off = await w.getQuote({ token: poolState.mintA.toBase58(), side: 'buy', amount: '1' });
  assert.match(off.dexUrl, /raydium\.io\/swap/);
  await assert.rejects(w.transact('buy', { token: poolState.mintA.toBase58(), amount: '1', slippage: '1' }), /Trade it on Raydium/);
});

test('a stock-paired pool carries its stock price, so the token page shows it as fresh (19 December 2026)', async () => {
  const { testStockStatus } = await import('../apps/web/test-stock.mjs');
  const now = Math.floor(Date.now() / 1000), mint = 'XsbEhLAtcf6HdfpFZ5xEMdqW8nfAvcsP5bdudRLJzJp';
  const quote = { symbol: 'AAPLx', pair: 'xstock', mint, decimals: 8, stock: { provider: 'xStocks' },
    priceRef: { symbol: 'AAPLx', usd: 341.68, status: 'fresh', source: 'Jupiter', updatedAt: now - 60, maxAge: 345_600 } };
  const token = tokenFromPool({ pool: poolState, poolId: ll.pool(poolState.mintA, WSOL_MINT), meta: null, rates, price: null, quote });
  assert.deepEqual(token.stock, { provider: 'xStocks', symbol: 'AAPLx', real: true, price: 341.68, updatedAt: now - 60, maxAge: 345_600 });
  assert.equal(testStockStatus(token.stock, now).status, 'fresh');
  const unpriced = tokenFromPool({ pool: poolState, poolId: ll.pool(poolState.mintA, WSOL_MINT), meta: null, rates, price: null, quote: { ...quote, priceRef: null } });
  assert.equal(testStockStatus(unpriced.stock, now).status, 'outage');
});
