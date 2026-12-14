// Malik, 10 December 2026: no launch fee on the $3K start, on every chain. The treasury Safe sets it with
// setLaunchFeeUsd(0) (scripts/lowcap-launch-fee.mjs writes one batch per chain); the records then say 0 so the launch
// form shows "None" and asks for no fee.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Interface } from 'ethers';
import { lowCapLaunchpads, launchFeeBatch } from '../scripts/lowcap-launch-fee.mjs';
import { loadEvmNetworks } from '../apps/api/evm-networks.mjs';

const read = f => JSON.parse(readFileSync(join(process.cwd(), 'deployments', f), 'utf8'));
const FACTORY = new Interface(['function setLaunchFeeUsd(uint256 usd)']);

test('every live $3K launchpad has a Safe batch that turns its launch fee off, sent from its own treasury Safe', () => {
  const pads = lowCapLaunchpads();
  assert.equal(pads.length, 6, pads.map(p => p.key).join(', '));
  for (const pad of pads) {
    const batch = read(`${pad.key}-launch-fee-0-safe-batch.json`), record = read(`${pad.key}.json`), plan = read(`plans/${pad.key}.json`);
    assert.equal(batch.chainId, String(pad.chainId));
    assert.equal(batch.meta.createdFromSafeAddress.toLowerCase(), plan.treasury.toLowerCase(), `${pad.key}: the plan's treasury Safe`);
    assert.equal(batch.transactions.length, 1);
    const [tx] = batch.transactions;
    assert.equal(tx.to.toLowerCase(), record.contracts.factory.toLowerCase(), `${pad.key}: its own low-cap factory`);
    assert.equal(tx.value, '0');
    assert.deepEqual(FACTORY.decodeFunctionData('setLaunchFeeUsd', tx.data).map(Number), [0]);
    assert.match(batch.meta.checksum, /^0x[0-9a-f]{64}$/);
    assert.deepEqual(launchFeeBatch(pad, 0, batch.createdAt), batch, `${pad.key}: the file is exactly what the script writes`);
    assert.equal(record.terms.launchFeeUsd, 0, `${pad.key}: the record says no fee`);
  }
  assert.throws(() => launchFeeBatch(lowCapLaunchpads()[0], 1001), /0 \(off\) to 1,000/);
});

test('the site offers the $3K start with no launch fee on every chain', () => {
  const { networks } = loadEvmNetworks({ env: { ELPIDA_MODE: 'mainnet' } });
  const low = networks.filter(n => n.v2?.lowcap);
  assert.equal(low.length, 6);
  for (const n of low) assert.equal(n.v2.lowcap.terms.launchFeeUsd, 0, n.key);
});
