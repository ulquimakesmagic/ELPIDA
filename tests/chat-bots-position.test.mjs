// The position on the token card, its live updates, the market details and selling any share to cash (Malik, 26 Dec 2026).
// No network.
import test from 'node:test';
import assert from 'node:assert/strict';
import { BotStore } from '../apps/bots/core/store.mjs';
import { WalletService } from '../apps/bots/core/wallets.mjs';
import { CodeGuard } from '../apps/bots/core/auth.mjs';
import { BotEngine } from '../apps/bots/core/engine.mjs';
import { positionOf, positionLines, openTrades, detailLines, pnlText, LIVE_FOR_MS, LIVE_EVERY_MS, MAX_LIVE_PER_USER } from '../apps/bots/core/position.mjs';
import { codexDetails, dexPaid, dexLookup, codexProbe } from '../apps/bots/core/any-token.mjs';
import { sourceLanguage, toEnglish } from '../apps/bots/core/translate.mjs';
import { positionsOf, figuresOf, justClosed } from '../apps/bots/core/trades.mjs';
import { TelegramBot, toEvent } from '../apps/bots/telegram/bot.mjs';

const KEY = Buffer.alloc(32, 6), E18 = 10n ** 18n, TOKEN = '0x04f23F6510664a154a54dB920C910f9116C37777', OTHER = '0x14f23F6510664a154a54dB920C910f9116C37777';
const NET = { key: 'bnb-mainnet', name: 'BNB Chain', kind: 'evm', chainId: 56, mainnet: true, explorer: 'https://bscscan.com', nativeCurrency: { symbol: 'BNB', decimals: 18 }, v2: { shared: { treasury: '0x' + 'f'.repeat(40) } } };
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
  // Without the pool's measured fee, a contract's tax is shown as the token's own, never as the pool tax.
  assert.match(text, /Token tax: \*\*0% buy \/ 5% sell/); assert.match(text, /DEX: \*\*NOT PAID\*\*\n\{e:fee\} Fees paid 24h: \*\*\$320\.00\*\*\n/);
  // One field to a line (Malik, 26 Dec 2026), and the last day's fees in the coin too when it is known.
  assert.equal(text.split('\n').length, 5); assert.ok(text.split('\n').every(l => !l.includes(' · ')));
  assert.match(detailLines({ fees24: 320, fees24Native: 2.5, nativeSymbol: 'SOL' })[0], /Fees paid 24h: \*\*\$320\.00\*\* \(3 SOL\)/);
  assert.match(detailLines({ buyTax: 0, sellTax: 0 })[0], /Token tax: \*\*0%\*\*/);
});

test('Codex details: read in one request; a refused part does not take the others with it', async () => {
  const full = { stats: { results: [{ volume24: '1000.5', totalFees24: '12', poolFees24: '10' }] }, holders: { results: [{ top10HoldersPercent: 18.5 }] }, risk: { risk: { buyTax: 0, sellTax: 0.05 } },
    life: { t: [1], totalFees: ['3'], feeBreakdown: [{ base: '0.5', priority: '1', l1Data: '0', tip: '0.5' }], volume: ['100'], volumeNativeToken: ['1'] }, recent: { t: [1], volume: ['100'], volumeNativeToken: ['0.5'], poolFees: ['1'], feeBreakdown: [{ pool: '1', tokenTax: '0' }] } };
  let calls = 0;
  const ok = async (url, o) => { calls++; assert.match(JSON.parse(o.body).query, /filterTokens.*top10HoldersPercent.*sellTax/); return { ok: true, json: async () => ({ data: full }) }; };
  assert.deepEqual(await codexDetails(TOKEN, { chain: 'bnb-mainnet', apiKey: 'k', fetchImpl: ok }), { volume24: 1000.5, fees24: 2, fees24Native: 0.01, poolFees24: 10, top10: 18.5, buyTax: 0, sellTax: 5, feesTotal: 2, feesTotalNative: 0.02, poolFeePct: 1, tokenTaxPct: 0 });
  assert.equal(calls, 1);
  const logs = [], picky = async (url, o) => { const q = JSON.parse(o.body).query; return { ok: true, json: async () => (/risk/.test(q) ? { errors: [{ message: 'plan' }] } : { data: /stats/.test(q) ? { stats: full.stats } : { holders: full.holders } }) }; };
  const d = await codexDetails(TOKEN, { chain: 'bnb-mainnet', apiKey: 'k', fetchImpl: picky, log: x => logs.push(x) });
  assert.equal(d.volume24, 1000.5); assert.equal(d.top10, 18.5); assert.equal(d.sellTax, null, 'unknown, not zero');
  assert.deepEqual(logs.find(l => l.event === 'bot_codex_details_missing'), { event: 'bot_codex_details_missing', parts: 'risk,life,recent' });
  assert.ok(logs.some(l => l.event === 'bot_codex_details_error' && l.parts === 'risk' && l.why === 'plan'), 'Codex\'s reason is logged');
  assert.deepEqual(await codexDetails(TOKEN, { chain: 'bnb-mainnet', apiKey: null }), {});
});

