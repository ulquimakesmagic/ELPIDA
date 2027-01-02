// 7 December 2026: the launch form's "Starting market cap" toggle ($3K or $20K). One form, two launchpads per chain:
// the $3K one (low-cap hook) and V2.3. These tests cover the tier helpers, the launchpad each tier launches on, the
// $3K pairs, the first-buy maths on its own curve, and the form's wiring.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import './helpers/browser-modules.mjs';
const { v2LaunchTiers, v2TierOf, dollarsShort, virtualToken, maxFirstBuyGross, firstBuyCapTokens, V2 } = await import('../packages/core/v2-economics.mjs');
const { v2LaunchDeployment, v2Deployments } = await import('../apps/web/v4-launchpad.mjs');
const { loadLowCapPairs, launchCurve, v2FirstBuyTokens, V2_FACTORY_ABI, v2StockListState } = await import('../apps/web/v2-launchpad.mjs');
const { Interface } = await import('ethers');
const { STOCK_LIST_SCHEMA } = await import('../packages/core/stock-list.mjs');
const { TestnetWallet } = await import('../apps/web/wallet.mjs');

const USDC = '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913';
const standard = { factory: '0x29f0000000000000000000000000000000000001', hook: '0x29f0000000000000000000000000000000000002', model: 'v2.3-hook', minFeeBps: 100 };
const lowVirtual = virtualToken({ multiple: 10n });
const lowcap = { factory: '0x24a0000000000000000000000000000000000001', hook: '0x24a0000000000000000000000000000000000002', model: 'lowcap-hook', minFeeBps: 100,
  terms: { startMcapUsd: 3000, graduationMcapUsd: 30000, launchFeeUsd: 10, multiple: 10, virtualToken: lowVirtual.toString(), saleTicks: 23030, modelVersion: 24 } };
const base = { key: 'base-mainnet', chainId: 8453, mainnet: true, name: 'Base', nativeCurrency: { symbol: 'ETH', name: 'Ether' }, usd: { usdc: USDC }, payoutStable: { symbol: 'USDC', decimals: 6 }, v4: { poolManager: '0x498581fF718922c3f8e6A244956aF099B2652b2b' } };
const both = { ...base, v2: { shared: standard, lowcap } }, only = { ...base, v2: { shared: standard } };
const uint = v => '0x' + BigInt(v).toString(16).padStart(64, '0');

test('dollarsShort writes a start the way the toggle shows it', () => {
  assert.equal(dollarsShort(3000), '$3K'); assert.equal(dollarsShort(20000), '$20K'); assert.equal(dollarsShort(1500), '$1.5K'); assert.equal(dollarsShort(500), '$500');
});

test('a network with the $3K launchpad offers $3K first and $20K second; without it, $20K alone', () => {
  const tiers = v2LaunchTiers(both);
  assert.deepEqual(tiers.map(t => [t.id, t.label, t.graduationLabel, t.launchFeeUsd]), [['lowcap', '$3K', '$30K', 10], ['standard', '$20K', '$100K', 10]]);
  assert.equal(tiers[0].virtualToken, lowVirtual); assert.equal(tiers[1].virtualToken, virtualToken());
  assert.deepEqual(v2LaunchTiers(only).map(t => t.id), ['standard']);
  assert.deepEqual(v2LaunchTiers({ ...both, v2: { shared: standard, lowcap: { factory: lowcap.factory, hook: lowcap.hook } } }).map(t => t.id), ['standard'], 'a low-cap record without terms is not offered');
  assert.deepEqual(v2LaunchTiers({ ...base }), []);
  assert.equal(v2TierOf(both, 'standard').id, 'standard'); assert.equal(v2TierOf(both, undefined).id, 'lowcap');
  assert.equal(v2TierOf(only, 'lowcap').id, 'standard', 'a saved $3K choice falls back where it is not offered');
  assert.equal(v2TierOf(base, 'lowcap'), null);
});

