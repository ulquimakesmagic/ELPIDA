// PnL cards and videos, and each user's own sell buttons (Malik, 21 Dec 2026: "new designs for the bot, much much more
// better 4k designs and also sell buttons should be 25%, 50%, X% in which they can be customized by each user and also
// capable of making pnl unto short videos").
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { BotStore } from '../apps/bots/core/store.mjs';
import { WalletService } from '../apps/bots/core/wallets.mjs';
import { CodeGuard } from '../apps/bots/core/auth.mjs';
import { BotEngine } from '../apps/bots/core/engine.mjs';
import { sellPresets, parseSellPresets, parsePercent, shareOf } from '../apps/bots/core/tokens.mjs';
import { pnlInUsd, renderCard, renderVideo, ffmpegReady, clipPoster, MAX_BACKGROUND_BYTES } from '../apps/bots/core/pnl-card.mjs';
import { buildReplay, replayScene, editScene, editThemes, EDIT } from '../apps/bots/core/pnl-video-scenes.mjs';
import { positionOf } from '../apps/bots/core/position.mjs';
import { candleSizes, priceHistory } from '../apps/bots/core/price-history.mjs';
import { pictureUrls, publicAddress, publicLookup, publicGet } from '../apps/bots/core/pictures.mjs';
import { TelegramBot } from '../apps/bots/telegram/bot.mjs';
import { iconUrl } from '../apps/bots/core/any-token.mjs';
import { formatUsd, formatPct, glyphWidth, sceneOps, opsToSvg, backgroundSvg, SCENE_THEMES, lookOf, nextTheme, sceneSize } from '../apps/web/pnl-scene.mjs';

const KEY = Buffer.alloc(32, 9), TREASURY = '0x' + 'f'.repeat(40), OUTSIDE = '0x04f23F6510664a154a54dB920C910f9116C37777';
const BNB = { key: 'bnb-mainnet', name: 'BNB Chain', kind: 'evm', mainnet: true, chainId: 56, explorer: 'https://x.example', nativeCurrency: { symbol: 'BNB', decimals: 18 }, v2: { shared: { treasury: TREASURY } } };
const E18 = 10n ** 18n;

function harness() {
  let t = 1_800_000_000_000;
  const store = new BotStore(':memory:', { now: () => t }), wallets = new WalletService({ store, masterKey: KEY }), codes = new CodeGuard({ store, masterKey: KEY, now: () => t });
  const sent = [], media = [], calls = [];
  const state = { held: 4n * E18, price: 10n ** 15n };
  const engine = new BotEngine({ store, wallets, codes, networks: [BNB], providerFor: n => ({ key: n.key, getBalance: async () => E18 }), now: () => t, eventsPerMinute: 1000, market: async () => [], publishMetadata: async () => 'ipfs://x' });
  engine.tokenTools = { findToken: async () => { throw new Error('not Elpida'); }, tokenBalance: async () => state.held };
  engine.anyTokenTools = {
    // The token at $0.50, BNB at $600 (looked up by its wrapped token).
    lookup: async a => (a.startsWith('0xbb4c') ? [{ chain: 'bnb-mainnet', priceUsd: 600 }] : [{ chain: 'bnb-mainnet', symbol: 'FOMO', name: 'Fomo', priceUsd: 0.5, mcap: 1e6, liquidityUsd: 5e4, url: null, icon: null }]),
    evmToken: async (p, a) => ({ address: a, symbol: 'FOMO', name: 'Fomo', decimals: 18 }),
    evmQuote: async a => ({ out: a.amountIn * state.price / E18 }),
    evmTrade: async a => { calls.push(a); return { hash: '0x' + 'a'.repeat(64), out: a.amountIn * state.price / E18 }; },
  };
  engine.pnlKit = {
    renderCard: async (fig, look, o) => { calls.push(['card', fig, look, o]); return Buffer.from('jpg'); },
    renderVideo: async (fig, look, o) => { calls.push(['video', fig, look, o]); return { bytes: Buffer.from('mp4'), width: 1920, height: 1080 }; },
    ffmpegReady: async () => state.ffmpeg !== false,
    clipPoster: async bytes => { calls.push(['poster', bytes]); return Buffer.from('poster'); },
    priceHistory: async o => { calls.push(['history', o]); return state.history ?? null; },
  };
  const io = { send: async m => { sent.push(m); return {}; }, sendMedia: async m => { media.push(m); sent.push({ text: m.caption ?? '', buttons: m.buttons, media: m }); return { message_id: m.editId ?? (m.replace ? 500 : 500 + media.length) }; }, deleteIncoming: async () => {} };
  const say = async (type, extra) => { await engine.handle({ userId: 'tg:1', platform: 'telegram', account: '@malik_test', type, ...extra }, io); return sent.at(-1); };
  return { store, engine, sent, media, calls, say, state, tick: ms => { t += ms; } };
}
const data = m => (m?.buttons ?? []).flat().map(b => b.data).filter(Boolean);
const labels = m => (m?.buttons ?? []).flat().map(b => b.label);

