// A real tokenized stock (Ondo NVDAon on BNB Chain, 4 Dec 2026) showed "No price" and "a test stand-in for an Ondo
// stock" on its token page, although its feed was fresh: the listing's stock record carried no price or time, and the
// copy was written for test stocks only. A real stock now carries its feed reading and window; test stocks are unchanged.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { StockPrices } from '../apps/api/stock-prices.mjs';
import { testStockStatus } from '../apps/web/test-stock.mjs';
import { stockCheck } from '../apps/web/token-insights.mjs';

const NOW = 1_796_400_000, QUOTE = '0xa9ee28c80f960b889dfbd1902055218cba016f75', FEED = '0x53DB384005805165665FE3AE8C4dC09B3e453Be0';

async function decorated(updatedAt) {
  const sp = new StockPrices({ networks: ['bnb-mainnet'], now: () => NOW, providerFor: () => ({}),
    listFor: () => ({ stocks: [{ symbol: 'NVDAon', address: QUOTE, feed: FEED, maxAge: 345_600, feedDecimals: 8 }] }) });
  sp.read = async () => ({ price: 137.84, updatedAt, maxAge: 345_600, feed: FEED, source: 'NVDAon feed' });
  await sp.refs.refresh([{ network: 'bnb-mainnet', quote: QUOTE }]);
  return sp.decorate('bnb-mainnet', { pair: 'token', quoteAddress: QUOTE, quoteSymbol: 'NVDAon' });
}

test('a real stock carries its feed price, time and window', async () => {
  const t = await decorated(NOW - 3600);
  assert.equal(t.pair, 'xstock');
  assert.equal(t.stock.real, true);
  assert.equal(t.stock.price, 137.84);
  assert.equal(t.stock.updatedAt, NOW - 3600);
  assert.equal(t.stock.maxAge, 345_600);
});

test('a fresh real stock is usable; its own window applies, not the two-day test window', async () => {
  const fresh = await decorated(NOW - 3600);
  assert.equal(testStockStatus(fresh.stock, NOW).status, 'fresh');
  const weekend = await decorated(NOW - 3 * 86_400);
  assert.equal(testStockStatus(weekend.stock, NOW).status, 'fresh', 'three days old is inside the 4-day window');
  assert.equal(testStockStatus({ price: 100, updatedAt: NOW - 3 * 86_400 }, NOW).status, 'stale', 'a test stock keeps the two-day window');
});

test('a real stock whose feed cannot be read still says there is no price', async () => {
  const sp = new StockPrices({ networks: ['bnb-mainnet'], now: () => NOW, providerFor: () => ({}), listFor: () => ({ stocks: [{ symbol: 'NVDAon', address: QUOTE, feed: FEED }] }) });
  const t = sp.decorate('bnb-mainnet', { pair: 'token', quoteAddress: QUOTE });
  assert.equal(testStockStatus(t.stock, NOW).status, 'outage');
});

test('the safety line names a real stock as a tokenized stock, and a test stock as a stand-in', async () => {
  const real = stockCheck({ ...(await decorated(NOW - 3600)), quoteSymbol: 'NVDAon' }, NOW);
  assert.equal(real.ok, true);
  assert.match(real.text, /tokenized stock/);
  assert.doesNotMatch(real.text, /test stand-in/);
  const test = stockCheck({ quoteSymbol: 'tNVDAon', stock: { provider: 'ondo-test', price: 100, updatedAt: NOW - 60 } }, NOW);
  assert.match(test.text, /test stand-in/);
});
