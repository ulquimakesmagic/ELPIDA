// pq-one's real account factory and guardian on the V2 fixture's local chain. Only the precompile is a stand-in
// (tests/fixtures/pq/MockMlDsa.sol), so these tests cover what a signature is bound to, not the ML-DSA maths: pq-one's
// own tests and its testnet runs cover that.
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { AbiCoder, Contract, concat, id, keccak256, toUtf8Bytes, zeroPadBytes } from 'ethers';
import { mined } from './v2-fixture.mjs';

const json = p => JSON.parse(readFileSync(new URL(`../../${p}`, import.meta.url), 'utf8'));
export const VECTORS = json('tests/fixtures/pq/digests.json');
const coder = AbiCoder.defaultAbiCoder();
const CALLS = 'tuple(address target,uint256 value,bytes data)[]';
export const callsHash = calls => keccak256(coder.encode([CALLS], [calls]));

/** abi.encode(typeHash, ...fields in the order of the type string), as pq-one's PQDigests does. */
export function encodeDigest(type, values) {
  const { typeString } = VECTORS.types[type];
  const fields = typeString.slice(typeString.indexOf('(') + 1, -1).split(',').map(f => f.split(' '));
  return coder.encode(['bytes32', ...fields.map(f => f[0])], [id(typeString), ...fields.map(([, k]) => {
    if (values[k] === undefined) throw new Error(`${type} needs ${k}`);
    return values[k];
  })]);
}
export const digestOf = (type, values) => keccak256(encodeDigest(type, values));

/** A made-up public key of the right length; it has no private half. */
export const fakeKey = label => concat(Array.from({ length: 61 }, (_, i) => keccak256(toUtf8Bytes(`test key ${label} ${i}`))));
export const fakeSign = (pk, digest) => zeroPadBytes(keccak256(concat([pk, digest])), 3309);

function mockMlDsa() {
  const solc = createRequire(import.meta.url)('solc-0.8.26'), content = readFileSync(new URL('../fixtures/pq/MockMlDsa.sol', import.meta.url), 'utf8');
  const out = JSON.parse(solc.compile(JSON.stringify({ language: 'Solidity', sources: { M: { content } }, settings: { evmVersion: 'cancun', outputSelection: { '*': { '*': ['evm.bytecode.object'] } } } })));
  return '0x' + out.contracts.M.MockMlDsa.evm.bytecode.object;
}

/** Adds the PQ contracts to a V2 fixture. Signer 3 is the relayer: it pays gas and has no say over anything. */
export async function pqFixture(f) {
  const code = json('tests/fixtures/pq/contracts.json'), abi = n => json(`config/pq/abi/${n}.json`);
  const verifier = await f.deploy({ abi: [], bytecode: mockMlDsa() });
  const factory = await f.deploy({ abi: abi('PQAccountFactory'), bytecode: code.PQAccountFactory }, verifier.target, verifier.target, f.addresses[0]);
  const passport = new Contract(await factory.passport(), abi('PQPassport'), f.signers[0]);
  const relayer = f.signers[3], chainId = (await f.provider.getNetwork()).chainId;
  const account = async label => {
    const pk = fakeKey(label), pkHash = keccak256(pk), slhRecoveryPk = id(`recovery ${label}`);
    await mined(factory.connect(relayer).createAccount(pk, slhRecoveryPk, fakeSign(pk, digestOf('register', { chainId, factory: factory.target, pkHash, slhRecoveryPk }))));
    const contract = new Contract(await factory.accountAddress(pkHash, slhRecoveryPk), abi('PQAccount'), relayer);
    /** Signs a batch. `as` overrides signed fields, to build signatures that must fail. */
    const sign = async (calls, { key = pk, ...as } = {}) => {
      const deadline = as.deadline ?? (await f.now()) + 600;
      return { calls, deadline, sig: fakeSign(key, digestOf('execute', { account: contract.target, chainId, nonce: await contract.nonce(), deadline, callsHash: callsHash(calls), ...as })) };
    };
    const send = ({ calls, deadline, sig }, value = 0n) => mined(contract.execute(calls, deadline, sig, { value }));
    return { pk, pkHash, contract, address: contract.target, sign, send, execute: async (calls, value) => send(await sign(calls), value) };
  };
  const guardian = async (label, backup) => {
    const pk = fakeKey(label), contract = await f.deploy({ abi: abi('ElpidaPQGuardian'), bytecode: code.ElpidaPQGuardian }, pk, backup, verifier.target);
    const sign = async (target, as = {}) => {
      const deadline = as.deadline ?? (await f.now()) + 600;
      return [target, deadline, fakeSign(pk, digestOf('guardianPause', { guardian: contract.target, chainId, factory: target, nonce: await contract.nonce(), deadline, ...as }))];
    };
    return { contract, address: contract.target, sign, pause: args => mined(contract.connect(relayer).pause(...args)) };
  };
  return { factory, passport, relayer, chainId, account, guardian };
}
