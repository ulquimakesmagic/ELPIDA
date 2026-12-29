// Icons in the chat bots (Malik, 21 December 2026: emoji "like that as shown in Cove", then "Add these to the bot").
// The engine writes {e:name} in its text and gives buttons an `icon` name; each front-end draws them. Telegram uses
// Elpida's own custom emoji pack when one is set up (config/bot-emoji.json, made by scripts/bot-emoji-pack.mjs; the bot's
// owner needs Telegram Premium) and the plain emoji below otherwise. Discord always uses the plain emoji.
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

/** The underlying ticker of a tokenized stock symbol: AAPLon, AAPLc, AAPLx and AAPL are all AAPL. */
export const underlying = symbol => String(symbol ?? '').match(/^([A-Z0-9.]+?)(on|c|x)?$/)?.[1] ?? null;
/** The icon name of a stock's badge: t and the ticker in lower case, without dots (BRK.B is tbrkb). */
export const stockIconName = ticker => {
  const n = `t${String(ticker).toLowerCase().replace(/[^a-z0-9]/g, '')}`;
  return Object.hasOwn(BASE_ICONS, n) ? `${n}stock` : n; // ON Semiconductor would be ton, which is TON's icon
};
/** Every stock ticker listed in config/stocks/*.json, once each, in order. */
export function stockTickers(dir = fileURLToPath(new URL('../../../config/stocks/', import.meta.url))) {
  const out = new Set();
  let files = []; try { files = readdirSync(dir).filter(f => f.endsWith('.json')).sort(); } catch { return []; }
  for (const f of files) {
    let list = []; try { list = JSON.parse(readFileSync(`${dir}/${f}`, 'utf8')).stocks ?? []; } catch { continue; }
    for (const x of list) { const t = underlying(x?.symbol); if (t) out.add(t); }
  }
  return [...out];
}

/**
 * More stocks with an emoji (Ulquiorra, 28 Dec 2026: "more stock icons, as much as possible", "top 100 stock launches"):
 * the stocks launchpads pair with and every stock Ondo lists. They are not pairs on Elpida, so a bare ticker (AI, RUN)
 * is taken for the stock only on a chain where it is listed under that name.
 */
const MORE = (() => {
  try { return JSON.parse(readFileSync(new URL('../../../config/bot-stock-icons.json', import.meta.url), 'utf8')); } catch { return {}; }
})();
export const MORE_STOCKS = Object.freeze([...(MORE.tickers ?? [])]);

/**
 * Launchpads, DEXes and other protocols (Malik, 28 Dec 2026: the token header's launchpad, "should also change when
 * migrated"), in their own emoji pack.
 */
