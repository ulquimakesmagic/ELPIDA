// Quantum Mode on Elpida's real V2.3 launchpad: a post-quantum account (pq-one's PQAccount) launches, is the creator
// vault and takes its fees out, and the post-quantum guardian stops launches. Local chain; the precompile is a stand-in.
import test from 'node:test';
import assert from 'node:assert/strict';
import { Contract, Interface, Wallet, ZeroAddress, encodeBytes32String, id, parseEther } from 'ethers';
import { v2Fixture, launchV2, trade, parse, v4Art, mined, revertsWith, errorSelector, LAUNCH_FEE } from './helpers/v2-fixture.mjs';
import { pqFixture } from './helpers/pq-fixture.mjs';

const erc20 = new Interface(['function approve(address,uint256)', 'function transfer(address,uint256)']);
const FIRST_BUY = parseEther('0.2');

async function setup(t) { const f = await v2Fixture(t, { v23: true }); return { f, pq: await pqFixture(f) }; }

/** The call Quantum Mode signs: the account launches, buys first and is its own creator vault. */
function launchCall(f, account, { asset = ZeroAddress, firstBuy = FIRST_BUY, symbol = 'QNTM' } = {}) {
  return { target: f.factory.target, value: LAUNCH_FEE + (asset === ZeroAddress ? firstBuy : 0n), data: f.factory.interface.encodeFunctionData('launch', ['Quantum', symbol, asset, 125, firstBuy, 0n, account.address, '', false]) };
}
function launched(f, receipt, account, quote = null) {
  const [ev] = parse(f.factory, receipt, 'Launched');
  return { ev, quote, reward: account.address, token: new Contract(ev.args.token, v4Art('ElpidaV2Token').abi, f.signers[0]) };
}

test('a post-quantum account launches, holds its first buy, and moves its creator fees with a signature', async t => {
  const { f, pq } = await setup(t), a = await pq.account('creator');
  assert.notEqual(await pq.passport.tokenOf(a.address), 0n, 'the account holds a passport');
  const call = launchCall(f, a), l = launched(f, await a.execute([call], call.value), a), info = await f.hook.launchOf(l.token.target);
  assert.equal(info.creatorVault, a.address); assert.equal(l.ev.args[0], a.address, 'the creator of record is the account, not the relayer');
  assert.ok(l.ev.args.bought > 0n); assert.equal(await l.token.balanceOf(a.address), l.ev.args.bought); assert.equal(await l.token.balanceOf(pq.relayer.address), 0n);
  assert.equal(await f.provider.getBalance(a.address), 0n, 'the launch used exactly what was sent');

  await f.advance(61); await trade(f, l, { buy: true, amount: parseEther('0.5') });
  const [owed] = await f.hook.ledgers(l.token.target), fee = owed[0], to = Wallet.createRandom().address;
  assert.ok(fee > 0n);
  const withdraw = { target: f.hook.target, value: 0n, data: f.hook.interface.encodeFunctionData('withdrawFees', [l.token.target]) };
  const receipt = await a.execute([withdraw, { target: to, value: fee, data: '0x' }]);
  assert.equal(parse(f.hook, receipt, 'FeePayoutFailed').length, 0, 'a contract vault can be paid');
  assert.equal(await f.provider.getBalance(to), fee, 'withdrawn and sent on in one signed batch'); assert.equal(await f.provider.getBalance(a.address), 0n);
});

test('a USDC launch approves and launches in one signed batch', async t => {
  const { f, pq } = await setup(t), a = await pq.account('usdc'), firstBuy = 200n * f.usdcUnit;
  await mined(f.usdc.transfer(a.address, firstBuy));
  const l = launched(f, await a.execute([{ target: f.usdc.target, value: 0n, data: erc20.encodeFunctionData('approve', [f.factory.target, firstBuy]) }, launchCall(f, a, { asset: f.usdc.target, firstBuy })], LAUNCH_FEE), a, f.usdc);
  assert.equal(await l.token.balanceOf(a.address), l.ev.args.bought); assert.equal(await f.usdc.balanceOf(a.address), 0n);
  assert.equal(await f.usdc.allowance(a.address, f.factory.target), 0n, 'nothing stays approved');
});