test('each tier launches on its own launchpad; a missing $3K launchpad is never replaced by V2.3', () => {
  assert.equal(v2LaunchDeployment(both, 'lowcap').factory, lowcap.factory);
  assert.equal(v2LaunchDeployment(both, 'standard').factory, standard.factory);
  assert.equal(v2LaunchDeployment(only, 'lowcap'), null);
  assert.deepEqual(v2Deployments(both).map(d => d.model), ['v2.3-hook', 'lowcap-hook'], 'tokens of both launchpads resolve to their own');
  assert.equal(v2Deployments(both)[1].poolManager, base.v4.poolManager);
});

test('launchCurve: the low-cap launchpad carries its own virtual token and fee; V2.3 uses the constants', () => {
  assert.deepEqual(launchCurve(lowcap), { vT: lowVirtual, feeUsd: 10 });
  assert.deepEqual(launchCurve({ ...lowcap, terms: { ...lowcap.terms, launchFeeUsd: 0 } }).feeUsd, 0);
  assert.deepEqual(launchCurve(standard), { vT: virtualToken(), feeUsd: 10 });
});

test('first-buy maths follows the tier\'s curve and its 3% cap', () => {
  const vQ = 3_000n * 10n ** 18n / 2500n;
  const gross = 10n ** 17n;
  const onLow = v2FirstBuyTokens(vQ, gross, 125, lowVirtual), onStandard = v2FirstBuyTokens(vQ, gross, 125);
  assert.ok(onLow > 0n && onLow < onStandard, 'the smaller virtual token buys fewer tokens for the same quote');
  assert.equal(onStandard, v2FirstBuyTokens(vQ, gross, 125, virtualToken()));
  const max = maxFirstBuyGross({ feeBps: 125, vQ, vT: lowVirtual });
  assert.ok(v2FirstBuyTokens(vQ, max, 125, lowVirtual) <= firstBuyCapTokens());
  assert.ok(v2FirstBuyTokens(vQ, max + 10n ** 12n, 125, lowVirtual) > firstBuyCapTokens(), 'the cap is exactly where the maths says');
});

test('loadLowCapPairs reads the $3K factory: native virtual quote, launch fee and USDC when approved', async () => {
  const w = { net: both, provider: { call: async () => uint(2n * 10n ** 18n) } };
  const out = await loadLowCapPairs(w);
  assert.equal(out.nativeVq, 2); assert.equal(out.launchFee, '2');
  assert.deepEqual(out.quotes.map(q => [q.kind, q.address, q.decimals]), [['usdc', USDC, 6]]);
  assert.equal(await loadLowCapPairs({ net: only, provider: w.provider }), null, 'no $3K launchpad: nothing loaded');
  assert.equal(await loadLowCapPairs({ net: both, provider: { call: async () => { throw new Error('rpc down'); } } }), null, 'an unreadable factory is not guessed at');
});

test('pairOptions(\'lowcap\') offers native and USDC at the $3K launchpad\'s own quote and fee, and no stocks yet', () => {
  const wallet = Object.create(TestnetWallet.prototype);
  Object.assign(wallet, { config: { publicDexes: {} }, net: both, launchFee: 3n * 10n ** 15n, v2PairsFor: 8453, approvedQuotes: [{ id: 'stock', kind: 'xstock', symbol: 'AAPLon', v2Vq: 5 }], v2NativeVq: 9,
    lowcapPairs: { nativeVq: 2, launchFee: '0.004', quotes: [{ id: USDC, address: USDC, kind: 'usdc', symbol: 'USDC', decimals: 6, v2Vq: 3000 }] } });
  const low = wallet.pairOptions('lowcap');
  assert.equal(low.native.assets[0].curve.v2vq, 2); assert.equal(low.native.assets[0].feeAmount, '0.004');
  assert.equal(low.usdc.assets[0].curve.v2vq, 3000); assert.equal(low.usdc.assets[0].feeAmount, '0.004');
  assert.equal(low.xstock.assets.length, 0); assert.match(low.xstock.unavailable, /No stock is approved on the \$3K launchpad/, 'none approved on $3K yet');
  const std = wallet.pairOptions('standard');
  assert.equal(std.native.assets[0].curve.v2vq, 9, 'the $20K start still reads V2.3');
  assert.equal(std.xstock.assets.length, 1);
  wallet.lowcapPairs.stocks = [{ ...wallet.approvedQuotes[0], v2Vq: 3 }];
  for (const quote of [0, null]) {
    wallet.approvedQuotes[0].v2Vq = quote;
    assert.equal(wallet.pairOptions('standard').xstock.assets.length, 0, 'unapproved or unavailable on standard');
    assert.equal(wallet.pairOptions('lowcap').xstock.assets.length, 1, 'low-cap approval remains independent');
  }
  wallet.lowcapPairs = { nativeVq: 2, launchFee: '0', quotes: [] };
  assert.equal(wallet.pairOptions('lowcap').native.assets[0].feeAmount, '0', 'fee off: no native fee');
  wallet.lowcapPairs = null;
  assert.equal(wallet.pairOptions('lowcap').native.assets[0].feeAmount, null, 'not loaded yet: no invented fee');
});

