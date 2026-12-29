// The Cove-style additions to the chat bots (Malik, 21 December 2026, "Add these to the bot"): icons and coloured buttons
// with Elpida's own custom emoji on Telegram, the home card, deposit, withdraw shares, trending, runners, search,
// settings, the fuller command list, and two fixes from his screenshots (the market-cap question sent twice, and an
// empty wallet found only at the review). No network.
import test from 'node:test';
import assert from 'node:assert/strict';
import { Keypair } from '@solana/web3.js';
import { codeAt, stepOf } from '../apps/bots/core/totp.mjs';
import { BotStore } from '../apps/bots/core/store.mjs';
import { WalletService } from '../apps/bots/core/wallets.mjs';
import { CodeGuard } from '../apps/bots/core/auth.mjs';
import { BotEngine, MENU, HELP, ONE_TAP } from '../apps/bots/core/engine.mjs';
import { ICONS, ICON_NAMES, drawIcons, chainIcon, loadCustomEmoji } from '../apps/bots/core/icons.mjs';
import { rank, search, marketLine, compact, MarketFeed } from '../apps/bots/core/market.mjs';
import { toHtml, keyboard, TelegramBot, COMMANDS as TG_COMMANDS } from '../apps/bots/telegram/bot.mjs';
import { components, toDiscord, commandDefinitions, DiscordBot } from '../apps/bots/discord/bot.mjs';
import { packFiles, pngSize, createEmojiPack, sendPreview } from '../apps/bots/telegram/emoji-pack.mjs';
import { stockIssuers, stockIconPaths, fetchStockIcons } from '../apps/bots/telegram/stock-icons.mjs';

const KEY = Buffer.alloc(32, 9);
const NET = { key: 'base-mainnet', name: 'Base', kind: 'evm', mainnet: true, explorer: 'https://basescan.org', nativeCurrency: { symbol: 'ETH', decimals: 18 },
  v2: { shared: { factory: '0x' + '1'.repeat(40), hook: '0x' + '2'.repeat(40), model: 'v2.3-hook', treasury: '0x' + '9'.repeat(40) }, lowcap: { factory: '0x' + '3'.repeat(40), hook: '0x' + '4'.repeat(40), model: 'lowcap-hook', terms: { startMcapUsd: 3000, graduationMcapUsd: 30000, launchFeeUsd: 10, virtualToken: '1000000000000000000000000000' } } },
  v4: { poolManager: '0x' + '5'.repeat(40) } };
const TOKEN = '0x' + 'c'.repeat(40);
const act = (change, buys, sells, traders, vol = 1) => ({ change, buys, sells, buyVolume: vol, sellVolume: vol, traders });
const ROWS = [
  { chain: 'base-mainnet', chainName: 'Base', address: TOKEN, symbol: 'HOPE', name: 'Hope Coin', quoteSymbol: 'ETH', spotPrice: '0.000000002', supply: '1000000000',
    market: { '5m': act(12, 3, 1, 3), '1h': act(40, 10, 2, 8), '6h': act(5, 20, 10, 12), '24h': act(-3, 50, 40, 30, 4) } },
  { chain: 'base-mainnet', chainName: 'Base', address: '0x' + 'd'.repeat(40), symbol: 'MOON', name: 'Moon', quoteSymbol: 'ETH', spotPrice: '0.000000001', supply: '1000000000',
    market: { '5m': act(null, 0, 0, 0), '1h': act(-8, 30, 30, 20), '6h': act(20, 40, 5, 25), '24h': act(200, 60, 10, 35, 2) } },
  { chain: 'solana', chainName: 'Solana', address: Keypair.generate().publicKey.toBase58(), symbol: 'SHIBPEPE', name: 'Shibpepe', quoteSymbol: 'SOL', spotPrice: '0.00000003', supply: '1000000000',
    market: { '5m': act(90, 2, 0, 2), '1h': act(150, 6, 1, 5), '6h': act(150, 6, 1, 5), '24h': act(150, 6, 1, 5) } },
];

function harness({ balance = 10n ** 18n, lamports = 2_000_000_000, solana = false } = {}) {
  let t = 1_000_000_000_000;
  const store = new BotStore(':memory:', { now: () => t }), wallets = new WalletService({ store, masterKey: KEY }), codes = new CodeGuard({ store, masterKey: KEY, now: () => t });
  const sent = [], balances = new Map();
  let sol = lamports;
  const provider = { getBalance: async a => balances.get(a) ?? balance, getFeeData: async () => ({ maxFeePerGas: 10n ** 9n }) };
  const launcher = { quote: async ({ feeBps = 125, firstBuy = 0n, from }) => ({ tier: { id: 'lowcap' }, feeBps, minFeeBps: 100, fee: 4n * 10n ** 15n, launchValue: 4_040_000_000_000_000n, feeUsd: 10, vQ: 10n ** 19n, vT: 0n, cap: 10n ** 17n, firstBuy, tokens: firstBuy * 1000n, total: 4_040_000_000_000_000n + firstBuy, gasCost: 6_500_000n * 10n ** 9n, balance: from ? await provider.getBalance(from) : null, symbol: 'ETH', decimals: 18 }), execute: async () => ({}) };
  const connection = { getBalance: async () => sol };
  const solanaLauncher = solana ? { net: { key: 'solana-mainnet', name: 'Solana', launchlab: { platformId: Keypair.generate().publicKey.toBase58() } }, connection: () => connection,
    tiers: async () => [{ id: 'lowcap', label: '$3K', startUsd: 3000, graduationUsd: 30000, feeLamports: 170_000_000n, feeUsd: 10 }], execute: async () => ({}) } : null;
  const engine = new BotEngine({ store, wallets, codes, networks: [NET], providerFor: () => provider, now: () => t, launcher, solanaLauncher, solanaConnection: () => (solana ? connection : null), eventsPerMinute: 1000, market: async () => ROWS, publishMetadata: async () => 'ipfs://x' });
  engine.tokenTools = { findToken: async (net, p, a) => ({ address: a, symbol: 'HOPE', native: true, feeBps: 125 }), tokenBalance: async () => 0n, quoteTrade: async ({ amountIn, slippageBps }) => ({ out: amountIn * 1000n, minimum: amountIn * 1000n * BigInt(10000 - slippageBps) / 10000n, slippageBps }), executeTrade: async () => ({}), sendToken: async () => '0x', lockToken: async () => ({}) };
  const io = { send: async m => { sent.push(m); return {}; }, deleteIncoming: async () => {} };
  const user = 'tg:77', say = async (type, extra) => { await engine.handle({ userId: user, platform: 'telegram', account: '@m', type, ...extra }, io); return sent.at(-1); };
  return { store, engine, sent, say, user, balances, setLamports: v => { sol = v; }, advance: ms => { t += ms; }, now: () => t };
}
const data = m => (m?.buttons ?? []).flat().map(b => b.data).filter(Boolean);
const flat = m => (m?.buttons ?? []).flat();