export const VENUE_ICONS = Object.freeze({
  pumpfun: '💊', pumpswap: '💊', launchlab: '🧪', letsbonk: '🐕', raydium: '🌀', meteora: '☄️', moonshot: '🌙', believe: '🙏', boop: '🫧',
  heaven: '😇', bags: '👜', orca: '🐋', jupiter: '🪐', fourmeme: '🍀', pancakeswap: '🥞', uniswap: '🦄', aerodrome: '🛩️', clanker: '🤖', zora: '🌕',
  virtuals: '🧬', sushiswap: '🍣', curvefi: '🌈', hyperswap: '🌊', kittenswap: '🐱', velodrome: '🚲', traderjoe: '☕', elpida: '🌟',
  // Chains Elpida may add (Malik, 28 Dec 2026: "add emojis for all related trading chains and protocols as possible
  // expansion/inclusion could still happen"). A network key starting with one of these names gets its icon.
  optimism: '🔴', polygon: '🟪', avalanche: '🔺', sui: '💧', aptos: '🅰️', ton: '💎', tron: '♦️', sonic: '🦔', blast: '💥', linea: '📏',
  scroll: '📜', zksync: '↔️', mantle: '🧥', sei: '🌊', monad: '🟣', berachain: '🐻', unichain: '🦄', abstract: '🔳', megaeth: '⚡', bitcoin: '🟠',
  near: '🌐', starknet: '🌟', celo: '🟡', gnosis: '🦉', cronos: '🌘', plasma: '🔋', story: '📖', hyperliquid: '🌊',
  // Bridges, aggregators and the data and analytics sites the bot links to.
  relay: '🔁', wormhole: '🌀', debridge: '🌉', across: '➡️', layerzero: '0️⃣', mayan: '🗿', stargate: '🌠', lifi: '🔗', kyberswap: '🟩', oneinch: '🦄',
  odos: '🧭', okxdex: '⬛', zerox: '🔣', cowswap: '🐄', paraswap: '🪂', dexscreener: '🦅', birdeye: '🐦', bubblemaps: '🫧', gmgn: '🐸', codex: '📚',
  // More launchpads, this year's too, and more DEXes (Ulquiorra, 29 Dec 2026: "pons, flap, brew, stonkfun, floatlaunch and
  // several others including the multiple launchpads that came out this year").
  stonkfun: '📈', pons: '🅿️', flap: '🦋', brew: '🍺', floatlaunch: '🎈', bankr: '📺', flaunch: '🌸', noxa: '🔶', nadfun: '💜', o1exchange: '🔲',
  montra: '🏛️', ascend: '🔺', hookit: '🦉', stockereum: '📒', legion: '🟥', metaplex: 'Ⓜ️', binancealpha: '🅰️', otcfun: '🖥️', rapidlaunch: '📚',
  glazecorp: '🍩', graphite: '✏️', argus: '👁️', stonkbrokers: '💼', ignix: '🔥', poolsfun: '🐸', volta: '✳️', riserich: '🌅', hololaunch: '🌐',
  stoxes: '💹', basestonk: '🔷', geniusfun: '🧠', smithii: '🐜', statics: '🔳', kalos: '✴️', tsunami: '🌊', squeeze: '⬆️', fobo: '😉', faze: '🔹',
  sentry: '🛡️', sunpump: '🌞', frontier: '🟣', kleos: '🪖', pinksale: '🌸', qhooks: '⚫', coinbarrel: '🦜', basedbid: '🕶️', jupstudio: '🪐',
  umia: '🟢', fillfun: '🥛', elyspump: '📈', clink: '🟡', tolly: '🏰', leanlaunch: '🔵', orynth: '🌇', tokenselect: '🧿', letscash: '💵',
  creatorbid: '⚪', liquidlaunch: '🐱', gaspump: '⛽', blum: '⬜', timefun: '⏳', tokenmill: '🏚️', sendfun: '👾', trench: '⚔️', foci: '➰', rainbow: '🌈',
  easya: '🟩', anoncoin: '🎭', arenatrade: '🏟️', likwid: '👻', printr: '🐆', motofun: '🏍️', peach: '🍑', liftfun: '🟢', kumbaya: '😼', trends: '🔥',
  hoodpump: '🪶', hoodmint: '🍃', raisehood: '🪶', rhfun: '🪶', unihood: '🦄', heksfun: '💗', arrowpad: '🏹', storyfun: '▶️', solstocker: '🕯️',
  metadao: '🎯', americafun: '🇺🇸', lunafun: '🌙', sushilaunch: '🍣', camelot: '⚔️', thena: '🏛️', biswap: '🕊️', balancer: '⚖️', byreal: '⚫',
  quickswap: '🐉', projectx: '❎', lifinity: '💠', saberdex: '🗡️', manifest: '👑', alienbase: '👽', baseswap: '🔵', fluid: '🔵', fluxbeam: '✨',
  humidifi: '💧', hydrex: '🔗', goosefx: '🪿', gliquid: '🧪', openbook: '📖', phoenixdex: '🐦‍🔥', solfi: '⭕', obric: '🟠', stabble: '🔀',
  equalizer: '🎚️', solidly: '▫️', apeswap: '🐵', dododex: '🐤', topazdex: '💛',
});
export const VENUE_ICON_NAMES = Object.freeze(Object.keys(VENUE_ICONS));
/** Every icon the bots use, with the plain emoji shown when there is no custom one. The pack's files use these names. */
const BASE_ICONS = {
  home: '🏠', launch: '🚀', buy: '🟢', sell: '🔴', positions: '💼', trending: '📊', runners: '⚡', search: '🔍',
  deposit: '📥', withdraw: '📤', wallets: '👛', split: '🔀', consolidate: '🧲', settings: '⚙️', docs: '📘', x: '✖️',
  support: '💬', balance: '💰', send: '📨', burn: '🔥', lock: '🔒', key: '🔑', shield: '🛡️', chart: '📈', chains: '🌐',
  copy: '📋', refresh: '🔄', check: '✅', cancel: '✖️', warning: '⚠️', clock: '⏱️', up: '📈', down: '📉', gift: '🎁',
  base: '🔵', bnb: '🟡', robinhood: '🏹', ethereum: '💎', hyperevm: '🌊', elysium: '✨', solana: '🟣', arbitrum: '🔷', xlayer: '⬛', ink: '🟪',
  // Added with the glass set (Malik, 21 Dec 2026: "Set a as glass but more icons needed").
  n1: '🥇', n2: '🥈', n3: '🥉', n4: '4️⃣', n5: '5️⃣', n6: '6️⃣', n7: '7️⃣', n8: '8️⃣', n9: '9️⃣', n10: '🔟',
  swap: '🔃', bridge: '🌉', mute: '🔕', import: '📂', export: '📤', generate: '✨', new: '🆕', pending: '⏳', failed: '❗', info: 'ℹ️',
  help: '❓', pnl: '🕯️', fee: '💸', receipt: '🧾', history: '🕘', star: '⭐', verified: '☑️', user: '👤', holders: '👥',
  liquidity: '💧', mcap: '💲', volume: '📊', graduated: '⛰️', sprout: '🌱', pin: '📌', link: '🔗', external: '↗️', bell: '🔔',
  unlock: '🔓', trash: '🗑️', edit: '✏️', plus: '➕', minus: '➖', next: '▶️', back: '◀️', menu: '📋', gem: '💎', fuel: '⛽',
  calendar: '📅', image: '🖼️', description: '📝', eye: '👁️', live: '📡', testnet: '🧪', trophy: '🏆',
  // From the packs Malik sent for reference (Cove, MevX, TokenScan, Monsta Labs): more ranks, scores, states and pieces.
  ...Object.fromEntries(Array.from({ length: 15 }, (_, i) => [`n${i + 11}`, '🔢'])),
  ...Object.fromEntries(Array.from({ length: 11 }, (_, i) => [`s${i}`, i >= 7 ? '🟩' : i >= 4 ? '🟨' : '🟥'])),
  pct99: '💯', pct100: '💯', on: '🟢', off: '⚪', yes: '✅', no: '❌', caretup: '🔼', caretdown: '🔽', hidden: '🙈',
  filter: '🗂️', telegram: '✈️', website: '🌐', refer: '🤝', usdc: '💵', lowcap: '💠', standard: '💎',
  segfull: '🟩', seghalf: '🟨', segempty: '⬛', tierstandard: '🔹', tiergold: '🥇', tierplatinum: '💠', tierlocked: '🔒', brand1: '', brand2: '', brand3: '', usdg: '💵',
  // Launchpads and DEXes for the token header (Malik, 28 Dec 2026: "launchpad the coin was launched on ... should also
  // change when migrated e.g pumpfun-pumpswap, meteora, launchlabs so we also need to make emoji").
  ...VENUE_ICONS,
  // Pairs (Malik, 21 Dec 2026: "icons for our tokenized stocks, usdc and other pairs"): one ticker badge per stock in
  // config/stocks, whichever issuer (AAPLon, AAPLc and AAPL share the AAPL emoji). In the pack each is the token's own
  // icon as Elpida's site shows it ("use the actual token icons", apps/bots/telegram/stock-icons.mjs).
};
const LISTED = new Set(stockTickers());
export const ICONS = Object.freeze({ ...BASE_ICONS, ...Object.fromEntries([...LISTED, ...MORE_STOCKS].map(t => [stockIconName(t), '📈'])) });
const COINS = { USDC: 'usdc', USDG: 'usdg', ETH: 'ethereum', WETH: 'ethereum', BNB: 'bnb', WBNB: 'bnb', SOL: 'solana', WSOL: 'solana', HYPE: 'hyperevm', WHYPE: 'hyperevm', OKB: 'xlayer', WOKB: 'xlayer' };
/**
 * The icon for a quote coin or pair (USDC, ETH, a tokenized stock), or null when there is none. `chain` (a network key)
 * settles a bare ticker that is not on Elpida's own list: RUN is Sunrun on Robinhood Chain and may be any coin elsewhere.
 */
