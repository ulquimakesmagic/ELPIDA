// Position alerts (Malik, 22 Dec 2026: "add option to alert when a trade hits +25%, +50% or custom percentage either in
// profit or loss so they can also keep track of positions to get alerted").
import test from 'node:test';
import assert from 'node:assert/strict';
import { BotStore } from '../apps/bots/core/store.mjs';
import { WalletService } from '../apps/bots/core/wallets.mjs';
import { CodeGuard } from '../apps/bots/core/auth.mjs';
import { BotEngine } from '../apps/bots/core/engine.mjs';
import { alertReached, parseAlertLevel } from '../apps/bots/core/alerts.mjs';

const KEY = Buffer.alloc(32, 6), TREASURY = '0x' + 'f'.repeat(40), OUTSIDE = '0x04f23F6510664a154a54dB920C910f9116C37777';
const BNB = { key: 'bnb-mainnet', name: 'BNB Chain', kind: 'evm', mainnet: true, chainId: 56, explorer: 'https://x.example', nativeCurrency: { symbol: 'BNB', decimals: 18 }, v2: { shared: { treasury: TREASURY } } };
const E18 = 10n ** 18n;

function harness() {
  const t = 1_000_000_000_000;
  const store = new BotStore(':memory:', { now: () => t }), wallets = new WalletService({ store, masterKey: KEY }), codes = new CodeGuard({ store, masterKey: KEY, now: () => t });
  const calls = [], sent = [], delivered = [];
  const state = { price: 10n ** 15n, held: 3n * E18 };
  const engine = new BotEngine({ store, wallets, codes, networks: [BNB], providerFor: n => ({ key: n.key, getBalance: async () => E18 }), now: () => t, eventsPerMinute: 1000, market: async () => [], publishMetadata: async () => 'ipfs://x' });
  engine.tokenTools = { findToken: async () => { throw new Error('not Elpida'); }, tokenBalance: async () => state.held };
  engine.anyTokenTools = {
    lookup: async () => [],
    evmToken: async (p, a) => ({ address: a, symbol: 'FOMO', name: 'Fomo', decimals: 18 }),
    evmQuote: async a => { calls.push(['evmQuote', a]); return { out: a.amountIn * state.price / E18 }; },
    evmTrade: async a => { calls.push(['evmTrade', a]); return { hash: '0x' + 'a'.repeat(64), out: 0n }; },
  };
  engine.deliver = async (id, m) => { delivered.push([id, m.text]); };
  const io = { send: async m => { sent.push(m); return {}; }, deleteIncoming: async () => {} };
  const say = async (type, extra) => { await engine.handle({ userId: 'tg:1', platform: 'telegram', account: '@m', type, ...extra }, io); return sent.at(-1); };
  return { store, engine, sent, calls, delivered, say, state };
}
const data = m => (m?.buttons ?? []).flat().map(b => b.data).filter(Boolean);
/** Data for a card's button: its id is in the card's Refresh button. */
const on = (m, key, v = null) => `${key}:${data(m).find(d => d.startsWith('xr:')).split(':')[1]}${v == null ? '' : `:${v}`}`;

test('levels: up at or above the move, down at or below it; custom levels are parsed with their sign', () => {
  assert.ok(alertReached(2500, 100n, 125n) && !alertReached(2500, 100n, 124n));
  assert.ok(alertReached(-5000, 100n, 50n) && !alertReached(-5000, 100n, 51n));
  assert.equal(parseAlertLevel('+30'), 3000);
  assert.equal(parseAlertLevel('30%'), 3000);
  assert.equal(parseAlertLevel('-15'), -1500);
  assert.equal(parseAlertLevel('- 7.5'), -750);
  assert.throws(() => parseAlertLevel('-100'), /down from 0\.01% to 99%/);
  assert.throws(() => parseAlertLevel('0'));
  assert.throws(() => parseAlertLevel('soon'), /percent/);
});

test('an alert set from the token card fires once when the position is up 25%, and sells nothing', async () => {
  const h = harness();
  let m = await h.say('text', { text: OUTSIDE });
  m = await h.say('button', { data: on(m, 'xa') });
  assert.match(m.text, /Alert for \[\$FOMO\]\(\S+?\)/);
  assert.match(m.text, /Nothing is sold/);
  m = await h.say('button', { data: data(m).find(d => /^al:\w+:2500$/.test(d)) });
  assert.match(m.text, /Alert set: you'll be alerted when your \[\$FOMO\]\(\S+?\) is up 25% from now \(worth about 0\.003 BNB today\)/);
  assert.equal(h.store.alerts('tg:1').length, 1);

  await h.engine.alertsTick();
  assert.equal(h.delivered.length, 0, 'not yet');
  h.state.price = 125n * 10n ** 13n;
  await h.engine.alertsTick();
  assert.equal(h.delivered.length, 1);
  assert.match(h.delivered[0][1], /\[\$FOMO\]\(\S+?\) is up 25%\*\* since you set your \+25% alert/);
  assert.match(h.delivered[0][1], /about 0\.00375 BNB now\. It was about 0\.003 BNB then/);
  assert.ok(!h.calls.some(c => c[0] === 'evmTrade'), 'an alert never trades');
  await h.engine.alertsTick();
  assert.equal(h.delivered.length, 1, 'once');
  assert.equal(h.store.alerts('tg:1').length, 0);
});

test('a custom loss alert, the alerts list and removing one', async () => {
  const h = harness();
  let m = await h.say('text', { text: OUTSIDE });
  const card = on(m, 'xa').split(':')[1];
  m = await h.say('button', { data: `al:${card}:x` });
  assert.match(m.text, /\+30\*\* for up 30%, \*\*-15\*\* for down 15%/);
  m = await h.say('text', { text: '-15' });
  assert.match(m.text, /is down 15% from now/);
  await h.say('button', { data: `al:${card}:5000` });
  m = await h.say('command', { command: 'alerts' });
  assert.match(m.text, /1\. \[\$FOMO\]\(\S+?\) \(BNB Chain\) at -15%/);
  assert.match(m.text, /2\. \[\$FOMO\]\(\S+?\) \(BNB Chain\) at \+50%/);
  h.state.price = 85n * 10n ** 13n;
  await h.engine.alertsTick();
  assert.match(h.delivered[0][1], /\[\$FOMO\]\(\S+?\) is down 15%/);
  m = await h.say('button', { data: 'alerts' });
  const remove = data(m).find(d => d.startsWith('alx:'));
  m = await h.say('button', { data: remove });
  assert.match(h.sent.at(-2).text, /Removed your \+50% alert/);
  assert.match(m.text, /no alerts/);
});

test('alerts need a position, and an alert is dropped when the wallet no longer holds the token', async () => {
  const h = harness();
  let m = await h.say('text', { text: OUTSIDE });
  const card = on(m, 'xa').split(':')[1];
  await h.say('button', { data: `al:${card}:-2500` });
  h.state.held = 0n;
  await h.engine.alertsTick();
  assert.match(h.delivered[0][1], /was removed: the wallet no longer holds it/);
  m = await h.say('button', { data: `al:${card}:2500` });
  assert.match(m.text, /holds no \$FOMO/);
  assert.equal(h.store.alerts('tg:1').length, 0);
});
