// Alerts on any token (Ulquiorra, 29 Dec 2026: "either for their position or even without having a position ... when it gets
// to a certain mc, also alerts for dex paid of a token or migration and also alerts for position milestones").
import test from 'node:test';
import assert from 'node:assert/strict';
import { toHtml } from '../apps/bots/telegram/bot.mjs';
import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { BotStore } from '../apps/bots/core/store.mjs';
import { WalletService } from '../apps/bots/core/wallets.mjs';
import { CodeGuard } from '../apps/bots/core/auth.mjs';
import { BotEngine } from '../apps/bots/core/engine.mjs';
import { dexMany } from '../apps/bots/core/any-token.mjs';
import { parseAlertInput, parseMarketCap, mcLevels } from '../apps/bots/core/alerts.mjs';
import { MILESTONES, milestoneAt, milestoneText, shortUsd, curveOf } from '../apps/bots/core/token-watch.mjs';

const KEY = Buffer.alloc(32, 6), TOKEN = '0x04f23F6510664a154a54dB920C910f9116C37777', LOW = TOKEN.toLowerCase(), E18 = 10n ** 18n, MIN = 60_000;
const BNB = { key: 'bnb-mainnet', name: 'BNB Chain', kind: 'evm', mainnet: true, chainId: 56, explorer: 'https://x.example', nativeCurrency: { symbol: 'BNB', decimals: 18 }, v2: { shared: { treasury: '0x' + 'f'.repeat(40) } } };

function harness({ codexKey = null } = {}) {
  const clock = { t: 1_800_000_000_000 }, now = () => clock.t;
  const store = new BotStore(':memory:', { now }), wallets = new WalletService({ store, masterKey: KEY }), codes = new CodeGuard({ store, masterKey: KEY, now });
  const sent = [], delivered = [], calls = { prices: 0, paid: 0, launchpad: 0 };
  // $0.001 a token and a billion of them: a $1M market cap.
  const state = { price: 0.001, held: 1000n * E18, paid: false, dexId: 'pancakeswap', launchpad: null, listed: true };
  const engine = new BotEngine({ store, wallets, codes, networks: [BNB], providerFor: n => ({ key: n.key, getBalance: async () => E18 }), now, eventsPerMinute: 1000, market: async () => [], codexKey, publishMetadata: async () => 'ipfs://x' });
  const row = () => ({ chain: 'bnb-mainnet', symbol: 'FOMO', name: 'Fomo', priceUsd: state.price, mcap: state.price * 1e9, liquidityUsd: 50_000, dexId: state.dexId });
  engine.nativeUsd = async () => 600;
  engine.tokenTools = { findToken: async () => { throw new Error('not Elpida'); }, tokenBalance: async () => { if (state.held == null) throw new Error('rpc down'); return state.held; } };
  engine.anyTokenTools = {
    lookup: async () => (state.listed ? [row()] : []),
    prices: async (chain, list) => { calls.prices++; return new Map(state.listed ? list.filter(a => a === LOW).map(a => [a, row()]) : []); },
    dexPaid: async () => { calls.paid++; return state.paid; },
    launchpad: async () => { calls.launchpad++; return state.launchpad; },
    evmToken: async (p, a) => ({ address: a, symbol: 'FOMO', name: 'Fomo', decimals: 18 }),
  };
  engine.deliver = async (id, m) => { delivered.push({ id, ...m }); };
  const io = { send: async m => { sent.push(m); return {}; }, deleteIncoming: async () => {} };
  const say = async (type, extra, userId = 'tg:1') => { await engine.handle({ userId, platform: userId.startsWith('tg') ? 'telegram' : 'discord', account: '@m', type, ...extra }, io); return sent.at(-1); };
  const buy = (userId = 'tg:1', usd = 1, tokens = 1000n * E18) => { store.recordTrade({ userId, network: 'bnb-mainnet', token: TOKEN, wallet: 'w', side: 'buy', native: E18 / 600n, tokens, tx: '0x1', usd }); clock.t += 1; };
  const tick = async (ms = 3 * MIN) => { clock.t += ms; await engine.watchTick(); };
  return { store, engine, sent, delivered, say, state, buy, tick, calls, clock };
}
const data = m => (m?.buttons ?? []).flat().map(b => b.data).filter(Boolean);
const openMenu = async (h, user = 'tg:1') => { const m = await h.say('text', { text: TOKEN }, user); const xa = data(m).find(d => d.startsWith('xa:')) ?? `xa:${data(m).find(d => d.startsWith('xr:')).split(':')[1]}`; return { menu: await h.say('button', { data: xa }, user), card: xa.split(':')[1] }; };

