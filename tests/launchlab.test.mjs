// packages/solana/launchlab.mjs against Raydium's own SDK. The vectors in tests/fixtures/launchlab-sdk-vectors.json
// were produced by @raydium-io/raydium-sdk-v2 (scripts/launchlab-vectors.mjs): PDAs, instruction bytes and account
// lists, account layouts and the curve maths. Any drift between our client and the SDK fails here.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as web3 from '@solana/web3.js';
import {
  createLaunchLab, decodePool, decodeGlobalConfig, decodePlatformConfig, quoteBuy, quoteSell, initialReserves,
  elpidaCurve, curveMarketCaps, curveProblems, feeOn, grossUp, splitFee, LAUNCHLAB_PROGRAM, ELPIDA_PRESETS, MIGRATE_CPMM, TOKEN_SUPPLY,
} from '../packages/solana/launchlab.mjs';

const vectors = JSON.parse(readFileSync(new URL('./fixtures/launchlab-sdk-vectors.json', import.meta.url)));
const { PublicKey } = web3;
const K = Object.fromEntries(Object.entries(vectors.keys).map(([n, v]) => [n, new PublicKey(v)]));
const WSOL = 'So11111111111111111111111111111111111111112';
const hex = data => Buffer.from(data).toString('hex');
const ixJson = ix => ({ data: hex(ix.data), keys: ix.keys.map(m => [m.pubkey.toBase58(), m.isWritable, m.isSigner]) });
const toKey = b => new PublicKey(b).toBase58();
const big = v => BigInt(v);

test('program ids match the SDK on both clusters', () => {
  assert.equal(vectors.clusters.mainnet.pdas.programId, LAUNCHLAB_PROGRAM.mainnet);
  assert.equal(vectors.clusters.devnet.pdas.programId, LAUNCHLAB_PROGRAM.devnet);
  assert.equal(createLaunchLab(web3, { cluster: 'mainnet-beta' }).programId.toBase58(), LAUNCHLAB_PROGRAM.mainnet);
});

for (const cluster of ['mainnet', 'devnet']) {
  const v = vectors.clusters[cluster];
  const ll = createLaunchLab(web3, { cluster });
  const platformId = ll.platform(K.admin);

  test(`${cluster}: PDAs match the SDK`, () => {
    const poolId = ll.pool(K.mintA, WSOL);
    const got = {
      programId: ll.programId.toBase58(), platformId: platformId.toBase58(), configId: ll.globalConfig(WSOL).toBase58(),
      configUsdc3: ll.globalConfig(K.usdc, 0, 3).toBase58(), poolId: poolId.toBase58(),
      vaultA: ll.vault(poolId, K.mintA).toBase58(), vaultB: ll.vault(poolId, WSOL).toBase58(), metadata: ll.metadata(K.mintA).toBase58(),
      auth: ll.auth.toBase58(), eventAuthority: ll.eventAuthority.toBase58(),
      platformVault: ll.platformFeeVault(platformId, WSOL).toBase58(), creatorVault: ll.creatorFeeVault(K.creator, WSOL).toBase58(),
      platformFeeVaultAuth: ll.platformFeeVaultAuth.toBase58(), creatorFeeVaultAuth: ll.creatorFeeVaultAuth.toBase58(),
    };
    assert.deepEqual(got, v.pdas);
  });

  test(`${cluster}: instruction bytes and accounts match the SDK`, () => {
    const curve = { supply: 1_000_000_000_000_000n, totalSellA: 759_000_000_000_000n, totalFundRaisingB: 124_000_000_000n, migrateType: MIGRATE_CPMM };
    const { instruction: init, poolId } = ll.initializeV2({ payer: K.creator, configId: v.pdas.configId, platformId, mintA: K.mintA,
      name: 'Hope Coin', symbol: 'HOPE', uri: 'https://elpida.fun/m/hope.json', curve });
    assert.equal(poolId.toBase58(), v.pdas.poolId);
    assert.deepEqual(ixJson(init), v.instructions.initializeV2);

    const poolState = { configId: new PublicKey(v.pdas.configId), platformId, mintA: K.mintA, mintB: new PublicKey(WSOL),
      vaultA: new PublicKey(v.pdas.vaultA), vaultB: new PublicKey(v.pdas.vaultB), creator: K.creator };
    assert.deepEqual(ixJson(ll.buyExactIn({ poolId, poolState, owner: K.trader, amountB: 1_500_000_000n, minAmountA: 1_000_000n })), v.instructions.buyExactIn);
    assert.deepEqual(ixJson(ll.sellExactIn({ poolId, poolState, owner: K.trader, amountA: 5_000_000_000n, minAmountB: 1n })), v.instructions.sellExactIn);

    const { instruction: platform, platformId: created } = ll.createPlatformConfig({ admin: K.admin, claimFeeWallet: K.claimWallet, lockNftWallet: K.nftWallet,
      cpConfigId: K.cpConfig, platformScale: 100_000n, burnScale: 900_000n, feeRate: 10_000n, creatorFeeRate: 5_000n,
      name: 'Elpida', web: 'https://elpida.fun', img: 'https://elpida.fun/logo.png' });
    assert.equal(created.toBase58(), platformId.toBase58());
    assert.deepEqual(ixJson(platform), v.instructions.createPlatformConfig);

    assert.deepEqual(ixJson(ll.claimPlatformFeeFromVault({ platformId, claimFeeWallet: K.claimWallet })), v.instructions.claimPlatformFeeFromVault);
    const current = { platformClaimFeeWallet: K.claimWallet, platformLockNftWallet: K.nftWallet, platformVestingWallet: K.claimWallet, cpConfigId: K.cpConfig,
      platformScale: 100_000n, creatorScale: 0n, burnScale: 900_000n, feeRate: 7_500n, creatorFeeRate: 2_500n, name: 'Elpida', web: 'https://elpida.fun', img: 'https://elpida.fun/logo.png',
      transferFeeExtensionAuth: K.admin, platformVestingScale: 0n };
    assert.deepEqual(ixJson(ll.updatePlatformAll({ admin: K.admin, current, feeRate: 7_000n, creatorFeeRate: 3_000n })), v.instructions.updatePlatformAll);
    assert.deepEqual(ixJson(ll.claimCreatorFee({ creator: K.creator })), v.instructions.claimCreatorFee);
  });
}

