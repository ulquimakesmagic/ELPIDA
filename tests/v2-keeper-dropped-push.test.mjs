// December 2026's trader airdrop paid only on Solana (found 1 January 2027). Three causes on the EVM side are covered
// here: the missing setting said nothing, a payout whose claims all failed was dropped as done, and one failed gas
// estimate left every later transaction on the chain with the wrong nonce.
import test from 'node:test';
import assert from 'node:assert/strict';
import { NonceManager, Wallet, ZeroAddress } from 'ethers';
import { V2Keeper } from '../apps/api/v2-keeper.mjs';
import { productionGuard } from '../apps/api/production-guard.mjs';

const A = n => '0x' + String(n).padStart(40, '0'), drop = A(7), root = '0x' + 'ab'.repeat(32);
const m = { round: 0, asset: ZeroAddress, root, entries: [1, 2].map(i => ({ account: A(i), amount: '10', proof: [] })) };

function setup(t) {
  let time = 1_000_000;
  const w = { chain: 'ethereum-mainnet-v23', net: { key: 'ethereum-mainnet', chainId: 1 }, signer: { address: A(9) }, deployment: { airdrop: drop } };
  const k = new V2Keeper({ workers: [w], now: () => time });
  t.after(() => k.close());
  const chain = { claimed: 0n, total: 20n, gas: false, expired: false };
  const contract = { target: drop, claimMany: () => 'many', claim: () => 'one',
    rounds: async () => ({ root, claimed: chain.claimed, total: chain.total, expired: chain.expired, vesting: 0n }) };
  k.send = async (_, build) => { build(); if (!chain.gas) throw new Error('insufficient funds for gas'); chain.claimed = chain.total; return { hash: '0x1' }; };
  return { k, w, chain, contract, later: s => { time += s; }, open: () => k.db.prepare('SELECT next FROM v2k_pushes').all().length };
}

test('a payout that could not be sent stays open, says so, and is paid once there is gas', async t => {
  const { k, w, chain, contract, open } = setup(t);
  await k.pushRound(w, contract, 'distributor', m);
  assert.equal(open(), 1, 'kept, not dropped');
  assert.equal(k.db.prepare("SELECT status FROM v2k_runs WHERE job='push'").get().status, 'failed');
  chain.gas = true;
  await k.pushRound(w, contract, 'distributor', m);
  assert.equal(open(), 0); assert.equal(chain.claimed, 20n);
});

test('claims that fail because the wallets were already paid close the push', async t => {
  const { k, w, chain, contract, open } = setup(t);
  chain.claimed = chain.total;
  await k.pushRound(w, contract, 'distributor', m);
  assert.equal(open(), 0);
});

test('a failed push waits an hour before the next try', async t => {
  const { k, w, contract, later } = setup(t);
  await k.pushRound(w, contract, 'distributor', m);
  let tries = 0;
  k.reopenPushes = async () => {}; k.manifest = () => m; k.pushRound = async () => { tries++; };
  await k.resumePushes(w); assert.equal(tries, 0);
  later(3600); await k.resumePushes(w); assert.equal(tries, 1);
});

test('posted airdrop rounds the chain shows as unpaid are reopened; paid and expired ones are not', async t => {
  const { k, w, chain, open } = setup(t);
  k.publish(w, drop, m); k.confirmPublished(w, drop, m, root);
  k.unpaid = async () => false; await k.reopenPushes(w); assert.equal(open(), 0);
  k.due = () => true; delete k.unpaid;
  const real = k.unpaid; k.unpaid = (_, kind, r) => real.call(k, { rounds: async () => ({ root, claimed: 0n, total: 20n, expired: chain.expired }) }, kind, r);
  chain.expired = true; await k.reopenPushes(w); assert.equal(open(), 0);
  chain.expired = false; await k.reopenPushes(w); assert.equal(open(), 1);
});

test('a transaction that fails before it is sent does not use up a nonce', async t => {
  const k = new V2Keeper({ workers: [] }); t.after(() => k.close());
  const s = Wallet.createRandom().connect({ getTransactionCount: async () => 7 }), sent = [];
  let gas = false;
  s.populateTransaction = async tx => { if (!gas) throw new Error('insufficient funds'); return { ...tx }; };
  s.sendTransaction = async tx => { sent.push(tx.nonce); return { hash: '0x1', gasPrice: 1n, wait: async () => ({ status: 1, gasUsed: 1n, blockNumber: 1, blockHash: '0xb' }) }; };
  const signer = new NonceManager(s), w = { chain: 'x', net: { chainId: 1 }, signer, provider: { getBlock: async () => ({ hash: '0xb' }) } };
  await assert.rejects(k.send(w, () => signer.sendTransaction({})), /insufficient funds/);
  gas = true; await k.send(w, () => signer.sendTransaction({}));
  assert.deepEqual(sent, [7]);
});

test('the production check says when the airdrop is off on the mainnet site', () => {
  const evm = { mode: 'mainnet', networks: [{ key: 'base-mainnet', name: 'Base', mainnet: true, chainId: 8453, v2: { shared: { usdcAirdrop: A(3) } } }], skipped: [] };
  const off = mode => productionGuard({ env: mode ? { ELPIDA_V2_DISTRIBUTIONS: mode } : {}, evm }).warnings.some(x => x.code === 'distributions_off');
  assert.equal(off(), true); assert.equal(off('airdop'), true, 'a typo is off too'); assert.equal(off('airdrop'), false); assert.equal(off('on'), false);
});