test('sell presets: three whole percents from 1 to 100, typed in any common way', () => {
  assert.deepEqual(sellPresets(undefined), [25, 50, 100]);
  assert.deepEqual(sellPresets([10, 33, 100]), [10, 33, 100]);
  assert.deepEqual(sellPresets([10, 0, 100]), [25, 50, 100]);
  assert.deepEqual(parseSellPresets('10% , 33%, 100'), [10, 33, 100]);
  assert.throws(() => parseSellPresets('10 20'), /three percents/);
  assert.throws(() => parseSellPresets('10 20 150'), /1 to 100/);
  assert.equal(parsePercent('37%'), 37); assert.equal(parsePercent('12.5'), 12.5);
  assert.throws(() => parsePercent('0')); assert.throws(() => parsePercent('101'));
  assert.equal(shareOf(1000n, 12.5), 125n); assert.equal(shareOf(3n * E18, 100), 3n * E18);
});

test('each user sets their own sell buttons in /settings; the token card shows them and Sell X% sells any share', async () => {
  const h = harness();
  let m = await h.say('text', { text: OUTSIDE });
  assert.deepEqual(m.buttons.find(r => r.some(b => /^xs:/.test(b.data))).map(b => b.label), ['Sell 25%', '50%', '100%', 'X%'], 'one row');
  m = await h.say('command', { command: 'settings' });
  assert.match(m.text, /Sell buttons on token cards: \*\*25%, 50%, 100%\*\*/);
  await h.say('button', { data: 'sellset' });
  await h.say('text', { text: '10 33 75' });
  assert.ok(h.sent.some(x => /Sell buttons set to 10%, 33%, 75%/.test(x.text)));
  assert.deepEqual(h.store.settings('tg:1').sellPresets, [10, 33, 75]);
  // Another user keeps the defaults.
  assert.deepEqual(h.engine.sellPresetsOf('tg:2'), [25, 50, 100]);
  m = await h.say('text', { text: OUTSIDE });
  assert.deepEqual(m.buttons.find(r => r.some(b => /^xs:/.test(b.data))).map(b => b.label), ['Sell 10%', '33%', '75%', 'X%']);
  const card = data(m).find(d => d.startsWith('xs:')).split(':')[1];
  m = await h.say('button', { data: `xs:${card}:33` });
  assert.match(m.text, /Review/);
  assert.match(m.text, /Sell 1\.32 \$FOMO/, '33% of 4');
  // An old preset that is no longer one of theirs does nothing.
  const before = h.sent.length; await h.say('button', { data: `xs:${card}:50` }); assert.equal(h.sent.length, before);
  // Sell X%
  m = await h.say('button', { data: `xx:${card}:pct` });
  assert.match(m.text, /What percent of your \$FOMO/);
  m = await h.say('text', { text: '12.5%' });
  assert.match(m.text, /Sell 0\.5 \$FOMO/, '12.5% of 4');
  // Back to the defaults
  await h.say('button', { data: 'sellset:reset' });
  assert.deepEqual(h.engine.sellPresetsOf('tg:1'), [25, 50, 100]);
});

test('dollar PnL: bought, sold and holding, with old trades valued at today\'s coin price', () => {
  const trades = [{ side: 'buy', native: String(E18), usd: null, tokens: 2n * E18 }, { side: 'buy', native: '0', usd: 400, tokens: E18 }, { side: 'sell', native: String(E18 / 2n), usd: null, tokens: E18 }];
  const f = pnlInUsd(trades, { held: 2n * E18, decimals: 18, priceUsd: 250, nativeUsd: 600, nativeDecimals: 18 });
  assert.equal(f.boughtUsd, 1000); assert.equal(f.soldUsd, 300); assert.equal(f.holdUsd, 500);
  assert.equal(f.pnlUsd, -200); assert.equal(f.pnlPct, -20);
  assert.equal(pnlInUsd([{ side: 'buy', native: String(E18), usd: null }], { held: 0n, priceUsd: 1, nativeUsd: null }).known, false, 'no coin price: no card');
  assert.equal(pnlInUsd([{ side: 'sell', native: '1', usd: 5 }], { held: 0n, priceUsd: 1, nativeUsd: 1 }).known, false, 'no buy: no card');
});