test('a launch signature works once, for one account, chain, batch and deadline', async t => {
  const { f, pq } = await setup(t), a = await pq.account('a'), b = await pq.account('b'), bad = errorSelector(a.contract, 'BadSignature');
  const call = launchCall(f, a), v = call.value, good = await a.sign([call]);
  for (const [why, s] of [
    ['another chain', await a.sign([call], { chainId: 1952n })], ['another account', await a.sign([call], { account: b.address })],
    ['a future nonce', await a.sign([call], { nonce: 1n })], ['another key', await a.sign([call], { key: b.pk })],
    ['changed calls', { ...good, calls: [{ ...call, value: call.value - 1n }] }], ['a longer deadline', { ...good, deadline: good.deadline + 1 }],
    ['an added call', { ...good, calls: [call, { target: pq.relayer.address, value: 0n, data: '0x' }] }],
  ]) await revertsWith(a.contract.execute.staticCall(s.calls, s.deadline, s.sig, { value: v }), bad).catch(e => assert.fail(`${why}: ${e.message}`));
  await revertsWith(b.contract.execute.staticCall(good.calls, good.deadline, good.sig, { value: v }), bad);
  await a.send(good, v);
  await revertsWith(a.contract.execute.staticCall(good.calls, good.deadline, good.sig, { value: v }), bad);
  const late = await a.sign([launchCall(f, a, { symbol: 'LATE' })]);
  await f.advance(601);
  await revertsWith(a.contract.execute.staticCall(late.calls, late.deadline, late.sig, { value: v }), errorSelector(a.contract, 'Expired'));
});

test('a launch that fails keeps its nonce, so the same signature still works until its deadline', async t => {
  const { f, pq } = await setup(t), a = await pq.account('retry'), call = launchCall(f, a), signed = await a.sign([call]);
  await mined(f.factory.connect(f.owner).pauseLaunches());
  await revertsWith(a.contract.execute.staticCall(signed.calls, signed.deadline, signed.sig, { value: call.value }), 'launches paused');
  assert.equal(await a.contract.nonce(), 0n);
  await mined(f.factory.connect(f.owner).resumeLaunches());
  await a.send(signed, call.value); assert.equal(await a.contract.nonce(), 1n);
});

test('the post-quantum guardian stops new launches only, and cannot resume them', async t => {
  const { f, pq } = await setup(t), g = await pq.guardian('guardian', f.addresses[4]), bad = errorSelector(g.contract, 'BadSignature');
  const l = await launchV2(f), call = await g.sign(f.factory.target);
  await revertsWith(g.contract.pause.staticCall(...call), 'owner/guardian only');
  await mined(f.factory.connect(f.owner).setGuardian(g.address));
  for (const as of [{ chainId: 1952n }, { guardian: f.addresses[1] }, { factory: f.hook.target }, { nonce: 1n }]) await revertsWith(g.contract.pause.staticCall(...(await g.sign(f.factory.target, as))), bad);

  await g.pause(call); assert.equal(await f.factory.launchesPaused(), true);
  await revertsWith(f.factory.launch.staticCall('No', 'NO', ZeroAddress, 125, 0n, 0n, f.addresses[0], '', false, { value: LAUNCH_FEE }), 'launches paused');
  await f.advance(61); await trade(f, l, { buy: true, amount: parseEther('0.3') });
  assert.equal(parse(f.hook, await mined(f.hook.withdrawFees(l.token.target)), 'FeesWithdrawn').length, 3, 'trades and fee payouts go on');

  await revertsWith(f.factory.connect(f.signers[4]).resumeLaunches.staticCall(), 'owner only');
  assert.ok(!g.contract.interface.fragments.some(x => x.type === 'function' && /resume/i.test(x.name)));
  await mined(f.factory.connect(f.owner).resumeLaunches());
  await revertsWith(g.contract.pause.staticCall(...call), bad); assert.equal(await f.factory.launchesPaused(), false, 'an old signature cannot stop launches again');
  await revertsWith(g.contract.connect(f.signers[1]).pauseAsBackup.staticCall(f.factory.target), errorSelector(g.contract, 'OnlyBackup'));
  await mined(g.contract.connect(f.signers[4]).pauseAsBackup(f.factory.target)); assert.equal(await f.factory.launchesPaused(), true);
});

// The handover names this tag ELPIDA_CREATOR, but the passport takes only letters, digits, spaces, dots and hyphens.
test('the creator badge needs a listed tag writer, and its tag has no underscore', async t => {
  const { pq } = await setup(t), a = await pq.account('badge'), tag = encodeBytes32String('Elpida creator'), as = pq.passport.connect(pq.relayer);
  await revertsWith(as.addTag.staticCall(a.address, tag), errorSelector(pq.passport, 'OnlyTagWriter'));
  await revertsWith(as.setTagWriter.staticCall(pq.relayer.address, true), errorSelector(pq.passport, 'OnlyAdmin'));
  await mined(pq.passport.setTagWriter(pq.relayer.address, true));
  for (const bad of [encodeBytes32String('ELPIDA_CREATOR'), id('ELPIDA_CREATOR')]) await revertsWith(as.addTag.staticCall(a.address, bad), errorSelector(pq.passport, 'BadTag'));
  await mined(as.addTag(a.address, tag));
  assert.deepEqual([...(await pq.passport.tagsOf(a.address))], [tag]); assert.equal(await pq.passport.hasTag(a.address, tag), true);
  await revertsWith(as.addTag.staticCall(pq.relayer.address, tag), errorSelector(pq.passport, 'NoPassport'));
});
