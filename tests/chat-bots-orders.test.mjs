// Take profit, stop loss and trailing stop orders in the bot (Malik, 21 Dec 2026: "for trades add trailing stop
// loss/take profits"), and the 0.45% bot fee on Elpida's own tokens ("elpida tokens in bot only trade with a 0.45% fee").
import test from 'node:test';
import assert from 'node:assert/strict';
import { BotStore } from '../apps/bots/core/store.mjs';
import { WalletService } from '../apps/bots/core/wallets.mjs';
import { CodeGuard } from '../apps/bots/core/auth.mjs';
import { BotEngine } from '../apps/bots/core/engine.mjs';
import { triggered, triggerPrice } from '../apps/bots/core/orders.mjs';

const KEY = Buffer.alloc(32, 5), TREASURY = '0x' + 'f'.repeat(40), OUTSIDE = '0x04f23F6510664a154a54dB920C910f9116C37777';
const BNB = { key: 'bnb-mainnet', name: 'BNB Chain', kind: 'evm', mainnet: true, chainId: 56, explorer: 'https://x.example', nativeCurrency: { symbol: 'BNB', decimals: 18 }, v2: { shared: { treasury: TREASURY } } };
const E18 = 10n ** 18n;

function harness() {
  let t = 1_000_000_000_000;
  const store = new BotStore(':memory:', { now: () => t }), wallets = new WalletService({ store, masterKey: KEY }), codes = new CodeGuard({ store, masterKey: KEY, now: () => t });
  const calls = [], sent = [], delivered = [];
  const state = { price: 10n ** 15n, held: 3n * E18 };   // BNB per whole token
  const engine = new BotEngine({ store, wallets, codes, networks: [BNB], providerFor: n => ({ key: n.key, getBalance: async () => E18 }), now: () => t, eventsPerMinute: 1000, market: async () => [], publishMetadata: async () => 'ipfs://x' });
  engine.tokenTools = { findToken: async () => { throw new Error('not Elpida'); }, tokenBalance: async () => state.held };
  engine.anyTokenTools = {
    lookup: async () => [],
    evmToken: async (p, a) => ({ address: a, symbol: 'FOMO', name: 'Fomo', decimals: 18 }),
    evmQuote: async a => { calls.push(['evmQuote', a]); return { out: a.amountIn * state.price / E18 }; },
    evmTrade: async a => { calls.push(['evmTrade', a]); state.held -= a.amountIn; return { hash: '0x' + 'a'.repeat(64), out: a.amountIn * state.price / E18 }; },
  };
  engine.deliver = async (id, m) => { delivered.push([id, m.text]); };
  const io = { send: async m => { sent.push(m); return {}; }, deleteIncoming: async () => {} };
  const say = async (type, extra) => { await engine.handle({ userId: 'tg:1', platform: 'telegram', account: '@m', type, ...extra }, io); return sent.at(-1); };
  return { store, engine, sent, calls, delivered, say, state };
}
const data = m => (m?.buttons ?? []).flat().map(b => b.data).filter(Boolean);

test('levels: take profit above, stop loss below, trailing stop below the highest price', () => {
  assert.ok(triggered('tp', 5000, 100n, 100n, 150n) && !triggered('tp', 5000, 100n, 100n, 149n));
  assert.ok(triggered('sl', 2000, 100n, 100n, 80n) && !triggered('sl', 2000, 100n, 100n, 81n));
  assert.ok(triggered('trail', 1000, 100n, 200n, 180n) && !triggered('trail', 1000, 100n, 200n, 181n));
  assert.equal(triggerPrice('trail', 1000, 100n, 200n), 180n);
});