test('tokens received or sent by transfer are left out of the PnL, as on the token card', () => {
  const buy = { side: 'buy', native: '0', usd: 100, tokens: 100n * E18 }, sell = { side: 'sell', native: '0', usd: 75, tokens: 50n * E18 }, at = { decimals: 18, priceUsd: 2, nativeUsd: 600, nativeDecimals: 18 };
  const same = (trades, held) => { const f = pnlInUsd(trades, { ...at, held }), p = positionOf(trades, { ...at, held }); assert.ok(Math.abs(f.pnlUsd - p.usd.pnl) < 1e-6 && Math.abs(f.pnlPct - p.usd.pct) < 1e-6, `${f.pnlUsd} and ${p.usd.pnl}`); return f; };
  let f = same([buy], 100n * E18); assert.deepEqual([f.pnlUsd, f.moved], [100, false]);
  f = same([buy], 1100n * E18); assert.deepEqual([f.boughtUsd, f.holdUsd, f.pnlUsd, f.moved], [100, 200, 100, true], '1,000 received are no profit');
  f = same([buy], 40n * E18); assert.deepEqual([f.boughtUsd, f.holdUsd, f.pnlUsd, f.moved], [40, 80, 40, true], '60 sent away are no loss');
  f = same([buy, sell], 50n * E18); assert.deepEqual([f.boughtUsd, f.soldUsd, f.holdUsd, f.pnlUsd, f.moved], [100, 75, 100, 75, false]);
  same([buy, sell], 20n * E18);
  // Received tokens sold too: only as many as were bought count.
  f = pnlInUsd([buy, { ...sell, usd: 400, tokens: 200n * E18 }], { ...at, held: 0n }); assert.deepEqual([f.boughtUsd, f.soldUsd, f.pnlUsd, f.held, f.moved], [100, 200, 100, 0n, true]);
  assert.equal(pnlInUsd([buy], { ...at, held: 0n }).buyPart, 0, 'all of it sent away');
  // The replay's running figure ends on the same number.
  f = pnlInUsd([buy, sell], { ...at, held: 20n * E18 });
  const r = buildReplay({ bars: [{ t: 0, o: 1, c: 1 }, { t: 10, o: 1, c: 2 }], seconds: 10, from: 0, to: 20, priceUsd: 2, trades: [{ t: 0, side: 'buy', usd: 100, tokens: 100, part: f.buyPart }, { t: 10, side: 'sell', usd: 75, tokens: 50, part: f.sellPart }] });
  assert.ok(Math.abs(r.live(20).pnl - f.pnlUsd) < 1e-6);
});

/** A card for 2 BNB of FOMO, bought through the bot: returns its id. */
async function bought(h) {
  const m = await h.say('text', { text: OUTSIDE }), card = data(m).find(d => d.startsWith('xp:')).split(':')[1];
  const price = h.state.price; h.state.price = 2000n * E18; // 4,000 FOMO for the 2 BNB
  await h.say('button', { data: `xx:${card}:buy` }); await h.say('text', { text: '2' });
  await h.say('button', { data: data(h.sent.at(-1)).find(d => d.startsWith('ok:')) });
  h.state.price = price; h.state.held = 4000n * E18; return card;
}
const photos = h => h.media.filter(m => m.kind === 'photo'), files = h => h.media.filter(m => m.kind === 'document'), drawn = h => h.calls.filter(c => c[0] === 'card').at(-1);

test('the card says when received tokens are left out, and is not drawn when nothing bought is left or a wallet did not answer', async () => {
  const h = harness(), card = await bought(h), pnl = () => h.say('button', { data: `xp:${card}` });
  await pnl(); assert.doesNotMatch(photos(h).at(-1).caption, /left out/); const was = drawn(h)[1].pnlUsd;
  h.state.held = 9000n * E18; await pnl();
  assert.equal(drawn(h)[1].pnlUsd, was); assert.equal(drawn(h)[1].holdUsd, 2000); assert.match(photos(h).at(-1).caption, /received or sent are left out/);
  const cards = photos(h).length;
  h.state.held = 0n; await pnl(); assert.ok(h.sent.some(m => /left your wallets without being sold/.test(m.text)));
  h.engine.tokenTools.tokenBalance = async () => { throw new Error('node down'); };
  await pnl(); assert.ok(h.sent.some(m => /could not read your \$FOMO balance/.test(m.text))); assert.equal(photos(h).length, cards);
});

test('a PnL card: always 4K, sent as a picture and as the file Telegram leaves alone; its switches swap both in place', async () => {
  const h = harness();
  const empty = await h.say('text', { text: OUTSIDE });
  assert.match((await h.say('button', { data: data(empty).find(d => d.startsWith('xp:')) })).text, /no buys of \$FOMO from this bot on record/);
  const card = await bought(h), trade = h.store.trades('tg:1', 'bnb-mainnet', OUTSIDE)[0];
  assert.ok(Math.abs(trade.usd - 1200) < 1, `bought for about $1,200, recorded ${trade.usd}`);
  await h.say('button', { data: `xp:${card}` });
  const [, fig, look, opts] = drawn(h), m = photos(h).at(-1);
  assert.equal(fig.symbol, 'FOMO'); assert.equal(fig.chain, 'BNB Chain'); assert.equal(fig.user, '@malik_test'); assert.ok(!('date' in fig), 'no date on the card');
  assert.equal(fig.holdUsd, 2000); assert.ok(Math.abs(fig.pnlUsd - 800) < 1); assert.equal(look.theme, 'lantern');
  assert.equal(opts.edge, 3840); assert.equal(m.replace, false);
  assert.match(m.caption, /\$FOMO PnL: \+\$80\d\.\d\d \(\+6\d\.\d\d%\)/);
  // The menu: every button has an Elpida icon, and there is no glow, shade or 4K button.
  assert.deepEqual(labels(m), ['Prev art', 'Next art', 'Trade replay', 'Video edit', 'Upload art', 'Landscape', 'Name on', 'Token', 'Home']);
  assert.ok(m.buttons.flat().every(b => b.icon));
  assert.match(files(h).at(-1).filename, /elpida-pnl-FOMO-3840x2160\.jpg/); assert.equal(files(h).at(-1).bytes, m.bytes, 'the same 4K card');
  // Switches: saved, and the picture is replaced, not sent again.
  await h.say('button', { data: `pv:${card}:art:1`, messageId: 500 });
  assert.equal(photos(h).at(-1).replace, true);
  assert.equal(h.store.settings('tg:1').pnl.theme, nextTheme('lantern'));
  await h.say('button', { data: `pv:${card}:portrait` }); await h.say('button', { data: `pv:${card}:name` });
  await h.say('button', { data: `pv:${card}:glow` });   // a button on an old card
  assert.deepEqual(h.engine.pnlLook('tg:1'), { theme: 'aurora', glow: true, overlay: true, portrait: true, name: false });
  h.store.setSetting('tg:1', 'pnl', { glow: false, overlay: false });
  assert.deepEqual([h.engine.pnlLook('tg:1').glow, h.engine.pnlLook('tg:1').overlay], [true, true], 'an old "off" no longer counts');
});

