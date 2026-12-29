// The card's wallet screen, trading from several wallets, and profiles (Malik, 26 Dec 2026).
import test from 'node:test';
import assert from 'node:assert/strict';
import { BotStore } from '../apps/bots/core/store.mjs';
import { WalletService } from '../apps/bots/core/wallets.mjs';
import { CodeGuard } from '../apps/bots/core/auth.mjs';
import { BotEngine } from '../apps/bots/core/engine.mjs';

const KEY = Buffer.alloc(32, 7), E18 = 10n ** 18n, TOKEN = '0x04f23F6510664a154a54dB920C910f9116C37777';
const NET = { key: 'bnb-mainnet', name: 'BNB Chain', kind: 'evm', mainnet: true, explorer: 'https://bscscan.com', nativeCurrency: { symbol: 'BNB', decimals: 18 }, v2: { shared: { treasury: '0x' + 'f'.repeat(40) } } };

function harness() {
  const t = 1_000_000_000_000, held = new Map(), coin = new Map();
  const store = new BotStore(':memory:', { now: () => t }), wallets = new WalletService({ store, masterKey: KEY }), codes = new CodeGuard({ store, masterKey: KEY, now: () => t }), sent = [], trades = [];
  const provider = { getBalance: async a => coin.get(a) ?? 10n * E18, getFeeData: async () => ({ maxFeePerGas: 1n }) };
  const engine = new BotEngine({ store, wallets, codes, networks: [NET], providerFor: () => provider, solanaConnection: () => ({}), now: () => t, eventsPerMinute: 1000, market: async () => [], publishMetadata: async () => 'ipfs://x' });
  engine.nativeUsd = async () => 500;
  engine.tokenTools = { findToken: async () => { throw new Error('no'); }, tokenBalance: async (p, token, a) => held.get(a) ?? 0n };
  const row = () => [{ chain: 'bnb-mainnet', symbol: 'PEPE', name: 'Pepe', priceUsd: 2, mcap: 2e6, liquidityUsd: 5e4, volume24Usd: 1234, url: null }];
  engine.anyTokenTools = { lookup: async () => row(), price: async () => row(), details: async () => ({}), evmToken: async (p, a) => ({ address: a, symbol: 'PEPE', name: 'Pepe', decimals: 18 }),
    evmQuote: async ({ amountIn }) => ({ out: amountIn * 1000n }),
    evmTrade: async ({ side, amountIn, signer }) => {
      const a = await signer.getAddress(); trades.push({ side, amountIn, wallet: a });
      if (a === engine.failOn) throw new Error('reverted');
      held.set(a, side === 'buy' ? (held.get(a) ?? 0n) + amountIn * 1000n : (held.get(a) ?? 0n) - amountIn);
      return { hash: '0x' + 'a'.repeat(64), out: side === 'buy' ? amountIn * 1000n : amountIn / 1000n };
    } };
  engine.creditRewards = () => {}; engine.showPnl = async (u, io) => io.send({ text: 'pnl' });
  const io = { send: async m => { sent.push(m); return {}; }, sendMedia: async () => ({}), deleteIncoming: async () => {} };
  const say = async (type, extra) => { await engine.handle({ userId: 'tg:1', platform: 'telegram', account: '@m', type, ...extra }, io); return sent.at(-1); };
  wallets.ensureDefaults('tg:1', 'telegram');
  const extra = [wallets.generate('tg:1', 'evm', 'Fomo'), wallets.generate('tg:1', 'evm', 'Third')];
  return { engine, store, wallets, sent, say, trades, held, coin, extra, main: wallets.defaultWallet('tg:1', 'evm') };
}
const data = m => (m?.buttons ?? []).flat().map(b => b.data).filter(Boolean);
/** Data for a card's button: its id is in the card's Refresh button. */
const on = (m, key, v = null) => `${key}:${data(m).find(d => d.startsWith('xr:')).split(':')[1]}${v == null ? '' : `:${v}`}`;
const pressOn = (h, m, key, v) => h.say('button', { data: on(m, key, v) });
const labels = m => (m?.buttons ?? []).flat().map(b => b.label);
const press = (h, m, re) => h.say('button', { data: data(m).find(d => re.test(d)) });

test('the card has the active profile and its wallets; with nothing picked a buy runs from the default wallet as before', async () => {
  const h = harness();
  let m = await h.say('text', { text: TOKEN });
  assert.ok(labels(m).includes('Active: Main')); assert.ok(labels(m).includes('Wallet (1)'));
  assert.match(m.text, /^\{e:wallets\}\(3\) · \{e:bnb\} 30/m, 'all three wallets in Main');
  m = await pressOn(h, m, 'xb', '0.1');
  assert.match(m.text, /Review your buy\*\*/); assert.match(m.text, new RegExp(`Wallet: Main EVM`));
});

