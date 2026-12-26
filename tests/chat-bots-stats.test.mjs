// Referral links by username, the people you referred, trading stats and the stats card (Malik, 22 Dec 2026).
import test from 'node:test';
import assert from 'node:assert/strict';
import { BotStore } from '../apps/bots/core/store.mjs';
import { WalletService } from '../apps/bots/core/wallets.mjs';
import { CodeGuard } from '../apps/bots/core/auth.mjs';
import { BotEngine } from '../apps/bots/core/engine.mjs';
import { tradeStats, REFERRALS_PER_PAGE } from '../apps/bots/core/stats.mjs';
import { statsOps } from '../apps/web/pnl-scene.mjs';

const KEY = Buffer.alloc(32, 4), DAY = 86_400_000, NOW = 1_800_000_000_000;
const BNB = { key: 'bnb-mainnet', name: 'BNB Chain', kind: 'evm', mainnet: true, explorer: 'https://x.example', nativeCurrency: { symbol: 'BNB', decimals: 18 }, v2: { shared: { treasury: '0x' + 'f'.repeat(40) } } };

function harness() {
  let t = NOW;
  const store = new BotStore(':memory:', { now: () => t }), wallets = new WalletService({ store, masterKey: KEY }), codes = new CodeGuard({ store, masterKey: KEY });
  const engine = new BotEngine({ store, wallets, codes, networks: [BNB], providerFor: () => ({ getBalance: async () => 0n }), now: () => t, eventsPerMinute: 10_000, market: async () => [], publishMetadata: async () => 'x', solanaConnection: () => null });
  engine.botUsername = 'ElpidaLaunchBot';
  const rendered = [], media = [];
  engine.pnlKit = { renderCard: async (card, look, o) => { rendered.push({ card, look, o }); return Buffer.from('jpg'); } };
  const sent = [], io = { send: async m => { sent.push(m); return {}; }, sendMedia: async m => { media.push(m); return {}; }, deleteIncoming: async () => {} };
  const say = async (user, type, extra, account = '@m') => { await engine.handle({ userId: user, platform: 'telegram', account, type, ...extra }, io); return sent.at(-1); };
  return { store, engine, sent, media, rendered, say, at: v => { t = v; } };
}
const data = m => (m?.buttons ?? []).flat().map(b => b.data).filter(Boolean);
const trade = (store, user, side, tokens, usd, at) => { store.db.prepare('INSERT INTO bot_trades (user_id, network, token, wallet, side, native, tokens, tx, at, usd) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)').run(user, 'bnb-mainnet', '0xabc', '0xw', side, '1', String(tokens), '0x1', at, usd); };

test('realized PnL: each sale against the average cost of what was bought before it', () => {
  const trades = [
    { network: 'b', token: 'x', side: 'buy', tokens: '100', usd: 100, at: 0 },
    { network: 'b', token: 'x', side: 'buy', tokens: '100', usd: 300, at: 1 },        // average cost $2 a token
    { network: 'b', token: 'x', side: 'sell', tokens: '50', usd: 250, at: 10 },        // cost $100: +$150
    { network: 'b', token: 'y', side: 'buy', tokens: '10', usd: 50, at: 11 },          // still held: no PnL
  ];
  assert.deepEqual(tradeStats(trades, 0), { buys: 3, sells: 1, volumeUsd: 700, pnlUsd: 150, priced: 4, unpriced: 0, realized: 1 });
  const week = tradeStats(trades, 5);
  assert.equal(week.buys, 1); assert.equal(week.sells, 1); assert.equal(week.volumeUsd, 300); assert.equal(week.pnlUsd, 150, 'the cost of earlier buys still counts');
  assert.equal(tradeStats(trades.slice(0, 2), 0).pnlUsd, null, 'only buys: no PnL, not a loss');
});