test('the 4K file under a card is replaced once the switches rest, not on every tap', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const h = harness(), sent = [], io = { sendMedia: async m => { sent.push(m); return { message_id: 9 }; } };
  await h.engine.sendPnlFile('tg:1', io, 8, { bytes: 'a' }); assert.equal(sent.length, 1);
  await h.engine.sendPnlFile('tg:1', io, 8, { bytes: 'b' }); await h.engine.sendPnlFile('tg:1', io, 8, { bytes: 'c' });
  assert.equal(sent.length, 1); t.mock.timers.tick(3000);
  assert.deepEqual(sent.slice(1), [{ bytes: 'c', editId: 9 }]);
});

test('trade replay and video edit: one at a time, and no replay without real prices', async () => {
  const h = harness(), card = await bought(h);
  await h.say('button', { data: `pm:${card}:replay` });
  assert.match(h.sent.at(-1).text, /could not get the price history of \$FOMO/); assert.equal(h.calls.filter(c => c[0] === 'video').length, 0);
  const now = h.engine.now() / 1000;
  h.state.history = { bars: Array.from({ length: 8 }, (_, i) => ({ t: now - 80 + i * 10, o: .3, h: .5, l: .3, c: .3 + i * .02 })), seconds: 10, source: 'geckoterminal' };
  await h.say('button', { data: `pm:${card}:replay` });
  const v = h.calls.filter(c => c[0] === 'video').at(-1);
  assert.equal(v[3].replay.marks.length, 1); assert.equal(v[3].replay.line.at(-1).p, .5, 'ends at the market price now');
  assert.equal(h.media.at(-1).kind, 'video'); assert.match(h.media.at(-1).caption, /trade replay.*\nPrice data: \[GeckoTerminal\]/s);
  await h.say('button', { data: `pm:${card}:edit` }); assert.match(h.sent.at(-1).text, /One video at a time/);
  h.tick(31_000); await h.say('button', { data: `pm:${card}:edit` });
  assert.equal(h.calls.filter(c => c[0] === 'video').at(-1)[3].replay, null); assert.match(h.media.at(-1).filename, /edit\.mp4$/);
  h.tick(31_000); h.state.ffmpeg = false; await h.say('button', { data: `pm:${card}:edit` });
  assert.match(h.sent.at(-1).text, /not switched on on this server yet/);
});

test('the replay follows the trade: what was in, the running PnL, the average entry and the high after the first buy', () => {
  const bars = [1, 5, 1, 2, 4, 3].map((c, i, a) => ({ t: 100 + i * 10, o: a[i - 1] ?? 1, h: c, l: c, c }));
  const r = buildReplay({ bars, seconds: 10, from: 100, to: 170, supply: 1000, priceUsd: 3, trades: [{ t: 130, side: 'buy', usd: 10, tokens: 10 }, { t: 150, side: 'sell', usd: 20, tokens: 5 }] });
  assert.equal(r.live(120).pnl, 0); assert.equal(r.live(130).pnl, 0); assert.equal(r.live(140).pnl, 10, 'ten tokens bought at 1, now 2');
  assert.equal(r.live(170).pnl, 25, '20 back and 5 tokens at 3, for 10'); assert.equal(r.live(170).pct, 250);
  assert.equal(r.entry, 1000); assert.equal(r.exit, 4000); assert.equal(r.peak.p, 4, 'the 5 before the buy is not theirs');
  const card = { symbol: '<x>', name: 'n', pnlUsd: 25, pnlPct: 250, boughtUsd: 10, soldUsd: 20, holdUsd: 15, user: '@a' };
  for (const portrait of [false, true]) {
    const s = replayScene(card, { portrait }, r), last = s.frame(s.frames - 1);
    assert.ok(last.ops.some(o => o.t === 'glyphs' && o.text === '+$25.00'), 'ends on the card\'s own figure');
    assert.ok(!JSON.stringify([s.still, last]).includes('UTC'));
    for (const i of [0, 60, 200, s.frames - 1]) { const svg = opsToSvg(s.frame(i)); assert.ok(!/NaN|undefined|Infinity/.test(svg), `frame ${i}`); }
    assert.ok(!opsToSvg(s.still).includes('<x>'));
    const e = editScene(card, { portrait }, sceneOps(card, { portrait }, 10).ops);
    for (let i = 0; i < e.frames; i += 20) assert.ok(!/NaN|undefined|Infinity/.test(opsToSvg(e.frame(i))), `edit ${i}`);
  }
  assert.equal(editThemes('tide').length, EDIT.shots.length); assert.equal(editThemes('tide').at(-1), 'tide');
});

