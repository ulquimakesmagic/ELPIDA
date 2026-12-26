// The position on the token card, its live updates, the market details and selling any share to cash (Malik, 26 Dec 2026).
// No network.
import test from 'node:test';
import assert from 'node:assert/strict';
import { BotStore } from '../apps/bots/core/store.mjs';
import { WalletService } from '../apps/bots/core/wallets.mjs';
import { CodeGuard } from '../apps/bots/core/auth.mjs';
import { BotEngine } from '../apps/bots/core/engine.mjs';
import { positionOf, positionLines, openTrades, detailLines, pnlText, LIVE_FOR_MS } from '../apps/bots/core/position.mjs';
import { codexDetails, dexPaid, dexLookup } from '../apps/bots/core/any-token.mjs';
import { TelegramBot } from '../apps/bots/telegram/bot.mjs';

const KEY = Buffer.alloc(32, 6), E18 = 10n ** 18n, TOKEN = '0x04f23F6510664a154a54dB920C910f9116C37777', OTHER = '0x14f23F6510664a154a54dB920C910f9116C37777';
const NET = { key: 'bnb-mainnet', name: 'BNB Chain', kind: 'evm', mainnet: true, explorer: 'https://bscscan.com', nativeCurrency: { symbol: 'BNB', decimals: 18 }, v2: { shared: { treasury: '0x' + 'f'.repeat(40) } } };
const buy = (tokens, native, usd) => ({ side: 'buy', tokens: String(tokens), native: String(native), usd }), sell = (tokens, native, usd) => ({ ...buy(tokens, native, usd), side: 'sell' });
const base = { decimals: 18, nativeDecimals: 18, nativeUsd: 500, mcap: 2_000_000, priceUsd: 2 };
const near = (a, b) => assert.ok(Math.abs(a - b) < 1e-9, `${a} is not ${b}`);

test('position: average entry, entry market cap, and profit in the coin and in dollars', () => {
  // 100 tokens at $1 and 100 at $2, paid with 0.2 and 0.5 BNB; now $2 each, a market cap of $2M.
  const p = positionOf([buy(100n * E18, E18 / 5n, 100), buy(100n * E18, E18 / 2n, 200)], { ...base, held: 200n * E18 });
  near(p.usd.entry, 1.5); near(p.entryMcap, 1_500_000); near(p.usd.pnl, 100); near(p.usd.pct, 100 / 3);
  near(p.native.pnl, 0.8 - 0.7);
  // Half sold at $3: that profit stays in the figure.
  near(positionOf([buy(100n * E18, E18 / 5n, 100), sell(50n * E18, 3n * E18 / 10n, 150)], { ...base, held: 50n * E18 }).usd.pnl, 150 + 100 - 100);
});

test('position: a new one starts after a sell-out, transfers in or out are not profit or loss', () => {
  const past = [buy(100n * E18, E18, 500), sell(995n * E18 / 10n, E18 / 10n, 50)];
  assert.equal(openTrades(past).length, 0);
  near(positionOf([...past, buy(100n * E18, E18 / 5n, 100)], { ...base, held: 100n * E18 }).usd.pnl, 100);
  near(positionOf([buy(100n * E18, E18 / 5n, 100)], { ...base, held: 300n * E18 }).usd.pnl, 100, 'tokens received');
  near(positionOf([buy(100n * E18, E18 / 5n, 100)], { ...base, held: 40n * E18 }).usd.pnl, 40, 'tokens sent away');
  assert.equal(positionOf([], { ...base, held: E18 }), null, 'no buy here: no entry to show');
  assert.equal(positionOf([buy(E18, E18, 1)], { ...base, held: 0n }), null);
});

test('position: cash buys convert the dollar profit into the coin, and a missing price shows no invented figure', () => {
  const cash = positionOf([buy(100n * E18, 0n, 100)], { ...base, held: 100n * E18 });
  near(cash.usd.pnl, 100); near(cash.native.pnl, 0.2);
  const blind = positionOf([buy(100n * E18, E18, null)], { ...base, held: 100n * E18, priceUsd: null, nativeUsd: null, mcap: null });
  assert.equal(pnlText(blind, 'BNB'), null);
  assert.match(positionLines(blind, { symbol: 'X', native: 'BNB' }).join('\n'), /no price for this token/);
  assert.match(pnlText({ usd: { pnl: -3, pct: -3 }, native: { pnl: -0.00000012, pct: -3 } }, 'SOL'), /^-0\.00000012 SOL \(-\$3\.00\) · -3\.0%$/);
});

