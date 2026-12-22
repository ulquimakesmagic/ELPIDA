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
import { pnlInUsd, renderCard, renderVideo, ffmpegReady } from '../apps/bots/core/pnl-card.mjs';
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
    renderVideo: async (fig, look) => { calls.push(['video', fig, look]); return { bytes: Buffer.from('mp4'), width: 1920, height: 1080 }; },
    ffmpegReady: async () => state.ffmpeg !== false,
  };
  const io = { send: async m => { sent.push(m); return {}; }, sendMedia: async m => { media.push(m); sent.push({ text: m.caption ?? '', buttons: m.buttons, media: m }); return {}; }, deleteIncoming: async () => {} };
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
  const trades = [{ side: 'buy', native: String(E18), usd: null }, { side: 'buy', native: '0', usd: 400 }, { side: 'sell', native: String(E18 / 2n), usd: null }];
  const f = pnlInUsd(trades, { held: 2n * E18, decimals: 18, priceUsd: 250, nativeUsd: 600, nativeDecimals: 18 });
  assert.equal(f.boughtUsd, 1000); assert.equal(f.soldUsd, 300); assert.equal(f.holdUsd, 500);
  assert.equal(f.pnlUsd, -200); assert.equal(f.pnlPct, -20);
  assert.equal(pnlInUsd([{ side: 'buy', native: String(E18), usd: null }], { held: 0n, priceUsd: 1, nativeUsd: null }).known, false, 'no coin price: no card');
  assert.equal(pnlInUsd([{ side: 'sell', native: '1', usd: 5 }], { held: 0n, priceUsd: 1, nativeUsd: 1 }).known, false, 'no buy: no card');
});

test('a PnL card from the token card, with saved switches that swap the picture in place, a 4K file and a video', async () => {
  const h = harness();
  let m = await h.say('text', { text: OUTSIDE });
  const card = data(m).find(d => d.startsWith('xp:')).split(':')[1];
  m = await h.say('button', { data: `xp:${card}` });
  assert.match(m.text, /no buys of \$FOMO from this bot on record/);
  // Buy 2 BNB worth: recorded with its dollar value.
  m = await h.say('button', { data: `xx:${card}:buy` }); await h.say('text', { text: '2' });
  await h.say('button', { data: data(h.sent.at(-1)).find(d => d.startsWith('ok:')) });
  const trade = h.store.trades('tg:1', 'bnb-mainnet', OUTSIDE)[0];
  assert.ok(Math.abs(trade.usd - 1200) < 1, `bought for about $1,200, recorded ${trade.usd}`);
  h.state.held = 4000n * E18;
  m = await h.say('button', { data: `xp:${card}` });
  const [, fig, look, opts] = h.calls.filter(c => c[0] === 'card').at(-1);
  assert.equal(fig.symbol, 'FOMO'); assert.equal(fig.chain, 'BNB Chain'); assert.equal(fig.user, '@malik_test');
  assert.equal(fig.holdUsd, 2000); assert.ok(Math.abs(fig.pnlUsd - 800) < 1); assert.equal(look.theme, 'lantern');
  assert.equal(opts.edge, 2560); assert.equal(h.media.at(-1).kind, 'photo'); assert.equal(h.media.at(-1).replace, false);
  assert.match(m.text, /\$FOMO PnL: \+\$80\d\.\d\d \(\+6\d\.\d\d%\)/);
  assert.deepEqual(labels(m).slice(0, 8), ['◀ Art', 'Art ▶', 'Glow on', 'Shade on', 'Landscape', 'Name on', 'Video', '4K file']);
  // Switches: saved, and the picture is replaced, not sent again.
  m = await h.say('button', { data: `pv:${card}:art:1` });
  assert.equal(h.media.at(-1).replace, true);
  assert.equal(h.store.settings('tg:1').pnl.theme, nextTheme('lantern'));
  await h.say('button', { data: `pv:${card}:glow` }); await h.say('button', { data: `pv:${card}:portrait` }); await h.say('button', { data: `pv:${card}:name` });
  assert.deepEqual(h.engine.pnlLook('tg:1'), { theme: 'aurora', glow: false, overlay: true, portrait: true, name: false });
  // 4K file
  await h.say('button', { data: `pf:${card}` });
  assert.equal(h.media.at(-1).kind, 'document'); assert.match(h.media.at(-1).filename, /elpida-pnl-FOMO-2160x3840\.png/);
  assert.equal(h.calls.filter(c => c[0] === 'card').at(-1)[3].edge, 3840);
  // Video, over Elpida's artwork, once a minute
  await h.say('button', { data: `pm:${card}` });
  await h.say('button', { data: `pm:${card}:art` });
  assert.equal(h.media.at(-1).kind, 'video'); assert.equal(h.media.at(-1).type, 'video/mp4');
  await h.say('button', { data: `pm:${card}:art` });
  assert.match(h.sent.at(-1).text, /one video a minute/);
  h.tick(61_000); h.state.ffmpeg = false;
  await h.say('button', { data: `pm:${card}` });
  assert.match(h.sent.at(-1).text, /not switched on on this server yet/);
});

test('numbers on the card', () => {
  assert.equal(formatUsd(12345.67, true), '+$12,346'); assert.equal(formatUsd(-432.1, true), '-$432.10');
  assert.equal(formatUsd(123456), '$123.5K'); assert.equal(formatUsd(2.5e6), '$2.50M'); assert.equal(formatUsd(0.004521), '$0.00452');
  assert.equal(formatPct(245.31), '+245.3%'); assert.equal(formatPct(-38.4), '-38.40%'); assert.equal(formatPct(12345), '+12.3K%');
  assert.ok(glyphWidth('+$12,346') > glyphWidth('$1'));
});

