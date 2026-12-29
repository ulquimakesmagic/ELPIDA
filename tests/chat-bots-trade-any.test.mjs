// Buy any token, paste-to-trade, Elpida's 1% on outside tokens, Solana in Buy and Launch, and admin tools
// (Malik, 21 Dec 2026).
import test from 'node:test';
import assert from 'node:assert/strict';
import { Keypair } from '@solana/web3.js';
import { BotStore } from '../apps/bots/core/store.mjs';
import { WalletService } from '../apps/bots/core/wallets.mjs';
import { CodeGuard } from '../apps/bots/core/auth.mjs';
import { BotEngine, ONE_TAP } from '../apps/bots/core/engine.mjs';
import { addressKind, OUTSIDE_FEE_BPS } from '../apps/bots/core/any-token.mjs';
import { parseAdmins, parseUserId } from '../apps/bots/core/admin.mjs';
import { botConfig } from '../apps/bots/index.mjs';
import { TOKEN_2022_PROGRAM } from '../apps/bots/core/token-movers.mjs';

const KEY = Buffer.alloc(32, 7), TREASURY = '0x' + 'f'.repeat(40), SOL_TREASURY = Keypair.generate().publicKey.toBase58();
const net = (key, name, symbol, extra = {}) => ({ key, name, kind: 'evm', mainnet: true, explorer: 'https://x.example', nativeCurrency: { symbol, decimals: 18 }, v2: { shared: { treasury: TREASURY } }, ...extra });
const BASE = net('base-mainnet', 'Base', 'ETH'), BNB = net('bnb-mainnet', 'BNB Chain', 'BNB'), BARE = net('elysium-mainnet', 'Elysium', 'HYPE', { v2: {} });
const OUTSIDE = '0x04f23F6510664a154a54dB920C910f9116C37777', MINT = Keypair.generate().publicKey.toBase58();

function harness({ networks = [BASE, BNB, BARE], dex = [], onChain = {}, solana = true, admins = [] } = {}) {
  let t = 1_000_000_000_000;
  const store = new BotStore(':memory:', { now: () => t }), wallets = new WalletService({ store, masterKey: KEY }), codes = new CodeGuard({ store, masterKey: KEY, now: () => t });
  const calls = [], sent = [], delivered = [];
  const provider = { getBalance: async () => 10n ** 18n, getFeeData: async () => ({ maxFeePerGas: 10n ** 9n }) };
  const connection = {
    getBalance: async () => 5_000_000_000,
    getParsedAccountInfo: async k => (k.toBase58() === MINT ? { value: { owner: { toBase58: () => TOKEN_2022_PROGRAM }, data: { parsed: { type: 'mint', info: { decimals: 6 } } } } } : { value: null }),
    getTokenAccountBalance: async () => ({ value: { amount: '2000000' } }),
  };
  const engine = new BotEngine({ store, wallets, codes, networks, providerFor: n => ({ ...provider, key: n.key }), now: () => t, solanaConnection: () => (solana ? connection : null), eventsPerMinute: 1000, market: async () => [],
    solanaLauncher: solana ? { net: { key: 'solana', launchlab: { platformId: Keypair.generate().publicKey.toBase58(), launchFee: { treasury: SOL_TREASURY } } }, connection: () => connection, tiers: async () => [], execute: async () => ({}) } : null,
    admins, publishMetadata: async () => 'ipfs://x' });
  engine.tokenTools = { findToken: async () => { throw new Error('not Elpida'); }, tokenBalance: async () => 3n * 10n ** 18n, quoteTrade: async () => ({}), executeTrade: async () => ({}) };
  engine.anyTokenTools = {
    lookup: async () => dex,
    evmToken: async (p, a) => (onChain[p.key] ? { address: a, symbol: onChain[p.key], name: 'Outside', decimals: 18 } : null),
    evmQuote: async a => { calls.push(['evmQuote', a]); return { out: 1234n * 10n ** 18n }; },
    evmTrade: async a => { calls.push(['evmTrade', a]); return { hash: '0x' + 'a'.repeat(64), out: 1200n * 10n ** 18n }; },
    solOrder: async a => { calls.push(['solOrder', a]); return { out: 500_000_000n, transaction: 'AAAA', requestId: 'req-12345678' }; },
    solExecute: async a => { calls.push(['solExecute', a]); return { signature: '5'.repeat(88), out: 490_000_000n }; },
    solTransfer: async a => { calls.push(['solTransfer', a]); return 'sig'; },
  };
  engine.deliver = async (id, m) => { if (id === 'tg:404') throw Object.assign(new Error('Forbidden: bot was blocked by the user'), { code: 403 }); delivered.push([id, m.text]); };
  const io = { send: async m => { sent.push(m); return {}; }, deleteIncoming: async () => {} };
  const say = async (user, type, extra, account = '@m') => { await engine.handle({ userId: user, platform: 'telegram', account, type, ...extra }, io); return sent.at(-1); };
  return { store, engine, sent, calls, delivered, say, advance: ms => { t += ms; } };
}
const data = m => (m?.buttons ?? []).flat().map(b => b.data).filter(Boolean);
/** Data for a card's button: its id is in the card's Refresh button. */
const on = (m, key, v = null) => `${key}:${data(m).find(d => d.startsWith('xr:')).split(':')[1]}${v == null ? '' : `:${v}`}`;
const flat = m => (m?.buttons ?? []).flat();