test('details: unknown figures are left out, a zero tax is shown', () => {
  assert.deepEqual(detailLines({}), []);
  const text = detailLines({ dexPaid: false, top10: 21.37, volume24: 96_850, buyTax: 0, sellTax: 5, fees24: 320, poolFees24: 250 }).join('\n');
  assert.match(text, /\{e:no\} DEX: \*\*NOT PAID/); assert.match(text, /Top 10: \*\*21\.4%/); assert.match(text, /24h vol: \*\*\$96\.8K|24h vol: \*\*\$96\.9K/);
  assert.match(text, /Pool tax: \*\*0% buy \/ 5% sell/); assert.match(text, /Fees paid 24h: \*\*\$320\.00\*\* \(pool \$250\.00\)/);
  assert.match(detailLines({ buyTax: 0, sellTax: 0 })[0], /Pool tax: \*\*0%\*\*/);
});

test('Codex details: read in one request; a refused part does not take the others with it', async () => {
  const full = { stats: { results: [{ volume24: '1000.5', totalFees24: '12', poolFees24: '10' }] }, holders: { results: [{ top10HoldersPercent: 18.5 }] }, risk: { risk: { buyTax: 0, sellTax: 0.05 } } };
  let calls = 0;
  const ok = async (url, o) => { calls++; assert.match(JSON.parse(o.body).query, /filterTokens.*top10HoldersPercent.*sellTax/); return { ok: true, json: async () => ({ data: full }) }; };
  assert.deepEqual(await codexDetails(TOKEN, { chain: 'bnb-mainnet', apiKey: 'k', fetchImpl: ok }), { volume24: 1000.5, fees24: 12, poolFees24: 10, top10: 18.5, buyTax: 0, sellTax: 5 });
  assert.equal(calls, 1);
  const logs = [], picky = async (url, o) => { const q = JSON.parse(o.body).query; return { ok: true, json: async () => (/risk/.test(q) ? { errors: [{ message: 'plan' }] } : { data: /stats/.test(q) ? { stats: full.stats } : { holders: full.holders } }) }; };
  const d = await codexDetails(TOKEN, { chain: 'bnb-mainnet', apiKey: 'k', fetchImpl: picky, log: x => logs.push(x) });
  assert.equal(d.volume24, 1000.5); assert.equal(d.top10, 18.5); assert.equal(d.sellTax, null, 'unknown, not zero');
  assert.deepEqual(logs, [{ event: 'bot_codex_details_missing', parts: 'risk' }]);
  assert.deepEqual(await codexDetails(TOKEN, { chain: 'bnb-mainnet', apiKey: null }), {});
});

test('DEX paid: an approved profile or takeover order; unknown when DexScreener does not answer', async () => {
  const answer = (body, ok = true) => async () => ({ ok, json: async () => body }), ask = f => dexPaid(TOKEN, { chain: 'bnb-mainnet', fetchImpl: f });
  assert.equal(await ask(answer([{ type: 'tokenProfile', status: 'approved' }])), true);
  assert.equal(await ask(answer({ orders: [{ type: 'communityTakeover', status: 'approved' }] })), true);
  assert.equal(await ask(answer([{ type: 'tokenAd', status: 'approved' }, { type: 'tokenProfile', status: 'processing' }])), false);
  assert.equal(await ask(answer([])), false);
  assert.equal(await ask(answer([], false)), null);
  assert.equal(await dexPaid(TOKEN, { chain: 'elysium-mainnet', fetchImpl: answer([]) }), null);
  const pair = v => ({ chainId: 'bsc', baseToken: { address: TOKEN, symbol: 'A' }, priceUsd: '1', volume: { h24: v } });
  assert.equal((await dexLookup(TOKEN, { fetchImpl: answer({ pairs: [pair(10), pair(5)] }) }))[0].volume24Usd, 15, 'summed over the pools');
});

