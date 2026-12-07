// The low-cap factory's configurable launch fee (7 December 2026): chosen at deployment (0 = off), paid in the native coin or
// the chain's dollar straight to the treasury, changeable later by the treasury only. Local chain only.
import test from 'node:test';
import assert from 'node:assert/strict';
import { parseEther } from 'ethers';
import { lowCapFixture, launchLowCap, v4Art, parse, mined, ETH_USD } from './helpers/lowcap-fixture.mjs';

const revertsWith = async (promise, text) => assert.rejects(promise, error => new RegExp(text).test(`${error.message} ${error.reason ?? ''} ${error.shortMessage ?? ''}`), text);
const FEE_NATIVE = parseEther('10') / ETH_USD; // $10 at $2,500 per ETH: 0.004

test('a $10 fee is quoted in the native coin and in the chain\'s dollar, and the cap is $1,000', async t => {
  const f = await lowCapFixture(t, { launchFeeUsd: 10 });
  assert.equal(await f.factory.launchFeeUsd(), 10n);
  assert.equal(await f.factory.launchFee(), FEE_NATIVE, '$10 at $2,500 per ETH');
  assert.equal(await f.factory.MAX_LAUNCH_FEE_USD(), 1_000n);
  const make = fee => f.deploy(v4Art('ElpidaLowCapFactory'), f.treasury, 3_000, 30_000, false, fee);
  assert.equal(await (await make(1_000)).launchFeeUsd(), 1_000n);
  await assert.rejects(make(1_001), /launch fee/);
});

test('a native launch pays the fee to the treasury on top of the first buy, and the factory keeps nothing', async t => {
  const f = await lowCapFixture(t, { launchFeeUsd: 10 });
  const before = await f.provider.getBalance(f.treasury);
  const l = await launchLowCap(f, { firstBuy: parseEther('0.01'), extra: FEE_NATIVE });
  assert.equal(await f.provider.getBalance(f.treasury) - before, FEE_NATIVE, 'exactly the fee reaches the treasury');
  assert.equal(await f.provider.getBalance(f.factory.target), 0n);
  assert.equal(await f.provider.getBalance(f.hook.target), 0n);
  assert.ok(l.bought > 0n, 'the first buy still went into the pool');
  const [paid] = parse(f.factory, l.receipt, 'LaunchFeePaid');
  assert.equal(paid.args.amount, FEE_NATIVE); assert.equal(paid.args.asset, '0x0000000000000000000000000000000000000000');
  assert.equal(paid.args.payer, await f.signers[0].getAddress());
});

test('a short payment reverts, and an overpayment is refunded', async t => {
  const f = await lowCapFixture(t, { launchFeeUsd: 10 });
  await revertsWith(launchLowCap(f), 'fee quote moved');
  await revertsWith(launchLowCap(f, { extra: FEE_NATIVE - 1n }), 'fee quote moved');
  await revertsWith(launchLowCap(f, { firstBuy: parseEther('0.01'), extra: FEE_NATIVE - 1n }), 'fee quote moved');
  assert.equal(await f.factory.launches(), 0n);
  const signer = f.signers[1], address = await signer.getAddress(), before = await f.provider.getBalance(address), treasury = await f.provider.getBalance(f.treasury);
  const l = await launchLowCap(f, { signer, extra: FEE_NATIVE + parseEther('1') });
  const gas = l.receipt.gasUsed * l.receipt.gasPrice;
  assert.equal(before - await f.provider.getBalance(address), FEE_NATIVE + gas, 'only the fee and gas were spent');
  assert.equal(await f.provider.getBalance(f.treasury) - treasury, FEE_NATIVE);
  assert.equal(await f.provider.getBalance(f.factory.target), 0n, 'the refund left nothing behind');
});

test('the fee can be paid in the chain\'s dollar: $10 of USDC to the treasury, and the native value is only the first buy', async t => {
  const f = await lowCapFixture(t, { launchFeeUsd: 10 });
  const ten = 10n * 10n ** 6n, before = await f.usdc.balanceOf(f.treasury), eth = await f.provider.getBalance(f.treasury);
  const l = await launchLowCap(f, { inUsdc: true, approveUsdc: ten, firstBuy: parseEther('0.01') });
  assert.equal(await f.usdc.balanceOf(f.treasury) - before, ten);
  assert.equal(await f.provider.getBalance(f.treasury), eth, 'no native fee on top');
  assert.ok(l.bought > 0n);
  const [paid] = parse(f.factory, l.receipt, 'LaunchFeePaid');
  assert.equal(paid.args.asset, f.usdc.target); assert.equal(paid.args.amount, ten);
  await revertsWith(launchLowCap(f, { inUsdc: true, extra: 1n, symbol: 'TWO' }), 'value');
  await revertsWith(launchLowCap(f, { inUsdc: true, symbol: 'THREE' }), 'revert');
});

test('a stale oracle stops the fee being quoted or charged', async t => {
  const f = await lowCapFixture(t, { launchFeeUsd: 10 });
  await f.advance(2 * 86400);
  await revertsWith(f.factory.launchFee(), 'revert');
  await revertsWith(launchLowCap(f, { extra: FEE_NATIVE }), 'revert');
});

test('only the treasury changes the fee, up to $1,000, and 0 turns it off', async t => {
  const f = await lowCapFixture(t, { launchFeeUsd: 10 });
  await revertsWith(f.factory.connect(f.signers[1]).setLaunchFeeUsd(5), 'owner only');
  await revertsWith(f.factory.connect(f.owner).setLaunchFeeUsd(1_001), 'launch fee');
  const receipt = await mined(f.factory.connect(f.owner).setLaunchFeeUsd(25));
  assert.equal(parse(f.factory, receipt, 'LaunchFeeUsdSet')[0].args.usd, 25n);
  assert.equal(await f.factory.launchFee(), FEE_NATIVE * 5n / 2n, '$25');
  await mined(f.factory.connect(f.owner).setLaunchFeeUsd(0));
  assert.equal(await f.factory.launchFee(), 0n);
  const treasury = await f.provider.getBalance(f.treasury);
  await launchLowCap(f);
  assert.equal(await f.provider.getBalance(f.treasury), treasury, 'off again: a launch is free');
  await revertsWith(launchLowCap(f, { inUsdc: true, symbol: 'OFF' }), 'no launch fee');
});

test('a factory deployed with the fee off charges nothing, takes no USDC fee, and the owner can turn a fee on later', async t => {
  const f = await lowCapFixture(t);
  assert.equal(await f.factory.launchFeeUsd(), 0n); assert.equal(await f.factory.launchFee(), 0n);
  await revertsWith(launchLowCap(f, { inUsdc: true }), 'no launch fee');
  await mined(f.factory.connect(f.owner).setLaunchFeeUsd(10));
  await revertsWith(launchLowCap(f, { symbol: 'LATE' }), 'fee quote moved');
  const l = await launchLowCap(f, { symbol: 'LATE', extra: FEE_NATIVE });
  assert.equal(parse(f.factory, l.receipt, 'LaunchFeePaid').length, 1);
});
