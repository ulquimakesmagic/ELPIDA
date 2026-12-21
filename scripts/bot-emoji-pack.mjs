#!/usr/bin/env node
// Makes Elpida's custom emoji pack for the Telegram bot and saves its ids to config/bot-emoji.json
// (apps/bots/telegram/emoji-pack.mjs). Run on a machine with the bot token, from the repository folder:
//
//   TELEGRAM_BOT_TOKEN=… node scripts/bot-emoji-pack.mjs --owner <your numeric Telegram id> --dir <folder of 100x100 PNGs> [--replace]
//
// Send /myid to the bot to see your numeric id. The pictures are named after the icons (node scripts/bot-emoji-pack.mjs
// --list prints the names). The token is read from the environment and never printed.
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { TelegramApi } from '../apps/bots/telegram/bot.mjs';
import { createEmojiPack, packFiles } from '../apps/bots/telegram/emoji-pack.mjs';
import { ICONS, ICON_NAMES, EMOJI_FILE } from '../apps/bots/core/icons.mjs';

const args = process.argv.slice(2), flag = name => { const i = args.indexOf(`--${name}`); return i >= 0 ? (args[i + 1] ?? '') : null; };
if (args.includes('--list')) { for (const n of ICON_NAMES) console.log(`${n}.png  (shown as ${ICONS[n]} without the pack)`); process.exit(0); }
const dir = flag('dir'), owner = flag('owner');
if (!dir || !owner) { console.error('Usage: node scripts/bot-emoji-pack.mjs --owner <numeric Telegram id> --dir <folder> [--replace] [--title "Elpida icons"]'); process.exit(2); }
try {
  const names = new Set(readdirSync(dir)), files = new Map([...names].filter(f => /\.(png|webp)$/i.test(f)).map(f => [f.toLowerCase(), readFileSync(join(dir, f))]));
  const icons = packFiles(files), missing = ICON_NAMES.filter(n => !icons.some(i => i.name === n));
  console.log(`Found ${icons.length} of ${ICON_NAMES.length} icons.${missing.length ? ` Plain emoji stay for: ${missing.join(', ')}.` : ''}`);
  const api = new TelegramApi(process.env.TELEGRAM_BOT_TOKEN);
  const pack = await createEmojiPack({ api, ownerId: owner, icons, title: flag('title') || 'Elpida icons', replace: args.includes('--replace'), log: m => console.log(m) });
  writeFileSync(EMOJI_FILE, `${JSON.stringify({ set: pack.set, title: pack.title, ids: pack.ids }, null, 2)}\n`);
  console.log(`Saved ${Object.keys(pack.ids).length} emoji ids to config/bot-emoji.json. Restart Elpida to use them. Pack: ${pack.link}`);
} catch (error) { console.error(String(error.message ?? error)); process.exit(1); }
