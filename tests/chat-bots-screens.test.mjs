// One screen per chat (Malik, 22 Dec 2026: "the commands send new messages instead of it being relative and
// navigational with each other, make the thorough fix for that"). A button edits the message it was pressed on, a typed
// command replaces the old screen, receipts and secrets stay apart, and every screen has a way back.
import test from 'node:test';
import assert from 'node:assert/strict';
import { TelegramBot } from '../apps/bots/telegram/bot.mjs';
import { BotStore } from '../apps/bots/core/store.mjs';
import { WalletService } from '../apps/bots/core/wallets.mjs';
import { CodeGuard } from '../apps/bots/core/auth.mjs';
import { BotEngine } from '../apps/bots/core/engine.mjs';

/** A fake Bot API: message ids count up per chat, edits of a media message fail the way Telegram's do. */
function fakeApi() {
  const calls = [], next = new Map(), media = new Set(), gone = new Set();
  const api = {
    calls,
    media,
    call: async (method, params) => {
      calls.push({ method, params });
      if (method === 'sendMessage') { const id = (next.get(params.chat_id) ?? 100) + 1; next.set(params.chat_id, id); return { message_id: id }; }
      if (method === 'editMessageText' && media.has(`${params.chat_id}:${params.message_id}`)) throw Object.assign(new Error('Bad Request: there is no text in the message to edit'), { code: 400 });
      if (method === 'editMessageText' && gone.has(`${params.chat_id}:${params.message_id}`)) throw Object.assign(new Error('Bad Request: message to edit not found'), { code: 400 });
      if (method === 'deleteMessage') gone.add(`${params.chat_id}:${params.message_id}`);
      return true;
    },
  };
  return api;
}
const of = (calls, method) => calls.filter(c => c.method === method);
const cmd = (chat, id, text) => ({ update_id: id, message: { message_id: id, from: { id: chat }, chat: { id: chat, type: 'private' }, text } });
const press = (chat, id, messageId, data) => ({ update_id: id, callback_query: { id: `cb${id}`, from: { id: chat }, data, message: { message_id: messageId, chat: { id: chat, type: 'private' } } } });

test('a pressed button edits its own message, and every later message of that turn edits it again', async () => {
  const api = fakeApi();
  const engine = { handle: async (e, io) => { await io.send({ text: 'Working…' }); await io.send({ text: 'Done', buttons: [[{ label: 'Home', data: 'menu' }]] }); } };
  const bot = new TelegramBot({ api, engine, emoji: {}, log: () => {} });
  await bot.process(press(7, 1, 50, 'wal'));
  assert.equal(of(api.calls, 'sendMessage').length, 0, 'nothing new is posted');
  const edits = of(api.calls, 'editMessageText');
  assert.deepEqual(edits.map(c => [c.params.message_id, c.params.text]), [[50, 'Working…'], [50, 'Done']]);
});

test('a typed command opens a new screen and removes the old screen and the typed command', async () => {
  const api = fakeApi();
  const engine = { handle: async (e, io) => io.send({ text: `Screen for ${e.command}` }) };
  const bot = new TelegramBot({ api, engine, emoji: {}, log: () => {} });
  await bot.process(cmd(7, 10, '/start'));
  const first = of(api.calls, 'sendMessage')[0];
  assert.equal(first.params.text, 'Screen for start');
  await bot.process(cmd(7, 11, '/wallets'));
  const deleted = of(api.calls, 'deleteMessage').map(c => c.params.message_id);
  assert.ok(deleted.includes(101), 'the old screen goes');
  assert.ok(deleted.includes(10) && deleted.includes(11), 'the typed commands go');
  assert.equal(of(api.calls, 'sendMessage').length, 2);
});

test('a receipt with a transaction link stays in the chat and is never edited over', async () => {
  const api = fakeApi();
  let step = 0;
  const engine = { handle: async (e, io) => {
    if (step++ === 0) return io.send({ text: 'Bought. https://bscscan.com/tx/0x' + 'a'.repeat(64) });
    return io.send({ text: 'Next screen' });
  } };
  const bot = new TelegramBot({ api, engine, emoji: {}, log: () => {} });
  await bot.process(cmd(7, 1, '/buy'));
  await bot.process(press(7, 2, 101, 'menu'));
  assert.equal(of(api.calls, 'editMessageText').length, 0, 'the receipt is not edited');
  assert.ok(!of(api.calls, 'deleteMessage').some(c => c.params.message_id === 101), 'nor deleted');
  assert.equal(of(api.calls, 'sendMessage').length, 2, 'the next screen comes below it');
});

test('a button on a picture posts a new screen instead of trying to edit the picture as text', async () => {
  const api = fakeApi();
  api.media.add('7:60');
  const engine = { handle: async (e, io) => io.send({ text: 'Token card' }) };
  const bot = new TelegramBot({ api, engine, emoji: {}, log: () => {} });
  await bot.process(press(7, 1, 60, 'pnl:x'));
  await bot.process(press(7, 2, 60, 'pnl:x'));
  assert.equal(of(api.calls, 'editMessageText').length, 1, 'tried once, then remembered as a picture');
  assert.equal(of(api.calls, 'sendMessage').length, 2);
});

test('remembered messages carry their chat, so one chat cannot mark another chat\'s message', async () => {
  const api = fakeApi();
  const engine = { handle: async (e, io) => io.send({ text: e.chatId === 7 ? 'Paid. https://bscscan.com/tx/0x' + 'b'.repeat(64) : 'Wallets' }) };
  const bot = new TelegramBot({ api, engine, emoji: {}, log: () => {} });
  await bot.process(cmd(7, 1, '/buy')); // chat 7's receipt is message 101
  await bot.process(press(8, 2, 101, 'wal')); // chat 8's own message 101
  assert.deepEqual(of(api.calls, 'editMessageText').map(c => [c.params.chat_id, c.params.message_id]), [[8, 101]]);
});

