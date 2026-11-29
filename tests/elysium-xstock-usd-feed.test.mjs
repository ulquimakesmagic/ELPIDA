import test from 'node:test';
import assert from 'node:assert/strict';
import { AbiCoder, Contract, getCreateAddress, id, parseEther, toBeHex } from 'ethers';
import { launchV2, mined, parse, TEST_URI, trade, v2Fixture, v4Art } from './helpers/v2-fixture.mjs';

const FEED_ID = '0x000a37a55df2ef907d8fa06af6632bc16da58a62b68be2e1994efaa037a0918a';
const ALIAS_OFFSET = 0x1111000000000000000000000000000000001111n;
const ENVELOPE = '0xabcd';
const MULTIPLIER = parseEther('1.0017');
const SHARE_RATIO = parseEther('1.002');
const ANSWER = parseEther('150.3');

test('the Elysium stock feed authenticates and prices a wrapped share for a V2.3 launch and trades', async t => {
  const f = await v2Fixture(t, { v23: true, requireMetadata: true });
  const verifier = await f.deploy(v4Art('MockXStockStreamsVerifier'));
  const inbox = await f.deploy(v4Art('MockElysiumInbox'));
  const mock = v4Art('MockXStockWrapper');
  const underlying = await f.deploy(mock, f.addresses[0], MULTIPLIER, parseEther('1'));
  const wrapper = await f.deploy(mock, underlying.target, 0, SHARE_RATIO);
  const nonce = await f.provider.getTransactionCount(f.addresses[0]);
  const receiver = getCreateAddress({ from: f.addresses[0], nonce: nonce + 1 });
  const publisher = await f.deploy(v4Art('ElpidaXStockUsdPublisher'), verifier.target, inbox.target,
    wrapper.target, underlying.target, FEED_ID, receiver);
  const feed = await f.deploy(v4Art('ElpidaElysiumXStockUsdFeed'), publisher.target, f.stock.target, 'wNVDAx / USD');
  assert.equal(feed.target, receiver);
  assert.equal(await feed.token(), f.stock.target);
  assert.equal(await feed.description(), 'wNVDAx / USD');
  assert.equal(await feed.decimals(), 18n);
  await assert.rejects(feed.latestRoundData(), /InvalidRound/);

  const now = await f.now();
  const pricedAt = now - 20;
  const setReport = overrides => {
    const report = {
      feedId: FEED_ID, validFrom: now - 8, observations: now - 5, expires: now + 3600,
      lastUpdate: BigInt(pricedAt) * 10n ** 9n + 321n, price: parseEther('150'), marketStatus: 2,
      multiplier: MULTIPLIER, newMultiplier: parseEther('1.005'), activation: now + 1600,
      tokenizedPrice: parseEther('160'), ...overrides,
    };
    const data = AbiCoder.defaultAbiCoder().encode(
      ['bytes32', 'uint32', 'uint32', 'uint192', 'uint192', 'uint32', 'uint64', 'int192', 'uint32', 'int192', 'int192', 'uint32', 'int192'],
      [report.feedId, report.validFrom, report.observations, 0, 0, report.expires, report.lastUpdate, report.price,
        report.marketStatus, report.multiplier, report.newMultiplier, report.activation, report.tokenizedPrice],
    );
    return mined(verifier.setReport(ENVELOPE, data));
  };

  await setReport();
  const feeArgs = [0, 120_000, 10_000_000];
  const relay = publisher.connect(f.signers[1]).relay;
  await assert.rejects(relay.staticCall('0x1234', ...feeArgs), /unverified report/);
  const fee = parseEther('0.001');
  const receipt = await mined(relay(ENVELOPE, ...feeArgs, { value: fee }));
  const [ticket] = parse(inbox, receipt, 'Retryable');
  const [queued] = parse(publisher, receipt, 'RoundQueued');
  const validUntil = now + 700;
  const round = [now - 5, pricedAt, validUntil, ANSWER];
  assert.deepEqual([...queued.args], [BigInt(now - 5), 1n, BigInt(pricedAt), BigInt(validUntil), ANSWER]);
  assert.deepEqual([...ticket.args], [publisher.target, feed.target, 0n, 0n, f.addresses[1], f.addresses[1],
    120_000n, 10_000_000n, feed.interface.encodeFunctionData('receiveRound', [round]), fee]);

  const alias = toBeHex(BigInt.asUintN(160, BigInt(publisher.target) + ALIAS_OFFSET), 20);
  assert.equal((await feed.aliasedPublisher()).toLowerCase(), alias);
  const reader = new Contract(feed.target, feed.interface, f.provider);
  await assert.rejects(reader.receiveRound.staticCall(round, { from: publisher.target }), /UnauthorizedPublisher/);
  await f.provider.send('hardhat_impersonateAccount', [alias]);
  await f.provider.send('hardhat_setBalance', [alias, '0x100000000000000000']);
  const delivery = await f.provider.send('eth_sendTransaction', [{ from: alias, to: receiver, data: ticket.args.data }]);
  assert.equal((await f.provider.getTransactionReceipt(delivery)).status, 1);
  assert.deepEqual([...(await feed.latestRoundData())], [BigInt(now - 5), ANSWER, BigInt(pricedAt), BigInt(pricedAt), BigInt(now - 5)]);
  await assert.rejects(reader.receiveRound.staticCall(round, { from: alias }), /EarlierRound/);
  await assert.rejects(reader.receiveRound.staticCall([now - 4, pricedAt - 1, validUntil, ANSWER], { from: alias }), /EarlierRound/);
  await assert.rejects(reader.receiveRound.staticCall([now - 4, pricedAt, pricedAt + 901, ANSWER], { from: alias }), /InvalidRound/);

  await mined(f.factory.connect(f.owner).approvePricedQuote(f.stock.target, feed.target, 900));
  const virtualQuote = (parseEther('25000') * 10n ** 18n + ANSWER - 1n) / ANSWER;
  assert.equal(await f.factory.quoteVirtual(f.stock.target), virtualQuote);
  const launch = await launchV2(f, { pair: 'stock', firstBuy: parseEther('0.1'), uri: TEST_URI });
  assert.ok(launch.bought > 0n);
  assert.equal(launch.asset, f.stock.target);
  await trade(f, launch, { buy: true, amount: parseEther('0.02') });
  const tokens = await launch.token.balanceOf(f.addresses[1]);
  const stockBefore = await f.stock.balanceOf(f.addresses[1]);
  assert.ok(tokens > 0n);
  await trade(f, launch, { buy: false, amount: tokens });
  assert.ok(await f.stock.balanceOf(f.addresses[1]) > stockBefore);

  for (const bad of [
    { feedId: '0x' + '11'.repeat(32) }, { marketStatus: 1 }, { price: -1 }, { expires: now - 1 },
    { validFrom: now + 10 }, { lastUpdate: 0 }, { lastUpdate: BigInt(now - 4) * 10n ** 9n },
    { observations: now + 300 }, { multiplier: MULTIPLIER + 1n }, { newMultiplier: 0 },
    { activation: now + 600 }, { activation: now - 1 }, { lastUpdate: BigInt(now - 901) * 10n ** 9n },
  ]) {
    await setReport(bad);
    await assert.rejects(relay.staticCall(ENVELOPE, ...feeArgs), /InvalidReport/);
  }
  await mined(verifier.setReport(ENVELOPE, '0x0102'));
  await assert.rejects(relay.staticCall(ENVELOPE, ...feeArgs), /InvalidReport/);
  await f.advance(700);
  await assert.rejects(feed.latestRoundData(), /InvalidRound/);
  await assert.rejects(f.factory.quoteVirtual(f.stock.target), error => error.data === id('InvalidRound()').slice(0, 10));
});