test('addresses: 0x is EVM, a base58 public key is Solana, anything else is neither', () => {
  assert.equal(addressKind(OUTSIDE), 'evm');
  assert.equal(addressKind(MINT), 'solana');
  assert.equal(addressKind('FAALmsycZsoBV1g8RmvtwRH9Rydij6AHKJTF5KwMzHVo'), 'solana');
  assert.equal(addressKind('hello'), null);
  assert.equal(addressKind('0x1234'), null);
});

test('Buy lists every network and Solana; Launch gives Solana its icon beside Cancel', async () => {
  const h = harness();
  h.engine.solanaLaunchOn = () => true;
  let m = await h.say('tg:1', 'command', { command: 'buy' });
  assert.ok(data(m).includes('kc:solana'), 'Solana in Buy');
  assert.ok(data(m).includes('kc:elysium-mainnet'), 'networks without a launchpad too');
  assert.match(m.text, /paste a token address/);
  m = await h.say('tg:1', 'command', { command: 'launch' });
  const sol = flat(m).find(b => b.data === 'lc:solana');
  if (sol) { assert.equal(sol.icon, 'solana'); assert.ok(m.buttons.every(row => row.length <= 2)); assert.ok(m.buttons.some(row => row.some(b => b.data === 'lc:solana') && row.length === 2), 'not alone on its row'); }
});

test('a Solana address pasted in the BNB step opens its Solana card instead of an error', async () => {
  const h = harness();
  await h.say('tg:1', 'command', { command: 'buy' });
  await h.say('tg:1', 'button', { data: 'kc:bnb-mainnet' });
  const m = await h.say('tg:1', 'text', { text: MINT });
  assert.match(m.text, /\{e:solana\} Solana/);
  assert.doesNotMatch(m.text, /Elpida (bot )?fee|Route|Cashback|Blue buttons|before the trade stops|Trading fee/, 'reviews and cards stay lean (22 Dec 2026)');
  assert.ok(data(m).some(d => /^xb:\w+:a0\.5$/.test(d)), 'quick buys in SOL');
});