test('/stats shows 24h, 7d, 30d and lifetime, and the stats card is a 4K picture in the PnL look', async () => {
  const h = harness();
  await h.say('tg:1', 'command', { command: 'start' }, '@trader_one');
  trade(h.store, 'tg:1', 'buy', 100, 100, NOW - 40 * DAY);
  trade(h.store, 'tg:1', 'sell', 50, 120, NOW - 3 * DAY);
  trade(h.store, 'tg:1', 'buy', 10, 30, NOW - 3_600_000);
  let m = await h.say('tg:1', 'command', { command: 'stats' });
  // One window at a time, one figure to a line (Malik, 26 Dec 2026).
  assert.match(m.text, /Your trading stats: all time\*\*\n\n\{e:volume\} Volume: \*\*\$250\.00\*\*\n\{e:buy\} Buys: \*\*2\*\* trades\n\{e:sell\} Sells: \*\*1\*\* trade\n\{e:pnl\} Realized PnL: \*\*\+\$70\.00\*\*/);
  assert.deepEqual(data(m).slice(0, 4), ['stt:24h', 'stt:7d', 'stt:30d', 'stt:all']);
  m = await h.say('tg:1', 'button', { data: 'stt:24h' });
  assert.match(m.text, /the last 24 hours\*\*/); assert.match(m.text, /Volume: \*\*\$30\.00/); assert.match(m.text, /Realized PnL: \*\*none yet/);
  m = await h.say('tg:1', 'button', { data: 'stt:7d' });
  assert.match(m.text, /Volume: \*\*\$150\.00/); assert.match(m.text, /Realized PnL: \*\*\+\$70\.00/);
  h.engine.fetchAvatar = async () => null;
  m = await h.say('tg:1', 'button', { data: 'stc:7d' }, '@trader_one');
  const r = h.rendered.at(-1);
  assert.equal(r.o.scene, statsOps);
  assert.deepEqual({ ...r.card, date: undefined }, { window: '7D', pnlUsd: 70, volumeUsd: 150, buys: 1, sells: 1, user: '@trader_one', date: undefined });
  assert.equal(h.media.at(-1).kind, 'photo'); assert.equal(h.media.at(-1).replace, false);
  assert.deepEqual(data(h.media.at(-1)).slice(0, 4), ['stc:24h:c', 'stc:7d:c', 'stc:30d:c', 'stc:all:c'], 'each window from the card itself');
  await h.say('tg:1', 'button', { data: 'stc:all:c' }, '@trader_one');
  assert.equal(h.media.at(-1).replace, true, 'swapped in place'); assert.equal(h.rendered.at(-1).card.window, 'ALL TIME');
  // A window with no trades still draws, with its zeros, and the profile photo goes beside the username.
  h.at(NOW + 400 * DAY); const avatarPng = await (await import('sharp')).default({ create: { width: 8, height: 8, channels: 3, background: '#f00' } }).png().toBuffer();
  h.engine.fetchAvatar = async () => avatarPng; h.engine.avatars?.clear?.();
  await h.say('tg:1', 'button', { data: 'stc:24h:c' }, '@trader_one');
  assert.deepEqual([h.rendered.at(-1).card.buys, h.rendered.at(-1).card.volumeUsd], [0, 0]);
  assert.match(String(h.rendered.at(-1).o.images.user ?? ''), /^data:image\/png;base64,/, 'the profile photo');
  // The card's own layout: the window, the figure and the three numbers.
  const ops = statsOps(r.card, r.look).ops.filter(o => o.t === 'text').map(o => o.text);
  for (const t of ['7D', 'Trading stats', 'REALIZED PNL', 'VOLUME', 'BUYS', 'SELLS', '@trader_one', 'elpida.fun']) assert.ok(ops.includes(t), t);
  assert.ok(ops.some(t => /^\$150/.test(t)), 'volume');
});

test('a referral link uses the @username; the old random code keeps working', async () => {
  const h = harness();
  await h.say('tg:2', 'command', { command: 'start' }, '@Ref_Maker');
  const old = h.engine.refCodeOf('tg:2');
  const m = await h.say('tg:2', 'command', { command: 'rewards' }, '@Ref_Maker');
  assert.match(m.text, /https:\/\/t\.me\/ElpidaLaunchBot\?start=ref_ref_maker/);
  await h.say('tg:1', 'command', { command: 'start', args: ['ref_Ref_Maker'] }, '@newbie');
  assert.equal(h.store.referrer('tg:1'), 'tg:2');
  await h.say('tg:3', 'command', { command: 'start', args: [`ref_${old}`] }, '@other');
  assert.equal(h.store.referrer('tg:3'), 'tg:2');
  // Someone who later takes the same username does not get the link.
  await h.say('tg:4', 'command', { command: 'rewards' }, '@ref_maker');
  assert.equal(h.store.userByRefCode('ref_maker'), 'tg:2');
  assert.doesNotMatch(h.sent.at(-1).text, /start=ref_ref_maker/);
});

test('the people you referred, ten to a page, with their volume', async () => {
  const h = harness();
  await h.say('tg:2', 'command', { command: 'start' }, '@boss');
  for (let i = 0; i < 13; i++) {
    h.at(NOW + i * 1000);
    await h.say(`tg:${100 + i}`, 'command', { command: 'start', args: ['ref_boss'] }, `@friend${i}`);
  }
  trade(h.store, 'tg:112', 'buy', 1, 500, NOW - 40 * DAY);
  trade(h.store, 'tg:112', 'buy', 1, 25, NOW);
  let m = await h.say('tg:2', 'command', { command: 'referrals' });
  assert.match(m.text, /People you referred\*\* \(13\)/);
  assert.match(m.text, /1\. @friend12: \$525\.00 volume \(\$25\.00 in 30 days\)/);
  assert.equal(m.text.split('\n').filter(l => /^\d+\. /.test(l)).length, REFERRALS_PER_PAGE);
  assert.match(m.text, /Page 1 of 2/);
  assert.deepEqual(data(m).slice(0, 1), ['rwl:1']);
  m = await h.say('tg:2', 'button', { data: 'rwl:1' });
  assert.match(m.text, /11\. @friend2/);
  assert.match(m.text, /Page 2 of 2/);
  assert.ok(data(m).includes('rwl:0') && !data(m).includes('rwl:2'));
});