test('the launch form: a toggle, per-tier summary, fee and body', () => {
  const flow = readFileSync(new URL('../apps/web/launch-flow.mjs', import.meta.url), 'utf8');
  const v2 = readFileSync(new URL('../apps/web/v2-launchpad.mjs', import.meta.url), 'utf8');
  assert.match(flow, /h\('h3', 'Starting market cap'\)/);
  // Two large cards, each with start → graduation and its own launch fee (7 December 2026).
  assert.match(flow, /h\('button\.tier-card', \{ type: 'button', role: 'radio', 'aria-checked': String\(x\.id === t\.id\)/);
  assert.match(flow, /`Starts at \$\{x\.label\}, graduates at \$\{x\.graduationLabel\}`/);
  assert.match(flow, /body\.tier = tierId\(\)/);
  assert.match(flow, /ctx\.wallet\.pairOptions\?\.\(tierId\(\)\)/);
  assert.match(flow, /row\('Starting market cap'/);
  assert.match(flow, /tierFeeUsd\(\) === 0 \? null : field\(\{label:'Pay launch fee with'/, 'fee off: no fee-currency choice');
  assert.doesNotMatch(flow, /Launch fee · \$10/, 'the fee label follows the tier');
  assert.doesNotMatch(flow, /1\.25e9 \* net/, 'the estimate uses the tier\'s virtual token');
  assert.match(flow, /traderPayoutCopy = net\(\)\?\.mainnet && !launchDeployment\(\)\?\.usdcAirdrop/, 'no USDC payout promise without a USDC distributor');
  assert.match(v2, /v2LaunchDeployment\(w\.net, tier\)/);
  assert.match(v2, /modelVersionOf\(d\.model\)/);
  assert.doesNotMatch(v2, /MODEL_VERSION\(\)\) !== 20/);
});

test('V2 constants are untouched by the $3K tier', () => {
  assert.equal(V2.startFdvUsdE6, 20_000_000_000n); assert.equal(V2.graduationFdvUsdE6, 100_000_000_000n);
});

test('Base mainnet (7 December 2026): the deployed $3K launchpad is offered beside V2.3; the other chains are unchanged', async () => {
  const { loadEvmNetworks } = await import('../apps/api/evm-networks.mjs');
  const { networks } = loadEvmNetworks({ env: { ELPIDA_MODE: 'mainnet' } });
  const base = networks.find(n => n.key === 'base-mainnet');
  assert.equal(base.v2.lowcap.factory, '0x694631dE465d25A8e7934A030529Dd66f90E5B60');
  assert.equal(base.v2.lowcap.hook, '0x9b8302870aa075f8Fd1196784859ADc12F1E68Cc');
  assert.deepEqual(v2LaunchTiers(base).map(t => [t.id, t.label, t.graduationLabel, t.launchFeeUsd]), [['lowcap', '$3K', '$30K', 10], ['standard', '$20K', '$100K', 10]]);
  assert.equal(base.v2.lowcap.usdcAirdrop, '0x05b91291e6806869F21853b95D7afF32CfEDd216', 'USDC trader airdrop on the $3K launchpad (7 December 2026)');
});

test('the $3K launchpad on every mainnet: BNB, Robinhood, HyperEVM, Elysium and Ethereum beside Base (7 December 2026)', async () => {
  const { loadEvmNetworks } = await import('../apps/api/evm-networks.mjs');
  const { networks } = loadEvmNetworks({ env: { ELPIDA_MODE: 'mainnet' } });
  const factories = Object.fromEntries(networks.map(n => [n.key, n.v2?.lowcap?.factory ?? null]));
  assert.deepEqual(factories, {
    'base-mainnet': '0x694631dE465d25A8e7934A030529Dd66f90E5B60', 'bnb-mainnet': '0x84B5af2d2fa874833838Ad0BF7bAEaDA075A129A',
    'robinhood-mainnet': '0x84B5af2d2fa874833838Ad0BF7bAEaDA075A129A', 'ethereum-mainnet': '0x10A67c9A3e7D0Fb4d0AaB2B35e042aDfF94897bD',
    'hyperevm-mainnet': '0x4fa7d56C0033BD17A882b7A675Cd4a49252D4528', 'elysium-mainnet': '0x942b76041a3D603c14Dae1799834B42222Bd0b8E',
    'arbitrum-mainnet': null, // brought back 1 Jan 2027 with the $20K start only
  });
  for (const n of networks.filter(n => n.v2?.lowcap)) {
    assert.deepEqual(v2LaunchTiers(n).map(t => [t.label, t.graduationLabel, t.launchFeeUsd]), [['$3K', '$30K', 10], ['$20K', '$100K', 10]], n.key);
    assert.equal(n.v2.lowcap.treasury, n.key === 'elysium-mainnet' ? '0x99654F654450F0e070Bf62ee2566005b69d54428' : '0x8bB68257d69c717779B7f5c52DfEDDDb4c31Fd01', n.key);
  }
});


/** A fake $3K factory (model 24, no STOCK_FEEDS_VERSION getter) that prices STOCK_A from a feed and not STOCK_B. */
const STOCK_A = '0x1111111111111111111111111111111111111111', STOCK_B = '0x2222222222222222222222222222222222222222';
function fakeLowCapFactory({ quoteFeedA = true } = {}) {
  const f = new Interface(V2_FACTORY_ABI), enc = (name, v) => f.encodeFunctionResult(name, v);
  return { call: async ({ data }) => {
    const t = f.parseTransaction({ data });
    switch (t.name) {
      case 'STOCK_FEEDS_VERSION': throw Object.assign(new Error('execution reverted'), { code: 'CALL_EXCEPTION', data: '0x' });
      case 'MODEL_VERSION': return enc(t.name, [24n]);
      case 'approvedQuotes': return enc(t.name, [String(t.args[0]).toLowerCase() === USDC.toLowerCase() ? 3333333334n : 0n]);
      case 'nativeVirtualQuote': return enc(t.name, [2n * 10n ** 18n]);
      case 'launchFee': return enc(t.name, [4n * 10n ** 15n]);
      case 'treasury': return enc(t.name, ['0x8bB68257d69c717779B7f5c52DfEDDDb4c31Fd01']);
      case 'quoteFeeds': return enc(t.name, [String(t.args[0]).toLowerCase() === STOCK_A && quoteFeedA ? '0x3333333333333333333333333333333333333333' : '0x0000000000000000000000000000000000000000', 345600n, 8, 18]);
      case 'quoteVirtual': return enc(t.name, [37n * 10n ** 18n]);
      default: throw new Error(`unexpected ${t.name}`);
    }
  } };
}
const stockRows = [{ id: STOCK_A, address: STOCK_A, kind: 'xstock', symbol: 'AAPLon', name: 'Apple (Ondo)', decimals: 18, verified: true },
  { id: STOCK_B, address: STOCK_B, kind: 'xstock', symbol: 'TSLAon', name: 'Tesla (Ondo)', decimals: 18, verified: true }];

test('$3K stock pairs: a model-24 factory counts as feed-priced, and only the stocks it prices are offered', async () => {
  const w = { net: both, provider: fakeLowCapFactory(), approvedQuotes: stockRows };
  const out = await loadLowCapPairs(w);
  assert.deepEqual(out.stocks.map(s => [s.symbol, s.v2Vq]), [['AAPLon', 37]], 'TSLAon has no feed on the $3K factory');
  assert.equal(out.quotes[0].kind, 'usdc');
  const none = await loadLowCapPairs({ net: both, provider: fakeLowCapFactory({ quoteFeedA: false }), approvedQuotes: stockRows });
  assert.deepEqual(none.stocks, []);

  const wallet = Object.create(TestnetWallet.prototype);
  Object.assign(wallet, { config: { publicDexes: {} }, net: both, launchFee: 3n * 10n ** 15n, v2PairsFor: 8453, approvedQuotes: stockRows, lowcapPairs: out });
  const low = wallet.pairOptions('lowcap');
  assert.deepEqual(low.xstock.assets.map(a => [a.symbol, a.curve.v2vq, a.feeAmount]), [['AAPLon', 37, out.launchFee]]);
});

test('$3K stock list in the operator panel: the $3K factory\'s state, with batches for the stocks it does not price yet', async t => {
  const real = globalThis.fetch; t.after(() => { globalThis.fetch = real; });
  globalThis.fetch = async url => { assert.match(String(url), /stock-list\?network=base-mainnet$/); return new Response(JSON.stringify({ schema: STOCK_LIST_SCHEMA, network: 'base-mainnet', chainId: 8453, checkedAt: '2026-12-07T00:00:00Z', source: 'test',
    stocks: [{ address: STOCK_A, symbol: 'AAPLon', name: 'Apple (Ondo)', decimals: 18, feed: '0x3333333333333333333333333333333333333333', maxAge: 345600 }, { address: STOCK_B, symbol: 'TSLAon', name: 'Tesla (Ondo)', decimals: 18, feed: '0x4444444444444444444444444444444444444444', maxAge: 345600 }] }), { status: 200 }); };
  const state = await v2StockListState({ net: both, provider: fakeLowCapFactory() }, 'lowcap');
  assert.equal(state.feeds, true, 'model 24 takes the stock list');
  assert.equal(state.listed, 2); assert.equal(state.approved, 1);
  const calls = state.groups.flat();
  assert.equal(calls.length, 1); assert.equal(calls[0].to.toLowerCase(), lowcap.factory.toLowerCase(), 'the batch goes to the $3K factory');
  assert.equal(calls[0].symbol, 'TSLAon');
});

test('USDC trader airdrop distributors on the $3K launchpads: all six chains (Elysium deployed 8 December 2026)', async () => {
  const { loadEvmNetworks } = await import('../apps/api/evm-networks.mjs');
  const { networks } = loadEvmNetworks({ env: { ELPIDA_MODE: 'mainnet' } });
  const usdc = Object.fromEntries(networks.map(n => [n.key, n.v2?.lowcap?.usdcAirdrop ?? null]));
  assert.deepEqual(usdc, {
    'base-mainnet': '0x05b91291e6806869F21853b95D7afF32CfEDd216', 'bnb-mainnet': '0x57ea1102545D4411214B21d8d6E8C952D7b11622',
    'robinhood-mainnet': '0x5a7B3931EdE7a23d5ab115d8458431038EDeC096', 'ethereum-mainnet': '0x05b91291e6806869F21853b95D7afF32CfEDd216',
    'hyperevm-mainnet': '0x26d8f75d709cfA2fAF03dDE01BFF61F0B3A59E35', 'elysium-mainnet': '0x4fa7d56C0033BD17A882b7A675Cd4a49252D4528',
    'arbitrum-mainnet': null, // no $3K launchpad there
  });
  const { readFileSync } = await import('node:fs');
  for (const chain of ['base', 'bnb', 'robinhood', 'hyperevm', 'ethereum', 'elysium']) {
    const r = JSON.parse(readFileSync(new URL(`../deployments/${chain}-mainnet-lowcap-usdc-airdrop-rehearsal.json`, import.meta.url), 'utf8'));
    assert.equal(r.ok, true, chain); assert.match(r.scope, /LOCAL FORK ONLY/);
    const rec = JSON.parse(readFileSync(new URL(`../deployments/${chain}-mainnet-lowcap.json`, import.meta.url), 'utf8'));
    assert.equal(rec.usdcAirdrop.readBack, 'ok', chain); assert.match(rec.txs.usdcAirdrop.hash, /^0x[0-9a-f]{64}$/, chain);
  }
});