test('pool tax and fees paid: measured from what traders paid, exact to the cent (Malik, 26 Dec 2026)', async () => {
  // A pump.fun-style pool: 1.25% of $4,000 traded in the last day went to the pool. Since launch traders paid $812.40 on
  // top of the pool's $202.60, which is not in fees paid (Ulquiorra, 29 Dec 2026).
  // Coin prices: $150 a SOL on day one, $120 on day three (volume in dollars over volume in SOL).
  const bars = { life: { t: [1, 2, 3], totalFees: ['690.25', null, '324.75'], poolFees: ['190', null, '12.6'], volume: ['15000', '0', '1200'], volumeNativeToken: ['100', '0', '10'] }, recent: { t: [1, 2], volume: ['3000', '1000'], poolFees: ['37.5', '12.5'], feeBreakdown: [{ pool: '37.5', tokenTax: '0' }, { pool: '12.5', tokenTax: '0' }] } };
  let body = null;
  const f = async (url, o) => { body ??= JSON.parse(o.body); return { ok: true, json: async () => ({ data: { ...bars, risk: { risk: { buyTax: 0, sellTax: 0 } } } }) }; };
  const d = await codexDetails('G8GPqV87VZBTTSueNFujM9BKcHUPr1zPJbjpTuUhpump', { chain: 'solana', apiKey: 'k', fetchImpl: f, now: 1_800_000_000_000 });
  near(d.feesTotal, 812.4); near(d.feesTotalNative, 500.25 / 150 + 312.15 / 120); near(d.poolFeePct, 1.25); assert.equal(d.tokenTaxPct, 0);
  assert.match(body.query, /life:getTokenBars\(symbol:\$symbol,from:0.*resolution:"1D"/); assert.match(body.query, /recent:getTokenBars.*resolution:"60"/);
  assert.deepEqual([body.variables.symbol, body.variables.now, body.variables.day], ['G8GPqV87VZBTTSueNFujM9BKcHUPr1zPJbjpTuUhpump:1399811149', 1_800_000_000, 1_800_000_000 - 86_400]);
  const text = detailLines({ ...d, dexPaid: false, volume24: 4000, nativeSymbol: 'SOL' }).join('\n');
  assert.match(text, /DEX: \*\*NOT PAID\*\*\n\{e:fee\} Fees paid: \*\*\$812\.40\*\* \(6 SOL\)/);
  assert.match(detailLines({ feesTotal: 812.4 })[0], /Fees paid: \*\*\$812\.40\*\*/, 'dollars alone without a coin figure');
  assert.match(detailLines({ feesTotal: 90000, feesTotalNative: 500.234, nativeSymbol: 'SOL' })[0], /\(500 SOL\)/, 'whole coins, no decimals');
  assert.match(detailLines({ feesTotal: 1e6, feesTotalNative: 4321.9, nativeSymbol: 'SOL' })[0], /\(4,322 SOL\)/);
  assert.match(detailLines({ feesTotal: 50, feesTotalNative: 0.4231, nativeSymbol: 'SOL' })[0], /\(0\.42 SOL\)/, 'under one coin keeps two digits');
  const unpriced = await codexDetails('G8GPqV87VZBTTSueNFujM9BKcHUPr1zPJbjpTuUhpump', { chain: 'solana', apiKey: 'k', fetchImpl: async () => ({ ok: true, json: async () => ({ data: { life: { totalFees: ['5'], poolFees: ['0'], volume: ['0'], volumeNativeToken: ['0'] } } }) }) });
  assert.equal(unpriced.feesTotal, 5); assert.equal(unpriced.feesTotalNative, null, 'no price that day: unknown, not guessed'); assert.match(text, /Pool tax: \*\*1\.25%\*\*/);
  // A token that takes 5% on sells adds to the pool's fee on that side; too little volume measures no pool fee at all.
  assert.match(detailLines({ poolFeePct: 1.25, buyTax: 0, sellTax: 5 })[0], /Pool tax: \*\*1\.25% buy \/ 6\.25% sell/);
  const thin = await codexDetails('G8GPqV87VZBTTSueNFujM9BKcHUPr1zPJbjpTuUhpump', { chain: 'solana', apiKey: 'k', fetchImpl: async () => ({ ok: true, json: async () => ({ data: { recent: { volume: ['10'], poolFees: ['1'], feeBreakdown: [null] } } }) }) });
  assert.equal(thin.poolFeePct, null);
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
  let at = 0;
  const io = { send: async m => { sent.push(m); at++; return {}; }, deleteIncoming: async () => {}, ...(live ? { live: async m => { edits.push(m); return true; }, screenId: () => at } : {}) };
  const say = async (type, extra) => { await engine.handle({ userId: 'tg:1', platform: 'telegram', account: '@m', type, ...extra }, io); return sent.at(-1); };
  const hold = () => { wallets.ensureDefaults('tg:1', 'telegram'); held = 100n * E18; store.recordTrade({ userId: 'tg:1', network: 'bnb-mainnet', token: TOKEN, wallet: 'w', side: 'buy', native: E18 / 5n, tokens: 100n * E18, tx: '0x1', usd: 100 }); };
  return { engine, store, sent, edits, say, hold, price: v => { price = v; }, held: v => { held = v; }, advance: ms => { t += ms; } };
}
const data = m => (m?.buttons ?? []).flat().map(b => b.data).filter(Boolean);
/** Data for a card's button: its id is in the card's Refresh button. */
const on = (m, key, v = null) => `${key}:${data(m).find(d => d.startsWith('xr:')).split(':')[1]}${v == null ? '' : `:${v}`}`;

test('buying shows the receipt with Token, Positions and Home; the card then keeps the position on every paste until it is sold', async () => {
  const h = harness();
  let m = await h.say('text', { text: TOKEN });
  assert.doesNotMatch(m.text, /Your position/); assert.doesNotMatch(m.text, /DEX: |24h vol: /, 'DEX data is on the Info card only (29 Dec 2026)');
  m = await h.say('button', { data: on(m, 'xb', '0.1') });
  m = await h.say('button', { data: data(m).find(d => d.startsWith('ok:')) });
  assert.match(m.text, /Bought about 100 \$PEPE for 0\.1 BNB on BNB Chain\.\n\{e:receipt\} \[View on Bscscan\]/);
  assert.deepEqual(m.buttons.flat().map(b => b.label).filter(l => l !== 'Back'), ['Token', 'Positions', 'Home']);
  h.price(3);
  h.advance(60_000);
  // 0.1 BNB is $50, so $0.50 a token: an entry market cap of $500K. Now $3 each.
  for (let i = 0; i < 3; i++) {
    m = await h.say('text', { text: TOKEN });
    assert.match(m.text, /Your position/); assert.match(m.text, /Avg entry MC: \*\*\$500\.0K\*\*\n\{e:mcap\} Current MC: \*\*\$3\.00M/);
    assert.match(m.text, /PnL: \*\*\+0\.5 BNB \(\+\$250\.00\) · \+500\.0%/);
  }
  assert.doesNotMatch((await h.say('text', { text: OTHER })).text, /Your position/, 'another token has its regular card');
  m = await h.say('text', { text: TOKEN });
  m = await h.say('button', { data: on(m, 'xs', '100') });
  m = await h.say('button', { data: data(m).find(d => d.startsWith('ok:')) });
  assert.match(m.text, /Sold 100 \$PEPE/);
  assert.doesNotMatch((await h.say('text', { text: TOKEN })).text, /Your position/);
});

test('a wallet that does not answer is not shown as a sold position', async () => {
  const h = harness(); h.hold();
  h.engine.tokenTools.tokenBalance = async () => { throw new Error('timeout'); };
  assert.match((await h.say('text', { text: TOKEN })).text, /position could not be read/);
});

test('live: every card updates itself every 15 seconds for 2 hours after it was opened, without a time stamp; Refresh shows one', async () => {
  const h = harness({ live: true }); h.hold();
  let m = await h.say('text', { text: TOKEN });
  assert.equal(LIVE_EVERY_MS, 15_000); assert.equal(LIVE_FOR_MS, 2 * 60 * 60_000);
  assert.doesNotMatch(m.text, /updated|\{e:live\}/, 'no time stamp on a pasted card');
  const job = [...h.engine.liveCards.values()][0];
  h.price(4); h.advance(15_000);
  assert.equal(await h.engine.liveTick(job), true);
  assert.match(h.edits.at(-1).text, /PnL: \*\*\+0\.6 BNB \(\+\$300\.00\)/); assert.match(h.edits.at(-1).text, /Current MC: \*\*\$4\.00M/);
  assert.doesNotMatch(h.edits.at(-1).text, /updated/);
  assert.deepEqual(data(h.edits.at(-1)), data(m), 'the same buttons, Back included');
  await h.say('command', { command: 'help' });
  assert.equal(h.engine.liveCards.size, 1, 'the card stays in the chat and keeps updating');
  // Refresh: the read time shows on that edit only.
  m = await h.say('button', { data: data(m).find(d => /^xr:\w+:r$/.test(d)), messageId: job.at });
  assert.match(m.text, /\{e:clock\} updated \d\d:\d\d:\d\d UTC\n.*\[Share\]/);
  const again = [...h.engine.liveCards.values()][0]; h.advance(15_000);
  assert.equal(await h.engine.liveTick(again), true); assert.doesNotMatch(h.edits.at(-1).text, /updated/, 'gone on the next update');
  // A card opened more than two hours ago no longer updates; a user keeps their last five cards live.
  h.advance(LIVE_FOR_MS);
  assert.equal(await h.engine.liveTick(again), false);
  for (let i = 0; i < 7; i++) await h.say('text', { text: TOKEN });
  assert.equal(h.engine.liveJobs('tg:1').length, MAX_LIVE_PER_USER);
  await h.engine.stopLive('tg:1'); assert.equal(h.engine.liveCards.size, 0);
});

test('a buy from a live card shows its position on the card\'s next update', async () => {
  const h = harness({ live: true });
  const m = await h.say('text', { text: TOKEN }), job = [...h.engine.liveCards.values()][0];
  assert.doesNotMatch(m.text, /Your position/);
  const r = await h.say('button', { data: on(m, 'xb', '0.1') });
  await h.say('button', { data: data(r).find(d => d.startsWith('ok:')) });
  h.advance(15_000);
  assert.equal(await h.engine.liveTick(job), true); assert.match(h.edits.at(-1).text, /Your position/);
});

test('the balance line: the wallet count, the coin across every wallet and cash, without the wallet name', async () => {
  const h = harness();
  let m = await h.say('text', { text: TOKEN });
  assert.match(m.text, /^\{e:bnb\} 10(\.0+)?( · \{e:usdc\} [\d.]+)?$/m); assert.doesNotMatch(m.text, /Main EVM|Main Solana|\{e:wallets\}/);
  h.engine.wallets.generate('tg:1', 'evm', 'Second');
  m = await h.say('text', { text: TOKEN });
  assert.match(m.text, /^\{e:wallets\}\(2\) · \{e:bnb\} 20(\.0+)?( · \{e:usdc\} [\d.]+)?$/m);
});

test('Telegram: a live update edits only the card on screen, never a new message', async () => {
  let next = 5;
  const calls = [], api = { call: async (method, body) => { calls.push(method); if (method === 'editMessageText' && body.message_id === 9) throw Object.assign(new Error('message to edit not found'), { code: 400 }); return { message_id: method === 'sendMessage' ? next++ : body.message_id ?? 5 }; } };
  const bot = new TelegramBot({ api, engine: null, emoji: {} }), io = bot.io({ type: 'text', chatId: 1, messageId: 4 });
  assert.equal(await io.live({ text: 'x' }), false, 'nothing on screen yet');
  await io.send({ text: 'card' }); io.close();
  assert.equal(await io.live({ text: 'y' }), true); assert.equal(calls.at(-1), 'editMessageText');
  bot.screens.set(1, 6);
  const n = calls.length;
  assert.equal(await io.live({ text: 'z' }), false, 'the user is on another screen'); assert.equal(calls.length, n);
  // A token card stays in the chat: it is edited wherever it is, and nothing but a card is drawn over it.
  const io2 = bot.io({ type: 'text', chatId: 1, messageId: 10 });
  await io2.send({ text: 'card', card: true }); io2.close();
  const at = io2.screenId(); bot.screens.set(1, 6);
  assert.equal(await io2.live({ text: 'card 2' }, at), true);
  const deletes = calls.filter(c => c === 'deleteMessage').length;
  const io3 = bot.io({ type: 'button', chatId: 1, messageId: at, data: 'xb:c1:0.1' });
  await io3.send({ text: 'review' });
  assert.notEqual(io3.screenId(), at, 'a card\'s button opens its screen below the card');
  bot.screens.set(1, at); const io5 = bot.io({ type: 'command', chatId: 1, messageId: 90 }); await io5.send({ text: 'help' });
  assert.equal(calls.filter(c => c === 'deleteMessage').length, deletes + 1, 'only the typed command is tidied away, never the card');
  const io4 = bot.io({ type: 'button', chatId: 1, messageId: 77, data: 'xr:c1:r', onCard: true });
  await io4.send({ text: 'card', card: true });
  assert.equal(io4.screenId(), 77, 'Refresh edits a card in place, also one sent before a restart');
});

test('Telegram: a button on a card is known from the card\'s own Refresh button', () => {
  const ev = toEvent({ callback_query: { id: 'q', data: 'xb:c1:0.1', from: { id: 5 }, message: { message_id: 3, chat: { id: 5, type: 'private' }, reply_markup: { inline_keyboard: [[{ text: 'Refresh', callback_data: 'xr:c1:r' }]] } } } });
  assert.equal(ev.onCard, true);
  assert.equal(toEvent({ callback_query: { id: 'q', data: 'menu', from: { id: 5 }, message: { message_id: 3, chat: { id: 5, type: 'private' } } } }).onCard, false);
});

test('sell to cash: $50, $100, $500, or any amount or percent typed after $X, on one row like the sells', async () => {
  const h = harness(); h.hold();
  const reviews = []; h.engine.cashOn = () => true; h.engine.cashReview = async (u, io, a) => { reviews.push([a.kind, a.pct]); return io.send({ text: 'review' }); };
  const m = await h.say('text', { text: TOKEN }), cs = data(m).filter(d => d.startsWith('cs:')).map(d => d.split(':')[2]);
  assert.deepEqual(cs, ['a50', 'a100', 'a500', 'x']);
  assert.deepEqual(m.buttons.find(r => r.some(b => b.data?.startsWith('cs:'))).map(b => b.label), ['$50', '$100', '$500', '$X']);
  assert.ok(m.buttons.flat().filter(b => b.data?.startsWith('cs:')).every(b => b.icon === 'usdc' && b.style === 'danger'), 'the USDC icon, in red');
  const id = data(m).find(d => d.startsWith('cs:')).split(':')[1];
  await h.say('button', { data: `cs:${id}:25` });   // a card sent before 29 Dec 2026: a percent
  assert.match((await h.say('button', { data: `cs:${id}:x` })).text, /How much \*\*\$PEPE\*\* do you want to sell into USDC/);
  assert.match((await h.say('text', { text: '0%' })).text, /percent above 0/);
  await h.say('text', { text: '37.5%' });
  assert.deepEqual(reviews, [['sell', 25], ['sell', 37.5]]);
});

test('/positions shows each holding\'s live profit and a button that opens its card', async () => {
  const h = harness(); h.hold();
  let m = await h.say('command', { command: 'positions' });
  // By ticker, with entry, market cap now and profit (Malik, 26 Dec 2026), even when the chain only gives a short address.
  h.engine.anyTokenTools.evmToken = async (p, a) => ({ address: a, symbol: '0x04f2…7777', name: '', decimals: 18 });
  m = await h.say('command', { command: 'positions' });
  assert.match(m.text, /\*\*\$PEPE\*\* on BNB Chain: 100 held · worth \$200\.00\n {2}\{e:pin\} Avg entry MC: \*\*\$1\.00M\*\*\n {2}\{e:mcap\} Current MC: \*\*\$2\.00M\*\*\n {2}\{e:up\} PnL: \*\*\+0\.2 BNB \(\+\$100\.00\) · \+100\.0%/);
  assert.ok(m.buttons.flat().some(b => b.label === '$PEPE'), 'the button names the ticker too');
  m = await h.say('button', { data: data(m).find(d => d.startsWith('xr:')) });
  assert.match(m.text, /Your position/); assert.match(m.text, /MC: \$2\.00M/);
});

test('the token card shares a buy link with the user\'s referral code; it opens that card for a friend and links them', async () => {
  const h = harness(); h.hold(); h.engine.botUsername = 'ElpidaLaunchBot';
  const card = await h.say('text', { text: TOKEN });
  assert.match(card.text, /\[Share\]\(https:\/\/t\.me\/ElpidaLaunchBot\?start=t_s_c\w+\)/);
  const m = await h.say('button', { data: on(card, 'xsh') }), share = m.buttons.flat().find(b => b.label === 'Post on Telegram');
  assert.match(m.text, /Share \$PEPE and earn/); assert.match(m.text, /up to 30%\*\* of Elpida's 1% bot fee/);
  const u = new URL(share.url); assert.equal(u.origin + u.pathname, 'https://t.me/share/url'); assert.equal(u.searchParams.get('text'), 'Buy $PEPE on Elpida');
  const link = new URL(u.searchParams.get('url')), start = link.searchParams.get('start');
  assert.equal(link.origin + link.pathname, 'https://t.me/ElpidaLaunchBot');
  assert.match(start, /^ref_[a-z0-9_]{3,32}-[A-Za-z0-9]{10}$/); assert.ok(start.length <= 64, 'fits Telegram\'s start parameter');
  assert.equal(start, new URL(new URL(h.engine.shareUrl('tg:1', { chain: 'bnb-mainnet', address: TOKEN, symbol: 'PEPE' })).searchParams.get('url')).searchParams.get('start'), 'the same token keeps its code');
  const seen = [], io = { send: async x => { seen.push(x); return {}; }, deleteIncoming: async () => {} };
  await h.engine.handle({ userId: 'tg:2', platform: 'telegram', account: '@friend', type: 'command', command: 'start', args: [start] }, io);
  assert.match(seen.find(x => /friend's link/.test(x.text ?? ''))?.text ?? '', /cashback/);
  assert.match(seen.at(-1).text, /\*\*\$PEPE\*\*.* · \{e:bnb\} BNB Chain/, 'the friend lands on the token card');
  assert.equal(h.store.referrer('tg:2'), 'tg:1');
  // An unknown token code falls back to the home card.
  await h.engine.handle({ userId: 'tg:3', platform: 'telegram', account: '@other', type: 'command', command: 'start', args: [start.replace(/-.{10}$/, '-ZZZZZZZZZZ')] }, io);
  assert.doesNotMatch(seen.at(-1).text, /BNB Chain\n/);
});

test('tickers and names in other scripts get their English; Latin ones are left alone (Malik, 26 Dec 2026)', async () => {
  assert.equal(sourceLanguage('我要一杯'), 'zh-CN'); assert.equal(sourceLanguage('ポチ'), 'ja'); assert.equal(sourceLanguage('김치'), 'ko'); assert.equal(sourceLanguage('ПЕПЕ'), 'ru');
  assert.equal(sourceLanguage('PEPE'), null); assert.equal(sourceLanguage('🐸 2.0'), null);
  let asked = null;
  const api = async url => { const u = new URL(url); if (u.hostname !== 'api.mymemory.translated.net') throw new Error('down'); asked = u; return { ok: true, json: async () => ({ responseStatus: 200, responseData: { translatedText: 'I want a cup' } }) }; };
  assert.equal(await toEnglish('我要一杯', { fetchImpl: api }), 'I want a cup');
  assert.equal(asked.searchParams.get('langpair'), 'zh-CN|en'); assert.equal(asked.searchParams.get('q'), '我要一杯');
  assert.equal(await toEnglish('PEPE', { fetchImpl: api }), null, 'nothing to translate');
  assert.equal(await toEnglish('我要一杯', { fetchImpl: async () => ({ ok: true, json: async () => ({ responseStatus: 429, responseData: { translatedText: 'MYMEMORY WARNING: YOU USED ALL AVAILABLE FREE TRANSLATIONS' } }) }) }), null);
  assert.equal(await toEnglish('我要一杯', { fetchImpl: async () => { throw new Error('down'); } }), null);
  // Google's public endpoint answers when MyMemory does not (26 Dec 2026: no English showed live).
  const google = async url => { const u = new URL(url); if (u.hostname !== 'translate.googleapis.com') return { ok: false, status: 403, json: async () => ({}) }; assert.equal(u.searchParams.get('tl'), 'en'); return { ok: true, json: async () => [[['I want a cup', '我要一杯', null]], null, 'zh-CN'] }; };
  assert.equal(await toEnglish('我要一杯', { fetchImpl: google }), 'I want a cup');
  // On the card: the ticker and the name each with their English.
  const h = harness();
  h.engine.anyTokenTools.lookup = async () => [{ chain: 'bnb-mainnet', symbol: '我要一杯', name: '咖啡我喝', priceUsd: 2, mcap: 2e6, liquidityUsd: 5e4, volume24Usd: 1, url: null }];
  h.engine.translator = async t => ({ 我要一杯: 'I want a cup', 咖啡我喝: 'I drink coffee' })[t] ?? null;
  const m = await h.say('text', { text: TOKEN });
  assert.match(m.text, /\*\*\$我要一杯 \(I want a cup\)\*\* · 咖啡我喝 \(I drink coffee\) · \{e:bnb\} BNB Chain/);
});

test('the card quotes what one coin buys at the market price', async () => {
  const h = harness();
  // BNB at $500 and the token at $2: 1 BNB buys 250.
  let m = await h.say('text', { text: TOKEN });
  assert.match(m.text, /\{e:swap\} 1 BNB ≈ \*\*250\*\* \$PEPE/);
  h.price(0.0000173); h.advance(60_000);
  m = await h.say('text', { text: TOKEN });
  assert.match(m.text, /1 BNB ≈ \*\*28\.90M\*\* \$PEPE|1 BNB ≈ \*\*28\.9M\*\* \$PEPE/);
});

test('positions: a trade history splits into positions; figures in the coin and in dollars', () => {
  const t = (side, tokens, native, usd, at) => ({ side, tokens: String(tokens), native: String(native), usd, at });
  const list = [t('buy', 100, 10n ** 17n, 50, 1), t('sell', 99, 2n * 10n ** 17n, 100, 2), t('sell', 1, 0, 0, 3), t('buy', 10, 10n ** 16n, 5, 4)];
  const ps = positionsOf(list);
  assert.deepEqual(ps.map(p => [p.closed, p.trades.length, p.from, p.to]), [[true, 2, 1, 2], [false, 1, 4, 4]], 'dust left after a sell-out does not hold the position open');
  const f = figuresOf(ps[0], 18); near(f.native.pnl, 0.1); near(f.usd.pnl, 50); near(f.usd.pct, 100);
  assert.equal(figuresOf({ trades: [t('buy', 1, 0, null, 1), t('sell', 1, 0, 3, 2)] }, 18).usd, null, 'a trade with no dollar value: no dollar figure');
  assert.equal(justClosed(list.slice(0, 2)), true); assert.equal(justClosed(list.slice(0, 1)), false); assert.equal(justClosed([t('buy', 100, 1, 1, 1), t('sell', 40, 1, 1, 2)]), false, 'a partial sale');
});

test('selling out brings the PnL card by itself, a partial sale does not; /positions drops it and /trades keeps it', async () => {
  const h = harness(); h.hold(); h.engine.botUsername = 'ElpidaLaunchBot';
  const media = [];
  h.engine.showPnl = async (u, io, id) => { media.push(id); return io.send({ text: 'pnl card' }); };
  let left = 100n * E18; h.engine.anyTokenTools.evmTrade = async ({ side, amountIn }) => { left -= BigInt(amountIn); h.held(left); return { hash: '0x' + 'b'.repeat(64), out: E18 / 10n }; };
  const io = { send: async m => { h.sent.push(m); return {}; }, sendMedia: async () => ({}), deleteIncoming: async () => {} };
  const say = async (type, extra) => { await h.engine.handle({ userId: 'tg:1', platform: 'telegram', account: '@m', type, ...extra }, io); return h.sent.at(-1); };
  let m = await say('text', { text: TOKEN });
  m = await say('button', { data: on(m, 'xs', '25') });
  await say('button', { data: data(m).find(d => d.startsWith('ok:')) });
  assert.equal(media.length, 0, 'a partial sale shows no PnL card');
  m = await say('text', { text: TOKEN });
  m = await say('button', { data: on(m, 'xs', '100') });
  await say('button', { data: data(m).find(d => d.startsWith('ok:')) });
  assert.equal(media.length, 1, 'selling out does');
  assert.ok(h.sent.some(x => /position is closed\. Here is its PnL card/.test(x.text ?? '')));
  m = await h.say('command', { command: 'positions' });
  assert.match(m.text, /no open positions/); assert.ok(data(m).includes('go:trades'));
  m = await h.say('command', { command: 'trades' });
  assert.match(m.text, /Your trades/); assert.match(m.text, /\*\*\$PEPE\*\* · BNB Chain · closed/);
  assert.match(m.text, /Bought \$100\.00 · Sold \$/); assert.match(m.text, /PnL: \*\*/);
  assert.ok(data(m).some(d => d.startsWith('xp:')), 'a closed trade opens its PnL card');
});

test('admin data check: what Codex answers with this server\'s key, part by part', async () => {
  const none = await codexProbe({ apiKey: null });
  assert.ok(none.every(r => !r.ok && /not set/.test(r.why)));
  const f = async (url, o) => { const q = JSON.parse(o.body).query; return { ok: true, json: async () => (/getTokenBars/.test(q) ? { errors: [{ message: 'Field "feeBreakdown" requires a higher plan' }] } : { data: { x: 1 } }) }; };
  const rows = await codexProbe({ apiKey: 'k', fetchImpl: f });
  assert.deepEqual(rows.filter(r => !r.ok).map(r => r.part), ['life', 'recent', 'lifeAlt']);
  assert.match(rows.find(r => r.part === 'life').why, /higher plan/);
});