test('account decoders read the bytes the SDK layouts write', () => {
  const bytes = name => Buffer.from(vectors.layouts[name].hex, 'hex');
  assert.equal(bytes('platformConfig').length, 944, 'PlatformConfig is a fixed 944 bytes');

  const pool = decodePool(bytes('pool'), toKey), want = vectors.layoutValues.pool;
  for (const field of ['supply', 'totalSellA', 'virtualA', 'virtualB', 'realA', 'realB', 'totalFundRaisingB', 'protocolFee', 'platformFee', 'migrateFee', 'epoch', 'platformVestingShare'])
    assert.equal(String(pool[field]), want[field], field);
  for (const field of ['bump', 'status', 'mintDecimalsA', 'mintDecimalsB', 'migrateType', 'mintProgramFlag', 'cpmmCreatorFeeOn'])
    assert.equal(pool[field], want[field], field);
  for (const field of ['configId', 'platformId', 'mintA', 'mintB', 'vaultA', 'vaultB', 'creator']) assert.equal(pool[field], want[field], field);
  assert.deepEqual(Object.fromEntries(Object.entries(pool.vestingSchedule).map(([n, x]) => [n, String(x)])), want.vestingSchedule);

  const config = decodeGlobalConfig(bytes('globalConfig'), toKey), wantConfig = vectors.layoutValues.globalConfig;
  for (const [field, value] of Object.entries(wantConfig)) assert.equal(String(config[field]), String(value), field);

  const platform = decodePlatformConfig(bytes('platformConfig'), toKey), wantPlatform = vectors.layoutValues.platformConfig;
  for (const [field, value] of Object.entries(wantPlatform)) assert.equal(String(platform[field]), String(value), field);
});

test('curve maths matches the SDK: initial reserves, buys (including capped buys), sells and the fee split', () => {
  let checked = 0;
  for (const c of vectors.curves) {
    const reservesGot = initialReserves({ supply: big(c.supply), totalSellA: big(c.totalSellA), totalFundRaisingB: big(c.totalFundRaisingB), migrateFee: big(c.migrateFee) });
    assert.deepEqual([String(reservesGot.virtualA), String(reservesGot.virtualB)], [c.virtualA, c.virtualB]);
    for (const q of c.quotes) {
      const pool = { virtualA: big(c.virtualA), virtualB: big(c.virtualB), realA: big(q.realA), realB: big(q.realB), totalSellA: big(c.totalSellA), totalFundRaisingB: big(c.totalFundRaisingB) };
      const got = q.side === 'buy' ? quoteBuy(pool, big(q.amount), q.rates) : quoteSell(pool, big(q.amount), q.rates);
      assert.equal(String(got.amountA), q.amountA, `${q.side} ${q.amount} amountA`);
      assert.equal(String(got.amountB), q.amountB, `${q.side} ${q.amount} amountB`);
      assert.deepEqual(Object.fromEntries(Object.entries(got.fees).map(([n, x]) => [n, String(x)])), q.fees, `${q.side} ${q.amount} fees`);
      checked++;
    }
  }
  assert.ok(checked > 100, `checked ${checked} quotes`);
});

