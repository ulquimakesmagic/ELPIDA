// The low-cap launchpad on the site's back end (7 December 2026): the V2 indexer lists and prices its tokens, the network
// config carries it as a second launchpad beside V2.3, and the keeper and rewards keys follow. Local chain only.
import test from 'node:test';
import assert from 'node:assert/strict';
import { parseEther } from 'ethers';
import { lowCapFixture, launchLowCap, trade, ETH_USD } from './helpers/lowcap-fixture.mjs';
import { V2Indexer, verifyV2Deployment } from '../packages/indexer/v2-indexer.mjs';
import { V2_MODEL, V23_FEE_SPLIT, feeSplitOf, modelVersionOf, v2Launchpads, v2LaunchpadKey, LOWCAP_LAUNCHPAD } from '../packages/core/v2-economics.mjs';
import { mainnetNetwork, EVM_MAINNETS } from '../packages/core/mainnets.mjs';
import { lowCapTerms } from '../packages/core/lowcap-economics.mjs';

test('the indexer verifies a low-cap launchpad as model 24 and lists its launches with the $3,000 start', async t => {
  const f = await lowCapFixture(t, { launchFeeUsd: 10 });
  const args = { factory: f.factory.target, hook: f.hook.target, router: f.router.target, poolManager: f.manager.target };
  await verifyV2Deployment(f.provider, { ...args, launchpad: LOWCAP_LAUNCHPAD });
  await assert.rejects(verifyV2Deployment(f.provider, args), /V2 deployment mismatch/, 'read as V2 (model 20) it is refused');
  await assert.rejects(verifyV2Deployment(f.provider, { ...args, launchpad: 'v2.3-hook' }), /V2 deployment mismatch/);
  const index = new V2Indexer({ provider: f.provider, launchpad: LOWCAP_LAUNCHPAD, ...args });
  t.after(() => index.close());
  const fee = await f.factory.launchFee();
  const l = await launchLowCap(f, { feeBps: 300, firstBuy: parseEther('0.01'), extra: fee, symbol: 'HOPE' });
  await f.advance(61);
  await trade(f, l, { signer: f.signers[1], buy: true, amount: parseEther('1') });
  await index.sync();
  const [item] = index.listings();
  assert.equal(item.address, l.token.target.toLowerCase());
  assert.equal(item.model, V2_MODEL); assert.equal(item.curveModel, 24); assert.equal(item.feeBps, 300); assert.equal(item.symbol, 'HOPE');
  assert.deepEqual(item.feeSplit, V23_FEE_SPLIT, 'the low-cap launchpad pays V2.3\'s 50/30/20');
  // The market cap the indexer reads from the pool: the first buy and a 1 ETH buy have moved the price up from the $3,000 start.
  const fdv = Number(item.fdvQuote) * Number(ETH_USD);
  assert.ok(fdv > 3_000 && fdv < 30_000, `FDV of $${fdv.toFixed(0)} is between the $3,000 start and the $30,000 graduation`);
  // The launch fee is indexed as V2's LaunchFeePaid event.
  const fees = index.launchFees();
  assert.equal(fees.length, 1); assert.equal(BigInt(fees[0].amountRaw ?? fees[0].amount), fee);
});

test('helpers: model versions, fee splits, launchpad list order and worker keys', () => {
  assert.equal(modelVersionOf('v2-hook'), 20); assert.equal(modelVersionOf('v2.3-hook'), 20); assert.equal(modelVersionOf(LOWCAP_LAUNCHPAD), 24);
  assert.deepEqual(feeSplitOf(LOWCAP_LAUNCHPAD), V23_FEE_SPLIT);
  const net = { key: 'base-mainnet', v2: { shared: { factory: '0xa', model: 'v2.3-hook' }, lowcap: { factory: '0xb', model: LOWCAP_LAUNCHPAD }, previous: [{ factory: '0xc', model: 'v2-hook' }] } };
  assert.deepEqual(v2Launchpads(net).map(d => d.factory), ['0xa', '0xb', '0xc']);
  assert.deepEqual(v2Launchpads(net).map(d => v2LaunchpadKey(net, d)), ['base-mainnet-v23', 'base-mainnet-lowcap', 'base-mainnet']);
  assert.deepEqual(v2Launchpads({ key: 'x', v2: { shared: { factory: '0xa' } } }).map(d => d.factory), ['0xa'], 'a chain without the low-cap launchpad is unchanged');
  assert.deepEqual(v2Launchpads({}), []);
});

const addr = n => '0x' + n.toString(16).padStart(40, '0');
const plan = { chainId: 8453, poolManager: addr(1), usdFeed: addr(2), usdc: addr(3), keeper: addr(4), treasury: addr(5), minFeeBps: 100 };
const lowRecord = (over = {}) => {
  const terms = lowCapTerms();
  return { model: 'lowcap-hook', status: 'ready', chainId: 8453, block: 100, contracts: { factory: addr(10), hook: addr(11), router: addr(12), airdrop: addr(13) },
    terms: { startMcapUsd: 3000, graduationMcapUsd: 30000, launchFeeUsd: 10, virtualToken: String(terms.virtualToken), saleTicks: terms.saleTicks }, ...over };
};
const v23Record = { model: 'v2.3-hook', status: 'ready', chainId: 8453, block: 50, contracts: { factory: addr(20), hook: addr(21), router: addr(22), airdrop: addr(23) } };
const base = EVM_MAINNETS.find(n => n.key === 'base-mainnet');

test('the network config carries a ready low-cap record as v2.lowcap with its deployed terms, and ignores one that is not ready or does not match', () => {
  const run = lowcap => mainnetNetwork(base, null, null, { record: v23Record, plan }, lowcap).net;
  const net = run({ record: lowRecord(), plan });
  assert.equal(net.v2.shared.model, 'v2.3-hook', 'V2.3 stays the current launchpad');
  assert.equal(net.v2.lowcap.model, LOWCAP_LAUNCHPAD); assert.equal(net.v2.lowcap.factory, addr(10));
  assert.deepEqual(net.v2.lowcap.split, { creator: 30, traders: 50, treasury: 20 });
  assert.deepEqual(net.v2.lowcap.terms, { startMcapUsd: 3000, graduationMcapUsd: 30000, launchFeeUsd: 10, multiple: 10, virtualToken: '1111111111111111111111111111', saleTicks: 23030, modelVersion: 24 });
  assert.equal(net.v2.lowcap.holder, undefined); assert.equal(net.v2.lowcap.flywheel, undefined);
  assert.equal(run(null).v2.lowcap, undefined);
  assert.equal(run({ record: lowRecord({ status: 'awaiting_safe' }), plan }).v2.lowcap, undefined, 'not ready: the chain runs without it');
  assert.equal(run({ record: lowRecord({ chainId: 1 }), plan }).v2.lowcap, undefined, 'another chain');
  assert.equal(run({ record: lowRecord({ contracts: { factory: addr(10), hook: addr(11) } }), plan }).v2.lowcap, undefined, 'a contract missing');
  assert.equal(run({ record: lowRecord({ terms: { startMcapUsd: 3000, graduationMcapUsd: 30000, launchFeeUsd: 10, virtualToken: '1', saleTicks: 1 } }), plan }).v2.lowcap, undefined, 'a curve that does not match its terms');
  assert.equal(run({ record: { ...lowRecord(), model: 'v2.3-hook' }, plan }).v2.lowcap, undefined, 'only a low-cap record');
});
