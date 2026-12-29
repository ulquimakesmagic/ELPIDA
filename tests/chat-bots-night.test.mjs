// Night fixes (Malik, 22 Dec 2026): "refresh is quite slow/jerky", "can the native sell buttons all fall on a line", and
// a trade runs from "any wallet with available balance" (he chose the whole trade, not only its fees).
import test from 'node:test';
import assert from 'node:assert/strict';
import { BotStore } from '../apps/bots/core/store.mjs';
import { WalletService } from '../apps/bots/core/wallets.mjs';
import { CodeGuard } from '../apps/bots/core/auth.mjs';
import { BotEngine } from '../apps/bots/core/engine.mjs';

const KEY = Buffer.alloc(32, 3), TREASURY = '0x' + 'f'.repeat(40), OUTSIDE = '0x04f23F6510664a154a54dB920C910f9116C37777';
const BNB = { key: 'bnb-mainnet', name: 'BNB Chain', kind: 'evm', mainnet: true, chainId: 56, explorer: 'https://x.example', nativeCurrency: { symbol: 'BNB', decimals: 18 }, v2: { shared: { treasury: TREASURY } } };
const E18 = 10n ** 18n;

function harness({ lookupMs = 0 } = {}) {
  const store = new BotStore(':memory:'), wallets = new WalletService({ store, masterKey: KEY }), codes = new CodeGuard({ store, masterKey: KEY });
  const coins = new Map(), tokens = new Map(), sent = [];
  const engine = new BotEngine({ store, wallets, codes, networks: [BNB], providerFor: () => ({ getBalance: async a => coins.get(a) ?? 0n }), eventsPerMinute: 1000, market: async () => [], publishMetadata: async () => 'x' });
  engine.tokenTools = { findToken: async () => { throw new Error('not Elpida'); }, tokenBalance: async (p, t, a) => tokens.get(a) ?? 0n };
  let lookups = 0;
  engine.anyTokenTools = {
    lookup: async () => { lookups++; await new Promise(r => setTimeout(r, lookupMs)); return [{ chain: 'bnb-mainnet', symbol: 'FOMO', name: 'Fomo', priceUsd: 1, mcap: 5e6, liquidityUsd: 1e5, url: null }]; },
    evmToken: async (p, a) => ({ address: a, symbol: 'FOMO', name: 'Fomo', decimals: 18 }),
    evmQuote: async a => ({ out: a.amountIn / 1000n }),
  };
  const io = { send: async m => { sent.push(m); return {}; }, replace: async m => { sent.push({ ...m, replaced: true }); return {}; }, deleteIncoming: async () => {} };
  const say = async (type, extra) => { await engine.handle({ userId: 'tg:1', platform: 'telegram', account: '@m', type, ...extra }, io); return sent.at(-1); };
  return { store, wallets, engine, coins, tokens, sent, say, lookups: () => lookups };
}
const data = m => (m?.buttons ?? []).flat().map(b => b.data).filter(Boolean);

test('Refresh edits the card without waiting on a slow market, and keeps the late answer for the next refresh', async () => {
  const h = harness();
  let m = await h.say('text', { text: OUTSIDE });
  const id = data(m).find(d => d.startsWith('xr:')).split(':')[1];
  h.engine.anyTokenTools.lookup = async () => { await new Promise(r => setTimeout(r, 4000)); return [{ chain: 'bnb-mainnet', symbol: 'FOMO', name: 'Fomo', priceUsd: 2, mcap: 9e6, liquidityUsd: 1e5 }]; };
  const t0 = Date.now();
  m = await h.say('button', { data: `xr:${id}:r` });
  assert.ok(Date.now() - t0 < 3200, `took ${Date.now() - t0} ms`);
  assert.equal(m.replaced, true); assert.match(m.text, /MC: \$5\.00M/, 'the last known market while the new one is slow');
  assert.match(m.text, /updated \d\d:\d\d:\d\d UTC/, 'each refresh visibly changes the card');
  await new Promise(r => setTimeout(r, 1700));
  m = await h.say('button', { data: `xr:${id}:r` });
  assert.match(m.text, /MC: \$9\.00M/, 'the late answer was kept');
});

test('the four sell buttons share one row', async () => {
  const h = harness();
  const m = await h.say('text', { text: OUTSIDE });
  const row = m.buttons.find(r => r.some(b => /^xs:/.test(b.data ?? '')));
  assert.deepEqual(row.map(b => b.label), ['Sell 0.1', '0.2 BNB', '0.5 BNB', 'Custom']);
  assert.ok(row.every(b => b.style === 'danger'));
});

test('a trade runs from whichever wallet holds enough when the default wallet is short', async () => {
  const h = harness();
  let m = await h.say('text', { text: OUTSIDE });
  const id = data(m).find(d => d.startsWith('xr:')).split(':')[1];
  const def = h.wallets.defaultWallet('tg:1', 'evm'), second = h.wallets.generate('tg:1', 'evm', 'Second');
  h.coins.set(second.address, 2n * E18);
  m = await h.say('button', { data: `xb:${id}:0.5` });
  assert.match(m.text, new RegExp(`Wallet: Second \`${second.address}\``), 'the buy runs from the wallet with BNB');
  await h.say('button', { data: data(m).find(d => d.startsWith('no:')) });
  // The default wallet is used whenever it holds enough.
  h.coins.set(def.address, 1n * E18);
  m = await h.say('button', { data: `xb:${id}:0.5` });
  assert.match(m.text, new RegExp(`\`${def.address}\``));
  await h.say('button', { data: data(m).find(d => d.startsWith('no:')) });
  // A sale by share: the default holds none, so the wallet that holds the token sells its share.
  h.tokens.set(second.address, 400n * E18);
  m = await h.say('button', { data: `xs:${id}:25` });
  assert.match(m.text, /Sell 100 \$FOMO/);
  assert.match(m.text, new RegExp(`Wallet: Second \`${second.address}\``));
  await h.say('button', { data: data(m).find(d => d.startsWith('no:')) });
  h.tokens.delete(second.address);
  m = await h.say('button', { data: `xs:${id}:25` });
  assert.match(m.text, /None of your wallets holds \$FOMO/);
});