test('price history: Codex first, then GeckoTerminal, and nothing rather than a guess', async () => {
  assert.equal(candleSizes(0, 3600, 3600)[0].codex, '15S'); assert.equal(candleSizes(0, 3600, 10 * 86_400)[0].codex, '1', 'sub-minute candles are kept for a day');
  assert.equal(candleSizes(0, 90 * 86_400, 90 * 86_400)[0].codex, '720');
  const t = Array.from({ length: 10 }, (_, i) => 1000 + i * 60), asked = [], v = t.map(() => 2), base = { chain: 'bnb-mainnet', address: OUTSIDE, from: 1000, to: 1600, now: 9e6 };
  const reply = body => ({ ok: true, json: async () => body });
  const codex = await priceHistory({ ...base, codexKey: 'k', fetchImpl: async (u, o) => { asked.push([u, o]); return reply({ data: { getBars: { t, o: v, h: v, l: v, c: v.map((x, i) => (i === 3 ? null : x)) } } }); } });
  assert.equal(codex.source, 'codex'); assert.equal(codex.bars.length, 9, 'an empty candle is left out'); assert.equal(asked.length, 1);
  assert.equal(JSON.parse(asked[0][1].body).variables.symbol, `${OUTSIDE}:56`);
  const gecko = await priceHistory({ ...base, fetchImpl: async u => reply(/\/pools\?/.test(u) ? { data: [{ attributes: { address: '0x' + 'c'.repeat(40) } }] } : { data: { attributes: { ohlcv_list: t.map(x => [x, 1, 1, 1, 1, 5]).reverse() } } }) });
  assert.equal(gecko.source, 'geckoterminal'); assert.equal(gecko.bars[0].t, 1000, 'oldest first');
  // Too many calls: it waits and asks again, and gives up after two waits.
  const waits = [], wait = async ms => { waits.push(ms); }; let n = 0;
  const later = await priceHistory({ ...base, wait, fetchImpl: async u => (n++ ? reply(/\/pools\?/.test(u) ? { data: [{ attributes: { address: '0x' + 'c'.repeat(40) } }] } : { data: { attributes: { ohlcv_list: t.map(x => [x, 1, 1, 1, 1, 5]) } } }) : { ok: false, status: 429 }) });
  assert.equal(later.bars.length, 10); assert.deepEqual(waits, [4000]);
  assert.equal(await priceHistory({ ...base, wait, fetchImpl: async () => ({ ok: false, status: 429 }) }), null); assert.equal(waits.length, 3);
  assert.equal(await priceHistory({ ...base, codexKey: 'k', fetchImpl: async () => { throw new Error('down'); } }), null);
});

test('pictures: only public https addresses, checked when connecting', async () => {
  for (const ip of ['127.0.0.1', '10.1.1.1', '169.254.169.254', '192.168.1.1', '172.20.0.1', '100.64.0.1', '0.0.0.0', '::1', 'fd00::1', 'fe80::1', '::ffff:127.0.0.1', '2002:7f00:1::', 'x']) assert.equal(publicAddress(ip), false, ip);
  assert.ok(publicAddress('1.1.1.1') && publicAddress('2606:4700::1111'));
  assert.deepEqual(pictureUrls('http://a.com/x.png'), []); assert.deepEqual(pictureUrls('https://127.0.0.1/x'), []); assert.deepEqual(pictureUrls('https://a.com:8443/x'), []); assert.deepEqual(pictureUrls('data:image/png;base64,AA'), []);
  assert.match(pictureUrls('ipfs://' + 'Q'.repeat(46))[0], /^https:\/\/ipfs\.io\/ipfs\/Q/); assert.deepEqual(pictureUrls('/api/wallet-logo/x', 'https://elpida.fun'), ['https://elpida.fun/api/wallet-logo/x']);
  const resolve = list => (h, o, cb) => cb(null, list), ask = list => new Promise(r => publicLookup('a.com', { all: true }, (e, l) => r(e?.code ?? l), resolve(list)));
  assert.equal(await ask([{ address: '1.1.1.1', family: 4 }, { address: '10.0.0.1', family: 4 }]), 'EPRIVATE'); assert.equal((await ask([{ address: '1.1.1.1', family: 4 }])).length, 1);
  assert.equal(await publicGet('https://a.com/x.png', { lookup: (h, o, cb) => publicLookup(h, o, cb, resolve([{ address: '127.0.0.1', family: 4 }])) }), null);
});