test('several wallets: split the total, or the same amount from each; one that fails does not stop the others', async () => {
  const h = harness();
  let card = await h.say('text', { text: TOKEN });
  let m = await press(h, card, /^wc:/);
  assert.match(m.text, /Choose which wallets you'd like to trade with/); assert.match(m.text, /1\/3\*\* wallets selected/);
  m = await press(h, m, /^wc:\w+:a$/);
  assert.match(m.text, /3\/3\*\* wallets selected/); assert.match(m.text, /Spend type: \*\*Split the total/); assert.match(m.text, /Deployable \(selected\): \*\*30 BNB/);
  card = await h.say('text', { text: TOKEN });
  assert.ok(labels(card).includes('Wallets (3)'));
  m = await pressOn(h, card, 'xb', '0.1');
  assert.match(m.text, /Review your buy from 3 wallets/); assert.match(m.text, /Spend 0\.0333/); assert.match(m.text, /0\.1 BNB in all|0\.0999/);
  h.engine.failOn = h.extra[1].address;
  m = await press(h, m, /^ok:/);
  assert.equal(h.trades.length, 3); assert.ok(h.trades.every(t => t.amountIn === E18 / 10n / 3n), 'the amount split three ways');
  assert.match(m.text, /Bought from 2 of 3 wallets/); assert.match(m.text, /Third: reverted/);
  // Same amount each.
  h.engine.failOn = null;
  m = await press(h, await h.say('text', { text: TOKEN }), /^wc:/); m = await press(h, m, /^wc:\w+:s$/);
  assert.match(m.text, /Spend type: \*\*Same amount each/); assert.match(m.text, /A 1 BNB buy spends 1 BNB from each, 3 BNB in all/);
  m = await pressOn(h, await h.say('text', { text: TOKEN }), 'xb', '0.1');
  assert.match(m.text, /Spend 0\.1 BNB from each, 0\.3 BNB in all/);
  await press(h, m, /^ok:/);
  assert.ok(h.trades.slice(3).every(t => t.amountIn === E18 / 10n));
  // A wallet without enough is left out of the review.
  h.coin.set(h.extra[0].address, 0n);
  m = await pressOn(h, await h.say('text', { text: TOKEN }), 'xb', '0.1');
  assert.match(m.text, /from 2 wallets/); assert.match(m.text, /Left out: Fomo: has 0 BNB/);
});

test('a sale from several wallets sells the same share of each holding', async () => {
  const h = harness();
  h.held.set(h.main.address, 100n * E18); h.held.set(h.extra[0].address, 40n * E18);
  h.store.recordTrade({ userId: 'tg:1', network: 'bnb-mainnet', token: TOKEN, wallet: h.main.address, side: 'buy', native: E18, tokens: 140n * E18, tx: '0x1', usd: 100 });
  let m = await press(h, await h.say('text', { text: TOKEN }), /^wc:/); await press(h, m, /^wc:\w+:a$/);
  m = await pressOn(h, await h.say('text', { text: TOKEN }), 'xs', '50');
  assert.match(m.text, /Review your sell from 2 wallets/); assert.match(m.text, /Left out: Third: holds no \$PEPE/);
  await press(h, m, /^ok:/);
  assert.deepEqual(h.trades.map(t => t.amountIn), [50n * E18, 20n * E18]);
});

test('profiles: make one, give it wallets, trade from it; Main holds every wallet and cannot be removed', async () => {
  const h = harness();
  let m = await h.say('command', { command: 'profiles' });
  assert.match(m.text, /1\. \*\*Main\*\* \{e:check\} · 4 wallets/);
  assert.ok(!data(m).includes('prf:del:main'));
  m = await press(h, m, /^prf:new$/);
  m = await h.say('text', { text: 'Fomo set' });
  assert.match(m.text, /Made \*\*Fomo set\*\*/);
  const id = data(m).find(d => d.startsWith('prf:use:')).split(':')[2];
  m = await h.say('button', { data: `prf:w:${id}:${h.extra[0].id}` });
  assert.match(m.text, /1 of \d+ wallets in this profile/);
  m = await h.say('button', { data: `prf:use:${id}` });
  assert.match(m.text, /Trading with \*\*Fomo set\*\* now/);
  const card = await h.say('text', { text: TOKEN });
  assert.ok(labels(card).includes('Active: Fomo set'));
  assert.match(card.text, /^\{e:bnb\} 10/m, 'only the profile\'s wallet is counted');
  m = await pressOn(h, card, 'xb', '0.1');
  assert.match(m.text, /Wallet: Fomo /, 'the profile\'s wallet trades');
  await h.say('button', { data: `prf:del:${id}` });
  assert.equal(h.engine.activeProfile('tg:1').id, 'main', 'removing the active profile goes back to Main');
  m = await h.say('command', { command: 'profiles' });
  for (let i = 0; i < 9; i++) { await h.say('button', { data: 'prf:new' }); await h.say('text', { text: `P${i}` }); }
  m = await h.say('button', { data: 'prf:new' });
  assert.match(m.text, /up to 10 profiles/);
});

test('positions are separate per profile: a profile shows what its wallets bought; Main shows them all', async () => {
  const h = harness();
  h.held.set(h.extra[0].address, 50n * E18);
  h.store.recordTrade({ userId: 'tg:1', network: 'bnb-mainnet', token: TOKEN, wallet: h.extra[0].address, side: 'buy', native: E18 / 10n, tokens: 50n * E18, tx: '0x1', usd: 50 });
  await h.say('button', { data: 'prf:new' }); let m = await h.say('text', { text: 'Clean' });
  const id = data(m).find(d => d.startsWith('prf:use:')).split(':')[2];
  await h.say('button', { data: `prf:w:${id}:${h.extra[1].id}` }); await h.say('button', { data: `prf:use:${id}` });
  m = await h.say('text', { text: TOKEN });
  assert.doesNotMatch(m.text, /Your position/, 'the Fomo wallet\'s buy is not this profile\'s');
  assert.match((await h.say('command', { command: 'trades' })).text, /no trades here yet/);
  await h.say('button', { data: 'prf:use:main' });
  m = await h.say('text', { text: TOKEN });
  assert.match(m.text, /Your position/); assert.match(m.text, /50 \$PEPE/);
});
