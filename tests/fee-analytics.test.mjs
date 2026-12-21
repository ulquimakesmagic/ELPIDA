// Fees and revenue for the analytics page (analytics step 2, 14 Nov 2026).
import test from 'node:test';
import assert from 'node:assert/strict';
import { feeAnalytics, timeline } from '../apps/api/fee-analytics.mjs';
import { PriceHistory } from '../apps/api/price-history.mjs';
import { V2_MODEL } from '../packages/core/v2-economics.mjs';

const now = 1_794_600_000, e18 = n => (BigInt(Math.round(n * 1e6)) * 10n ** 12n).toString();
const token = (address, extra = {}) => ({ address, model: V2_MODEL, pair: 'native', quoteDecimals: 18, accrued: '1.0', feeLedgers: { owed: { creator: '0.3', traderAirdrop: '0.3', flywheel: '0.1', holderRewards: '0.1', treasury: '0.2' }, paid: {} }, ...extra });
const source = (key, mainnet, extra = {}) => ({ key, name: key, mainnet, tokens: [token('0xa'), { address: '0xb', curveModel: 10 }],
  trades: [{ token: '0xa', feeRaw: e18(1), timestamp: now - 100 }, { token: '0xb', feeRaw: e18(5), timestamp: now - 100 }, { token: '0xa', feeRaw: e18(1), timestamp: now - 900_000 }],
  launchFees: { complete: true, rows: [{ token: '0xa', asset: '0x0000000000000000000000000000000000000000', amountRaw: e18(0.005), timestamp: now - 200 }, { token: null, asset: '0xusdc', amountRaw: '10000000', timestamp: now - 300 }] },
  feePayouts: [{ token: '0xa', recipient: 4, amountRaw: e18(0.2), timestamp: now - 50 }, { token: '0xa', recipient: 0, amountRaw: e18(0.3), failed: true, timestamp: now - 50 }], ...extra });
const prices = (usd) => ({ base: { status: 'fresh', usd, updatedAt: now }, 'base-sepolia': { status: 'fresh', usd, updatedAt: now } });

test('fees are split by the V2 shares, revenue is launch fees plus the treasury share, and mainnet stays apart from test networks', () => {
  const a = feeAnalytics({ sources: [source('base', true), source('base-sepolia', false)], prices: prices(3000), period: '7d', now });
  for (const g of [a.mainnet, a.testnet]) {
    assert.equal(g.trades, 1, 'only V2 trades inside the period');
    assert.equal(g.feesGeneratedUsd, 3000);
    assert.deepEqual(Object.fromEntries(Object.entries(g.shares).map(([k, s]) => [k, s.earnedUsd])), { creator: 900, traderAirdrop: 900, flywheel: 300, holderRewards: 300, treasury: 600, buybackBurn: 0 });
    assert.equal(g.launchFeesUsd, 15 + 10, 'native launch fee at the ETH price, USDC at face value');
    assert.equal(g.revenueUsd, 25 + 600); assert.equal(g.revenueCollectedUsd, 25 + 600);
    assert.equal(g.shares.creator.failedPayouts, 1); assert.equal(g.shares.creator.withdrawnUsd, 0);
    assert.equal(g.shares.creator.outstandingUsd, 900, 'outstanding is the ledger at today\'s price');
    assert.deepEqual(g.untracked.map(u => u.model), ['model-10']);
    assert.equal(g.valuation.atTradeTime, 0); assert.ok(g.valuation.revalued > 0, 'without history, today\'s price is used and said so');
  }
  assert.equal(a.networks[0].reconciliation[0].differenceRaw, '-1000000000000000000', 'two trades counted against a ledger of one: the gap shows');
  assert.equal(feeAnalytics({ sources: [source('base', true)], prices: prices(3000), period: 'all', now }).networks[0].reconciliation[0].fromTradesRaw, e18(2));
  assert.throws(() => feeAnalytics({ sources: [], period: '1y' }), /Choose/);
  assert.throws(() => feeAnalytics({ sources: [], network: 'nope' }), /Unknown/);
});