test('the token\'s image and the user\'s profile photo go in the card\'s circles; initials when there is none', async () => {
  const h = harness(), png = await (await import('sharp')).default({ create: { width: 40, height: 40, channels: 3, background: '#f00' } }).png().toBuffer(), asked = [];
  h.engine.publicGet = async u => { asked.push(u); return png; }; h.engine.fetchAvatar = async id => { asked.push(id); return png; };
  h.engine.market = { rows: async () => [{ chain: 'bnb-mainnet', address: OUTSIDE.toLowerCase(), symbol: 'FOMO', image: 'https://img.example/f.png' }] };
  const card = await bought(h); await h.say('button', { data: `xp:${card}` });
  let { images } = drawn(h)[3]; assert.ok(images.icon.startsWith('data:image/png') && images.user.startsWith('data:image/png'));
  assert.deepEqual(asked.sort(), ['https://img.example/f.png', 'tg:1']);
  await h.say('button', { data: `pv:${card}:name` }); ({ images } = drawn(h)[3]); assert.ok(!images.user, 'name off hides the photo too');
  const ops = sceneOps({ symbol: 'FOMO', user: '@abc', pnlUsd: 1, pnlPct: 1 }).ops;
  assert.equal(ops.find(o => o.key === 'icon').fallback, 'FO'); assert.equal(ops.find(o => o.key === 'user').fallback, 'A');
  const none = harness(), c2 = await bought(none); none.engine.fetchAvatar = async () => null; await none.say('button', { data: `xp:${c2}` });
  assert.ok(!drawn(none)[3].images.user);
});

test('numbers on the card', () => {
  assert.equal(formatUsd(12345.67, true), '+$12,346'); assert.equal(formatUsd(-432.1, true), '-$432.10');
  assert.equal(formatUsd(123456), '$123.5K'); assert.equal(formatUsd(2.5e6), '$2.50M'); assert.equal(formatUsd(0.004521), '$0.00452');
  assert.equal(formatPct(245.31), '+245.3%'); assert.equal(formatPct(-38.4), '-38.40%'); assert.equal(formatPct(12345), '+12.3K%');
  assert.ok(glyphWidth('+$12,346') > glyphWidth('$1'));
});

test('the scene: every theme in both shapes, the figure fits, text is escaped, pictures are data URLs only', () => {
  const card = { symbol: '<b>&X', name: 'A "name"', chain: 'Base', pnlUsd: 9_999_999, pnlPct: 50, boughtUsd: 1, soldUsd: 2, holdUsd: 3, user: '@a' };
  for (const t of SCENE_THEMES) for (const portrait of [false, true]) {
    const s = sceneOps(card, { theme: t.key, portrait });
    const hero = s.ops.find(o => o.t === 'glyphs');
    assert.ok(hero.x + glyphWidth(hero.text) * hero.h / 100 <= s.W, `${t.key} figure fits`);
    const svg = opsToSvg(s, { images: { icon: 'javascript:alert(1)' } });
    assert.ok(!svg.includes('<b>') && svg.includes('&lt;b&gt;&amp;X') && !svg.includes('javascript:'));
    assert.match(backgroundSvg(t.key, { portrait }), /^<svg [^>]+>.*<\/svg>$/s);
  }
  assert.deepEqual(lookOf({ theme: 'nope', glow: false }), { theme: 'lantern', glow: false, overlay: true, portrait: false, name: true });
  assert.deepEqual(sceneSize(true), { width: 2160, height: 3840 });
  const off = sceneOps(card, { name: false }); assert.ok(!off.ops.some(o => o.text === '@a'), 'name hidden');
  const video = sceneOps(card, {}, 0); assert.equal(video.ops.find(o => o.t === 'glyphs').text, '$0.00', 'the figure counts up from zero');
  assert.equal(iconUrl('https://dd.dexscreener.com/a.png'), 'https://dd.dexscreener.com/a.png');
  assert.equal(iconUrl('http://x.com/a.png'), null); assert.equal(iconUrl('https://127.0.0.1/a.png'), null);
});

test('renders a real 4K picture, and a real video where ffmpeg is installed', async t => {
  const card = { symbol: 'FOMO', name: 'Fomo', chain: 'Base', pnlUsd: 812.4, pnlPct: 67.7, boughtUsd: 1200, soldUsd: 0, holdUsd: 2012.4, user: '@a' };
  const png = await renderCard(card, { theme: 'aurora' }, { edge: 3840 });
  const sharp = (await import('sharp')).default, meta = await sharp(png).metadata();
  assert.equal(meta.width, 3840); assert.equal(meta.height, 2160);
  if (!(await ffmpegReady()) || spawnSync('ffmpeg', ['-hide_banner', '-encoders']).stdout?.toString().indexOf('libx264') < 0) { t.skip('ffmpeg with libx264 is not installed here'); return; }
  const v = await renderVideo(card, { theme: 'city', portrait: true }, { edge: 640 });
  assert.equal(v.bytes.subarray(4, 8).toString(), 'ftyp', 'an MP4');
  assert.deepEqual([v.width, v.height], [360, 640]);
});

