#!/usr/bin/env node
// Makes Elpida's custom emoji packs (interface icons, tokenized stocks, chains and protocols) for the Telegram bot and saves its ids to config/bot-emoji.json
// (apps/bots/telegram/emoji-pack.mjs). Run on a machine with the bot token, from the repository folder:
//
//   node --env-file=.env scripts/bot-emoji-pack.mjs --owner <your numeric Telegram id> --dir <folder of 100x100 PNGs> [--replace]
//
// Add --preview to have the bot send you the preview pages from bot-icons-draw.mjs first; it makes no pack then.
// Send /myid to the bot to see your numeric id. The pictures are named after the icons (node scripts/bot-emoji-pack.mjs
// --list prints the names). The token is read from the environment and never printed.
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { TelegramApi } from '../apps/bots/telegram/bot.mjs';
import { createEmojiPack, packFiles, sendPreview, splitPacks } from '../apps/bots/telegram/emoji-pack.mjs';
import { ICONS, ICON_NAMES, EMOJI_FILE } from '../apps/bots/core/icons.mjs';

const args = process.argv.slice(2), flag = name => { const i = args.indexOf(`--${name}`); return i >= 0 ? (args[i + 1] ?? '') : null; };
if (args.includes('--list')) { for (const n of ICON_NAMES) console.log(`${n}.png  (shown as ${ICONS[n]} without the pack)`); process.exit(0); }
const dir = flag('dir'), owner = flag('owner');
if (!dir || !owner) { console.error('Usage: node scripts/bot-emoji-pack.mjs --owner <numeric Telegram id> --dir <folder> [--preview] [--replace]'); process.exit(2); }
if (!process.env.TELEGRAM_BOT_TOKEN) { console.error('No TELEGRAM_BOT_TOKEN. Run it as node --env-file=.env scripts/bot-emoji-pack.mjs … in the Elpida folder.'); process.exit(2); }
try {
  if (args.includes('--preview')) {
    const order = f => f.startsWith('preview-stocks') ? 0 : f === 'preview-light.png' ? 99 : Number(f.match(/\d+/)?.[0] ?? 50);
    const pages = readdirSync(dir).filter(f => /^preview-[a-z0-9-]+\.png$/.test(f)).sort((a, b) => order(a) - order(b)).map(f => ({ filename: f, bytes: readFileSync(join(dir, f)) }));
    const sent = await sendPreview({ api: new TelegramApi(process.env.TELEGRAM_BOT_TOKEN), ownerId: owner, pages, log: m => console.log(m) });
    console.log(`Sent ${sent} preview pages to your Telegram. No pack was made; run again without --preview to make it.`);
    process.exit(0);
  }
  const names = new Set(readdirSync(dir)), files = new Map([...names].filter(f => /\.(png|webp)$/i.test(f)).map(f => [f.toLowerCase(), readFileSync(join(dir, f))]));
  const icons = packFiles(files), missing = ICON_NAMES.filter(n => !icons.some(i => i.name === n));
  console.log(`Found ${icons.length} of ${ICON_NAMES.length} icons.${missing.length ? ` Plain emoji stay for: ${missing.join(', ')}.` : ''}`);
  const api = new TelegramApi(process.env.TELEGRAM_BOT_TOKEN), packs = [], ids = {};
  // The packs, in parts of 200 at most (apps/bots/telegram/emoji-pack.mjs PACKS).
  for (const part of splitPacks(icons)) {
    const pack = await createEmojiPack({ api, ownerId: owner, icons: part.icons, pack: part.pack, title: part.title, replace: args.includes('--replace'), log: m => console.log(m) });
    packs.push({ set: pack.set, title: pack.title, link: pack.link });
    Object.assign(ids, pack.ids);
    console.log(`${pack.title}: ${Object.keys(pack.ids).length} emoji. ${pack.link}`);
  }
  writeFileSync(EMOJI_FILE, `${JSON.stringify({ packs, ids }, null, 2)}\n`);
  console.log(`Saved ${Object.keys(ids).length} emoji ids from ${packs.length} packs to config/bot-emoji.json. Restart Elpida to use them.`);
} catch (error) { console.error(String(error.message ?? error)); process.exit(1); }