test('paste-to-trade: an outside EVM token shows its card, the review shows the 1% fee, and the trade pays it to the treasury', async () => {
  const h = harness({ onChain: { 'bnb-mainnet': 'FOMO' }, dex: [{ chain: 'bnb-mainnet', symbol: 'FOMO', name: 'Fomo', priceUsd: 0.0001, mcap: 271_790, liquidityUsd: 800, url: 'https://dexscreener.com/bsc/0xabc' }] });
  let m = await h.say('tg:1', 'text', { text: OUTSIDE });
  assert.match(m.text, /\*\*\$FOMO\*\* · Fomo · \{e:bnb\} BNB Chain/);
  assert.match(m.text, /VERY LOW LIQUIDITY/);
  assert.match(m.text, /MC: \$271\.8K/);
  assert.ok(flat(m).some(b => b.label === 'Chart' && b.url === 'https://dexscreener.com/bsc/0xabc'));
  const buy = on(m, 'xb', '0.1');
  m = await h.say('tg:1', 'button', { data: buy });
  assert.match(m.text, /Review your buy/);
  assert.doesNotMatch(m.text, /Elpida (bot )?fee|Route|Cashback|Blue buttons|before the trade stops|Trading fee/, 'reviews and cards stay lean (22 Dec 2026)');
  m = await h.say('tg:1', 'button', { data: data(m).find(d => d.startsWith('ok:')) });
  const trade = h.calls.find(c => c[0] === 'evmTrade')[1];
  // 30% of the fee (the Standard cashback, 22 Dec 2026) goes to the rewards wallet inside the same swap.
  const vault = h.store.wallets('sys:rewards', 'evm')[0].address;
  assert.deepEqual(trade.fee, { bps: OUTSIDE_FEE_BPS, receiver: TREASURY, parts: [{ bps: 70, receiver: TREASURY }, { bps: 30, receiver: vault }] });
  assert.equal(trade.amountIn, 10n ** 17n);
  assert.equal(h.store.rewardBalances('tg:1').find(b => b.chain === 'bnb-mainnet').cash, 30n * 10n ** 13n, 'cashback booked: 30% of the 0.001 BNB fee');
  assert.match(m.text, /Bought about 1200 \$FOMO for 0\.1 BNB/);
  assert.equal(h.store.trades('tg:1', 'bnb-mainnet', OUTSIDE).length, 1);
  m = await h.say('tg:1', 'command', { command: 'positions' });
  assert.match(m.text, /\$FOMO\*\* on BNB Chain: 3 held/, 'outside tokens show in Positions');
  // Sell half of what the default wallet holds.
  m = await h.say('tg:1', 'text', { text: OUTSIDE });
  m = await h.say('tg:1', 'button', { data: on(m, 'xs', '50') });
  assert.match(m.text, /Sell 1\.5 \$FOMO/);
});

