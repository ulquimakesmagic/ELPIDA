// Elpida's custom emoji pack for the Telegram bot (Malik, 21 December 2026: emoji "like that as shown in Cove"; he is
// getting Telegram Premium for his account). The bot itself makes the pack from a folder of 100×100 pictures named after
// the icons in apps/bots/core/icons.mjs (launch.png, buy.png, …), then reads each emoji's id. Telegram shows these
// emoji in the bot's messages and buttons only while the bot's owner has Telegram Premium (or the bot has a Fragment
// username); without it the bot falls back to plain emoji by itself. Run through scripts/bot-emoji-pack.mjs.
import { ICONS, ICON_NAMES, STOCK_ICON_NAMES, VENUE_ICON_NAMES } from '../core/icons.mjs';

/**
 * Two packs (Malik, 21 Dec 2026: "two different packs instead that'll be much more proper"): Elpida's interface icons,
 * and the tokenized stocks' icons. The set names end in _by_<bot username>, as Telegram requires.
 */
// A third pack since 28 Dec 2026, chains, launchpads, DEXes and other protocols, as the icons pack neared Telegram's 200.
export const PACKS = Object.freeze([
  Object.freeze({ pack: 'icons', title: 'Elpida icons', has: name => !STOCK_ICON_NAMES.includes(name) && !VENUE_ICON_NAMES.includes(name) }),
  Object.freeze({ pack: 'stocks', title: 'Elpida stocks', has: name => STOCK_ICON_NAMES.includes(name) }),
  Object.freeze({ pack: 'venues', title: 'Elpida chains and protocols', has: name => VENUE_ICON_NAMES.includes(name) }),
]);
/** Telegram's limit for one custom emoji set. */
export const PACK_LIMIT = 200;
/**
 * The icons found, split into the packs above (a pack with no icon is left out): [{ pack, title, icons }]. One with more
 * than Telegram's 200 goes on in further packs: stocks, stocksb ("Elpida stocks 2"), stocksc … `made` says how many
 * packs of a kind exist already, { stocks: 1 }, so new ones are named after them and leave them alone.
 */
export const splitPacks = (icons, made = {}) => PACKS.flatMap(p => {
  const mine = icons.filter(i => p.has(i.name));
  return Array.from({ length: Math.ceil(mine.length / PACK_LIMIT) }, (_, i) => i + (made[p.pack] ?? 0)).map((k, i) => ({ pack: k ? `${p.pack}${String.fromCharCode(97 + k)}` : p.pack, title: k ? `${p.title} ${k + 1}` : p.title, icons: mine.slice(i * PACK_LIMIT, (i + 1) * PACK_LIMIT) }));
});

export const PACK_SIZE = 100, FIRST_BATCH = 50, MAX_FILE_BYTES = 64 * 1024;

/** Width and height of a PNG from its header, or null when it is not a PNG. */
export function pngSize(bytes) {
  const b = Buffer.from(bytes);
  if (b.length < 24 || !b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) || b.subarray(12, 16).toString() !== 'IHDR') return null;
  return { width: b.readUInt32BE(16), height: b.readUInt32BE(20) };
}
const isWebp = bytes => { const b = Buffer.from(bytes); return b.length > 12 && b.subarray(0, 4).toString() === 'RIFF' && b.subarray(8, 12).toString() === 'WEBP'; };

/**
 * The icons found in a folder, in the order of ICON_NAMES: [{ name, bytes, filename, type }]. `files` maps file names to
 * bytes. Throws on a picture Telegram would refuse, naming the file.
 */
export function packFiles(files) {
  const out = [];
  for (const name of ICON_NAMES) {
    const filename = [`${name}.png`, `${name}.webp`].find(f => files.has(f));
    if (!filename) continue;
    const bytes = files.get(filename);
    if (bytes.length > MAX_FILE_BYTES) throw new Error(`${filename} is larger than 64 KB. Save it smaller.`);
    if (filename.endsWith('.png')) {
      const size = pngSize(bytes);
      if (!size) throw new Error(`${filename} is not a PNG picture.`);
      if (size.width !== PACK_SIZE || size.height !== PACK_SIZE) throw new Error(`${filename} is ${size.width}×${size.height}. Custom emoji must be exactly 100×100.`);
    } else if (!isWebp(bytes)) throw new Error(`${filename} is not a WebP picture.`);
    out.push({ name, bytes, filename, type: filename.endsWith('.png') ? 'image/png' : 'image/webp' });
  }
  return out;
}

/** The emoji Telegram files an icon under: its plain emoji, or ✨ for the logo tiles (brand1-3), which have none. */
export const packEmoji = name => ICONS[name] || '✨';
const input = (icon, i) => ({ sticker: `attach://f${i}`, format: 'static', emoji_list: [packEmoji(icon.name)], keywords: [icon.name] });

/**
 * Calls Telegram, waiting out a rate limit ("Too Many Requests: retry after N") up to `tries` times. Making 189 emoji
 * one by one runs into it (Altare, 21 Dec 2026: stopped after 102).
 */
export async function withRateLimit(fn, { tries = 8, sleep = ms => new Promise(r => setTimeout(r, ms)), log = () => {} } = {}) {
  for (let i = 1; ; i++) {
    try { return await fn(); }
    catch (error) {
      if (error?.code !== 429 || i >= tries) throw error;
      const wait = (Number(error.retryAfter) || 3) + 1;
      log(`Telegram asked to wait ${wait} s.`);
      await sleep(wait * 1000);
    }
  }
}

/**
 * Makes one pack (elpida_<pack>_by_<bot>) and returns { set, title, link, ids: { name: custom_emoji_id } }. A pack left half made (a rate limit, a
 * restart) is finished where it stopped: its emoji must match the icons in order, else run with replace, which
 * deletes and makes it again. ownerId: the numeric Telegram id of the bot's owner (the account with Premium).
 * api: a TelegramApi.
 */