test('a second tap on an old network card does not ask for the starting market cap again', async () => {
  const h = harness();
  await h.say('command', { command: 'launch' });
  const m = await h.say('button', { data: 'lc:base-mainnet' });
  assert.match(m.text, /Which \*\*starting market cap\*\*/);
  const before = h.sent.length;
  await h.say('button', { data: 'lc:base-mainnet' });
  assert.equal(h.sent.length, before, 'the old card does nothing');
  await h.say('button', { data: 'lt:lowcap' });
  await h.say('button', { data: 'lt:standard' });
  assert.equal(h.engine.session(h.user).draft.tier, 'lowcap', 'a later tap on the old market-cap card does not change the choice');
  assert.ok(ONE_TAP.test('lc:base-mainnet') && ONE_TAP.test('lt:lowcap') && ONE_TAP.test('ok:ab') && !ONE_TAP.test('mk:t:1h:all') && !ONE_TAP.test('go:launch'));
});

test('Launch checks the wallet can pay before asking for any token details (EVM)', async () => {
  const h = harness({ balance: 10n ** 15n });
  await h.say('command', { command: 'launch' });
  let m = await h.say('button', { data: 'lc:base-mainnet' });
  assert.match(m.text, /Fund a wallet first/);
  assert.match(m.text, /0\.0105 ETH/, 'the launch fee plus network fees');
  assert.match(m.text, /holds 0\.001 ETH/);
  const evm = h.engine.wallets.defaultWallet(h.user, 'evm').address;
  assert.ok(flat(m).some(b => b.copy === evm), 'a copy button for the address');
  assert.ok(data(m).includes('lc:base-mainnet'), 'Check again');
  h.balances.set(evm, 10n ** 17n);
  m = await h.say('button', { data: 'lc:base-mainnet' });
  assert.match(m.text, /Which \*\*starting market cap\*\*/);
});

test('Launch checks the wallet can pay before asking for any token details (Solana, as in the screenshots)', async () => {
  const h = harness({ solana: true, lamports: 0 });
  await h.say('command', { command: 'launch' });
  let m = await h.say('button', { data: 'lc:solana' });
  assert.match(m.text, /Fund a wallet first/);
  assert.match(m.text, /0\.22 SOL/, 'the $10 fee in SOL and about 0.05 SOL for new accounts');
  assert.match(m.text, /holds 0 SOL/);
  h.setLamports(1_000_000_000);
  m = await h.say('button', { data: 'lc:solana' });
  assert.match(m.text, /Which \*\*starting market cap\*\*/);
});