test('secrets and errors under a button stay apart and delete themselves', async () => {
  const api = fakeApi(), timers = [];
  const realSet = globalThis.setTimeout;
  globalThis.setTimeout = (fn, ms) => { timers.push({ fn, ms }); return { unref() {} }; };
  try {
    const engine = { handle: async (e, io) => { await io.send({ text: 'key', secret: true, deleteAfterMs: 60_000 }); await io.send({ text: 'That failed.', notice: true }); } };
    const bot = new TelegramBot({ api, engine, emoji: {}, log: () => {} });
    await bot.process(press(7, 1, 50, 'exp'));
  } finally { globalThis.setTimeout = realSet; }
  assert.equal(of(api.calls, 'editMessageText').length, 0, 'the screen is left alone');
  assert.equal(of(api.calls, 'sendMessage').length, 2);
  assert.equal(of(api.calls, 'sendMessage')[0].params.protect_content, true);
  assert.deepEqual(timers.map(t => t.ms).sort((a, b) => a - b), [60_000, 60_000]);
});

test('screens opened inside another screen get a Back button, and every screen has a way home', async () => {
  const KEY = Buffer.alloc(32, 3), BNB = { key: 'bnb-mainnet', name: 'BNB Chain', kind: 'evm', mainnet: true, chainId: 56, explorer: 'https://x.example', nativeCurrency: { symbol: 'BNB', decimals: 18 }, v2: { shared: { treasury: '0x' + 'f'.repeat(40) } } };
  const store = new BotStore(':memory:'), wallets = new WalletService({ store, masterKey: KEY }), codes = new CodeGuard({ store, masterKey: KEY });
  const engine = new BotEngine({ store, wallets, codes, networks: [BNB], providerFor: () => ({ getBalance: async () => 0n }), eventsPerMinute: 1000, market: async () => [], publishMetadata: async () => 'x' });
  const sent = [], io = { send: async m => { sent.push(m); return {}; }, deleteIncoming: async () => {} };
  const ev = data => ({ userId: 'tg:1', platform: 'telegram', type: 'button', data });
  await engine.handle({ userId: 'tg:1', platform: 'telegram', type: 'command', command: 'start', args: [] }, io);
  for (const d of ['imp', 'bal', 'def']) {
    sent.length = 0;
    await engine.handle(ev(d), io);
    const datas = (sent.at(-1).buttons ?? []).flat().map(b => b.data);
    assert.ok(datas.includes('wal'), `${d} goes back to Wallets`);
    assert.ok(datas.includes('menu') || datas.includes('cancel'), `${d} has a way home`);
    await engine.handle({ userId: 'tg:1', platform: 'telegram', type: 'command', command: 'cancel', args: [] }, io);
  }
});

test('a message that arrives after the turn ends does not remove the screen the user has open', async () => {
  const api = fakeApi();
  let later;
  const engine = { handle: async (e, io) => {
    if (e.command === 'cash') { await io.send({ text: 'Sent to Relay' }); later = () => io.send({ text: 'Your cash arrived.' }); return; }
    return io.send({ text: 'Wallets' });
  } };
  const bot = new TelegramBot({ api, engine, emoji: {}, log: () => {} });
  await bot.process(cmd(7, 1, '/cash')); // screen 101
  await bot.process(cmd(7, 2, '/wallets')); // screen 102 replaces 101
  const before = of(api.calls, 'deleteMessage').length;
  await later();
  assert.equal(of(api.calls, 'deleteMessage').length, before, 'nothing is removed');
  assert.equal(of(api.calls, 'sendMessage').at(-1).params.text, 'Your cash arrived.');
  assert.equal(bot.screens.get(7), 102, 'the open screen stays the screen');
});

test('typed amounts read a decimal comma as a decimal point', async () => {
  const { parseNative } = await import('../apps/bots/core/evm-launch.mjs');
  const { parsePercent } = await import('../apps/bots/core/tokens.mjs');
  assert.equal(parseNative('0,5', 18), 5n * 10n ** 17n, '0,5 is half a coin, not five');
  assert.equal(parseNative('1,000', 0), 1000n);
  assert.equal(parseNative('2,500.5', 1), 25005n);
  assert.throws(() => parseNative('1,2,3'));
  assert.equal(parsePercent('12,5'), 12.5);
  assert.throws(() => parsePercent('0x10'));
});

test('the bot never speaks as "I" (Ulquiorra, 29 Dec 2026)', async () => {
  const { readdirSync, readFileSync } = await import('node:fs'), found = [];
  for (const dir of ['core', 'telegram', 'discord']) for (const f of readdirSync(new URL(`../apps/bots/${dir}/`, import.meta.url)).filter(x => x.endsWith('.mjs'))) {
    readFileSync(new URL(`../apps/bots/${dir}/${f}`, import.meta.url), 'utf8').split('\n').forEach((line, i) => {
      // Comments quote people; the invite in send-user.mjs is written for the user to post in their own name.
      const text = line.replace(/^\s*(\/\/|\*|\/\*).*$/, '').replace(/(^|[\s;])\/\/ .*$/, '').replace('so I can send you crypto there', '');
      if (/\bI(\\?'(m|ll|ve|d)\b| [a-z]+)|\b(send|tell|message|ask|give) me\b/.test(text)) found.push(`${dir}/${f}:${i + 1}`);
    });
  }
  assert.deepEqual(found, []);
});
