// More emoji packs beside the first two, which stay as they are (Ulquiorra, 29 Dec 2026: "not replacing the packs, just
// making more").
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { iconsToAdd, splitPacks } from '../apps/bots/telegram/emoji-pack.mjs';
import { ICON_NAMES, loadCustomEmoji } from '../apps/bots/core/icons.mjs';

const first = JSON.parse(readFileSync(new URL('../config/bot-emoji-first.json', import.meta.url), 'utf8'));
const icons = ICON_NAMES.map(name => ({ name }));
const telegram = (sizes, calls = []) => ({ calls, call: async (method, p) => {
  calls.push(method);
  if (method === 'getMe') return { username: 'ElpidaBot' };
  return { stickers: Array.from({ length: sizes[p.name.split('_')[1]] }, () => ({})) };
} });

test('new packs hold every icon the first two lack, under names that are free, and nothing is written to Telegram first', async () => {
  assert.equal(first.icons.length, 145); assert.equal(first.stocks.length, 44);
  const api = telegram({ icons: 145, stocks: 44 }), add = await iconsToAdd({ api, icons, first });
  assert.deepEqual([...new Set(api.calls)], ['getMe', 'getStickerSet'], 'it only reads');
  assert.equal(add.length, ICON_NAMES.length - 189);
  assert.ok(add.every(i => !first.icons.includes(i.name) && !first.stocks.includes(i.name)));
  const packs = splitPacks(add, { icons: 1, stocks: 1 });
  assert.deepEqual(packs.map(p => p.pack), ['iconsb', 'stocksb', 'stocksc', 'stocksd', 'venues']);
  assert.deepEqual(packs.map(p => p.title), ['Elpida icons 2', 'Elpida stocks 2', 'Elpida stocks 3', 'Elpida stocks 4', 'Elpida chains and protocols']);
  assert.deepEqual(packs.flatMap(p => p.icons.map(i => i.name)).sort(), add.map(i => i.name).sort(), 'none lost or doubled');
  assert.ok(packs.every(p => p.icons.length <= 200));
});

test('it stops when a first pack is not the size it should be', async () => {
  await assert.rejects(iconsToAdd({ api: telegram({ icons: 145, stocks: 43 }), icons, first }), /has 43 emoji, not the 44 expected/);
});

test('the bot reads the added ids beside the ones it has, which win', () => {
  const dir = mkdtempSync(join(tmpdir(), 'emoji-')), more = join(dir, 'more.json'), file = join(dir, 'first.json');
  writeFileSync(more, JSON.stringify({ ids: { jupiter: '5000000000000000001', buy: '5000000000000000002' } }));
  writeFileSync(file, JSON.stringify({ ids: { buy: '5000000000000000003' } }));
  assert.deepEqual(loadCustomEmoji({ env: {}, file, more }), { jupiter: '5000000000000000001', buy: '5000000000000000003' });
  assert.deepEqual(loadCustomEmoji({ env: { ELPIDA_BOT_EMOJI: '{"ids":{"buy":"5000000000000000004"}}' }, file, more }), { jupiter: '5000000000000000001', buy: '5000000000000000004' });
});
