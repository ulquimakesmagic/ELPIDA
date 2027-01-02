// The messages that post-quantum keys sign (pq-one's digest vectors). Elpida's site, relayer and bot must build exactly
// these bytes, or X Layer refuses the signature.
import test from 'node:test';
import assert from 'node:assert/strict';
import { AbiCoder, id, keccak256 } from 'ethers';
import { VECTORS, callsHash, digestOf, encodeDigest } from './helpers/pq-fixture.mjs';

const valuesOf = c => (c.type === 'execute' ? { ...c.inputs, callsHash: callsHash(c.inputs.calls) } : c.inputs);

test('every digest vector is reproduced from its type string, byte for byte', () => {
  for (const [name, t] of Object.entries(VECTORS.types)) assert.equal(id(t.typeString), t.typeHash, name);
  for (const c of VECTORS.cases) {
    assert.equal(encodeDigest(c.type, valuesOf(c)), c.encoded, c.name);
    assert.equal(keccak256(c.encoded), c.digest, c.name);
  }
  assert.deepEqual([...new Set(VECTORS.cases.map(c => c.type))].sort(), Object.keys(VECTORS.types).sort(), 'every type has a vector');
});

test('every message names its chain and the contract that checks it, and every field changes the digest', () => {
  const contractField = { register: 'factory', execute: 'account', cheque: 'account', erc1271: 'account', recover: 'account', guardianPause: 'guardian', fairLaunchIntent: 'round', resolve: 'market', receipt: 'escrow' };
  for (const c of VECTORS.cases) {
    const values = valuesOf(c), [, head, tail] = VECTORS.types[c.type].typeString.match(/\((.*?),(.*?)[,)]/);
    assert.deepEqual([head, tail].map(x => x.split(' ')[1]).sort(), ['chainId', contractField[c.type]].sort(), c.name);
    const fields = VECTORS.types[c.type].typeString.match(/\((.*)\)/)[1].split(',').map(x => x.split(' '));
    for (const [type, k] of fields) {
      const word = BigInt(values[k]), other = word === 0n ? 1n : word - 1n, [v] = AbiCoder.defaultAbiCoder().decode([type], AbiCoder.defaultAbiCoder().encode(['uint256'], [other]));
      assert.notEqual(digestOf(c.type, { ...values, [k]: v }), c.digest, `${c.name}.${k}`);
    }
  }
});

test('the same message on testnet and mainnet has two different digests', () => {
  const get = n => VECTORS.cases.find(c => c.name === n);
  for (const [main, testnet] of [['register.mainnet', 'register.testnet'], ['execute.sendOkb', 'execute.testnet']]) assert.notEqual(get(main).digest, get(testnet).digest);
});