test('fee helpers round the way LaunchLab does', () => {
  assert.equal(feeOn(1_000n, 12_500n), 13n); // 12.5 rounds up
  assert.equal(grossUp(987n, 12_500n), 1_000n);
  assert.deepEqual(splitFee(100n, { protocolFeeRate: 2_500n, platformFeeRate: 10_000n, creatorFeeRate: 5_000n }), { platformFee: 57n, shareFee: 0n, creatorFee: 28n, protocolFee: 15n });
  assert.throws(() => grossUp(1n, 1_000_000n));
});

test('Elpida presets land on their start and graduation market caps (SOL at $58, and at $250)', () => {
  for (const quoteUsd of [58, 250]) for (const preset of Object.values(ELPIDA_PRESETS)) {
    const curve = elpidaCurve(preset.id, { quoteUsd, quoteDecimals: 9 });
    assert.equal(curve.supply, TOKEN_SUPPLY);
    assert.equal(curve.totalSellA % 1_000_000n, 0n, 'whole tokens on the curve');
    const caps = curveMarketCaps(curve);
    const usd = atoms => atoms / 1e9 * quoteUsd;
    assert.ok(Math.abs(usd(caps.start) / preset.startMcapUsd - 1) < 0.005, `${preset.id} start ${usd(caps.start)}`);
    assert.ok(Math.abs(usd(caps.graduation) / preset.graduationMcapUsd - 1) < 0.005, `${preset.id} graduation ${usd(caps.graduation)}`);
  }
  // With a migrate fee the curve raises more, so the pool still graduates at the same price.
  const fee = 2_000_000_000n;
  const withFee = elpidaCurve('lowcap', { quoteUsd: 58, migrateFee: fee });
  const caps = curveMarketCaps(withFee, { migrateFee: fee });
  assert.ok(Math.abs(caps.graduation / 1e9 * 58 / 30_000 - 1) < 0.005);
});

test('curveProblems applies a global config\'s limits', () => {
  const config = { minSupplyA: 10_000_000n, minSellRateA: 200_000n, minMigrateRateA: 200_000n, maxLockRate: 300_000n, minFundRaisingB: 30_000_000_000n };
  assert.deepEqual(curveProblems(elpidaCurve('lowcap', { quoteUsd: 58 }), config), []);
  assert.deepEqual(curveProblems(elpidaCurve('standard', { quoteUsd: 58 }), config), []);
  // At a very high SOL price the $3K curve raises less than 30 SOL.
  assert.deepEqual(curveProblems(elpidaCurve('lowcap', { quoteUsd: 2_000 }), config), ['fund raising below the minimum']);
});

test('createPlatformConfig refuses what the program refuses', () => {
  const ll = createLaunchLab(web3, { cluster: 'devnet' });
  const base = { admin: K.admin, claimFeeWallet: K.claimWallet, lockNftWallet: K.nftWallet, cpConfigId: K.cpConfig, name: 'Elpida', web: '', img: '' };
  assert.throws(() => ll.createPlatformConfig({ ...base, platformScale: 100_000n, burnScale: 800_000n, feeRate: 0n, creatorFeeRate: 0n }), /add up/);
  assert.throws(() => ll.createPlatformConfig({ ...base, platformScale: 100_000n, burnScale: 900_000n, feeRate: 50_001n, creatorFeeRate: 0n }), /5%/);
  assert.throws(() => ll.createPlatformConfig({ ...base, platformScale: 100_000n, burnScale: 900_000n, feeRate: 0n, creatorFeeRate: 10_001n }), /1%/);
  assert.throws(() => ll.createPlatformConfig({ ...base, platformScale: 100_000n, creatorScale: 100_000n, burnScale: 800_000n, feeRate: 0n, creatorFeeRate: 0n }), /creatorScale/);
});

test('devnet platform record (15 December 2026): PDAs derive from its admin and the fees are the ones Malik chose', () => {
  const record = JSON.parse(readFileSync(new URL('../deployments/solana-devnet-launchlab.json', import.meta.url)));
  const ll = createLaunchLab(web3, { cluster: record.cluster });
  assert.equal(record.launchlabProgram, LAUNCHLAB_PROGRAM.devnet);
  assert.equal(ll.platform(record.admin).toBase58(), record.platformId);
  assert.equal(ll.globalConfig(WSOL).toBase58(), record.globalConfigs.SOL);
  assert.deepEqual([record.feeRate, record.creatorFeeRate, record.platformScale, record.burnScale], ['10000', '0', '100000', '900000'], '1% platform, 0% creator since set-fees on 15 Dec');
});