test('the home card shows addresses, balances, positions and links, with icons and colours', async () => {
  const h = harness();
  const m = await h.say('command', { command: 'start' });
  assert.match(m.text, /\{e:home\} \*\*Elpida\*\*/);
  assert.match(m.text, /\{e:base\} Base: 1 ETH/);
  assert.match(m.text, /Positions:\*\* none yet/);
  const b = flat(m);
  assert.equal(b.find(x => x.data === 'go:launch').style, 'success');
  assert.equal(b.find(x => x.data === 'go:sell').style, 'danger');
  for (const label of ['Docs', 'X', 'Support']) assert.match(b.find(x => x.label === label).url, /^https:\/\//);
  assert.ok(['go:positions', 'mk:t:1h:all', 'mk:r:1h:all', 'go:search', 'go:deposit', 'go:withdraw', 'wal', 'go:split', 'go:consolidate', 'go:settings'].every(d => data(m).includes(d)));
  for (const x of b) if (x.icon) assert.ok(ICONS[x.icon], `${x.icon} is a known icon`);
});

test('deposit shows the default addresses, which networks each covers, and copy buttons', async () => {
  const h = harness({ solana: true });
  const m = await h.say('command', { command: 'deposit' });
  const evm = h.engine.wallets.defaultWallet(h.user, 'evm').address, sol = h.engine.wallets.defaultWallet(h.user, 'solana').address;
  assert.match(m.text, new RegExp(`EVM networks\\*\\*: \`${evm}\``));
  assert.match(m.text, /Base: ETH/);
  assert.match(m.text, new RegExp(sol));
  assert.deepEqual(flat(m).filter(b => b.copy).map(b => b.copy), [evm, sol]);
});

test('withdraw offers 25%, 50% and 100% of the wallet', async () => {
  const h = harness({ balance: 8n * 10n ** 17n });
  h.engine.codes.enabled = () => true;
  await h.say('command', { command: 'withdraw' });
  await h.say('button', { data: 'tc:base-mainnet' });
  await h.say('button', { data: 'ta:native' });
  const m = h.sent.at(-1);
  assert.deepEqual(data(m).slice(0, 3), ['tp:25', 'tp:50', 'tmax']);
  await h.say('button', { data: 'tp:25' });
  assert.equal(h.engine.session(h.user).draft.amount, (2n * 10n ** 17n).toString());
  assert.equal(h.engine.session(h.user).step, 'to');
});

test('trending ranks by traders in the window, runners by price rise, with window and chain filters and Buy buttons', async () => {
  const h = harness();
  let m = await h.say('command', { command: 'trending' });
  assert.match(m.text, /Trending on Elpida\*\* · 1h/);
  assert.match(m.text.split('\n').find(l => l.startsWith('{e:n1}')), /MOON/, 'MOON has the most traders over 1 hour');
  assert.ok(['mk:t:5m:all:r', 'mk:t:1h:all:r', 'mk:t:6h:all:r', 'mk:t:24h:all:r', 'mk:t:1h:base-mainnet:r', 'mk:t:1h:solana:r'].every(d => data(m).includes(d)));
  m = await h.say('button', { data: 'mk:r:1h:all' });
  const lines = m.text.split('\n').filter(l => /^\{e:n\d+\}/.test(l));
  assert.deepEqual(lines.map(l => l.match(/\$([A-Z]+)/)[1]), ['SHIBPEPE', 'HOPE'], 'runners: biggest rise first, and only rises');
  assert.match(lines[0], /\+150\.0%/);
  assert.ok(data(m).includes('qb:1') && !data(m).includes('qb:0'), 'Buy only where the bot can trade (not Solana)');
  m = await h.say('button', { data: 'mk:r:24h:base-mainnet' });
  assert.ok(!/SHIBPEPE/.test(m.text), 'the chain filter');
  m = await h.say('button', { data: 'qb:0' });
  assert.match(m.text, /How much ETH do you want to spend on \*\*HOPE\*\*/, 'Buy goes straight to the amount');
});

test('search finds a token by ticker, name or address', async () => {
  const h = harness();
  let m = await h.say('command', { command: 's', args: ['hope'] });
  assert.match(m.text, /HOPE/); assert.match(m.text, new RegExp(TOKEN));
  m = await h.say('command', { command: 'search' });
  assert.match(m.text, /Send a ticker, name or contract address/);
  m = await h.say('text', { text: '$moon' });
  assert.match(m.text, /MOON/);
  m = await h.say('command', { command: 's', args: ['nothing'] });
  assert.match(m.text, /No Elpida token matches/);
  assert.deepEqual(search(ROWS, TOKEN.toUpperCase().replace('0X', '0x')).map(r => r.symbol), ['HOPE']);
});

test('settings change the trade slippage, which the buy review then uses', async () => {
  const h = harness();
  let m = await h.say('command', { command: 'settings' });
  assert.match(m.text, /Trade slippage: \*\*3%\*\*/);
  m = await h.say('button', { data: 'slip:500' });
  assert.match(m.text, /Trade slippage: \*\*5%\*\*/);
  assert.equal(h.store.settings(h.user).slippageBps, 500);
  await h.say('command', { command: 'buy', args: [TOKEN] });
  await h.say('button', { data: 'kc:base-mainnet' });
  m = await h.say('text', { text: '0.1' });
  const ok = data(m).find(d => d.startsWith('ok:'));
  assert.ok(ok);
  assert.equal(h.engine.session(h.user).pending.payload.slippageBps, 500);
  assert.equal((await h.say('button', { data: 'slip:42' })).text, '{e:failed} Choose a slippage from the list.');
});

test('the command list covers the new commands on both front-ends, and help names them', () => {
  const tg = TG_COMMANDS.map(c => c[0]), dc = commandDefinitions().map(c => c.name);
  for (const c of ['home', 'positions', 'trending', 'runners', 'deposit', 'withdraw', 'chains', 'settings', 'docs', 'support']) { assert.ok(tg.includes(c), `telegram /${c}`); assert.ok(dc.includes(c), `discord /${c}`); }
  assert.ok(tg.includes('s') && dc.includes('search'));
  assert.ok(commandDefinitions().length <= 100);
  for (const c of ['/trending', '/runners', '/deposit', '/settings', '/chains', '/search']) assert.ok(HELP.includes(c));
  assert.ok(MENU.flat().every(b => ICONS[b.icon]));
});

test('icons: plain emoji by default, Elpida\'s custom emoji on Telegram when set up, nothing for an unknown name', () => {
  assert.equal(drawIcons('{e:launch} go {e:nope}'), '🚀 go ');
  assert.equal(chainIcon('bnb-mainnet'), 'bnb'); assert.equal(chainIcon('solana'), 'solana'); assert.equal(chainIcon('mystery-1'), 'chains');
  assert.equal(toHtml('{e:launch} <b>', {}), '🚀 &lt;b&gt;');
  assert.equal(toHtml('{e:launch} **Go**', { launch: '5368324170671202286' }), '<tg-emoji emoji-id="5368324170671202286">🚀</tg-emoji> <b>Go</b>');
  const kb = keyboard([[{ label: 'Buy', data: 'go:buy', icon: 'buy', style: 'success' }, { label: 'Docs', url: 'https://elpida.fun/#/docs', icon: 'docs' }, { label: 'Copy', copy: '0xabc' }]], { buy: '5368324170671202286' });
  assert.deepEqual(kb.inline_keyboard[0][0], { text: 'Buy', icon_custom_emoji_id: '5368324170671202286', style: 'success', callback_data: 'go:buy' });
  assert.deepEqual(kb.inline_keyboard[0][1], { text: '📘 Docs', url: 'https://elpida.fun/#/docs' });
  assert.deepEqual(kb.inline_keyboard[0][2], { text: 'Copy', copy_text: { text: '0xabc' } });
  assert.deepEqual(loadCustomEmoji({ env: { ELPIDA_BOT_EMOJI: JSON.stringify({ ids: { launch: '5368324170671202286', nope: '1234567', buy: 'x' } }) }, file: '/nonexistent', more: '/nonexistent' }), { launch: '5368324170671202286' });
  assert.deepEqual(loadCustomEmoji({ env: {}, file: '/nonexistent', more: '/nonexistent' }), {});
});

test('Telegram falls back to plain emoji when it refuses the custom ones, and takes a question\'s buttons away once pressed', async () => {
  const calls = [];
  let refuse = true;
  const api = { call: async (method, params) => {
    calls.push({ method, params });
    if (method === 'sendMessage' && refuse && /tg-emoji/.test(params.text)) throw Object.assign(new Error('Telegram sendMessage failed'), { code: 400 });
    return { message_id: 5 };
  } };
  let t = 0;
  const engine = { handle: async (e, io) => io.send({ text: '{e:launch} Hi', buttons: [[{ label: 'Go', data: 'go:launch', icon: 'launch' }]] }) };
  const bot = new TelegramBot({ api, engine, emoji: { launch: '5368324170671202286' }, now: () => t, log: () => {} });
  await bot.process({ update_id: 1, message: { message_id: 1, from: { id: 5 }, chat: { id: 5, type: 'private' }, text: 'hi' } });
  const sends = calls.filter(c => c.method === 'sendMessage');
  assert.equal(sends.length, 2);
  assert.equal(sends[1].params.text, '🚀 Hi');
  assert.equal(sends[1].params.reply_markup.inline_keyboard[0][0].text, '🚀 Go');
  calls.length = 0; refuse = false;
  await bot.process({ update_id: 2, message: { message_id: 2, from: { id: 5 }, chat: { id: 5, type: 'private' }, text: 'hi' } });
  assert.equal(calls.filter(c => c.method === 'sendMessage').length, 1);
  assert.ok(!/tg-emoji/.test(calls[0].params.text), 'custom emoji stay off for a while');
  t += 61 * 60_000; calls.length = 0;
  await bot.process({ update_id: 3, message: { message_id: 3, from: { id: 5 }, chat: { id: 5, type: 'private' }, text: 'hi' } });
  assert.match(calls[0].params.text, /tg-emoji/, 'and come back after an hour');
  calls.length = 0;
  await bot.process({ update_id: 4, callback_query: { id: 'q', data: 'lc:base-mainnet', from: { id: 5 }, message: { message_id: 9, chat: { id: 5, type: 'private' } } } });
  assert.ok(calls.some(c => c.method === 'editMessageReplyMarkup' && c.params.message_id === 9));
  calls.length = 0;
  await bot.process({ update_id: 5, callback_query: { id: 'q', data: 'mk:t:1h:all', from: { id: 5 }, message: { message_id: 10, chat: { id: 5, type: 'private' } } } });
  assert.ok(!calls.some(c => c.method === 'editMessageReplyMarkup'), 'list and menu buttons stay');
});

test('Discord: emoji, colours and links on buttons, copy buttons left out, and a resend without emoji if Discord refuses one', async () => {
  const body = toDiscord({ text: '{e:home} Home', buttons: [[{ label: 'Buy', data: 'go:buy', icon: 'buy', style: 'success' }, { label: 'Docs', url: 'https://elpida.fun/#/docs', icon: 'docs' }, { label: 'Copy', copy: '0x1' }]] });
  assert.equal(body.content, '🏠 Home');
  const [buy, docs] = body.components[0].components;
  assert.deepEqual(buy, { type: 2, label: 'Buy', emoji: { name: '🟢' }, style: 3, custom_id: 'go:buy' });
  assert.deepEqual(docs, { type: 2, label: 'Docs', emoji: { name: '📘' }, style: 5, url: 'https://elpida.fun/#/docs' });
  assert.equal(body.components[0].components.length, 2);
  const posted = [];
  const api = { editOriginal: async (token, b) => { posted.push(b); if (b.components[0].components[0].emoji) throw Object.assign(new Error('bad'), { code: 400 }); return {}; }, followup: async () => ({}) };
  const bot = new DiscordBot({ api, engine: {}, publicKey: '0'.repeat(64) });
  await bot.io('tok', { original: true }).send({ text: 'x', buttons: [[{ label: 'Buy', data: 'go:buy', icon: 'buy' }]] });
  assert.equal(posted.length, 2);
  assert.equal(posted[1].components[0].components[0].emoji, undefined);
  assert.equal(components([[{ label: 'Next', data: 'lc:base-mainnet' }]])[0].components[0].style, 2);
  const r = bot.route({ type: 3, user: { id: '1' }, token: 't', data: { custom_id: 'lt:lowcap' } });
  assert.deepEqual(r.response, { type: 7, data: { components: [] } }, 'a step button clears its card');
});

test('market ranking and lines', () => {
  assert.deepEqual(rank(ROWS, { kind: 'trending', window: '24h' }).map(r => r.symbol), ['MOON', 'HOPE', 'SHIBPEPE']);
  assert.deepEqual(rank(ROWS, { kind: 'trending', window: '5m' }).map(r => r.symbol), ['HOPE', 'SHIBPEPE'], 'no trades, no place');
  assert.deepEqual(rank(ROWS, { kind: 'runners', window: '24h', chain: 'base-mainnet' }).map(r => r.symbol), ['MOON']);
  assert.match(marketLine(ROWS[0], 0, '1h'), /^\{e:n1\} \*\*\$HOPE\*\* · \{e:base\} Base · \{e:up\} \+40\.0% · 12 trades · \{e:volume\} 2 \{e:ethereum\} ETH · \{e:mcap\} 2 \{e:ethereum\} ETH$/);
  assert.match(marketLine(ROWS[0], 29, '1h'), /^\*\*30\.\*\* \*\*\$HOPE/, 'past 25, a plain number');
  assert.equal(compact(1234567), '1.2M'); assert.equal(compact(0.00042), '0.00042'); assert.equal(compact(0), '0');
});

test('the market list is read at most once every 30 seconds', async () => {
  let t = 0, reads = 0;
  const feed = new MarketFeed(async () => { reads++; return ROWS; }, { now: () => t });
  await feed.rows(); await feed.rows(); assert.equal(reads, 1);
  t += 31_000; await feed.rows(); assert.equal(reads, 2);
});

const png = (w, h) => { const b = Buffer.alloc(40); Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(b); b.write('IHDR', 12); b.writeUInt32BE(w, 16); b.writeUInt32BE(h, 20); return b; };

test('the emoji pack takes 100x100 pictures named after the icons and refuses others', () => {
  assert.deepEqual(pngSize(png(100, 100)), { width: 100, height: 100 });
  const icons = packFiles(new Map([['launch.png', png(100, 100)], ['buy.png', png(100, 100)], ['notanicon.png', png(100, 100)]]));
  assert.deepEqual(icons.map(i => i.name), ['launch', 'buy']);
  assert.throws(() => packFiles(new Map([['sell.png', png(128, 128)]])), /sell\.png is 128×128/);
  assert.throws(() => packFiles(new Map([['sell.png', Buffer.from('nope')]])), /not a PNG/);
  assert.equal(ICON_NAMES.length, new Set(ICON_NAMES).size);
});

test('the bot makes the custom emoji pack and maps each icon to its emoji id', async () => {
  const calls = [];
  let exists = false;
  const api = {
    call: async (method, params) => {
      calls.push({ method, params });
      if (method === 'getMe') return { username: 'ElpidaBot' };
      if (method === 'getStickerSet') { if (!exists) { exists = true; throw new Error('STICKERSET_INVALID'); } return { stickers: [{ custom_emoji_id: '5000000000000000001' }, { custom_emoji_id: '5000000000000000002' }] }; }
      return true;
    },
    callForm: async (method, fields, files) => { calls.push({ method, fields, files: Object.keys(files) }); return true; },
  };
  const icons = packFiles(new Map([['launch.png', png(100, 100)], ['buy.png', png(100, 100)]]));
  const pack = await createEmojiPack({ api, ownerId: '123456', icons });
  assert.deepEqual(pack.ids, { launch: '5000000000000000001', buy: '5000000000000000002' });
  assert.equal(pack.set, 'elpida_icons_by_ElpidaBot');
  const create = calls.find(c => c.method === 'createNewStickerSet');
  assert.equal(create.fields.sticker_type, 'custom_emoji');
  assert.equal(create.fields.user_id, '123456');
  assert.deepEqual(create.fields.stickers.map(s => s.sticker), ['attach://f0', 'attach://f1']);
  assert.deepEqual(create.files, ['f0', 'f1']);
  const before = calls.length;
  assert.deepEqual((await createEmojiPack({ api, ownerId: '123456', icons })).ids, pack.ids, 'a finished pack is read again, not made again');
  assert.ok(!calls.slice(before).some(c => ['createNewStickerSet', 'addStickerToSet', 'deleteStickerSet'].includes(c.method)));
  await assert.rejects(createEmojiPack({ api, ownerId: 'me', icons }), /numeric Telegram user id/);
});

test('a pack of more than 50 icons is made in one call, then the rest one by one', async () => {
  const calls = [];
  let made = 0;
  const api = {
    call: async (method) => { calls.push(method); if (method === 'getMe') return { username: 'ElpidaBot' }; if (method === 'getStickerSet') { if (!made++) throw new Error('STICKERSET_INVALID'); return { stickers: Array.from({ length: 60 }, (_, i) => ({ custom_emoji_id: String(5000000000000000000n + BigInt(i)) })) }; } return true; },
    callForm: async (method, fields) => { calls.push(method); if (method === 'createNewStickerSet') assert.equal(fields.stickers.length, 50); return true; },
  };
  const names = ICON_NAMES.slice(0, 60), icons = packFiles(new Map(names.map(n => [`${n}.png`, png(100, 100)])));
  const pack = await createEmojiPack({ api, ownerId: '123456', icons, pauseMs: 0 });
  assert.equal(calls.filter(c => c === 'addStickerToSet').length, 10);
  assert.equal(Object.keys(pack.ids).length, 60);
  assert.ok(ICON_NAMES.length >= 90, 'the icons');
});

test('the packs: the interface icons, the tokenized stocks (as many packs as they need), and chains and protocols', async () => {
  const { splitPacks, PACKS } = await import('../apps/bots/telegram/emoji-pack.mjs');
  const { STOCK_ICON_NAMES, VENUE_ICON_NAMES } = await import('../apps/bots/core/icons.mjs');
  assert.deepEqual(PACKS.map(p => p.pack), ['icons', 'stocks', 'venues']);
  assert.ok(STOCK_ICON_NAMES.length >= 40 && STOCK_ICON_NAMES.every(n => /^t[a-z0-9]+$/.test(n)));
  const all = packFiles(new Map(ICON_NAMES.map(n => [`${n}.png`, png(100, 100)])));
  const parts = splitPacks(all), ui = parts[0], venueParts = parts.filter(p => p.pack.startsWith('venues')), venues = { icons: venueParts.flatMap(p => p.icons) }, stockParts = parts.filter(p => p.pack.startsWith('stocks')), stocks = { icons: stockParts.flatMap(p => p.icons) };
  assert.deepEqual(stockParts.map(p => [p.pack, p.title]), [['stocks', 'Elpida stocks'], ['stocksb', 'Elpida stocks 2'], ['stocksc', 'Elpida stocks 3']]);
  assert.equal(ui.icons.length + stocks.icons.length + venues.icons.length, ICON_NAMES.length);
  assert.ok(ui.icons.every(i => !STOCK_ICON_NAMES.includes(i.name)) && stocks.icons.every(i => STOCK_ICON_NAMES.includes(i.name)) && venues.icons.every(i => VENUE_ICON_NAMES.includes(i.name)));
  assert.ok(parts.every(p => p.icons.length <= 200), 'each fits one Telegram pack');
  assert.deepEqual(splitPacks(all.filter(i => i.name === 'launch')).map(p => p.pack), ['icons'], 'an empty pack is left out');
  const sets = [];
  const api = { call: async (m, p) => { if (m === 'getMe') return { username: 'ElpidaBot' }; if (m === 'getStickerSet') { if (!sets.includes(p.name)) throw new Error('STICKERSET_INVALID'); return { stickers: [{ custom_emoji_id: '5000000000000000009' }] }; } return true; },
    callForm: async (m, f) => { if (m === 'createNewStickerSet') sets.push(f.name); return true; } };
  const made = await createEmojiPack({ api, ownerId: '123456', icons: stocks.icons.slice(0, 1), pack: 'stocks', title: 'Elpida stocks' });
  assert.equal(made.set, 'elpida_stocks_by_ElpidaBot');
  const { packEmoji } = await import('../apps/bots/telegram/emoji-pack.mjs');
  for (const name of ICON_NAMES) assert.ok(packEmoji(name).length > 0, `${name} has an emoji for Telegram`);
  assert.equal(packEmoji('brand1'), '✨'); assert.equal(packEmoji('launch'), ICONS.launch);
  await assert.rejects(createEmojiPack({ api, ownerId: '123456', icons: stocks.icons, pack: 'Bad Name' }), /short lower-case word/);
});

test('a half-made pack is finished where it stopped, waiting out Telegram rate limits', async () => {
  const names = ICON_NAMES.slice(0, 60), icons = packFiles(new Map(names.map(n => [`${n}.png`, png(100, 100)])));
  const { ICONS } = await import('../apps/bots/core/icons.mjs');
  const added = [], waits = [];
  let limited = 2, have = 52;
  const sticker = i => ({ emoji: ICONS[names[i]], custom_emoji_id: String(5000000000000000000n + BigInt(i)) });
  const api = {
    call: async method => { if (method === 'getMe') return { username: 'ElpidaBot' }; if (method === 'getStickerSet') return { stickers: Array.from({ length: have }, (_, i) => sticker(i)) }; return true; },
    callForm: async (method, fields) => {
      assert.notEqual(method, 'createNewStickerSet', 'the existing pack is not made again');
      if (limited-- > 0) throw Object.assign(new Error('Telegram addStickerToSet failed: Too Many Requests: retry after 3'), { code: 429, retryAfter: 3 });
      added.push(fields.sticker.keywords[0]); have++; return true;
    },
  };
  const pack = await createEmojiPack({ api, ownerId: '123456', icons, sleep: async ms => { waits.push(ms); }, pauseMs: 0 });
  assert.deepEqual(added, names.slice(52));
  assert.deepEqual(waits, [4000, 4000]);
  assert.equal(Object.keys(pack.ids).length, 60);
  have = 3;
  const other = { ...api, call: async m => m === 'getMe' ? { username: 'ElpidaBot' } : { stickers: [{ emoji: 'x', custom_emoji_id: '5000000000000000001' }] } };
  await assert.rejects(createEmojiPack({ api: other, ownerId: '123456', icons }), /already exists with other emoji/);
});

test('pairs: USDC, USDG, native coins and every tokenized stock in config/stocks have an icon', async () => {
  const { quoteIcon, underlying, stockIconName, stockTickers } = await import('../apps/bots/core/icons.mjs');
  assert.equal(underlying('AAPLon'), 'AAPL'); assert.equal(underlying('AAPLc'), 'AAPL'); assert.equal(underlying('TSLAx'), 'TSLA'); assert.equal(underlying('NVDA'), 'NVDA');
  assert.equal(quoteIcon('USDC'), 'usdc'); assert.equal(quoteIcon('USDG'), 'usdg'); assert.equal(quoteIcon('BNB'), 'bnb'); assert.equal(quoteIcon('MSTRon'), 'tmstr'); assert.equal(quoteIcon('NOPE'), null);
  // The further stocks: with an issuer's ending anywhere, bare only on a chain that lists them.
  assert.equal(quoteIcon('MCDx'), 'tmcd'); assert.equal(quoteIcon('RUN'), null); assert.equal(quoteIcon('RUN', 'robinhood-mainnet'), 'trun');
  assert.equal(quoteIcon('ANTHROPIC', 'solana'), 'tant'); assert.equal(quoteIcon('ANTHROPIC'), null); assert.equal(quoteIcon('BRK.Bx'), 'tbrkb');
  assert.equal(quoteIcon('ONon'), 'tonstock', 'ON Semiconductor, not TON'); assert.equal(quoteIcon('TON'), null);
  const tickers = stockTickers();
  assert.ok(tickers.length >= 40);
  for (const t of tickers) assert.ok(ICONS[stockIconName(t)], t);
  const { STOCK_ICON_NAMES, VENUE_ICON_NAMES } = await import('../apps/bots/core/icons.mjs');
  assert.ok(ICON_NAMES.filter(n => !STOCK_ICON_NAMES.includes(n) && !VENUE_ICON_NAMES.includes(n)).length <= 200, 'the interface pack holds 200 at most');
});

test('every button label fits its row on a phone, on every screen (and Telegram reflows any row that would not)', async () => {
  const { BUTTON_CHARS, buttonWidth, reflow } = await import('../apps/bots/telegram/bot.mjs');
  const NETS = [NET, { ...NET, key: 'robinhood-mainnet', name: 'Robinhood Chain' }, { ...NET, key: 'bnb-mainnet', name: 'BNB Chain', nativeCurrency: { symbol: 'BNB', decimals: 18 } }];
  const h = harness({ solana: true });
  h.engine.networks = NETS;
  h.engine.codes.enabled = () => true;
  const screens = [];
  const grab = async (type, extra) => { const m = await h.say(type, extra); screens.push([`${type} ${extra.command ?? extra.data ?? extra.text ?? ''}`, m]); return m; };
  for (const command of ['start', 'wallets', 'deposit', 'settings', 'chains', 'trending', 'runners', 'balance', 'docs', 'support', 'help']) await grab('command', { command });
  await grab('command', { command: 's', args: ['hope'] });
  await grab('button', { data: 'mk:r:24h:solana' });
  await grab('command', { command: 'launch' });
  await grab('button', { data: 'lc:base-mainnet' });
  await grab('button', { data: 'lt:lowcap' });
  await grab('text', { text: 'Hope' }); await grab('text', { text: 'HOPE' });
  await grab('photo', { photo: { dataUrl: 'data:image/png;base64,iVBORw0KGgo=' } });
  await grab('button', { data: 'lskip:description' }); await grab('button', { data: 'lskip:links' });
  await grab('button', { data: 'lf:125' });
  await grab('command', { command: 'launch' });
  await grab('button', { data: 'lc:solana' });
  await grab('command', { command: 'withdraw' }); await grab('button', { data: 'tc:base-mainnet' });
  await grab('command', { command: 'split' }); await grab('button', { data: 'tc:base-mainnet' });
  await grab('command', { command: 'buy' }); await grab('button', { data: 'kc:base-mainnet' }); await grab('text', { text: TOKEN });
  await grab('command', { command: 'lock' });
  await grab('command', { command: 'generate', args: ['evm'] });
  const h2 = harness({ balance: 0n }); await h2.say('command', { command: 'launch' }); screens.push(['funding', await h2.say('button', { data: 'lc:base-mainnet' })]);
  let checked = 0;
  for (const [name, m] of screens) for (const row of m?.buttons ?? []) for (const b of row) {
    checked++;
    assert.ok(buttonWidth(b) <= (BUTTON_CHARS[row.length] ?? 6), `${name}: "${b.label}" is too long for a row of ${row.length}`);
  }
  assert.ok(checked > 120, `checked ${checked} buttons`);
  // The safety net: a row that would not fit is split, and a label too long alone is shortened.
  const rows = reflow([[{ label: 'A very long label one' }, { label: 'Another long label' }, { label: 'Third' }], [{ label: 'x'.repeat(40), icon: 'buy' }]]);
  assert.ok(rows.every(r => r.every(b => buttonWidth(b) <= BUTTON_CHARS[r.length])));
  assert.match(rows.at(-1)[0].label, /…$/);
});

test('stock emoji are the tokens\' own icons from Elpida\'s server: Ondo\'s for the company first, then the issuer\'s', async () => {
  const issuers = stockIssuers();
  assert.deepEqual(issuers.get('AAPL').map(x => x.issuer).sort(), ['coinbase', 'ondo', 'robinhood']);
  const paths = stockIconPaths('AAPL', issuers.get('AAPL')).map(p => p.path);
  assert.equal(paths[0], '/api/public/stock-icon/AAPLon.png');
  assert.ok(paths.includes('/api/public/coinbase-stock-icon/AAPLc.png'));
  assert.ok(paths.includes('/api/public/robinhood-stock-icon/0xaf3d76f1834a1d425780943c99ea8a608f8a93f9.png'));
  assert.deepEqual(stockIconPaths('../x', []), []);
  const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(200)]);
  const seen = [];
  const fetchImpl = async (url, opts) => {
    seen.push(url); assert.equal(opts.redirect, 'error');
    if (url.endsWith('/coinbase-stock-icon/ANTc.png')) return new Response(png);
    if (url.endsWith('/stock-icon/NVDAon.png')) return new Response('<html>not an image</html>'.repeat(5));
    return new Response('{}', { status: 404 });
  };
  const got = await fetchStockIcons({ site: 'http://127.0.0.1:3000/', tickers: ['ANT', 'NVDA'], issuers, fetchImpl });
  assert.equal(got.icons.get('ANT').source, 'Coinbase');
  assert.deepEqual(got.missing, ['NVDA']);
  assert.ok(seen.every(u => u.startsWith('http://127.0.0.1:3000/api/public/')));
  const down = await fetchStockIcons({ site: 'http://127.0.0.1:3000', tickers: ['ANT'], issuers, fetchImpl: async () => { throw new Error('ECONNREFUSED'); } });
  assert.equal(down.unreachable, true);
  await assert.rejects(fetchStockIcons({ site: 'file:///etc', tickers: ['ANT'], issuers, fetchImpl }), /plain address/);
});