test('recorded hourly prices value each fee at the time it happened, unknown prices are counted, not guessed', () => {
  const h = new PriceHistory(); h.record([{ network: 'base', asset: 'native', usd: 2000 }], now - 100);
  const a = feeAnalytics({ sources: [source('base', true)], priceHistory: h, prices: prices(3000), period: '24h', now });
  assert.equal(a.mainnet.feesGeneratedUsd, 2000, 'the trade hour\'s price, not today\'s');
  assert.equal(a.mainnet.shares.treasury.withdrawnUsd, 400);
  assert.equal(a.pricesSince, Math.floor((now - 100) / 3600) * 3600);
  const none = feeAnalytics({ sources: [source('base', true)], prices: {}, period: '24h', now });
  assert.equal(none.mainnet.feesGeneratedUsd, 0); assert.ok(none.mainnet.valuation.unpriced > 0);
  assert.equal(none.mainnet.launchFeesUsd, 10, 'USDC launch fees need no price');
});

test('Model 10 curve fees are recomputed per trade exactly as the curve charges them, including anti-snipe sells', async t => {
  const { createRuntime } = await import('../apps/api/curve-runtime.mjs');
  const { Contract } = await import('ethers');
  const r = await createRuntime({ seed: false, dex: true }); t.after(() => r.close());
  const { token } = await r.transact('launch', { name: 'Fee count', symbol: 'FEEC', pair: 'native', firstBuy: '0.025' });
  // Inside the first minute the rate is above the base: the sell's gross is rebuilt at that rate.
  await r.transact('buy', { token, amount: '0.01' }); await r.transact('sell', { token, amount: '777777' });
  await r.transact('buy', { token, amount: '0.003' }); await r.transact('sell', { token, amount: '1234' });
  const curveOf = () => new Contract(r.indexer.listings().find(x => x.address === token).curve, r.config.contracts.dexCurve.abi, r.provider);
  const analyse = () => feeAnalytics({ sources: [{ key: 'local', name: 'Local', mainnet: false, tokens: r.indexer.listings(), trades: r.indexer.db.prepare('SELECT data FROM trades').all().map(x => JSON.parse(x.data)),
    launchFees: { complete: true, rows: [] }, feePayouts: r.indexer.feePayouts() }], prices: { local: { status: 'fresh', usd: 1000, updatedAt: Math.floor(Date.now() / 1000) } }, period: 'all', now: 4_000_000_000 });
  let a = analyse(), [rec] = a.networks[0].reconciliation;
  assert.equal(rec.model, 'model10'); assert.equal(a.networks[0].model10Tokens, 1);
  const owed = (await curveOf().creatorFees()) + (await curveOf().protocolFees());
  assert.equal(BigInt(rec.ledgerRaw), owed);
  assert.ok(Math.abs(Number(rec.differenceRaw)) <= 4, `counted from trades matches the curve to the wei (difference ${rec.differenceRaw})`);
  assert.equal(a.testnet.byModel.model10.trades, 5, 'the first buy, two buys and two sells');
  assert.ok(Math.abs(a.testnet.shares.creator.earnedUsd - a.testnet.shares.treasury.earnedUsd) < 1e-9, 'half each');
  // After paying out, the curve owes nothing and what it paid closes the gap.
  await r.transact('withdraw', { token });
  a = analyse(); [rec] = a.networks[0].reconciliation;
  assert.equal(await curveOf().creatorFees(), 0n);
  assert.ok(Math.abs(Number(rec.differenceRaw)) <= 4);
  assert.ok(a.testnet.shares.creator.withdrawnUsd > 0 && a.testnet.shares.treasury.withdrawnUsd > 0);
  assert.equal(a.testnet.shares.creator.outstandingUsd, 0);
});

test('fees, revenue and payouts are bucketed for the chart and by calendar month', () => {
  const t0 = Date.UTC(2026, 9, 31, 22) / 1000; // 31 Oct 2026 22:00 UTC
  const out = timeline([{ timestamp: t0, feesUsd: 10, revenueUsd: 2, creatorUsd: 3 }, { timestamp: t0 + 7200, feesUsd: 5, revenueUsd: 1 }, { timestamp: t0 + 7300, withdrawnUsd: 4 }, { timestamp: t0 + 9000, revenueUsd: 10, launchFeesUsd: 10 }], '7d', t0 + 86400 * 6 - 604800, t0 + 86400 * 6);
  assert.equal(out.series.length, 8, 'one bar a day, the first and last partial');
  assert.equal(out.series.reduce((s, b) => s + b.feesUsd, 0), 15);
  assert.deepEqual(out.months.map(m => [m.month, m.feesUsd, m.revenueUsd, m.withdrawnUsd, m.launchFeesUsd]), [['2026-11', 5, 11, 4, 10], ['2026-10', 10, 2, 0, 0]]);
  assert.equal(timeline([], '24h', 1000 - 86400, 1000).series.length, 25);
});

