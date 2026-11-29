import test from 'node:test';
import assert from 'node:assert/strict';
import { AbiCoder, getCreateAddress, keccak256, parseEther } from 'ethers';
import { mined, parse, v2Fixture, v4Art } from './helpers/v2-fixture.mjs';

const STATUS_AGE = 1800;
const PRICE_AGE = 4 * 86400;
const encode = AbiCoder.defaultAbiCoder();
const addr = address => encode.encode(['address'], [address]);
const roundTypes = ['uint80', 'int256', 'uint256', 'uint256', 'uint80', 'uint256'];

test('NVDAon delivery authenticates CCIP and independently expires market prices and issuer status', async t => {
  const f = await v2Fixture(t, { v23: true });
  const ccip = await f.deploy(v4Art('MockNvdaonCcipRouter'));
  const underlying = await f.deploy(v4Art('MockUsdFeed'), 150n * 10n ** 8n);
  const shares = await f.deploy(v4Art('MockSharesOracle'));
  await mined(shares.set(f.stock.target, parseEther('1.002'), false));
  const adapter = await f.deploy(v4Art('ElpidaOndoStockFeed'), underlying.target, shares.target, f.stock.target, 'NVDAon / USD');
  const nonce = await f.provider.getTransactionCount(f.addresses[0]);
  const predicted = getCreateAddress({ from: f.addresses[0], nonce: nonce + 1 });
  const pub = await f.deploy(v4Art('ElpidaNvdaonUsdPublisher'), adapter.target, ccip.target, 999, predicted, 180_000);
  const feed = await f.deploy(v4Art('ElpidaHyperevmNvdaonUsdFeed'), f.stock.target, ccip.target, 56, pub.target, STATUS_AGE);
  const feedError = name => error => error?.data === feed.interface.getError(name).selector;
  assert.equal(feed.target, predicted);
  assert.ok(await feed.supportsInterface(feed.interface.getFunction('ccipReceive').selector));
  assert.equal(await feed.decimals(), 8n);
  await assert.rejects(feed.latestRoundData(), /PriceUnavailable/);

  const fee = await pub.quoteFee();
  const payer = pub.connect(f.signers[1]);
  await assert.rejects(payer.relay.staticCall({ value: fee - 1n }), /FeeExceedsValue/);
  const send = async () => {
    const receipt = await mined(payer.relay({ value: fee + 1n }));
    const [sent] = parse(ccip, receipt, 'Sent');
    const [queued] = parse(pub, receipt, 'ObservationSent');
    assert.equal(sent.args.receiver, addr(feed.target));
    assert.equal(sent.args.sender, pub.target);
    assert.equal(sent.args.selector, 999n);
    assert.equal(keccak256(sent.args.data), queued.args.messageId);
    assert.equal(await f.provider.getBalance(pub.target), 0n);
    return { messageId: queued.args.messageId, sourceChainSelector: 56, sender: addr(pub.target), data: sent.args.data, destTokenAmounts: [] };
  };

  const first = await send();
  await assert.rejects(payer.relay.staticCall({ value: fee }), /AlreadySent/);
  await assert.rejects(feed.ccipReceive.staticCall(first), /UnauthorizedDelivery/);
  const deliver = ccip.deliver;
  for (const wrong of [{ sourceChainSelector: 1 }, { sender: addr(f.addresses[1]) }]) {
    await assert.rejects(deliver.staticCall(feed.target, { ...first, ...wrong }), feedError('UnauthorizedDelivery'));
  }
  await assert.rejects(deliver.staticCall(feed.target, { ...first, destTokenAmounts: [[f.stock.target, 1]] }), feedError('InvalidObservation'));
  await mined(deliver(feed.target, first));
  const [idBefore, price, , priceUpdatedAt] = await feed.latestRoundData();
  assert.equal(price, 15_030_000_000n);
  await assert.rejects(deliver.staticCall(feed.target, first), feedError('EarlierObservation'));

  const quote = f.factory.connect(f.owner);
  await mined(quote.approvePricedQuote(f.stock.target, feed.target, PRICE_AGE));
  assert.ok(await quote.quoteVirtual(f.stock.target) > 0n);
  await mined(shares.set(f.stock.target, parseEther('1.002'), true));
  await mined(deliver(feed.target, await send()));
  assert.ok(await feed.paused());
  await assert.rejects(quote.quoteVirtual(f.stock.target), feedError('PriceUnavailable'));

  await mined(shares.set(f.stock.target, parseEther('1.004'), false));
  const renewed = await send();
  await mined(deliver(feed.target, renewed));
  const [idAfter, adjusted, , stillOriginal] = await feed.latestRoundData();
  assert.equal(idAfter, idBefore);
  assert.equal(adjusted, 15_060_000_000n);
  assert.equal(stillOriginal, priceUpdatedAt);

  const invalidAge = encode.encode(roundTypes, [2, adjusted, priceUpdatedAt, priceUpdatedAt, 2, await f.now() + 90]);
  await assert.rejects(deliver.staticCall(feed.target, { ...renewed, data: invalidAge }), feedError('InvalidObservation'));
  await f.advance(STATUS_AGE + 1);
  await assert.rejects(feed.latestRoundData(), /PriceUnavailable/);
  await assert.rejects(deliver.staticCall(feed.target, first), feedError('EarlierObservation'));

  await f.advance(PRICE_AGE - STATUS_AGE + 10);
  await assert.rejects(pub.quoteFee(), /InvalidPrice/);
  const bad = encode.encode(roundTypes, [idBefore, adjusted, priceUpdatedAt, priceUpdatedAt, idBefore, await f.now()]);
  await assert.rejects(deliver.staticCall(feed.target, { ...renewed, data: bad }), feedError('InvalidObservation'));
});
