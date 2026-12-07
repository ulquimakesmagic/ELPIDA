// 7 December 2026: Elysium's $3K launchpad is wired from the operator panel, since Safe{Wallet} does not list Elysium.
// The panel signs the committed batch at the Safe's current nonce; a fake Elysium node stands in for the chain here.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { AbiCoder, Interface, Wallet, ZeroAddress, keccak256 } from 'ethers';
import { createAdminSafeWiring, WIRING_IDS } from '../apps/api/admin-safe-wiring.mjs';

const SAFE = '0x99654F654450F0e070Bf62ee2566005b69d54428', MULTISEND = '0xA83c336B20401Af773B6219BA5027174338D1836';
const FACTORY = '0x942b76041a3D603c14Dae1799834B42222Bd0b8E', HOOK = '0xc8F68119F2ad91947AB8f2cA15c9559c7804A8cc';
const FEED = '0x29f0D2A8F2DD5B2dF872222f10bE35D6B27aFD71', USDC = '0xb47c4C8F73F009CC0C0d3f92B388d13E293F0B65', GUARDIAN = '0xAb2D14A5860F8A1f87981Edc0D79B7ff5D586eAB';
const OWNERS = ['0x1e994ec9ae8fa989598fff02a601845118b016c5', '0x97f1b036d26dddfd60906bf54e70e39f6be6c16b', '0xa74c0f944ca4fedfad966bd0531d81333db7ba79'];
const safeI = new Interface(['function getOwners() view returns (address[])', 'function getThreshold() view returns (uint256)', 'function nonce() view returns (uint256)',
  'function getTransactionHash(address,uint256,bytes,uint8,uint256,uint256,uint256,address,address,uint256) view returns (bytes32)']);
const factoryI = new Interface(['function treasury() view returns (address)', 'function hook() view returns (address)', 'function usdFeed() view returns (address)',
  'function feeUsdc() view returns (address)', 'function maxPriceAge() view returns (uint256)', 'function approvedQuotes(address) view returns (uint256)',
  'function guardian() view returns (address)', 'function dailyLaunchCap() view returns (uint256)']);
const MULTISEND_CODE = '0xmultisend';

/** A fake Elysium node: the Safe at `nonce`, the $3K factory wired or not. Its getTransactionHash uses the real EIP-712 hash. */
function fakeElysium({ nonce = 3n, wired = false, multiSendCode } = {}) {
  const { TypedDataEncoder } = awaitEthers;
  const answer = (iface, name, values) => iface.encodeFunctionResult(name, values);
  return {
    getNetwork: async () => ({ chainId: 99901n }),
    getCode: async () => multiSendCode,
    call: async ({ to, data }) => {
      if (to.toLowerCase() === SAFE.toLowerCase()) {
        const t = safeI.parseTransaction({ data });
        if (t.name === 'getOwners') return answer(safeI, t.name, [OWNERS]);
        if (t.name === 'getThreshold') return answer(safeI, t.name, [2n]);
        if (t.name === 'nonce') return answer(safeI, t.name, [nonce]);
        const [txTo, value, txData, operation, safeTxGas, baseGas, gasPrice, gasToken, refundReceiver, n] = t.args;
        const hash = TypedDataEncoder.hash({ chainId: 99901, verifyingContract: SAFE }, TYPES, { to: txTo, value, data: txData, operation, safeTxGas, baseGas, gasPrice, gasToken, refundReceiver, nonce: n });
        return answer(safeI, t.name, [hash]);
      }
      if (to.toLowerCase() === FACTORY.toLowerCase()) {
        const t = factoryI.parseTransaction({ data });
        const v = { treasury: SAFE, hook: wired ? HOOK : ZeroAddress, usdFeed: wired ? FEED : ZeroAddress, feeUsdc: wired ? USDC : ZeroAddress,
          maxPriceAge: wired ? 86400n : 0n, approvedQuotes: wired ? 3333333334n : 0n, guardian: wired ? GUARDIAN : ZeroAddress, dailyLaunchCap: 0n }[t.name];
        return answer(factoryI, t.name, [v]);
      }
      throw new Error(`unexpected call to ${to}`);
    },
  };
}
const TYPES = { SafeTx: [
  { name: 'to', type: 'address' }, { name: 'value', type: 'uint256' }, { name: 'data', type: 'bytes' }, { name: 'operation', type: 'uint8' },
  { name: 'safeTxGas', type: 'uint256' }, { name: 'baseGas', type: 'uint256' }, { name: 'gasPrice', type: 'uint256' }, { name: 'gasToken', type: 'address' },
  { name: 'refundReceiver', type: 'address' }, { name: 'nonce', type: 'uint256' }] };