export function quoteIcon(symbol, chain = null) {
  const s = String(symbol ?? '');
  if (COINS[s.toUpperCase()]) return COINS[s.toUpperCase()];
  const bare = underlying(s); if (!bare) return null;
  const t = MORE.aliases?.[bare] ?? bare, listed = MORE.bare?.[String(chain ?? '').split('-')[0]] ?? [];
  return LISTED.has(bare) || (bare !== s && MORE_STOCKS.includes(t)) || listed.includes(t) ? stockIconName(t) : null;
}
/** The rank icon for a place in a list (1 to 25), or null past that. */
export const rankIcon = i => (i >= 0 && i < 25 ? `n${i + 1}` : null);
/** A bar of `n` segments filled to `share` (0 to 1), as icon marks: for a bonding curve's progress. */
export const barIcons = (share, n = 5) => Array.from({ length: n }, (_, i) => { const f = Math.max(0, Math.min(1, share * n - i)); return `{e:${f >= 0.75 ? 'segfull' : f >= 0.25 ? 'seghalf' : 'segempty'}}`; }).join('');
export const ICON_NAMES = Object.freeze(Object.keys(ICONS));
/** The tokenized stocks' icons (t + ticker), which go in their own emoji pack. */
export const STOCK_ICON_NAMES = Object.freeze(ICON_NAMES.filter(n => !Object.hasOwn(BASE_ICONS, n)));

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
/** The ids of the packs added later beside the first ones (bot-emoji-pack.mjs --new), so those keep theirs. */
export const MORE_EMOJI_FILE = fileURLToPath(new URL('../../../config/bot-emoji-more.json', import.meta.url));
/**
 * The custom emoji ids for Telegram as { name: id }, from ELPIDA_BOT_EMOJI (JSON) or config/bot-emoji.json, or {} when
 * none are set up. Ids are public (anyone can see them in a message), so they live in the repository. The packs added
 * later (config/bot-emoji-more.json) fill in the icons those do not have.
 */
export function loadCustomEmoji({ env = process.env, file = EMOJI_FILE, more = MORE_EMOJI_FILE } = {}) {
  const read = path => (existsSync(path) ? readFileSync(path, 'utf8') : null);
  return { ...emojiIds(read(more)), ...emojiIds(env.ELPIDA_BOT_EMOJI?.trim() || read(file)) };
}
function emojiIds(raw) {
  if (!raw) return {};
  let parsed; try { parsed = JSON.parse(raw); } catch { return {}; }
  const ids = parsed?.ids && typeof parsed.ids === 'object' ? parsed.ids : parsed;
  const out = {};
  for (const [name, id] of Object.entries(ids ?? {})) if (Object.hasOwn(ICONS, name) && /^\d{5,25}$/.test(String(id))) out[name] = String(id);
  return out;
}