test('what a user types: market caps, moves and multiples', () => {
  assert.deepEqual(['500k', '$2.5m', '1,000,000', '1,5m', '2 million', '30 thousand', '1.2bn', '1t'].map(parseMarketCap), [5e5, 2.5e6, 1e6, 1.5e6, 2e6, 3e4, 1.2e9, 1e12]);
  assert.deepEqual(parseAlertInput('500k'), { mc: 5e5 });
  assert.deepEqual(parseAlertInput('250000'), { mc: 250_000 });
  assert.deepEqual(['+30', '30%', '30', '-15', '3x', '1.5x'].map(parseAlertInput).map(x => x.bps), [3000, 3000, 3000, -1500, 20000, 5000]);
  for (const bad of ['soon', '-100', '0', '1x', '$5', '0.5k', '99999t', '']) assert.throws(() => parseAlertInput(bad), Error, bad);
});

test('figures: levels, milestones and short dollars', () => {
  assert.deepEqual(mcLevels(47.36e6), { up: [5e7, 1e8, 2.5e8], down: [2.5e7, 1e7] });
  assert.deepEqual(mcLevels(null), { up: [], down: [] });
  assert.deepEqual([999.996, 1000, 999_996, 1e6, 47.36e6, 2.5e9, 0].map(shortUsd), ['$1K', '$1K', '$1M', '$1M', '$47.36M', '$2.5B', '$0']);
  assert.deepEqual(MILESTONES.slice(0, 9), [1.25, 1.5, 2, 5, 10, 20, 50, 100, 200]);
  assert.deepEqual([1.24, 1.25, 1.99, 2, 7, 1000].map(milestoneAt), [0, 1.25, 1.5, 2, 5, 1000]);
  assert.deepEqual([1.25, 1.5, 2, 1000].map(milestoneText), ['+25%', '+50%', '2x', '1,000x']);
  assert.equal(curveOf('pumpfun'), 'pumpfun'); assert.equal(curveOf('pumpswap'), null); assert.equal(curveOf('constructor'), null);
});