test('the preview pages go to the owner in Telegram before any pack is made', async () => {
  const calls = [];
  const api = { callForm: async (method, fields, files) => { calls.push({ method, chat: fields.chat_id, caption: fields.caption, file: files.photo.filename }); return true; } };
  const n = await sendPreview({ api, ownerId: '123456', pages: [{ filename: 'preview-stocks.png', bytes: Buffer.from('x') }, { filename: 'preview-1.png', bytes: Buffer.from('y') }] });
  assert.equal(n, 2);
  assert.deepEqual(calls.map(c => c.method), ['sendPhoto', 'sendPhoto']);
  assert.match(calls[0].caption, /tokenized stocks/);
  assert.ok(calls.every(c => c.chat === '123456'));
  await assert.rejects(sendPreview({ api, ownerId: '123456', pages: [] }), /No preview pages/);
  await assert.rejects(sendPreview({ api, ownerId: 'me', pages: [{ filename: 'preview-1.png', bytes: Buffer.from('y') }] }), /numeric/);
});


test('the home card names the networks that did not answer and logs why, without the RPC address', async () => {
  const store = new BotStore(':memory:'), wallets = new WalletService({ store, masterKey: KEY }), codes = new CodeGuard({ store, masterKey: KEY });
  const nets = ['Base', 'BNB Chain', 'Ethereum', 'HyperEVM'].map((name, i) => ({ ...NET, key: `n${i}`, name }));
  const logs = [];
  const fail = new Error('bad response (status=403, url="https://x.g.alchemy.com/v2/SECRETKEY")');
  const providerFor = net => ({ getBalance: async () => { if (net.key === 'n0') return 10n ** 18n; throw fail; } });
  const engine = new BotEngine({ store, wallets, codes, networks: nets, providerFor, log: e => logs.push(e), market: async () => [] });
  const sent = [];
  await engine.handle({ userId: 'tg:5', platform: 'telegram', account: '@m', type: 'command', command: 'start' }, { send: async m => { sent.push(m); return {}; }, deleteIncoming: async () => {} });
  const text = sent.at(-1).text;
  assert.match(text, /BNB, Ethereum and HyperEVM did not answer/);
  assert.match(text, /Base: 1 ETH/);
  const errs = logs.filter(e => e.event === 'bot_balance_unavailable');
  assert.deepEqual(errs.map(e => e.error), ['HTTP 403', 'HTTP 403', 'HTTP 403']);
  assert.ok(!JSON.stringify(logs).includes('SECRETKEY'));
});

