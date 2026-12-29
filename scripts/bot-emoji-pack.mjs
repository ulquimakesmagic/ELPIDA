#!/usr/bin/env node
// Makes Elpida's custom emoji packs (interface icons, tokenized stocks, chains and protocols) for the Telegram bot and saves its ids to config/bot-emoji.json
// (apps/bots/telegram/emoji-pack.mjs). Run on a machine with the bot token, from the repository folder:
//
//   node --env-file=.env scripts/bot-emoji-pack.mjs --owner <your numeric Telegram id> --dir <folder of 100x100 PNGs> [--new | --replace]
//
// --new leaves every pack there is (config/bot-emoji-first.json and config/bot-emoji-more.json) as it is and makes further
// packs with only the icons they do not have; the ids are added to config/bot-emoji-more.json. It deletes nothing. Add
// --check to only look.
// Add --preview to have the bot send you the preview pages from bot-icons-draw.mjs first; it makes no pack then.
// Send /myid to the bot to see your numeric id. The pictures are named after the icons (node scripts/bot-emoji-pack.mjs
// --list prints the names). The token is read from the environment and never printed.
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { TelegramApi } from '../apps/bots/telegram/bot.mjs';
import { createEmojiPack, iconsToAdd, packFiles, packsMade, sendPreview, splitPacks } from '../apps/bots/telegram/emoji-pack.mjs';
import { ICONS, ICON_NAMES, EMOJI_FILE, MORE_EMOJI_FILE } from '../apps/bots/core/icons.mjs';

const args = process.argv.slice(2), flag = name => { const i = args.indexOf(`--${name}`); return i >= 0 ? (args[i + 1] ?? '') : null; };
if (args.includes('--list')) { for (const n of ICON_NAMES) console.log(`${n}.png  (shown as ${ICONS[n]} without the pack)`); process.exit(0); }
const dir = flag('dir'), owner = flag('owner');
if (!dir || !owner) { console.error('Usage: node scripts/bot-emoji-pack.mjs --owner <numeric Telegram id> --dir <folder> [--preview] [--new [--check] | --replace]'); process.exit(2); }
const adding = args.includes('--new'), replace = args.includes('--replace');
if (adding && replace) { console.error('--new keeps the packs there are and --replace deletes them. Use one of them.'); process.exit(2); }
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
  let icons = packFiles(files); const missing = ICON_NAMES.filter(n => !icons.some(i => i.name === n));
  console.log(`Found ${icons.length} of ${ICON_NAMES.length} icons.${missing.length ? ` Plain emoji stay for: ${missing.join(', ')}.` : ''}`);
  const api = new TelegramApi(process.env.TELEGRAM_BOT_TOKEN), packs = [], ids = {}, log = m => console.log(m);
  const more = adding && existsSync(MORE_EMOJI_FILE) ? JSON.parse(readFileSync(MORE_EMOJI_FILE, 'utf8')) : {}, made = adding ? packsMade(more) : {};
  if (adding) {
    icons = await iconsToAdd({ api, icons, more, first: JSON.parse(readFileSync(new URL('../config/bot-emoji-first.json', import.meta.url), 'utf8')), log });
    if (!icons.length) { console.log('Every icon already has an emoji. Nothing to make.'); process.exit(0); }
    console.log(`${icons.length} icons to add, in: ${splitPacks(icons, made).map(p => `${p.title} (${p.icons.length})`).join(', ')}.`);
    if (args.includes('--check')) { console.log('Only checked; no pack was made.'); process.exit(0); }
  }
  // The packs, in parts of 200 at most (apps/bots/telegram/emoji-pack.mjs PACKS).
  for (const part of splitPacks(icons, made)) {
    const pack = await createEmojiPack({ api, ownerId: owner, icons: part.icons, pack: part.pack, title: part.title, replace, log });
    packs.push({ set: pack.set, title: pack.title, link: pack.link });
    Object.assign(ids, pack.ids);
    console.log(`${pack.title}: ${Object.keys(pack.ids).length} emoji. ${pack.link}`);
  }
  writeFileSync(adding ? MORE_EMOJI_FILE : EMOJI_FILE, `${JSON.stringify({ packs: [...(more.packs ?? []), ...packs], ids: { ...more.ids, ...ids } }, null, 2)}\n`);
  console.log(`Saved ${Object.keys(ids).length} emoji ids from ${packs.length} packs to config/${adding ? 'bot-emoji-more' : 'bot-emoji'}.json. Restart Elpida to use them.`);
} catch (error) { console.error(String(error.message ?? error)); process.exit(1); }