// Malik, 30 Nov 2026: Analytics showed the trader airdrop earning 30% of fees on V2.3 launchpads (50% in the contract).
test('a V2.3 network splits fees 50% traders / 30% creator / 20% Elpida', async () => {
  const { V23_FEE_SPLIT } = await import('../packages/core/v2-economics.mjs');
  const a = feeAnalytics({ sources: [source('base', true, { split: V23_FEE_SPLIT })], prices: prices(3000), period: '7d', now });
  const s = a.mainnet.shares;
  assert.equal(Math.round(s.traderAirdrop.earnedUsd), 1500, '50% of a $3,000 fee');
  assert.equal(Math.round(s.creator.earnedUsd), 900);
  assert.equal(Math.round(s.treasury.earnedUsd), 600);
  assert.equal(s.flywheel.earnedUsd, 0); assert.equal(s.holderRewards.earnedUsd, 0);
  assert.equal(a.split.traderAirdrop, 0.5);
  const old = feeAnalytics({ sources: [source('base', true)], prices: prices(3000), period: '7d', now });
  assert.equal(Math.round(old.mainnet.shares.traderAirdrop.earnedUsd), 900, 'a V2.0 network keeps its 30%');
});

test('V2 creator fees for Portfolio come from the hook ledger: owed plus paid', async () => {
  const { v2CreatorLifetime } = await import('../apps/api/v2-creator-fees.mjs');
  const t = { model: 'v2-hook', pair: 'native', quoteDecimals: 18, indexedBlock: 26528641,
    feeLedgers: { owed: { creator: '0.001' }, paid: { creator: '0.003592406249999998' } } };
  assert.deepEqual(v2CreatorLifetime(t, { nativeCurrency: { symbol: 'ETH' } }), { status: 'ready', indexedBlock: 26528641, assets: [{ symbol: 'ETH', amount: '0.004592406249999998' }] });
  assert.equal(v2CreatorLifetime({ ...t, pair: 'usdc', quoteAddress: '0x' + '1'.repeat(40), quoteSymbol: 'USDC', quoteDecimals: 6, feeLedgers: { owed: { creator: '1.5' }, paid: { creator: 'bad' } } }).assets[0].amount, '1.5');
  assert.equal(v2CreatorLifetime({ ...t, model: 'curve-10' }), null);
  assert.equal(v2CreatorLifetime(null), null);
});

test('the window before is counted for the headline changes, and each network says what its contracts still owe (18 Dec 2026)', () => {
  // The third trade (900,000 s ago) falls in the 7 days before the last 7 days; it is not counted in the period itself.
  const a = feeAnalytics({ sources: [source('base', true)], prices: prices(3000), period: '7d', now });
  assert.equal(a.mainnet.feesGeneratedUsd, 3000);
  assert.deepEqual(a.mainnet.previous, { feesUsd: 3000, revenueUsd: 600, launchFeesUsd: 0, traderAirdropUsd: 900 });
  assert.equal(a.mainnet.valuation.revalued, feeAnalytics({ sources: [source('base', true, { trades: source('base', true).trades.slice(0, 2) })], prices: prices(3000), period: '7d', now }).mainnet.valuation.revalued, 'the window before does not change the valuation tallies');
  assert.deepEqual(a.networks[0].outstandingUsd, { creator: 900, traderAirdrop: 900, flywheel: 300, holderRewards: 300, treasury: 600 });
  assert.equal(feeAnalytics({ sources: [source('base', true)], prices: prices(3000), period: 'all', now }).mainnet.previous, null);
});