test('several wallets in one tap, up to the limit of 25 per kind', async () => {
  const h = harness();
  await h.say('command', { command: 'start' });
  let m = await h.say('button', { data: 'gen:solana' });
  assert.match(m.text, /How many new Solana wallets\? You can add up to 24 more/);
  assert.deepEqual(data(m).filter(d => !d.startsWith('back:')), ['gen:solana:1', 'gen:solana:3', 'gen:solana:5', 'gen:solana:10', 'cancel']);
  m = await h.say('button', { data: 'gen:solana:10' });
  assert.match(m.text, /10 new Solana wallets/);
  assert.equal(h.store.wallets(h.user, 'solana').length, 11);
  assert.ok(data(m).includes('go:split'));
  await h.say('command', { command: 'generate', args: ['sol', '50'] });
  assert.equal(h.store.wallets(h.user, 'solana').length, 21, 'at most 10 in one go');
  m = await h.say('button', { data: 'gen:solana' });
  assert.match(m.text, /up to 4 more/);
  assert.deepEqual(data(m).filter(d => !d.startsWith('back:')), ['gen:solana:1', 'gen:solana:3', 'gen:solana:4', 'cancel']);
  await h.say('button', { data: 'gen:solana:4' });
  m = await h.say('button', { data: 'gen:solana:1' });
  assert.match(m.text, /the most you can keep/);
  assert.equal(h.store.wallets(h.user, 'solana').length, 25);
  m = await h.say('command', { command: 'generate', args: ['3'] });
  assert.deepEqual(data(m), ['gen:evm:3', 'gen:solana:3', 'menu'], 'every screen has a way home (22 Dec 2026)');
  m = await h.say('button', { data: 'gen:evm:3' });
  assert.match(m.text, /3 new EVM wallets/);
});

