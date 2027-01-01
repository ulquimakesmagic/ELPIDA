// The post-quantum contract addresses and ABIs Elpida reads on X Layer (config/pq, scripts/pq-config.mjs).
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { Interface } from 'ethers';
import { ABIS, pqConfig, checkOnChain } from '../scripts/pq-config.mjs';

const read = p => JSON.parse(readFileSync(new URL(`../config/pq/${p}`, import.meta.url), 'utf8'));
const clone = o => JSON.parse(JSON.stringify(o));

test('both X Layer files have the full shape, checksummed addresses and the same precompiles', () => {
  for (const chain of [196, 1952]) { const c = read(`xlayer-${chain}.json`); assert.deepEqual(pqConfig(c, chain), c); }
  assert.deepEqual(read('xlayer-196.json').precompiles, read('xlayer-1952.json').precompiles);
});

test('mainnet never carries a testnet address', () => {
  const values = c => [...Object.values(c.core), ...Object.values(c.elpida)].filter(Boolean);
  const testnet = new Set(values(read('xlayer-1952.json')));
  assert.deepEqual(values(read('xlayer-196.json')).filter(a => testnet.has(a)), []);
});

test('the ABIs have the functions Elpida calls, and every deployed contract has one', () => {
  const has = { PQAccount: ['execute', 'nonce', 'publicKey'], PQAccountFactory: ['createAccount', 'accountAddress', 'implementation', 'passport'], PQPassport: ['tokenOf', 'addTag'], ElpidaPQGuardian: ['pause', 'pauseAsBackup', 'nonce', 'ML_DSA_VERIFIER'], ElpidaPQFairLaunch: ['open', 'isRound', 'isLaunchpad', 'PASSPORT'], ElpidaPQRound: ['deposit', 'finalize', 'claim', 'refund', 'maxSpend', 'failed'] };
  for (const [name, fns] of Object.entries(has)) { const i = new Interface(read(`abi/${name}.json`)); for (const f of fns) assert.ok(i.getFunction(f), `${name}.${f}`); }
  for (const chain of [196, 1952]) for (const [k, a] of Object.entries(read(`xlayer-${chain}.json`).elpida)) if (a) { assert.ok(ABIS.includes(k)); assert.ok(existsSync(new URL(`../config/pq/abi/${k}.json`, import.meta.url)), k); }
});

test('a record for another chain, a missing field, a bad address or half a core is refused', () => {
  const good = read('xlayer-1952.json');
  assert.throws(() => pqConfig(good, 196), /chain 1952, not 196/);
  const missing = clone(good); delete missing.elpida.ElpidaPQFairLaunch; assert.throws(() => pqConfig(missing, 1952), /no elpida\.ElpidaPQFairLaunch/);
  const unversioned = clone(good); delete unversioned.version; assert.throws(() => pqConfig(unversioned, 1952), /no version/);
  const bad = clone(good); bad.core.PQPassport = '0x1234'; assert.throws(() => pqConfig(bad, 1952), /address/);
  const half = clone(good); half.core.PQPassport = null; assert.throws(() => pqConfig(half, 1952), /only part of the core/);
});

test('the chain check passes an undeployed file and fails an address without code', async () => {
  const provider = { getNetwork: async () => ({ chainId: 196n }), getCode: async () => '0x' };
  assert.ok((await checkOnChain(read('xlayer-196.json'), provider, n => read(`abi/${n}.json`))).every(c => c.ok));
  const c = read('xlayer-196.json'); c.elpida.ElpidaPQFairLaunch = '0x31be0a38327A6b58910b6673d0271e38c997c960';
  c.core.PQPassport = '0x0aC7faA0Bdc9D7398A0419159c6cA672F90F976D';
  const fair = { ...provider, call: async () => '0x' + '0'.repeat(63) + '1', resolveName: async n => n };
  assert.ok((await checkOnChain(c, fair, n => read(`abi/${n}.json`))).some(x => !x.ok && x.check === 'fair launch uses the same passport'), 'a fair launch bound to another passport is caught');
  c.core.PQPassport = null; c.elpida.ElpidaPQFairLaunch = null; c.elpida.ElpidaPQGuardian = null; c.core.PQAccountImpl = '0x31be0a38327A6b58910b6673d0271e38c997c960';
  assert.deepEqual((await checkOnChain(c, provider, () => [])).filter(x => !x.ok).map(x => x.check), ['PQAccountImpl has code']);
});