const awaitEthers = await import('ethers');

test('the committed Elysium $3K batch wires exactly the deployed factory, hook, feed, USDC and guardian', () => {
  const batch = JSON.parse(readFileSync(new URL('../deployments/elysium-mainnet-lowcap-safe-batch.json', import.meta.url), 'utf8'));
  const writes = new Interface(['function setHook(address)', 'function configureUsdPricing(address,uint256,address)', 'function approveQuote(address,uint256)', 'function setGuardian(address)']);
  assert.equal(batch.chainId, '99901');
  assert.ok(batch.transactions.every(t => t.to === FACTORY && t.value === '0'));
  const calls = batch.transactions.map(t => writes.parseTransaction({ data: t.data })).map(c => [c.name, ...c.args.map(String)]);
  assert.deepEqual(calls, [['setHook', HOOK], ['configureUsdPricing', FEED, '86400', USDC], ['approveQuote', USDC, '3333333334'], ['setGuardian', GUARDIAN]]);
  assert.deepEqual(WIRING_IDS, ['v23', 'lowcap']);
});

test('the panel offers the $3K wiring at the Safe\'s current nonce, refuses other signatures, and sees it executed once wired', async () => {
  const multiSendCode = '0x' + 'ab'.repeat(4), pin = keccak256(multiSendCode), admins = OWNERS.slice(0, 2);
  const wiring = (o = {}) => createAdminSafeWiring({ provider: fakeElysium({ multiSendCode, ...o }), adminAddresses: admins, multiSendCode: pin });

  const pending = await wiring().status(OWNERS[0], 'lowcap');
  assert.equal(pending.state, 'pending'); assert.equal(pending.factory, FACTORY);
  assert.equal(pending.calls.length, 4); assert.match(pending.calls[0], /\$3K hook/);
  assert.equal(pending.typedData.message.nonce, '3', 'signed at the Safe\'s current nonce');
  assert.equal(pending.typedData.message.to.toLowerCase(), MULTISEND.toLowerCase()); assert.equal(pending.typedData.message.operation, '1');
  const { TypedDataEncoder } = awaitEthers, { domain, message } = pending.typedData;
  assert.equal(pending.hash, TypedDataEncoder.hash(domain, TYPES, message));
  assert.notEqual((await wiring({ nonce: 4n }).status(OWNERS[0], 'lowcap')).hash, pending.hash, 'a new nonce is a new transaction to sign');

  const stranger = Wallet.createRandom();
  await assert.rejects(wiring().sign(OWNERS[0], stranger.signingKey.sign(pending.hash).serialized, 'lowcap'), { status: 400 }, 'only the owner\'s own signature');
  await assert.rejects(wiring().sign(OWNERS[0], '0x01', 'lowcap'), { status: 400 });
  await assert.rejects(wiring().prepare(OWNERS[0], 'lowcap'), { status: 409 }, 'nothing runs before both owners sign');
  await assert.rejects(wiring().status(OWNERS[2], 'lowcap'), { status: 403 }, 'the third owner is not a panel signer');
  await assert.rejects(wiring().status(OWNERS[0], 'other'), { status: 400 });
  await assert.rejects(createAdminSafeWiring({ provider: fakeElysium({ multiSendCode }), adminAddresses: admins }).status(OWNERS[0], 'lowcap'), { status: 409 }, 'MultiSend with other code is refused');

  const done = await wiring({ wired: true }).status(OWNERS[0], 'lowcap');
  assert.equal(done.state, 'executed'); assert.equal(done.typedData, undefined);
  assert.ok(done.owners.every(o => !o.signed));
});
