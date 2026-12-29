// More emoji packs beside the first two, which stay as they are (Ulquiorra, 29 Dec 2026: "not replacing the packs, just
// making more").
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { iconsToAdd, packsMade, splitPacks } from '../apps/bots/telegram/emoji-pack.mjs';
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

test('a later run makes only what no pack has, named after the packs there are, and every logo it adds is new', async () => {
  const now = JSON.parse(readFileSync(new URL('../config/bot-emoji-more.json', import.meta.url), 'utf8'));
  // The packs as they were on 29 Dec 2026, before the launchpads that came out this year.
  const more = { packs: now.packs.slice(0, 5), ids: Object.fromEntries(Object.entries(now.ids).slice(0, 569)) };
  assert.deepEqual(packsMade(more), { icons: 2, stocks: 4, venues: 1 });
  const add = await iconsToAdd({ api: telegram({ icons: 145, stocks: 44 }), icons, first, more }), names = add.map(i => i.name);
  for (const n of ['stonkfun', 'pons', 'flap', 'brew', 'floatlaunch', 'bankr', 'noxa']) assert.ok(names.includes(n), n);
  assert.ok(names.every(n => !(n in more.ids)));
  assert.ok(splitPacks(add, packsMade(more)).every(p => !more.packs.some(o => o.set.startsWith(`elpida_${p.pack}_by_`))), 'no name is taken');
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
