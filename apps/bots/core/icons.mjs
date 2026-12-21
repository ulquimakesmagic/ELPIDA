// Icons in the chat bots (Malik, 21 December 2026: emoji "like that as shown in Cove", then "Add these to the bot").
// The engine writes {e:name} in its text and gives buttons an `icon` name; each front-end draws them. Telegram uses
// Elpida's own custom emoji pack when one is set up (config/bot-emoji.json, made by scripts/bot-emoji-pack.mjs; the bot's
// owner needs Telegram Premium) and the plain emoji below otherwise. Discord always uses the plain emoji.
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

/** Every icon the bots use, with the plain emoji shown when there is no custom one. The pack's files use these names. */
export const ICONS = Object.freeze({
  home: '🏠', launch: '🚀', buy: '🟢', sell: '🔴', positions: '💼', trending: '📊', runners: '⚡', search: '🔍',
  deposit: '📥', withdraw: '📤', wallets: '👛', split: '🔀', consolidate: '🧲', settings: '⚙️', docs: '📘', x: '✖️',
  support: '💬', balance: '💰', send: '📨', burn: '🔥', lock: '🔒', key: '🔑', shield: '🛡️', chart: '📈', chains: '🌐',
  copy: '📋', refresh: '🔄', check: '✅', cancel: '✖️', warning: '⚠️', clock: '⏱️', up: '📈', down: '📉', gift: '🎁',
  base: '🔵', bnb: '🟡', robinhood: '🏹', ethereum: '💎', hyperevm: '🌊', elysium: '✨', solana: '🟣', arbitrum: '🔷',
  // Added with the glass set (Malik, 21 Dec 2026: "Set a as glass but more icons needed").
  n1: '🥇', n2: '🥈', n3: '🥉', n4: '4️⃣', n5: '5️⃣', n6: '6️⃣', n7: '7️⃣', n8: '8️⃣', n9: '9️⃣', n10: '🔟',
  swap: '🔃', bridge: '🌉', import: '📂', export: '📤', generate: '✨', new: '🆕', pending: '⏳', failed: '❗', info: 'ℹ️',
  help: '❓', pnl: '🕯️', fee: '💸', receipt: '🧾', history: '🕘', star: '⭐', verified: '☑️', user: '👤', holders: '👥',
  liquidity: '💧', mcap: '💲', volume: '📊', graduated: '⛰️', sprout: '🌱', pin: '📌', link: '🔗', external: '↗️', bell: '🔔',
  unlock: '🔓', trash: '🗑️', edit: '✏️', plus: '➕', minus: '➖', next: '▶️', back: '◀️', menu: '📋', gem: '💎', fuel: '⛽',
  calendar: '📅', image: '🖼️', description: '📝', eye: '👁️', live: '📡', testnet: '🧪', trophy: '🏆',
});
/** The rank icon for a place in a list (1 to 10), or null past ten. */
export const rankIcon = i => (i >= 0 && i < 10 ? `n${i + 1}` : null);
export const ICON_NAMES = Object.freeze(Object.keys(ICONS));

/** The chain icon for a network key such as base-mainnet, bnb-testnet or solana. */
export function chainIcon(key) {
  const k = String(key ?? '').split('-')[0];
  return Object.hasOwn(ICONS, k) ? k : 'chains';
}

const MARK = /\{e:([a-z0-9]+)\}/g;
/** Text with {e:name} marks replaced by `draw(name, emoji)`; unknown names are dropped. */
export function drawIcons(text, draw = (_name, emoji) => emoji) {
  return String(text ?? '').replace(MARK, (_, name) => (Object.hasOwn(ICONS, name) ? draw(name, ICONS[name]) : ''));
}

export const EMOJI_FILE = fileURLToPath(new URL('../../../config/bot-emoji.json', import.meta.url));
/**
 * The custom emoji ids for Telegram as { name: id }, from ELPIDA_BOT_EMOJI (JSON) or config/bot-emoji.json, or {} when
 * none are set up. Ids are public (anyone can see them in a message), so they live in the repository.
 */
export function loadCustomEmoji({ env = process.env, file = EMOJI_FILE } = {}) {
  let raw = env.ELPIDA_BOT_EMOJI?.trim() || null;
  if (!raw && existsSync(file)) raw = readFileSync(file, 'utf8');
  if (!raw) return {};
  let parsed; try { parsed = JSON.parse(raw); } catch { return {}; }
  const ids = parsed?.ids && typeof parsed.ids === 'object' ? parsed.ids : parsed;
  const out = {};
  for (const [name, id] of Object.entries(ids ?? {})) if (Object.hasOwn(ICONS, name) && /^\d{5,25}$/.test(String(id))) out[name] = String(id);
  return out;
}