test('token cards are saved: Refresh works after the session ends and after a restart, with fresh market numbers', async () => {
  const h = harness();
  let m = await h.say('text', { text: OUTSIDE });
  const id = data(m).find(d => d.startsWith('xr:')).split(':')[1];
  assert.match(id, /^c[0-9a-z]+$/);
  h.engine.sessions.clear();                                     // the chat session is gone (months later)
  h.engine.anyTokenTools.lookup = async () => [{ chain: 'bnb-mainnet', symbol: 'FOMO', name: 'Fomo', priceUsd: 0.75, mcap: 2e6, liquidityUsd: 9e4, url: null }];
  m = await h.say('button', { data: `xr:${id}:r` });
  assert.match(m.text, /MC: \$2\.00M/);
  // A new engine on the same database (a restart) still knows the card.
  const again = new BotEngine({ store: h.store, wallets: h.engine.wallets, codes: h.engine.codes, networks: [BNB], providerFor: h.engine.providerFor, now: h.engine.now, eventsPerMinute: 1000, market: async () => [], publishMetadata: async () => 'x' });
  assert.equal(again.cardOf('tg:1', id).address.toLowerCase(), OUTSIDE.toLowerCase());
  assert.throws(() => again.cardOf('tg:2', id), /no longer have that card/, 'only its owner can use it');
});

test('the user\'s own background (Telegram): a photo or clip up to 15 MB behind the card and both videos, switched off by any artwork', async () => {
  const h = harness(), card = await bought(h);
  const send = clip => h.say('clip', { clip });
  const mp4 = Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from('ftypisom'), Buffer.alloc(16)]);
  let m = await h.say('button', { data: `pv:${card}:bg` });
  assert.match(m.text, /up to 15 MB/); assert.ok(h.engine.wantsClip('tg:1'));
  await send({ bytes: mp4, kind: 'video', fileId: 'F1' });
  assert.deepEqual(h.store.settings('tg:1').pnlBg, { fileId: 'F1', kind: 'video', on: true }); assert.ok(!h.engine.wantsClip('tg:1'));
  assert.equal(drawn(h)[3].backdrop.toString(), 'poster', 'the card uses the clip\'s first frame');
  assert.match(photos(h).at(-1).caption, /Your background/); assert.ok(labels(photos(h).at(-1)).includes('Elpida art'));
  // A video downloads it again by its Telegram file id.
  h.engine.fetchClip = async id => { h.calls.push(['fetch', id]); return mp4; };
  await h.say('button', { data: `pm:${card}:edit` });
  assert.deepEqual(h.calls.find(c => c[0] === 'fetch'), ['fetch', 'F1']); assert.equal(h.calls.filter(c => c[0] === 'video').at(-1)[3].clip.kind, 'video');
  // Choosing an artwork switches it off; "My art" brings it back.
  await h.say('button', { data: `pv:${card}:art:1` }); assert.ok(!drawn(h)[3].backdrop); assert.ok(labels(photos(h).at(-1)).includes('My art'));
  await h.say('button', { data: `pv:${card}:own` }); assert.ok(drawn(h)[3].backdrop);
  // Refused: not a clip, or too large.
  await h.say('button', { data: `pv:${card}:bg` }); m = await send({ bytes: Buffer.from('<html>'), kind: 'video', fileId: 'F2' }); assert.match(m.text, /MP4, MOV, WebM or GIF/);
  await h.say('button', { data: `pv:${card}:bg` }); m = await send({ bytes: Buffer.alloc(MAX_BACKGROUND_BYTES + 1), kind: 'photo', fileId: 'F3' }); assert.match(m.text, /over 15 MB/);
  assert.equal(h.store.settings('tg:1').pnlBg.fileId, 'F1', 'the earlier one is kept');
});

test('Telegram: an oversized background is refused before it is downloaded, and profile photos come from the Bot API', async () => {
  const called = [], out = [], api = { call: async (method, p) => { called.push(method); return method === 'getUserProfilePhotos' ? { photos: [[{ width: 160, file_id: 's' }, { width: 320, file_id: 'm' }, { width: 640, file_id: 'l' }]] } : {}; }, downloadFile: async id => { called.push(id); return Buffer.from('x'); } };
  const { TelegramApi } = await import('../apps/bots/telegram/bot.mjs'); api.profilePhoto = TelegramApi.prototype.profilePhoto;
  const bot = new TelegramBot({ api, engine: { wantsClip: () => true, handle: async e => out.push(e) }, emoji: {} });
  const io = { send: async m => out.push(m) };
  await bot.route({ type: 'video', userId: 'tg:1', fileId: 'big', fileSize: 16 * 1024 * 1024 }, io); assert.match(out[0].text, /over 15 MB/); assert.ok(!called.includes('big'));
  await bot.route({ type: 'video', userId: 'tg:1', fileId: 'ok', fileSize: 14 * 1024 * 1024 }, io); assert.equal(out[1].type, 'clip');
  await bot.engine.fetchAvatar('tg:7'); assert.deepEqual(called.slice(-2), ['getUserProfilePhotos', 'm']);
});