test('all keys of one kind at once, with the authenticator code when it is on, deleted after a minute, in parts that fit Discord', async () => {
  const h = harness();
  await h.say('command', { command: 'start' });
  await h.say('command', { command: 'generate', args: ['sol', '10'] });
  await h.say('command', { command: 'generate', args: ['sol', '10'] });
  let m = await h.say('command', { command: '2fa' });
  const secret = m.text.match(/`([A-Z2-7]{32})`/)[1];
  await h.say('text', { text: codeAt(secret, stepOf(h.now())) });
  h.advance(24 * 60 * 60_000); // keys unlock a day after 2FA is turned on
  m = await h.say('command', { command: 'export' });
  assert.ok(data(m).includes('exp:all-solana'));
  assert.ok(!data(m).includes('exp:all-evm'), 'one EVM wallet: no "All EVM" button');
  m = await h.say('button', { data: 'exp:all-solana' });
  assert.match(m.text, /all 21 Solana wallets/);
  assert.match(m.text, /Anyone who sees them can take everything/);
  m = await h.say('button', { data: data(m).find(d => d.startsWith('ok:')) });
  assert.match(m.text, /authenticator code/);
  const before = h.sent.length;
  await h.say('text', { text: '000000' });
  assert.ok(!h.sent.slice(before).some(x => x.secret), 'a wrong code shows nothing');
  h.advance(30_000);
  await h.say('text', { text: codeAt(secret, stepOf(h.now())) });
  const keys = h.sent.slice(before).filter(x => x.secret);
  assert.ok(keys.length >= 2, 'split into parts');
  for (const k of keys) { assert.equal(k.deleteAfterMs, 60_000); assert.ok(k.text.length <= 2000); assert.match(k.text, /deletes itself in 1 minute/); }
  const all = keys.map(k => k.text).join('\n');
  for (const w of h.store.wallets(h.user, 'solana')) assert.ok(all.includes(h.engine.wallets.secret(h.user, w.id)));
  const log = h.store.auditLog(h.user);
  assert.equal(log[0].action, 'keys_exported');
  assert.ok(!JSON.stringify(log).includes(h.engine.wallets.secret(h.user, h.store.wallets(h.user, 'solana')[0].id)), 'the audit log never holds a key');
});