// Solana LaunchLab (21 Dec 2026): Malik, "sol isn't showing in analytics properly". Solana was 94% of the week's volume and
// none of its fees, launch fees, payouts or pipeline was counted.
test('Solana LaunchLab: curve fees split 50/30/20, launch fees, LP fees, keeper payouts and what is still owed', () => {
  const sol = n => String(Math.round(n * 1e9)), usdc = '4pzusdcmint';
  const src = {
    key: 'solana-mainnet', name: 'Solana', mainnet: true,
    tokens: [
      { address: 'MintSoL1', launchlab: true, model: 'launchlab', pair: 'native', quoteDecimals: 9, protocolFees: '0.5' },
      { address: 'MintUsdc', launchlab: true, model: 'launchlab', pair: 'usdc', quoteAddress: usdc, quoteDecimals: 6, protocolFees: '10' },
      { address: 'OldCurve', model: 'solana-curve' },
    ],
    trades: [
      { token: 'MintSoL1', launchlab: true, feeRaw: sol(1), timestamp: now - 100 },
      { token: 'MintUsdc', launchlab: true, feeRaw: '20000000', timestamp: now - 100 },
      // A trade on the graduated pool carries the pool's LP fee, not Elpida's: left out.
      { token: 'MintSoL1', feeRaw: sol(3), timestamp: now - 100 },
    ],
    launchFees: { complete: true, rows: [{ amountRaw: sol(0.05), decimals: 9, timestamp: now - 200 }] },
    feePayouts: [],
    payouts: [{ share: 'treasury', asset: 'native', decimals: 9, pair: 'native', amountRaw: sol(0.2), timestamp: now - 50 },
      { share: 'traderAirdrop', asset: usdc, decimals: 6, pair: 'usdc', amountRaw: '3000000', timestamp: now - 40 }],
    held: [{ share: 'traderAirdrop', asset: 'native', decimals: 9, pair: 'native', amountRaw: sol(0.5) }],
    lpIncome: [{ token: 'MintSoL1', asset: 'native', decimals: 9, pair: 'native', amountRaw: sol(1), timestamp: now - 60 }],
  };
  const a = feeAnalytics({ sources: [src], prices: { 'solana-mainnet': { status: 'fresh', usd: 100, updatedAt: now } }, period: '7d', now }), g = a.mainnet;
  assert.equal(g.trades, 2, 'the two curve trades; the LP fee is not a trade');
  assert.equal(g.feesGeneratedUsd, 100 + 20 + 100, 'SOL fee at the SOL price, USDC fee at face value, LP fee too');
  assert.equal(g.shares.traderAirdrop.earnedUsd, 110); assert.equal(g.shares.creator.earnedUsd, 66); assert.equal(g.shares.treasury.earnedUsd, 44);
  assert.equal(g.launchFeesUsd, 5, 'the launch fee in lamports, at the SOL price'); assert.equal(g.launches, 1);
  assert.equal(g.revenueUsd, 5 + 44);
  assert.equal(g.shares.treasury.withdrawnUsd, 20); assert.equal(g.shares.traderAirdrop.withdrawnUsd, 3);
  // Still owed: the pools' unclaimed fees by the split (0.5 SOL = $50, 10 USDC = $10) and the keeper's airdrop holding ($50).
  assert.equal(g.shares.traderAirdrop.outstandingUsd, 30 + 50); assert.equal(g.shares.creator.outstandingUsd, 18); assert.equal(g.shares.treasury.outstandingUsd, 12);
  assert.equal(a.networks[0].outstandingUsd.traderAirdrop, 80);
  assert.equal(a.networks[0].launchlabTokens, 2);
  assert.deepEqual(g.untracked.map(u => u.model), ['solana-curve'], 'only the older curve is left untracked');
  // No keeper on the server: the index's figures alone, nothing made up.
  const bare = feeAnalytics({ sources: [{ ...src, payouts: undefined, held: undefined, lpIncome: undefined }], prices: { 'solana-mainnet': { status: 'fresh', usd: 100, updatedAt: now } }, period: '7d', now }).mainnet;
  assert.equal(bare.feesGeneratedUsd, 120); assert.equal(bare.shares.treasury.withdrawnUsd, 0); assert.equal(bare.shares.traderAirdrop.outstandingUsd, 30);
});