test('a real video over a real clip with sound, and over a photo, where ffmpeg is installed', async t => {
  const { clipFormat, clipSeconds } = await import('../apps/bots/core/pnl-card.mjs');
  assert.equal(clipFormat(Buffer.from('GIF89a......')), 'gif'); assert.equal(clipFormat(Buffer.from('#EXTM3U\nfile:///etc/passwd')), null);
  if (!(await ffmpegReady()) || spawnSync('ffmpeg', ['-hide_banner', '-encoders']).stdout?.toString().indexOf('libx264') < 0) { t.skip('ffmpeg with libx264 is not installed here'); return; }
  const { mkdtempSync, readFileSync: read } = await import('node:fs'), { join } = await import('node:path'), { tmpdir } = await import('node:os');
  const dir = mkdtempSync(join(tmpdir(), 'clip-')), path = join(dir, 'c.mp4');
  spawnSync('ffmpeg', ['-loglevel', 'error', '-f', 'lavfi', '-i', 'testsrc=size=320x240:rate=30:duration=2', '-f', 'lavfi', '-i', 'sine=duration=2', '-shortest', '-c:v', 'libx264', '-c:a', 'aac', path]);
  const card = { symbol: 'FOMO', name: 'Fomo', chain: 'Base', chainKey: 'base-mainnet', pnlUsd: 10, pnlPct: 5, boughtUsd: 200, soldUsd: 0, holdUsd: 210, user: '@a' };
  const clip = { bytes: read(path), kind: 'video' }, probe = b => spawnSync('ffprobe', ['-v', 'error', '-show_entries', 'stream=codec_type:format=duration', '-of', 'csv=p=0', '-i', 'pipe:0'], { input: b }).stdout.toString();
  const v = await renderVideo(card, {}, { edge: 640, clip });
  assert.equal(v.bytes.subarray(4, 8).toString(), 'ftyp'); assert.equal(v.seconds, 4, 'a 2 second clip plays twice');
  assert.deepEqual([null, 1, 2, 12.5, 90].map(clipSeconds), [9, 3, 4, 12.5, 30]);
  assert.match(probe(v.bytes), /video/); assert.match(probe(v.bytes), /audio/, 'the clip\'s sound is kept');
  const sharp = (await import('sharp')).default, photo = await sharp({ create: { width: 300, height: 200, channels: 3, background: '#335' } }).jpeg().toBuffer();
  assert.equal((await sharp(await clipPoster(clip.bytes)).metadata()).width, 320);
  // Over the user's own clip, the video is the picture card itself: same layout from the first frame to the last.
  const plain = join(dir, 'p.mp4'); spawnSync('ffmpeg', ['-loglevel', 'error', '-f', 'lavfi', '-i', 'color=0x333355:size=640x360:rate=30:duration=3', '-c:v', 'libx264', plain]);
  const own = { bytes: read(plain), kind: 'video' }, made = join(dir, 'm.mp4'), want = await sharp(await renderCard(card, { glow: true, overlay: true }, { edge: 640, backdrop: await clipPoster(own.bytes) })).removeAlpha().raw().toBuffer();
  (await import('node:fs')).writeFileSync(made, (await renderVideo(card, { glow: true, overlay: true }, { edge: 640, clip: own })).bytes);
  for (const at of ['0', '2.5']) {
    const got = spawnSync('ffmpeg', ['-loglevel', 'error', '-ss', at, '-i', made, '-frames:v', '1', '-f', 'rawvideo', '-pix_fmt', 'rgb24', 'pipe:1'], { maxBuffer: 4e6 }).stdout;
    assert.equal(got.length, want.length); let off = 0; for (let i = 0; i < got.length; i++) off += Math.abs(got[i] - want[i]); assert.ok(off / got.length < 6, `frame at ${at}s differs from the card by ${off / got.length}`);
  }
  const bars = Array.from({ length: 30 }, (_, i) => ({ t: i * 10, o: 1 + i, h: 2 + i, l: 1 + i, c: 2 + i }));
  const p = await renderVideo(card, { portrait: true }, { edge: 640, clip: { bytes: photo, kind: 'photo' }, replay: buildReplay({ bars, seconds: 10, from: 0, to: 300, trades: [{ t: 20, side: 'buy', usd: 5, tokens: 1 }] }) });
  assert.deepEqual([p.width, p.height, p.seconds], [360, 640, 19], "the replay plays for 14 seconds, between a short start and a rest on the result");
  const framed = await sharp(await renderCard(card, {}, { edge: 640, backdrop: photo })).metadata(); assert.deepEqual([framed.width, framed.height], [640, 360]);
});

test('the network shows as its icon on the card, its name only when the icon is missing', async () => {
  const { chainIconData } = await import('../apps/bots/core/pnl-card.mjs');
  for (const k of ['base-mainnet', 'bnb-mainnet', 'ethereum-mainnet', 'hyperevm-mainnet', 'robinhood-mainnet', 'elysium-mainnet', 'solana']) assert.match(await chainIconData(k) ?? '', /^data:image\/png;base64,/, k);
  const card = { symbol: 'A', chain: 'Base', pnlUsd: 1, pnlPct: 1 };
  const withIcon = sceneOps({ ...card, chainIcon: true }).ops;
  assert.ok(withIcon.some(o => o.t === 'image' && o.key === 'chain') && !withIcon.some(o => o.text === 'BASE'));
  assert.ok(sceneOps({ ...card, chainIcon: true, test: true }).ops.some(o => o.text === 'TEST'));
  assert.ok(sceneOps(card).ops.some(o => o.text === 'BASE'));
});