test('a market cap alert without a position: set from the screen, fires once', async () => {
  const h = harness(), { menu } = await openMenu(h);
  assert.match(menu.text, /MC now: \*\*\$1M\*\*/);
  assert.match(menu.text, /don't need to hold it/);
  for (const b of data(menu)) assert.ok(Buffer.byteLength(b) <= 64, b);
  let m = await h.say('button', { data: data(menu).find(d => /:mc:2500000$/.test(d)) });
  assert.match(m.text, /when \[\$FOMO\]\(\S+?\) reaches a \*\*\$2\.5M\*\* market cap\. It is \$1M now/);
  await h.tick(); assert.equal(h.delivered.length, 0);
  h.state.price = 0.0026; await h.tick();
  assert.equal(h.delivered.length, 1);
  assert.match(h.delivered[0].text, /\[\$FOMO\]\(\S+?\) reached your \$2\.5M market cap alert\*\* \(BNB Chain\)/);
  assert.match(h.delivered[0].text, /MC now: \*\*\$2\.6M\*\*/);
  h.state.price = 0.001; await h.tick(); h.state.price = 0.003; await h.tick();
  assert.equal(h.delivered.length, 1, 'once');
  m = await h.say('button', { data: data(h.delivered[0]).find(d => d.startsWith('xt:')) });
  assert.match(m.text, /FOMO/); assert.match(m.text, /MC:/, 'its Token button opens the card');
});

test('custom levels: a market cap below, and a move from now without holding', async () => {
  const h = harness(), { card } = await openMenu(h);
  h.state.held = 0n;
  await h.say('button', { data: `al:${card}:x` });
  let m = await h.say('text', { text: '400k' });
  assert.match(m.text, /falls to a \*\*\$400K\*\*/);
  await h.say('button', { data: `al:${card}:x` });
  m = await h.say('text', { text: '3x' });
  assert.match(m.text, /up 200% from now, about a \*\*\$3M\*\* market cap \(\$1M now\)/);
  m = await h.say('command', { command: 'alerts' });
  assert.match(m.text, /1\. \[\$FOMO\]\(\S+?\) \(BNB Chain\) at MC below \$400K/); assert.match(m.text, /2\. \[\$FOMO\]\(\S+?\) \(BNB Chain\) at \+200%/);
  h.state.price = 0.0039; await h.tick(); assert.match(h.delivered[0].text, /is up 290% since you set/);
  h.state.price = 0.0003; await h.tick(); assert.match(h.delivered[1].text, /fell to your \$400K/);
  assert.equal(h.store.alerts('tg:1').length, 0);
});

test('milestones: the highest one reached, once each, and none again after a dip', async () => {
  const h = harness(); await h.say('command', { command: 'start' }); await h.tick();
  h.buy();                                             // 1000 tokens for $1
  await h.tick(); assert.equal(h.delivered.length, 0);
  const at = async price => { h.state.price = price; const n = h.delivered.length; await h.tick(); return h.delivered.slice(n).map(d => d.text.match(/position is at (\S+?)\*\*/)[1]); };
  assert.deepEqual(await at(0.00126), ['+25%']);
  assert.deepEqual(await at(0.00124), []);
  assert.deepEqual(await at(0.00127), [], 'not again around the level');
  assert.deepEqual(await at(0.0052), ['5x'], 'a jump tells the highest only');
  assert.deepEqual(await at(0.0021), []);
  assert.deepEqual(await at(0.0101), ['10x']);
  assert.match(h.delivered.at(-1).text, /Avg entry MC: \*\*\$1\.00M\*\*/); assert.match(h.delivered.at(-1).text, /PnL: \*\*\+/);
  // Sold out and bought again: a new position starts over.
  h.store.recordTrade({ userId: 'tg:1', network: 'bnb-mainnet', token: TOKEN, wallet: 'w', side: 'sell', native: 1n, tokens: 1000n * E18, tx: '0x2', usd: 10 });
  assert.deepEqual(await at(0.02), []);
  h.buy('tg:1', 20); assert.deepEqual(await at(0.026), ['+25%']);
});

test('milestones: positions from before the feature start quiet, Off sends nothing, and a wallet must still hold it', async () => {
  const h = harness(); await h.say('command', { command: 'start' });
  h.buy(); h.state.price = 0.003;
  await h.tick(); assert.equal(h.delivered.length, 0, 'already at 2x when the watch began');
  h.state.held = null; h.state.price = 0.0055; await h.tick(); assert.equal(h.delivered.length, 0, 'wallet did not answer');
  h.state.held = 1000n * E18; await h.tick(); assert.match(h.delivered[0].text, /at 5x/, 'told on the next pass');
  const m = await h.say('button', { data: 'nt:milestones' }); assert.match(m.text, /Milestones:\*\* Silent/);
  await h.say('button', { data: 'nt:milestones' });
  h.state.price = 0.011; await h.tick(); assert.equal(h.delivered.length, 1, 'off');
  await h.say('button', { data: 'nt:milestones' }); await h.tick(); assert.equal(h.delivered.length, 1, 'what passed while off is not sent later');
  h.state.held = 0n; h.state.price = 0.021; await h.tick(); assert.equal(h.delivered.length, 1, 'moved out');
});

test('DEX paid: automatic for holders, on request without holding, one message each, never for an old payment', async () => {
  const h = harness();
  for (const u of ['tg:1', 'tg:2', 'tg:3', 'tg:4']) await h.say('command', { command: 'start' }, u);
  h.buy('tg:1'); h.buy('tg:3');
  await h.say('button', { data: 'nt:dexpaid' }, 'tg:3'); await h.say('button', { data: 'nt:dexpaid' }, 'tg:3');
  const { menu, card } = await openMenu(h, 'tg:2');
  assert.ok(data(menu).includes(`al:${card}:paid`)); assert.ok(!data(menu).includes(`al:${card}:mig`), 'not on a curve');
  const m = await h.say('button', { data: `al:${card}:paid` }, 'tg:2');
  assert.match(m.text, /Active on this token: DEX paid/);
  await h.tick(); assert.equal(h.delivered.length, 0);
  h.state.paid = true; await h.tick();
  assert.deepEqual(h.delivered.map(d => d.id).sort(), ['tg:1', 'tg:2'], 'tg:3 turned it off, tg:4 does not hold it');
  assert.match(h.delivered[0].text, /\[\$FOMO\]\(\S+?\): DEX paid/);
  const n = h.calls.paid; h.buy('tg:4'); await h.tick(); await h.tick();
  assert.equal(h.delivered.length, 2); assert.equal(h.calls.paid, n, 'a paid token is not asked about again');
});

test('DEX paid: a token first seen paid is not news to its holders', async () => {
  const h = harness(); await h.say('command', { command: 'start' }); h.buy(); h.state.paid = true;
  await h.tick(); await h.tick(); assert.equal(h.delivered.length, 0);
});

test('migration: from the curve to its own DEX, told once; a pool elsewhere is not a migration', async () => {
  const h = harness(); h.state.dexId = 'fourmeme';
  await h.say('command', { command: 'start' }); await h.say('command', { command: 'start' }, 'tg:2'); h.buy();
  const { menu, card } = await openMenu(h, 'tg:2'); assert.ok(data(menu).includes(`al:${card}:mig`));
  await h.say('button', { data: `al:${card}:mig` }, 'tg:2');
  await h.tick(); h.state.dexId = 'uniswap'; await h.tick(); assert.equal(h.delivered.length, 0, 'anyone can open that pool');
  h.state.dexId = 'pancakeswap'; await h.tick();
  assert.deepEqual(h.delivered.map(d => d.id).sort(), ['tg:1', 'tg:2']);
  assert.match(h.delivered[0].text, /\[\$FOMO\]\(\S+?\) migrated\*\* from Four\.meme to PancakeSwap/);
  await h.tick(); assert.equal(h.delivered.length, 2);
});

test('migration: Codex settles it when a key is set', async () => {
  const h = harness({ codexKey: 'k' }); h.state.dexId = 'fourmeme'; h.state.launchpad = { name: 'four.meme', migrated: false };
  await h.say('command', { command: 'start' }); h.buy(); await h.tick();
  h.state.dexId = 'pancakeswap'; await h.tick(); assert.equal(h.delivered.length, 0, 'Codex says not yet');
  h.state.launchpad = { name: 'four.meme', migrated: true }; await h.tick(); assert.equal(h.delivered.length, 1);
});

test('one request covers every user of a token, and Discord is told alerts cannot reach it', async () => {
  const h = harness(); for (let i = 1; i <= 8; i++) { await h.say('command', { command: 'start' }, `tg:${i}`); h.buy(`tg:${i}`); }
  h.calls.prices = 0; h.calls.paid = 0; await h.tick();
  assert.deepEqual([h.calls.prices, h.calls.paid], [1, 1]);
  const { card } = await openMenu(h, 'dc:1');
  const m = await h.say('button', { data: `al:${card}:2500` }, 'dc:1'); assert.match(m.text, /Telegram only/);
});

test('dexMany: rows by address, and null (not empty) when DexScreener does not answer', async () => {
  const urls = [], pair = (a, price) => ({ chainId: 'bsc', dexId: 'pancakeswap', baseToken: { address: a, symbol: 'X', name: 'X' }, priceUsd: String(price), marketCap: 5, liquidity: { usd: 1 } });
  const ok = body => async u => { urls.push(u); return { ok: true, json: async () => body }; };
  const m = await dexMany('bnb-mainnet', [LOW, '0x' + '1'.repeat(40)], { fetchImpl: ok([pair(TOKEN, 2)]) });
  assert.equal(m.get(LOW).priceUsd, 2); assert.equal(m.size, 1);
  assert.equal(urls[0], `https://api.dexscreener.com/tokens/v1/bsc/${LOW},0x${'1'.repeat(40)}`);
  assert.equal(await dexMany('bnb-mainnet', [LOW], { fetchImpl: async () => ({ ok: false }) }), null);
  assert.equal(await dexMany('xlayer-mainnet', [LOW], { fetchImpl: ok([]) }), null);
});

test('alerts saved before this change keep their kind when the database opens', () => {
  const dir = mkdtempSync(join(tmpdir(), 'elpida-alerts-'));
  try {
    const path = join(dir, 'b.db'), db = new DatabaseSync(path);
    db.exec("CREATE TABLE bot_alerts (id INTEGER PRIMARY KEY AUTOINCREMENT, user_id TEXT NOT NULL, chain TEXT NOT NULL, token TEXT NOT NULL, wallet INTEGER NOT NULL, card TEXT NOT NULL, bps INTEGER NOT NULL, ref_price TEXT NOT NULL, ref_value TEXT NOT NULL, state TEXT NOT NULL DEFAULT 'active', created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL); INSERT INTO bot_alerts (user_id, chain, token, wallet, card, bps, ref_price, ref_value, created_at, updated_at) VALUES ('tg:1','solana','x',1,'{}',2500,'1','1',0,0)");
    db.close();
    const s = new BotStore(path); assert.equal(s.activeAlerts().length, 1); assert.equal(s.tokenAlerts().length, 0); s.db.close();
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('a ticker in an alert is a link that opens the token\'s card, for anyone and from old messages; many alerts still fit one message', async () => {
  const h = harness(), seen = [], io = { send: async m => { seen.push(m); return {}; }, deleteIncoming: async () => {} };
  const line = h.engine.tickerLink('tg:1', 'bnb-mainnet', TOKEN, 'FO[M]O'), start = line.match(/\?start=(t_o_[A-Za-z0-9]{10})\)$/)[1];
  assert.match(line, /^\[\$FOMO\]\(https:\/\/t\.me\//, 'brackets cannot break the link');
  assert.equal(h.engine.tickerLink('dc:1', 'bnb-mainnet', TOKEN, 'FOMO'), '$FOMO');
  assert.match(toHtml(`**Alert for ${line}**`), /<b>Alert for <a href="[^"]+">\$FOMO<\/a><\/b>/);
  const open = (user, arg) => h.engine.handle({ userId: user, platform: 'telegram', account: '@x', type: 'command', command: 'start', args: [arg] }, io);
  await open('tg:77', start);
  assert.match(seen.at(-1).text, new RegExp(TOKEN)); assert.ok(seen.at(-1).buttons.flat().some(b => b.data?.startsWith('xb:')), 'the trade card');
  await open('tg:77', 't_o_ZZZZZZZZZZ'); assert.doesNotMatch(seen.at(-1).text, new RegExp(TOKEN), 'an unknown code opens Home');
  for (let i = 0; i < 50; i++) h.store.addTokenAlert({ userId: 'tg:77', chain: 'bnb-mainnet', token: TOKEN, card: { symbol: 'FOMO' }, kind: 'mc', target: 1e6 + i, refPrice: 1, refValue: 1 });
  await h.engine.showAlerts('tg:77', io);
  const list = seen.at(-1).text; assert.ok(list.length <= 3900); assert.match(list, /\n1\. \[\$FOMO\]/); assert.match(list, /\n50\. \$FOMO \(BNB Chain\)/);
});

/** Codex counts 750M tokens where DexScreener counts a billion, as for STONK on 30 Dec 2026. */
function twoSupplies() {
  const h = harness({ codexKey: 'k' }), t = h.engine.anyTokenTools, dex = t.lookup; h.codex = true; h.lookups = 0;
  t.lookup = async () => { h.lookups++; return (await dex()).map(r => (h.codex ? { ...r, mcap: r.priceUsd * 7.5e8, source: 'codex' } : r)); };
  return h;
}
test('the alert screen and a market cap alert count the market cap as the card does', async () => {
  const h = twoSupplies(), { menu, card } = await openMenu(h);
  assert.match(menu.text, /MC now: \*\*\$750K\*\*/);
  assert.match((await h.say('button', { data: `al:${card}:mc:1000000` })).text, /reaches a \*\*\$1M\*\* market cap\. It is \$750K now/);
  h.state.price = 0.0011; await h.tick(); assert.equal(h.delivered.length, 0, '$1.1M on DexScreener, $825K on the card');
  const n = h.lookups; await h.tick(); await h.tick(); assert.equal(h.lookups, n, 'the supply is not asked every pass');
  h.codex = false; h.state.price = 0.0012; await h.tick(61 * MIN); assert.equal(h.delivered.length, 0, 'kept while Codex does not answer');
  h.state.price = 0.00134; await h.tick(); assert.equal(h.delivered.length, 1);
  assert.match(h.delivered[0].text, /MC now: \*\*\$1M\*\*\nIt was \*\*\$750K\*\*/);
});
test('an alert saved at the other market cap keeps its level and is counted again', async () => {
  const h = twoSupplies(); await h.say('command', { command: 'start' });
  const add = target => h.store.addTokenAlert({ userId: 'tg:1', chain: 'bnb-mainnet', token: TOKEN, card: { symbol: 'FOMO' }, kind: 'mc', target, refPrice: 0.001, refValue: 1e6 });
  add(9e5); add(5e5);                                  // set at "$1M", which the card shows as $750K
  await h.tick(); assert.equal(h.delivered.length, 0, '$900K was not passed on the way down');
  const list = (await h.say('command', { command: 'alerts' })).text; assert.match(list, /MC above \$900K/); assert.match(list, /MC below \$500K/);
  h.state.price = 0.0006; await h.tick(); assert.match(h.delivered[0].text, /fell to your \$500K/); assert.match(h.delivered[0].text, /It was \*\*\$750K/);
  h.state.price = 0.00121; await h.tick(); assert.match(h.delivered[1].text, /reached your \$900K/);
});