test('Solana token split and consolidate: SPL and Token-2022 holdings, the transfer instructions, fees and skipped wallets', async () => {
  const { solanaHoldings, SolanaTokenMover, planTokenSplit, planTokenConsolidate, TOKEN_PROGRAM, TOKEN_2022_PROGRAM, ATA_PROGRAM } = await import('../apps/bots/core/token-movers.mjs');
  const [a, b, c] = [Keypair.generate(), Keypair.generate(), Keypair.generate()].map(k => k.publicKey.toBase58());
  const stock = Keypair.generate().publicKey.toBase58(), usdc = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';
  const acct = (mint, amount, decimals) => ({ account: { data: { parsed: { info: { mint, tokenAmount: { amount: String(amount), decimals } } } } } });
  const held = { [`${a}:${TOKEN_PROGRAM}`]: [acct(usdc, 5_000_000, 6), acct(Keypair.generate().publicKey.toBase58(), 0, 6)], [`${a}:${TOKEN_2022_PROGRAM}`]: [acct(stock, 3_000_000_000, 8)], [`${b}:${TOKEN_2022_PROGRAM}`]: [acct(stock, 1_000_000_000, 8)] };
  const conn = { getParsedTokenAccountsByOwner: async (owner, { programId }) => ({ value: held[`${owner.toBase58()}:${programId.toBase58()}`] ?? [] }) };
  const list = await solanaHoldings(conn, [a, b], { [stock]: 'TSLAx' });
  assert.deepEqual(list.map(t => [t.symbol, t.amount, t.program]), [['TSLAx', 4_000_000_000n, TOKEN_2022_PROGRAM], ['USDC', 5_000_000n, TOKEN_PROGRAM]]);

  const token = { address: stock, program: TOKEN_2022_PROGRAM, decimals: 8, symbol: 'TSLAx' };
  const tokens = new Map([[a, 3_000_000_000n], [b, 1_000_000_000n], [c, 0n]]), lamports = new Map([[a, 50_000_000n], [b, 0n], [c, 0n]]);
  const m = new SolanaTokenMover({
    getTokenAccountBalance: async ata => { const o = [a, b, c].find(x => m.ata(x).equals(ata)); return { value: { amount: String(tokens.get(o) ?? 0n) } }; },
    getBalance: async k => Number(lamports.get(k.toBase58()) ?? 0n),
    getAccountInfo: async ata => ([a, b].some(x => m.ata(x).equals(ata)) ? { data: Buffer.alloc(182) } : null),
    getMinimumBalanceForRentExemption: async size => 890_880 + size * 6_960,
  }, token);
  // The receiver's token account is created (Token-2022, idempotent), then TransferChecked with the amount and decimals.
  const [create, transfer] = m.instructions(Keypair.generate().publicKey, c, 123n);
  assert.equal(create.programId.toBase58(), ATA_PROGRAM); assert.deepEqual([...create.data], [1]);
  assert.equal(create.keys[5].pubkey.toBase58(), TOKEN_2022_PROGRAM);
  assert.equal(transfer.programId.toBase58(), TOKEN_2022_PROGRAM);
  assert.equal(transfer.data[0], 12); assert.equal(transfer.data.readBigUInt64LE(1), 123n); assert.equal(transfer.data[9], 8);
  // c has no token account yet: its fee includes the rent, sized like the sender's account.
  assert.equal(await m.feeTo(b), 5_000n);
  assert.equal(await m.feeTo(c, a), 5_000n + BigInt(890_880 + 182 * 6_960));
  const plan = await planTokenSplit(m, a, [b, c], 1_000_000_000n);
  assert.equal(plan.total, 2_000_000_000n); assert.equal(plan.fees, 10_000n + BigInt(890_880 + 182 * 6_960));
  await assert.rejects(planTokenSplit(m, a, [b, c], 2_000_000_000n), e => e.short === 'token');
  lamports.set(a, 1_000n);
  await assert.rejects(planTokenSplit(m, a, [b, c], 1_000_000_000n), e => e.short === 'gas');
  // Consolidate into c: a can pay its fee, b holds no SOL and is skipped, with what it keeps.
  lamports.set(a, 50_000_000n);
  const gather = await planTokenConsolidate(m, [a, b], c);
  assert.deepEqual(gather.rows.map(r => r.from), [a]);
  assert.deepEqual(gather.skipped.map(r => [r.from, r.value]), [[b, 1_000_000_000n]]);
  lamports.set(a, 0n);
  await assert.rejects(planTokenConsolidate(m, [a, b], c), /no SOL for the network fee/);
});