export async function createEmojiPack({ api, ownerId, icons, pack = 'icons', title = 'Elpida icons', replace = false, log = () => {}, sleep, pauseMs = 300 }) {
  if (!/^\d{3,20}$/.test(String(ownerId ?? ''))) throw new Error('Give the owner\'s numeric Telegram user id (send /myid to the bot to see it).');
  if (!icons.length) throw new Error('No icon pictures found. Name them after the icons, like launch.png or buy.png.');
  const wait = sleep ?? (ms => new Promise(r => setTimeout(r, ms)));
  const retry = fn => withRateLimit(fn, { sleep: wait, log });
  const me = await api.call('getMe');
  if (!/^[a-z]{1,20}$/.test(pack)) throw new Error('A pack name is a short lower-case word.');
  const set = `elpida_${pack}_by_${me.username}`;
  let existing = await api.call('getStickerSet', { name: set }).catch(() => null);
  if (existing && replace) { await retry(() => api.call('deleteStickerSet', { name: set })); log(`Deleted the old pack ${set}.`); existing = null; }
  let done = 0;
  if (existing) {
    const have = existing.stickers ?? [];
    const bare = e => String(e ?? '').replace(/[\uFE0E\uFE0F]/g, '');
    const mismatch = have.length > icons.length || have.some((s, i) => s?.emoji !== undefined && bare(s.emoji) !== bare(packEmoji(icons[i].name)));
    if (mismatch) throw new Error(`The pack ${set} already exists with other emoji. Run again with --replace to make it again.`);
    done = have.length;
    log(`The pack ${set} already has ${done} of ${icons.length} icons; adding the rest.`);
  } else {
    const first = icons.slice(0, FIRST_BATCH);
    await retry(() => api.callForm('createNewStickerSet', { user_id: String(ownerId), name: set, title, sticker_type: 'custom_emoji', stickers: first.map(input) },
      Object.fromEntries(first.map((icon, i) => [`f${i}`, icon]))));
    log(`Created ${set} with ${first.length} icons.`);
    done = first.length;
  }
  for (const icon of icons.slice(done)) {
    await retry(() => api.callForm('addStickerToSet', { user_id: String(ownerId), name: set, sticker: input(icon, 0) }, { f0: icon }));
    log(`Added ${icon.name}.`);
    if (pauseMs) await wait(pauseMs);
  }
  const made = await retry(() => api.call('getStickerSet', { name: set }));
  const stickers = made?.stickers ?? [];
  if (stickers.length !== icons.length) throw new Error(`Telegram lists ${stickers.length} emoji in ${set}, not ${icons.length}. Run again to finish it, or with --replace.`);
  const ids = {};
  icons.forEach((icon, i) => { const id = stickers[i]?.custom_emoji_id; if (!/^\d{5,25}$/.test(String(id ?? ''))) throw new Error(`Telegram gave no emoji id for ${icon.name}.`); ids[icon.name] = String(id); });
  return { set, title, link: `https://t.me/addemoji/${set}`, ids };
}

/** How many packs of each kind exist: the first two, and those in config/bot-emoji-more.json. New ones are named after them. */
export const packsMade = (more = {}) => Object.fromEntries(PACKS.map(({ pack }) => [pack, (pack === 'venues' ? 0 : 1) + (more.packs ?? []).filter(p => new RegExp(`^elpida_${pack}[b-z]?_by_`).test(p.set)).length]));

/**
 * The icons the first packs do not have, for new packs beside them (Ulquiorra, 29 Dec 2026: "not replacing the packs,
 * just making more"). first: { icons: [names], stocks: [names] }. more: config/bot-emoji-more.json, the packs added since,
 * whose icons are left out too. Throws unless Telegram lists the first packs with exactly that many emoji. Only reads.
 */
export async function iconsToAdd({ api, icons, first, more = {}, log = () => {} }) {
  const me = await api.call('getMe');
  for (const pack of ['icons', 'stocks']) {
    const set = `elpida_${pack}_by_${me.username}`, have = (await api.call('getStickerSet', { name: set })).stickers?.length ?? 0;
    if (have !== first[pack].length) throw new Error(`The pack ${set} has ${have} emoji, not the ${first[pack].length} expected. Nothing was made.`);
    log(`${set} stays as it is (${have} emoji).`);
  }
  for (const p of more.packs ?? []) log(`${p.set} stays as it is.`);
  const has = new Set([...first.icons, ...first.stocks, ...Object.keys(more.ids ?? {})]);
  return icons.filter(i => !has.has(i.name));
}

/**
 * Sends the draw script's preview pages to the owner in Telegram, so the icons can be checked on a phone before the pack
 * is made (Malik, 21 Dec 2026: the stocks' own icons are shown to him first). pages: [{ filename, bytes }]. Makes no pack.
 */
export async function sendPreview({ api, ownerId, pages, log = () => {} }) {
  if (!/^\d{3,20}$/.test(String(ownerId ?? ''))) throw new Error('Give the owner\'s numeric Telegram user id (send /myid to the bot to see it).');
  if (!pages.length) throw new Error('No preview pages found. Run node scripts/bot-icons-draw.mjs first.');
  for (const page of pages) {
    const caption = page.filename.startsWith('preview-stocks') ? 'Elpida emoji preview: the tokenized stocks.' : `Elpida emoji preview: ${page.filename.replace(/\.png$/, '')}`;
    await api.callForm('sendPhoto', { chat_id: String(ownerId), caption }, { photo: { bytes: page.bytes, filename: page.filename, type: 'image/png' } });
    log(`Sent ${page.filename}.`);
  }
  return pages.length;
}