test('the scene: every theme in both shapes, the figure fits, text is escaped, pictures are data URLs only', () => {
  const card = { symbol: '<b>&X', name: 'A "name"', chain: 'Base', pnlUsd: 9_999_999, pnlPct: 50, boughtUsd: 1, soldUsd: 2, holdUsd: 3, user: '@a', date: 'today' };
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
  const card = { symbol: 'FOMO', name: 'Fomo', chain: 'Base', pnlUsd: 812.4, pnlPct: 67.7, boughtUsd: 1200, soldUsd: 0, holdUsd: 2012.4, user: '@a', date: 'today' };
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

test('a PnL video over the user\'s own clip or photo (Telegram), remembered for next time; artwork stays the other choice', async () => {
  const h = harness();
  let m = await h.say('text', { text: OUTSIDE });
  const card = data(m).find(d => d.startsWith('xp:')).split(':')[1];
  await h.say('button', { data: `xx:${card}:buy` }); await h.say('text', { text: '1' });
  await h.say('button', { data: data(h.sent.at(-1)).find(d => d.startsWith('ok:')) });
  m = await h.say('button', { data: `pm:${card}` });
  assert.match(m.text, /What goes behind your PnL video\? Send a short clip or a photo/);
  assert.deepEqual(labels(m).slice(0, 1), ['Elpida artwork']);
  assert.ok(h.engine.wantsClip('tg:1'));
  const mp4 = Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from('ftypisom'), Buffer.alloc(16)]);
  await h.engine.handle({ userId: 'tg:1', platform: 'telegram', account: '@malik_test', type: 'clip', clip: { bytes: mp4, kind: 'video', fileId: 'F1' }, duration: 8 }, { send: async x => { h.sent.push(x); }, sendMedia: async x => { h.media.push(x); } });
  const [, , , opts] = h.calls.filter(c => c[0] === 'video').at(-1) ?? [];
  assert.equal(h.media.at(-1).kind, 'video');
  assert.equal(h.store.settings('tg:1').pnlClip.fileId, 'F1');
  assert.ok(!h.engine.wantsClip('tg:1'));
  // Next time: "My last clip" downloads it again by its file id.
  h.tick(61_000); h.engine.fetchClip = async id => { h.calls.push(['fetch', id]); return mp4; };
  m = await h.say('button', { data: `pm:${card}` });
  assert.ok(labels(m).includes('My last clip'));
  await h.say('button', { data: `pm:${card}:last` });
  assert.deepEqual(h.calls.find(c => c[0] === 'fetch'), ['fetch', 'F1']);
  // Not a clip
  h.tick(61_000); await h.say('button', { data: `pm:${card}` });
  await h.engine.handle({ userId: 'tg:1', platform: 'telegram', type: 'clip', clip: { bytes: Buffer.from('<html>'), kind: 'video' } }, { send: async x => { h.sent.push(x); } });
  assert.match(h.sent.at(-1).text, /MP4, MOV, WebM or GIF/);
});

test('a real video over a real clip with sound, and over a photo, where ffmpeg is installed', async t => {
  const { clipFormat } = await import('../apps/bots/core/pnl-card.mjs');
  assert.equal(clipFormat(Buffer.from('GIF89a......')), 'gif'); assert.equal(clipFormat(Buffer.from('#EXTM3U\nfile:///etc/passwd')), null);
  if (!(await ffmpegReady()) || spawnSync('ffmpeg', ['-hide_banner', '-encoders']).stdout?.toString().indexOf('libx264') < 0) { t.skip('ffmpeg with libx264 is not installed here'); return; }
  const { mkdtempSync, readFileSync: read } = await import('node:fs'), { join } = await import('node:path'), { tmpdir } = await import('node:os');
  const dir = mkdtempSync(join(tmpdir(), 'clip-')), path = join(dir, 'c.mp4');
  spawnSync('ffmpeg', ['-loglevel', 'error', '-f', 'lavfi', '-i', 'testsrc=size=320x240:rate=30:duration=2', '-f', 'lavfi', '-i', 'sine=duration=2', '-shortest', '-c:v', 'libx264', '-c:a', 'aac', path]);
  const card = { symbol: 'FOMO', name: 'Fomo', chain: 'Base', chainKey: 'base-mainnet', pnlUsd: 10, pnlPct: 5, boughtUsd: 200, soldUsd: 0, holdUsd: 210, user: '@a', date: 'today' };
  const v = await renderVideo(card, {}, { edge: 640, clip: { bytes: read(path), kind: 'video', seconds: 2 } });
  assert.equal(v.bytes.subarray(4, 8).toString(), 'ftyp'); assert.equal(v.seconds, 6, 'a short clip repeats to six seconds');
  const probe = spawnSync('ffprobe', ['-v', 'error', '-show_entries', 'stream=codec_type', '-of', 'csv=p=0', '-i', 'pipe:0'], { input: v.bytes }).stdout.toString();
  assert.match(probe, /video/); assert.match(probe, /audio/, 'the clip\'s sound is kept');
  const sharp = (await import('sharp')).default, photo = await sharp({ create: { width: 300, height: 200, channels: 3, background: '#335' } }).jpeg().toBuffer();
  const p = await renderVideo(card, { portrait: true }, { edge: 640, clip: { bytes: photo, kind: 'photo' } });
  assert.deepEqual([p.width, p.height], [360, 640]);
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