test('a take profit is set from the token card, waits, then sells by itself and tells the user', async () => {
  const h = harness();
  let m = await h.say('text', { text: OUTSIDE });
  m = await h.say('button', { data: data(m).find(d => d.startsWith('xo:')) });
  assert.match(m.text, /Orders for \$FOMO/);
  m = await h.say('button', { data: data(m).find(d => /^oc:\w+:tp:5000$/.test(d)) });
  m = await h.say('button', { data: data(m).find(d => d.endsWith(':100')) });
  assert.match(m.text, /Review your take profit/);
  assert.match(m.text, /worth about 0\.003 BNB/);
  assert.match(m.text, /let the bot make this sale by itself/);
  m = await h.say('button', { data: data(m).find(d => d.startsWith('ok:')) });
  assert.match(m.text, /Take profit set on \$FOMO: sells 100% at \+50%/);
  assert.equal(h.store.orders('tg:1').length, 1);

  await h.engine.ordersTick();
  assert.ok(!h.calls.some(c => c[0] === 'evmTrade'), 'not yet');
  h.state.price = 15n * 10n ** 14n;        // +50%
  await h.engine.ordersTick();
  const sale = h.calls.find(c => c[0] === 'evmTrade')[1];
  assert.equal(sale.side, 'sell'); assert.equal(sale.amountIn, 3n * E18);
  assert.equal(sale.fee.bps, 100, 'the usual 1% on an outside token'); assert.equal(sale.fee.receiver, TREASURY);
  assert.deepEqual(sale.fee.parts.map(x => x.bps), [85, 15], 'with the seller\'s cashback share split off to the rewards wallet');
  assert.ok(h.delivered.some(([, t]) => /take profit on \$FOMO was reached/.test(t)));
  assert.equal(h.store.orders('tg:1').length, 0);
  assert.equal(h.store.orders('tg:1', 'done').length, 1);
  await h.engine.ordersTick();
  assert.equal(h.calls.filter(c => c[0] === 'evmTrade').length, 1, 'it fires once');
});

test('a trailing stop follows the high and sells half on the fall; selling everything cancels the other orders', async () => {
  const h = harness();
  let m = await h.say('text', { text: OUTSIDE });
  const card = data(m).find(d => d.startsWith('xo:')).split(':')[1];
  const set = async (kind, bps, share) => { await h.say('button', { data: `os:${card}:${kind}:${bps}:${share}` }); const r = h.sent.at(-1); await h.say('button', { data: data(r).find(d => d.startsWith('ok:')) }); };
  await set('trail', 1000, 50);
  await set('sl', 3000, 100);
  h.state.price = 2n * 10n ** 15n; await h.engine.ordersTick();      // new high
  h.state.price = 19n * 10n ** 14n; await h.engine.ordersTick();     // -5% from the high: nothing
  assert.ok(!h.calls.some(c => c[0] === 'evmTrade'));
  h.state.price = 18n * 10n ** 14n; await h.engine.ordersTick();     // -10% from the high
  assert.equal(h.calls.find(c => c[0] === 'evmTrade')[1].amountIn, 15n * 10n ** 17n, 'half');
  assert.equal(h.store.orders('tg:1').length, 1, 'the stop loss stays: half is still held');
  h.state.price = 6n * 10n ** 14n; await h.engine.ordersTick();      // the stop loss (-30% from 0.001)
  assert.equal(h.calls.filter(c => c[0] === 'evmTrade').length, 2);
  assert.equal(h.store.orders('tg:1').length, 0);
});

test('orders can be listed and cancelled, and a wallet that sold everything elsewhere cancels them', async () => {
  const h = harness();
  let m = await h.say('text', { text: OUTSIDE });
  const card = data(m).find(d => d.startsWith('xo:')).split(':')[1];
  await h.say('button', { data: `os:${card}:sl:2000:100` }); await h.say('button', { data: data(h.sent.at(-1)).find(d => d.startsWith('ok:')) });
  await h.say('button', { data: `os:${card}:tp:2500:100` }); await h.say('button', { data: data(h.sent.at(-1)).find(d => d.startsWith('ok:')) });
  m = await h.say('command', { command: 'orders' });
  assert.match(m.text, /1\. Stop loss -20% on \$FOMO/); assert.match(m.text, /2\. Take profit \+25%/);
  m = await h.say('button', { data: data(m).find(d => d.startsWith('ox:')) });
  assert.equal(h.store.orders('tg:1').length, 1);
  await assert.rejects(h.engine.orderButton('ox', String(h.store.orders('tg:1')[0].id), { userId: 'tg:2' }, { send: async () => {} }), /not yours/);
  h.state.held = 0n; await h.engine.ordersTick();
  assert.equal(h.store.orders('tg:1').length, 0);
  assert.ok(h.delivered.some(([, t]) => /no longer holds it/.test(t)));
});