test('an EVM token on several networks: the bot asks which; with no treasury there it refuses the trade', async () => {
  const h = harness({ onChain: { 'base-mainnet': 'TWO', 'elysium-mainnet': 'TWO' } });
  let m = await h.say('tg:1', 'text', { text: OUTSIDE });
  assert.match(m.text, /on several networks/);
  assert.deepEqual(data(m).filter(d => d.startsWith('xc:')).map(d => d.split(':')[2]).sort(), ['base-mainnet', 'elysium-mainnet']);
  assert.match(data(m)[0], ONE_TAP);
  m = await h.say('tg:1', 'button', { data: data(m).find(d => d.endsWith('elysium-mainnet')) });
  assert.match(m.text, /\$TWO\*\* · Outside · \{e:elysium\} Elysium/);
  m = await h.say('tg:1', 'button', { data: data(m).find(d => d.startsWith('xb:')) });
  assert.match(m.text, /needs Elpida's treasury set up/);
  assert.ok(!h.calls.some(c => c[0] === 'evmTrade'));
});

test('Solana outside token: 99% is swapped, 1% goes to the Solana treasury after the swap lands', async () => {
  const h = harness();
  let m = await h.say('tg:1', 'text', { text: MINT });
  m = await h.say('tg:1', 'button', { data: on(m, 'xb', '1') });
  assert.doesNotMatch(m.text, /Elpida (bot )?fee|Route|Cashback|Blue buttons|before the trade stops|Trading fee/, 'reviews and cards stay lean (22 Dec 2026)');
  m = await h.say('tg:1', 'button', { data: data(m).find(d => d.startsWith('ok:')) });
  const order = h.calls.filter(c => c[0] === 'solOrder').at(-1)[1];
  assert.equal(order.amount, 990_000_000n);
  assert.ok(order.taker);
  const [fee, reward] = h.calls.filter(c => c[0] === 'solTransfer').map(c => c[1]);
  assert.equal(fee.to, SOL_TREASURY); assert.equal(fee.lamports, 7_000_000n, '70% of the fee to the treasury');
  assert.equal(reward.to, h.store.wallets('sys:rewards', 'solana')[0].address); assert.equal(reward.lamports, 3_000_000n, '30% to the rewards wallet');
  assert.equal(h.store.rewardBalances('tg:1')[0].cash, 3_000_000n);
  assert.match(m.text, /Bought about/);
  assert.equal(h.store.knownTokens('tg:1')[0].token, MINT, 'Solana mints keep their case');
});

test('admins come from the environment; others cannot see or use the panel', async () => {
  assert.deepEqual(parseAdmins('6744346194, 7487712982,tg:1,junk,dc:123456789012345678'), ['tg:6744346194', 'tg:7487712982', 'dc:123456789012345678']);
  assert.equal(parseUserId('6744346194'), 'tg:6744346194');
  assert.throws(() => parseUserId('@someone'), /user id/);
  const cfg = botConfig({ TELEGRAM_BOT_TOKEN: '12345:' + 'a'.repeat(35), ELPIDA_BOT_WALLET_KEY: 'ab'.repeat(32), ELPIDA_BOT_ADMINS: '6744346194,7487712982' });
  assert.deepEqual(cfg.admins, ['tg:6744346194', 'tg:7487712982']);
  const h = harness({ admins: ['tg:6744346194'] });
  let m = await h.say('tg:2', 'command', { command: 'admin' });
  assert.doesNotMatch(m.text, /Admin/);
  m = await h.say('tg:2', 'button', { data: 'ad:stats' });
  assert.equal(h.sent.length, 1, 'a non-admin press does nothing');
  m = await h.say('tg:6744346194', 'command', { command: 'admin' });
  assert.match(m.text, /\*\*Admin\*\*/);
  m = await h.say('tg:6744346194', 'button', { data: 'ad:stats' });
  assert.match(m.text, /Total users: \*\*2\*\* \(2 Telegram, 0 Discord\)/);
});

test('admins get a message for every new user, with where they came from, and can turn it off; stats count new and active users', async () => {
  const h = harness({ admins: ['tg:6744346194', 'tg:7487712982'] });
  await h.say('tg:6744346194', 'command', { command: 'start' });
  await h.say('tg:7487712982', 'command', { command: 'start' });
  assert.equal(h.delivered.length, 0, 'an admin\'s own first visit is not announced');
  const tell = async (user, args, account) => { await h.say(user, 'command', { command: 'start', args }, account); await new Promise(r => setImmediate(r)); };
  await tell('tg:11', ['ad_dec26'], '@ad_user');
  let got = h.delivered.filter(d => /New user/.test(d[1]));
  assert.deepEqual(got.map(d => d[0]).sort(), ['tg:6744346194', 'tg:7487712982'], 'every admin');
  assert.match(got[0][1], /New user:\*\* @ad_user \(tg:11\)\nCame from: a link with start=ad_dec26\nUsers now: \*\*3\*\* · 3 new in 24 h/);
  await h.say('tg:11', 'command', { command: 'start' }, '@ad_user'); await new Promise(r => setImmediate(r));
  assert.equal(h.delivered.filter(d => /New user/.test(d[1])).length, 2, 'only the first visit');
  // A referral; one admin turns the alerts off.
  await h.say('tg:7487712982', 'button', { data: 'ad:alerts' });
  await tell('tg:12', ['ref_ad_user'], '@friend');
  got = h.delivered.filter(d => /New user/.test(d[1])).slice(2);
  assert.deepEqual(got.map(d => d[0]), ['tg:6744346194']); assert.match(got[0][1], /Came from: a referral link from @ad_user/);
  await tell('tg:13', [], '@plain');
  assert.match(h.delivered.at(-1)[1], /Came from: opening the bot directly/);
  const m = await h.say('tg:6744346194', 'button', { data: 'ad:stats' });
  assert.match(m.text, /Total users: \*\*5\*\*/); assert.match(m.text, /New users: \*\*5\*\* in 24 h/); assert.match(m.text, /Active users: \*\*5\*\* in 24 h/);
  assert.match(m.text, /Joined through a referral: \*\*1\*\* \(20%\)/);
  assert.match(m.text, /: 5 new · 5 active/, 'today\'s row');
  assert.match(m.text, /a link with start=ad_dec26: 1/);
  const list = await h.say('tg:6744346194', 'button', { data: 'ad:users' });
  assert.match(list.text, /1\. @plain · .* UTC · opening the bot directly \(no link code\) · 0 trades/);
  assert.match(list.text, /@friend · .* · a referral link from @ad_user/);
});

test('broadcast: preview and Confirm, then every user, blocked users skipped and counted; message one user; ban and unban', async () => {
  const h = harness({ admins: ['tg:6744346194'] });
  for (const u of ['tg:1', 'tg:2', 'tg:404']) await h.say(u, 'command', { command: 'start' });
  await h.say('tg:6744346194', 'command', { command: 'admin' });
  await h.say('tg:6744346194', 'button', { data: 'ad:bc' });
  let m = await h.say('tg:6744346194', 'text', { text: 'New: **trade any token** from the bot.' });
  assert.match(m.text, /Broadcast to 4 Telegram users\?/);
  assert.match(m.text, /trade any token/);
  assert.equal(h.delivered.filter(d => d[1].includes('trade any token')).length, 0, 'nothing before Confirm');
  await h.say('tg:6744346194', 'button', { data: data(m).find(d => d.startsWith('ok:')) });
  await h.engine.broadcasting;
  assert.deepEqual(h.delivered.filter(d => d[1].includes('trade any token')).map(d => d[0]).sort(), ['tg:1', 'tg:2', 'tg:6744346194']);
  assert.match(h.delivered.at(-1)[1], /Broadcast done:\*\* 3 sent, 1 skipped/);
  // One user.
  await h.say('tg:6744346194', 'button', { data: 'ad:dm' });
  m = await h.say('tg:6744346194', 'text', { text: '99999' });
  assert.match(m.text, /No user with that id/);
  await h.say('tg:6744346194', 'button', { data: 'ad:dm' });
  await h.say('tg:6744346194', 'text', { text: 'tg:2' });
  m = await h.say('tg:6744346194', 'text', { text: 'Your launch is live.' });
  m = await h.say('tg:6744346194', 'button', { data: data(m).find(d => d.startsWith('ok:')) });
  assert.deepEqual(h.delivered.at(-1), ['tg:2', 'Your launch is live.']);
  // Ban: the user is stopped; admins cannot be banned; unban restores.
  await h.say('tg:6744346194', 'button', { data: 'ad:ban' });
  m = await h.say('tg:6744346194', 'text', { text: '2' });
  await h.say('tg:6744346194', 'button', { data: data(m).find(d => d.startsWith('ok:')) });
  m = await h.say('tg:2', 'command', { command: 'start' });
  assert.match(m.text, /access to this bot is paused/);
  await h.say('tg:6744346194', 'button', { data: 'ad:ban' });
  m = await h.say('tg:6744346194', 'text', { text: '6744346194' });
  assert.match(m.text, /Admins cannot be banned/);
  await h.say('tg:6744346194', 'button', { data: 'ad:unban' });
  m = await h.say('tg:6744346194', 'text', { text: 'tg:2' });
  await h.say('tg:6744346194', 'button', { data: data(m).find(d => d.startsWith('ok:')) });
  m = await h.say('tg:2', 'command', { command: 'start' });
  assert.match(m.text, /Elpida/);
  assert.deepEqual(h.store.auditLog('tg:6744346194').map(a => a.action).filter(a => a.startsWith('admin')).sort(), ['admin_ban', 'admin_broadcast', 'admin_dm', 'admin_unban']);
});