function harness({ live = false } = {}) {
  let t = 1_000_000_000_000, held = 0n, price = 2;
  const store = new BotStore(':memory:', { now: () => t }), wallets = new WalletService({ store, masterKey: KEY }), codes = new CodeGuard({ store, masterKey: KEY, now: () => t }), sent = [], edits = [];
  const provider = { getBalance: async () => 10n * E18, getFeeData: async () => ({ maxFeePerGas: 1n }) };
  const engine = new BotEngine({ store, wallets, codes, networks: [NET], providerFor: () => provider, solanaConnection: () => ({}), now: () => t, eventsPerMinute: 1000, market: async () => [], publishMetadata: async () => 'ipfs://x' });
  engine.nativeUsd = async () => 500;
  engine.tokenTools = { findToken: async () => { throw new Error('no'); }, tokenBalance: async (p, token, a) => (String(token).toLowerCase() === TOKEN.toLowerCase() && a === wallets.defaultWallet('tg:1', 'evm').address ? held : 0n) };
  const row = () => [{ chain: 'bnb-mainnet', symbol: 'PEPE', name: 'Pepe', priceUsd: price, mcap: price * 1e6, liquidityUsd: 5e4, volume24Usd: 1234, url: null }];
  engine.anyTokenTools = { lookup: async () => row(), price: async () => row(), details: async () => ({ dexPaid: true, top10: 20 }), evmToken: async (p, a) => ({ address: a, symbol: 'PEPE', name: 'Pepe', decimals: 18 }),
    evmQuote: async () => ({ out: 100n * E18 }), evmTrade: async ({ side }) => { held = side === 'buy' ? 100n * E18 : 0n; return { hash: '0x' + 'a'.repeat(64), out: side === 'buy' ? 100n * E18 : E18 / 2n }; } };
  engine.creditRewards = () => {};
  const io = { send: async m => { sent.push(m); return {}; }, deleteIncoming: async () => {}, ...(live ? { live: async m => { edits.push(m); return true; } } : {}) };
  const say = async (type, extra) => { await engine.handle({ userId: 'tg:1', platform: 'telegram', account: '@m', type, ...extra }, io); return sent.at(-1); };
  const hold = () => { wallets.ensureDefaults('tg:1', 'telegram'); held = 100n * E18; store.recordTrade({ userId: 'tg:1', network: 'bnb-mainnet', token: TOKEN, wallet: 'w', side: 'buy', native: E18 / 5n, tokens: 100n * E18, tx: '0x1', usd: 100 }); };
  return { engine, store, sent, edits, say, hold, price: v => { price = v; }, held: v => { held = v; }, advance: ms => { t += ms; } };
}
const data = m => (m?.buttons ?? []).flat().map(b => b.data).filter(Boolean);

test('buying shows the receipt with Token, Positions and Home; the card then keeps the position on every paste until it is sold', async () => {
  const h = harness();
  let m = await h.say('text', { text: TOKEN });
  assert.doesNotMatch(m.text, /Your position/); assert.match(m.text, /DEX: \*\*PAID/); assert.match(m.text, /24h vol: \*\*\$1.23K/);
  m = await h.say('button', { data: data(m).find(d => /^xb:\w+:0\.1$/.test(d)) });
  m = await h.say('button', { data: data(m).find(d => d.startsWith('ok:')) });
  assert.match(m.text, /Bought about 100 \$PEPE for 0\.1 BNB on BNB Chain\.\n\{e:receipt\} \[View on Bscscan\]/);
  assert.deepEqual(m.buttons.flat().map(b => b.label).filter(l => l !== 'Back'), ['Token', 'Positions', 'Home']);
  h.price(3);
  h.advance(60_000);
  // 0.1 BNB is $50, so $0.50 a token: an entry market cap of $500K. Now $3 each.
  for (let i = 0; i < 3; i++) {
    m = await h.say('text', { text: TOKEN });
    assert.match(m.text, /Your position/); assert.match(m.text, /Avg entry MC: \*\*\$500\.0K\*\* · now \*\*\$3\.00M/);
    assert.match(m.text, /PnL: \*\*\+0\.5 BNB \(\+\$250\.00\) · \+500\.0%/);
  }
  assert.doesNotMatch((await h.say('text', { text: OTHER })).text, /Your position/, 'another token has its regular card');
  m = await h.say('text', { text: TOKEN });
  m = await h.say('button', { data: data(m).find(d => /^xs:\w+:100$/.test(d)) });
  m = await h.say('button', { data: data(m).find(d => d.startsWith('ok:')) });
  assert.match(m.text, /Sold 100 \$PEPE/);
  assert.doesNotMatch((await h.say('text', { text: TOKEN })).text, /Your position/);
});