test('split and consolidate ask what to move: the native coin, tokens the wallets hold, or any token address', async () => {
  const h = harness({ solana: true });
  await h.say('command', { command: 'start' });
  h.engine.holdings = async () => [{ address: TOKEN, symbol: 'HOPE', decimals: 18, amount: 5n * 10n ** 21n }];
  h.engine.tokenInfo = async (chain, address) => { if (address.toLowerCase() !== TOKEN) throw new Error('That address is not a token on this network.'); return { address: TOKEN, symbol: 'HOPE', decimals: 18 }; };
  await h.say('command', { command: 'consolidate' });
  let m = await h.say('button', { data: 'tc:base-mainnet' });
  assert.match(m.text, /What do you want to gather\?/);
  assert.match(m.text, /HOPE: 5000/);
  assert.deepEqual(data(m).filter(d => !d.startsWith('back:')), ['ta:native', `ta:${TOKEN}`, 'ta:other', 'cancel']);
  assert.ok(data(m).some(d => d.startsWith('back:')), 'Back to the network step (24 Dec 2026)');
  m = await h.say('button', { data: 'ta:other' });
  assert.match(m.text, /Paste the token's address on Base/);
  m = await h.say('text', { text: '0x' + '9'.repeat(40) });
  assert.match(m.text, /not a token/);
  m = await h.say('text', { text: TOKEN });
  assert.match(m.text, /Gather everything into which wallet\?/);
  // A stale press of the asset buttons does nothing once past that step.
  const n = h.sent.length;
  await h.say('button', { data: 'ta:native' });
  assert.equal(h.sent.length, n);
  assert.match('ta:native', ONE_TAP);
});