test('a wallet that does not answer is not shown as a sold position', async () => {
  const h = harness(); h.hold();
  h.engine.tokenTools.tokenBalance = async () => { throw new Error('timeout'); };
  assert.match((await h.say('text', { text: TOKEN })).text, /position could not be read/);
});

test('live: the open card follows the price, and stops at the next action, after five minutes, or when it cannot be edited', async () => {
  const h = harness({ live: true }); h.hold();
  let m = await h.say('text', { text: TOKEN });
  assert.match(m.text, /\{e:live\} live, updated/);
  const job = h.engine.liveCards.get('tg:1');
  h.price(4); h.advance(20_000);
  assert.equal(await h.engine.liveTick('tg:1'), true);
  assert.match(h.edits.at(-1).text, /PnL: \*\*\+0\.6 BNB \(\+\$300\.00\)/); assert.match(h.edits.at(-1).text, /now \*\*\$4\.00M/);
  assert.deepEqual(data(h.edits.at(-1)), data(m), 'the same buttons, Back included');
  await h.say('command', { command: 'help' });
  assert.equal(h.engine.liveCards.size, 0);
  const n = h.edits.length;
  assert.equal(await h.engine.liveTick('tg:1', job), false); assert.equal(h.edits.length, n, 'nothing is drawn over the next screen');
  await h.say('text', { text: TOKEN });
  h.advance(LIVE_FOR_MS);
  assert.equal(await h.engine.liveTick('tg:1'), false); assert.doesNotMatch(h.edits.at(-1).text, /\{e:live\}/, 'the last update no longer says live');
  await h.engine.stopLive('tg:1');
});

test('Telegram: a live update edits only the card on screen, never a new message', async () => {
  const calls = [], api = { call: async (method, body) => { calls.push(method); if (method === 'editMessageText' && body.message_id === 9) throw Object.assign(new Error('message to edit not found'), { code: 400 }); return { message_id: 5 }; } };
  const bot = new TelegramBot({ api, engine: null, emoji: {} }), io = bot.io({ type: 'text', chatId: 1, messageId: 4 });
  assert.equal(await io.live({ text: 'x' }), false, 'nothing on screen yet');
  await io.send({ text: 'card' }); io.close();
  assert.equal(await io.live({ text: 'y' }), true); assert.equal(calls.at(-1), 'editMessageText');
  bot.screens.set(1, 6);
  const n = calls.length;
  assert.equal(await io.live({ text: 'z' }), false, 'the user is on another screen'); assert.equal(calls.length, n);
});

test('sell to cash: 25%, 50%, all, or any percent typed after X', async () => {
  const h = harness(); h.hold();
  const reviews = []; h.engine.cashOn = () => true; h.engine.cashReview = async (u, io, a) => { reviews.push([a.kind, a.pct]); return io.send({ text: 'review' }); };
  const m = await h.say('text', { text: TOKEN }), cs = data(m).filter(d => d.startsWith('cs:')).map(d => d.split(':')[2]);
  assert.deepEqual(cs, ['25', '50', 'x', '100']);
  const id = data(m).find(d => d.startsWith('cs:')).split(':')[1];
  await h.say('button', { data: `cs:${id}:25` });
  assert.match((await h.say('button', { data: `cs:${id}:x` })).text, /What percent of your \$PEPE/);
  assert.match((await h.say('text', { text: '0' })).text, /percent above 0/);
  await h.say('text', { text: '37.5' });
  assert.deepEqual(reviews, [['sell', 25], ['sell', 37.5]]);
});

test('/positions shows each holding\'s live profit and a button that opens its card', async () => {
  const h = harness(); h.hold();
  let m = await h.say('command', { command: 'positions' });
  assert.match(m.text, /\*\*\$PEPE\*\* on BNB Chain: 100 held\n {2}\{e:up\} PnL: \+0\.2 BNB \(\+\$100\.00\) · \+100\.0%/);
  m = await h.say('button', { data: data(m).find(d => d.startsWith('xr:')) });
  assert.match(m.text, /Your position/); assert.match(m.text, /MC: \$2\.00M/);
});
