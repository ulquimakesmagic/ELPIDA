#!/usr/bin/env node
// Draws the first set of Elpida's Telegram custom emoji (Malik, 21 Dec 2026: "Draft them for me"): one 100×100 PNG per
// icon in apps/bots/core/icons.mjs, in the site's style: a dark rounded tile (#08090b, as the favicon) with a lime
// (#adff45) line glyph from the site's own icon set (Lucide, ISC licence: apps/web/assets/LUCIDE-LICENSE.txt). Sell,
// cancel, falls and burns are red (#f77787), warnings amber (#f5c542); networks use their logos from
// apps/web/assets/chains; home is Elpida's mark.
// --style glass (Malik, 21 Dec 2026: "make another set for me to compare with … as professional or best looking as it
// can get"): glossy gradient squircles coloured by meaning (green to act, red to sell or burn, blue for money and
// wallets, violet for tools, orange for heat and alerts) with bold white glyphs, a top light and a soft glyph shadow.
// --style elpida (Malik, 21 Dec 2026: "Set a as glass but more icons needed"): Set A's lime-on-dark look on a dark glass
// tile with a top light, a lime rim and a soft glow behind the glyph; the set chosen for the pack.
// Tokenized stocks (Malik, 21 Dec 2026: "use the actual token icons in the case of tokenized stocks"): each stock's
// emoji is the token icon Elpida's site shows for it, read from the running Elpida server (apps/bots/telegram/stock-icons.mjs)
// and cut to a circle. A stock with no icon keeps Elpida's ticker badge and is named at the end. preview-stocks.png shows
// them all with where each came from, and stock-icons.json lists the same.
// Usage: node scripts/bot-icons-draw.mjs <output folder> [--style line|glass|elpida] [--site http://127.0.0.1:3000]
// --site is the Elpida server to read the stock icons from (default: this machine's, on $PORT or 3000).
import { readFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import sharp from 'sharp';
import { ICON_NAMES, stockIconName, VENUE_ICON_NAMES } from '../apps/bots/core/icons.mjs';
import { existsSync } from 'node:fs';
import { fetchStockIcons, stockIssuers } from '../apps/bots/telegram/stock-icons.mjs';

const ROOT = new URL('../apps/web/assets/', import.meta.url);
const SPRITE = readFileSync(new URL('icons.svg', ROOT), 'utf8');
const LIME = '#adff45', RED = '#f77787', AMBER = '#f5c542', GREY = '#9aa39a', TILE = '#08090b', EDGE = '#22281d';
// Glyphs the sprite does not have, drawn the Lucide way (24×24, round strokes).
const EXTRA = {
  rocket: '<path d="M4.5 16.5c-1.5 1.26-2 5-2 5s3.74-.5 5-2c.71-.84.7-2.13-.09-2.91a2.18 2.18 0 0 0-2.91-.09z"/><path d="m12 15-3-3a22 22 0 0 1 2-3.95A12.88 12.88 0 0 1 22 2c0 2.72-.78 7.5-6 11a22.35 22.35 0 0 1-4 2z"/><path d="M9 12H4s.55-3.03 2-4c1.62-1.08 5 0 5 0"/><path d="M12 15v5s3.03-.55 4-2c1.08-1.62 0-5 0-5"/>',
  'arrow-down-right': '<path d="m7 7 10 10"/><path d="M17 7v10H7"/>',
  'arrow-down-to-line': '<path d="M12 17V3"/><path d="m6 11 6 6 6-6"/><path d="M19 21H5"/>',
  'arrow-up-from-line': '<path d="m18 9-6-6-6 6"/><path d="M12 3v14"/><path d="M5 21h14"/>',
  split: '<path d="M16 3h5v5"/><path d="M8 3H3v5"/><path d="M12 22v-8.3a4 4 0 0 0-1.172-2.872L3 3"/><path d="m15 9 6-6"/>',
  merge: '<path d="m8 6 4-4 4 4"/><path d="M12 2v10.3a4 4 0 0 1-1.172 2.872L4 22"/><path d="m20 22-5-5"/>',
  'arrow-left-right': '<path d="M8 3 4 7l4 4"/><path d="M4 7h16"/><path d="m16 21 4-4-4-4"/><path d="M20 17H4"/>',
  bell: '<path d="M10.268 21a2 2 0 0 0 3.464 0"/><path d="M3.262 15.326A1 1 0 0 0 4 17h16a1 1 0 0 0 .74-1.673C19.41 13.956 18 12.499 18 8A6 6 0 0 0 6 8c0 4.499-1.411 5.956-2.738 7.326"/>',
  'lock-open': '<rect width="18" height="11" x="3" y="11" rx="2" ry="2"/><path d="M7 11V7a5 5 0 0 1 9.9-1"/>',
  trash: '<path d="M3 6h18"/><path d="M19 6v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6"/><path d="M8 6V4c0-1 1-2 2-2h4c1 0 2 1 2 2v2"/><path d="M10 11v6"/><path d="M14 11v6"/>',
  minus: '<path d="M5 12h14"/>',
  'bell-off': '<path d="M10.268 21a2 2 0 0 0 3.464 0"/><path d="M17 17H4a1 1 0 0 1-.74-1.673C4.59 13.956 6 12.499 6 8a6 6 0 0 1 .258-1.742"/><path d="m2 2 20 20"/><path d="M8.668 3.01A6 6 0 0 1 18 8c0 2.687.77 4.653 1.707 6.05"/>',
  gem: '<path d="M6 3h12l4 6-10 13L2 9Z"/><path d="M11 3 8 9l4 13 4-13-3-6"/><path d="M2 9h20"/>',
  fuel: '<path d="M3 22h12"/><path d="M4 9h10"/><path d="M14 22V4a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v18"/><path d="M14 13h2a2 2 0 0 1 2 2v2a2 2 0 0 0 2 2a2 2 0 0 0 2-2V9.83a2 2 0 0 0-.59-1.42L18 5"/>',
  calendar: '<path d="M8 2v4"/><path d="M16 2v4"/><rect width="18" height="18" x="3" y="4" rx="2"/><path d="M3 10h18"/>',
  eye: '<path d="M2.062 12.348a1 1 0 0 1 0-.696 10.75 10.75 0 0 1 19.876 0 1 1 0 0 1 0 .696 10.75 10.75 0 0 1-19.876 0"/><circle cx="12" cy="12" r="3"/>',
  trophy: '<path d="M6 9H4.5a2.5 2.5 0 0 1 0-5H6"/><path d="M18 9h1.5a2.5 2.5 0 0 0 0-5H18"/><path d="M4 22h16"/><path d="M10 14.66V17c0 .55-.47.98-.97 1.21C7.85 18.75 7 20.24 7 22"/><path d="M14 14.66V17c0 .55.47.98.97 1.21C16.15 18.75 17 20.24 17 22"/><path d="M18 2H6v7a6 6 0 0 0 12 0V2Z"/>',
  'toggle-right': '<rect width="20" height="12" x="2" y="6" rx="6"/><circle cx="16" cy="12" r="2.4" fill="currentColor"/>',
  'toggle-left': '<rect width="20" height="12" x="2" y="6" rx="6"/><circle cx="8" cy="12" r="2.4"/>',
  'square-check': '<rect width="18" height="18" x="3" y="3" rx="3"/><path d="m8.5 12 2.5 2.5 4.5-5"/>',
  'square-x': '<rect width="18" height="18" x="3" y="3" rx="3"/><path d="m15 9-6 6"/><path d="m9 9 6 6"/>',
  'chevron-up': '<path d="m18 15-6-6-6 6"/>', 'chevron-down': '<path d="m6 9 6 6 6-6"/>',
  'eye-off': '<path d="M10.733 5.076a10.744 10.744 0 0 1 11.205 6.575 1 1 0 0 1 0 .696 10.747 10.747 0 0 1-1.444 2.49"/><path d="M14.084 14.158a3 3 0 0 1-4.242-4.242"/><path d="M17.479 17.499a10.75 10.75 0 0 1-15.417-5.151 1 1 0 0 1 0-.696 10.75 10.75 0 0 1 4.446-5.143"/><path d="m2 2 20 20"/>',
  funnel: '<path d="M10 20a1 1 0 0 0 .553.895l2 1A1 1 0 0 0 14 21v-7a2 2 0 0 1 .517-1.341L21.74 4.67A1 1 0 0 0 21 3H3a1 1 0 0 0-.742 1.67l7.225 7.989A2 2 0 0 1 10 14z"/>',
  'user-plus': '<path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M19 8v6"/><path d="M22 11h-6"/>',
  telegram: '<circle cx="12" cy="12" r="10"/><path d="M6.5 11.6 17 7.5l-2 9.5-3.6-2.8-1.8 1.7-.4-3.2 5.3-4.4-6.4 3.6z"/>',
  key: '<path d="M2.586 17.414A2 2 0 0 0 2 18.828V21a1 1 0 0 0 1 1h3a1 1 0 0 0 1-1v-1a1 1 0 0 1 1-1h1a1 1 0 0 0 1-1v-1a1 1 0 0 1 1-1h.172a2 2 0 0 0 1.414-.586l.814-.814a6.5 6.5 0 1 0-4-4z"/><circle cx="16.5" cy="7.5" r="1" fill="currentColor"/>',
};
/** icon name → [glyph, colour] */
const GLYPHS = {
  launch: ['rocket', LIME], buy: ['arrow-up-right', LIME], sell: ['arrow-down-right', RED], positions: ['briefcase', LIME],
  trending: ['flame', LIME], runners: ['zap', LIME], search: ['search', LIME], deposit: ['arrow-down-to-line', LIME],
  withdraw: ['arrow-up-from-line', LIME], wallets: ['wallet', LIME], split: ['split', LIME], consolidate: ['merge', LIME],
  settings: ['sliders-horizontal', LIME], docs: ['book-open', LIME], x: ['x-logo', LIME], support: ['message-circle', LIME],
  balance: ['coins', LIME], send: ['send', LIME], burn: ['flame', RED], lock: ['lock', LIME], key: ['key', LIME],
  shield: ['shield-check', LIME], chart: ['chart-line', LIME], chains: ['layers', LIME], copy: ['copy', LIME],
  refresh: ['refresh-cw', LIME], check: ['circle-check', LIME], cancel: ['x', RED], warning: ['triangle-alert', AMBER],
  clock: ['clock', LIME], up: ['trending-up', LIME], down: ['trending-down', RED], gift: ['gift', LIME],
  swap: ['arrow-down-up', LIME], bridge: ['arrow-left-right', LIME], import: ['folder-open', LIME], export: ['upload', LIME],
  generate: ['sparkles', LIME], new: ['plus', LIME], pending: ['hourglass', AMBER], failed: ['circle-alert', RED], info: ['info', LIME],
  help: ['circle-help', LIME], pnl: ['chart-candlestick', LIME], fee: ['percent', LIME], receipt: ['receipt-text', LIME],
  history: ['history', LIME], star: ['crown', AMBER], verified: ['badge-check', LIME], user: ['user-round', LIME], holders: ['users', LIME],
  liquidity: ['droplet', LIME], mcap: ['circle-dollar-sign', LIME], volume: ['chart-column', LIME], graduated: ['mountain', LIME],
  sprout: ['sprout', LIME], pin: ['pin', LIME], link: ['link', LIME], external: ['external-link', LIME], bell: ['bell', LIME],
  unlock: ['lock-open', LIME], trash: ['trash', RED], edit: ['pencil', LIME], plus: ['plus', LIME], minus: ['minus', RED],
  next: ['chevron-right', LIME], back: ['chevron-left', LIME], menu: ['menu', LIME], gem: ['gem', LIME], fuel: ['fuel', LIME],
  calendar: ['calendar', LIME], image: ['image', LIME], description: ['file-text', LIME], eye: ['eye', LIME], live: ['radio', LIME],
  testnet: ['flask-conical', AMBER], trophy: ['trophy', AMBER],
  on: ['toggle-right', LIME], off: ['toggle-left', GREY], yes: ['square-check', LIME], no: ['square-x', RED],
  caretup: ['chevron-up', LIME], caretdown: ['chevron-down', RED], hidden: ['eye-off', LIME], filter: ['funnel', LIME],
  telegram: ['telegram', LIME], website: ['globe', LIME], refer: ['user-plus', LIME], lowcap: ['gem', AMBER], standard: ['gem', LIME],
  mute: ['bell-off', GREY], tierstandard: ['gem', LIME], tiergold: ['trophy', AMBER], tierplatinum: ['crown', '#dfe6ee'], tierlocked: ['lock', GREY],
};
// Rank badges 1 to 10: gold, silver and bronze for the top three, lime after.
const RANKS = { n1: '#ffd54a', n2: '#dfe6ee', n3: '#e8a066' };
const CHAINS = { usdc: '../tokens/usdc.png', usdg: '../tokens/usdg.png', arbitrum: 'arbitrum-one.svg', base: 'base.png', bnb: 'bnb.svg', robinhood: 'robinhood.png', ethereum: 'ethereum.png', hyperevm: 'hyperevm.svg', elysium: 'elysium.svg', xlayer: 'xlayer.svg', ink: 'ink.svg', solana: 'solana.svg' };

function glyph(name) {
  if (EXTRA[name]) return { body: EXTRA[name], filled: false };
  const m = SPRITE.match(new RegExp(`<symbol[^>]*id="i-${name}"([^>]*)>([\\s\\S]*?)</symbol>`));
  if (!m) throw new Error(`No glyph ${name}`);
  return { body: m[2], filled: /fill="currentColor"/.test(m[1]) };
}
const STYLE = process.argv.includes('--style') ? process.argv[process.argv.indexOf('--style') + 1] : 'line';
// Glass style: [top, bottom] gradient per icon.
const G = { green: ['#5cf2a0', '#0aa860'], red: ['#ff8a8a', '#e0304e'], blue: ['#6cc3ff', '#2b5cf6'], violet: ['#c4a5ff', '#6d3ae8'],
  orange: ['#ffd36b', '#ff6a1f'], lime: ['#d9ff7a', '#62c90f'], teal: ['#6ff0e0', '#0e9e9a'], ink: ['#3a3f47', '#0b0d10'] };
const TINT = { launch: 'lime', buy: 'green', sell: 'red', positions: 'blue', trending: 'orange', runners: 'orange', search: 'blue',
  deposit: 'green', withdraw: 'blue', wallets: 'blue', split: 'violet', consolidate: 'violet', settings: 'violet', docs: 'violet',
  x: 'ink', support: 'teal', balance: 'green', send: 'blue', burn: 'red', lock: 'violet', key: 'violet', shield: 'teal',
  chart: 'blue', chains: 'teal', copy: 'ink', refresh: 'teal', check: 'green', cancel: 'red', warning: 'orange', clock: 'violet',
  up: 'green', down: 'red', gift: 'orange' };
const glass = (tint, inner, id = 'g') => `<svg xmlns="http://www.w3.org/2000/svg" width="100" height="100" viewBox="0 0 100 100"><defs>
<linearGradient id="${id}" x1="0" y1="0" x2="0.35" y2="1"><stop offset="0" stop-color="${G[tint][0]}"/><stop offset="1" stop-color="${G[tint][1]}"/></linearGradient>
<linearGradient id="${id}h" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#fff" stop-opacity=".42"/><stop offset=".55" stop-color="#fff" stop-opacity="0"/></linearGradient>
<filter id="${id}s" x="-20%" y="-20%" width="140%" height="140%"><feGaussianBlur in="SourceAlpha" stdDeviation="2.2"/><feOffset dy="2.2"/><feComponentTransfer><feFuncA type="linear" slope=".35"/></feComponentTransfer><feMerge><feMergeNode/><feMergeNode in="SourceGraphic"/></feMerge></filter>
<clipPath id="${id}c"><rect x="3" y="3" width="94" height="94" rx="30"/></clipPath></defs>
<rect x="3" y="3" width="94" height="94" rx="30" fill="url(#${id})"/>
<rect x="3" y="3" width="94" height="94" rx="30" fill="url(#${id}h)"/>
<rect x="4" y="4" width="92" height="92" rx="29" fill="none" stroke="#fff" stroke-opacity=".35" stroke-width="2"/>${inner}</svg>`;
const tile = inner => `<svg xmlns="http://www.w3.org/2000/svg" width="100" height="100" viewBox="0 0 100 100"><rect x="2" y="2" width="96" height="96" rx="24" fill="${TILE}" stroke="${EDGE}" stroke-width="2"/>${inner}</svg>`;

async function drawGlass(name) {
  if (name === 'home') {
    // Elpida's mark in white on the brand lime.
    const mark = readFileSync(new URL('brand/favicon.svg', ROOT), 'utf8').match(/<g fill="#adff45"([^>]*)>([\s\S]*?)<\/g>/);
    return sharp(Buffer.from(glass('lime', `<g filter="url(#gs)"><g transform="translate(-1 0) scale(2.12)"><g fill="#fff"${mark[1]}>${mark[2]}</g></g></g>`))).png().toBuffer();
  }
  if (CHAINS[name]) {
    // The network's logo filling the squircle, with the same top light and rim as the other icons.
    const squircle = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="100" height="100"><rect x="3" y="3" width="94" height="94" rx="30"/></svg>');
    const bg = name === 'ethereum' ? '#627eea' : name === 'solana' || name === 'bnb' ? '#14161c' : name === 'elysium' ? '#ffffff' : null;
    const size = bg ? 66 : 100, at = bg ? 17 : 0;
    let logo = await sharp(readFileSync(new URL(`chains/${CHAINS[name]}`, ROOT)), { density: 300 }).resize(size, size, { fit: bg ? 'contain' : 'cover', background: { r: 0, g: 0, b: 0, alpha: 0 } }).png().toBuffer();
    if (name === 'ethereum') logo = await sharp(logo).modulate({ brightness: 2.2, saturation: 0 }).png().toBuffer();
    const base = await sharp({ create: { width: 100, height: 100, channels: 4, background: bg ?? '#000000' } }).composite([{ input: logo, left: at, top: at }]).png().toBuffer();
    const shine = Buffer.from(glass('ink', '').replace(/<rect x="3" y="3" width="94" height="94" rx="30" fill="url\(#g\)"\/>/, ''));
    return sharp(base).composite([{ input: shine }, { input: squircle, blend: 'dest-in' }]).png().toBuffer();
  }
  const [g] = GLYPHS[name], { body, filled } = glyph(g);
  const attrs = filled ? 'fill="#fff"' : 'fill="none" stroke="#fff" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"';
  const inner = `<g filter="url(#gs)"><g transform="translate(23 23) scale(2.25)" ${attrs} color="#fff">${body.replace(/currentColor/g, '#fff')}</g></g>`;
  return sharp(Buffer.from(glass(TINT[name], inner))).png().toBuffer();
}

// Elpida glass: a dark glass tile (top light, lime rim), the glyph in a lime gradient with a soft glow.
const dark = (inner, { rim = LIME, glow = LIME } = {}) => `<svg xmlns="http://www.w3.org/2000/svg" width="100" height="100" viewBox="0 0 100 100"><defs>
<linearGradient id="t" x1="0" y1="0" x2="0.3" y2="1"><stop offset="0" stop-color="#262c22"/><stop offset=".55" stop-color="#0d0f0c"/><stop offset="1" stop-color="#050605"/></linearGradient>
<linearGradient id="h" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#fff" stop-opacity=".22"/><stop offset=".5" stop-color="#fff" stop-opacity="0"/></linearGradient>
<linearGradient id="r" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${rim}" stop-opacity=".75"/><stop offset="1" stop-color="${rim}" stop-opacity=".12"/></linearGradient>
<radialGradient id="o" cx=".5" cy=".55" r=".5"><stop offset="0" stop-color="${glow}" stop-opacity=".28"/><stop offset="1" stop-color="${glow}" stop-opacity="0"/></radialGradient>
<filter id="gl" filterUnits="userSpaceOnUse" x="0" y="0" width="100" height="100"><feGaussianBlur in="SourceGraphic" stdDeviation="2.6" result="b"/><feComponentTransfer in="b" result="b2"><feFuncA type="linear" slope=".7"/></feComponentTransfer><feMerge><feMergeNode in="b2"/><feMergeNode in="SourceGraphic"/></feMerge></filter></defs>
<rect x="3" y="3" width="94" height="94" rx="28" fill="url(#t)"/><rect x="3" y="3" width="94" height="94" rx="28" fill="url(#o)"/>
<rect x="3" y="3" width="94" height="94" rx="28" fill="url(#h)"/><rect x="4" y="4" width="92" height="92" rx="27" fill="none" stroke="url(#r)" stroke-width="2"/>${inner}</svg>`;
// Chains and protocols (28 Dec 2026): the protocol's own logo when one is put in apps/web/assets/venues/<name>.png or
// .svg (Elpida does not ship other projects' logos), otherwise an Elpida badge with its short name, in its colour.
const VENUE_BADGES = {
  pumpfun: ['PF', '#53d769'], pumpswap: ['PS', '#53d769'], launchlab: ['LL', '#8a7dff'], letsbonk: ['BONK', '#ff9f1c'], raydium: ['RAY', '#7b61ff'],
  meteora: ['MET', '#ff5e3a'], moonshot: ['MS', '#d4ff3a'], believe: ['BLV', '#38bdf8'], boop: ['BOOP', '#ff7ac6'], heaven: ['HVN', '#ffe680'],
  bags: ['BAGS', '#22c55e'], orca: ['ORCA', '#ffd15c'], jupiter: ['JUP', '#c7f284'], fourmeme: ['4M', '#f0b90b'], pancakeswap: ['CAKE', '#1fc7d4'],
  uniswap: ['UNI', '#ff007a'], aerodrome: ['AERO', '#3b82f6'], clanker: ['CLNK', '#a78bfa'], zora: ['ZORA', '#ffffff'], virtuals: ['VIRT', '#4ade80'],
  sushiswap: ['SUSHI', '#fa52a0'], curvefi: ['CRV', '#f59e0b'], hyperswap: ['HSWP', '#5eead4'], kittenswap: ['KTN', '#f9a8d4'], velodrome: ['VELO', '#ef4444'],
  traderjoe: ['JOE', '#f87171'],
  optimism: ['OP', '#ff0420'], polygon: ['POL', '#8247e5'], avalanche: ['AVAX', '#e84142'], sui: ['SUI', '#4da2ff'], aptos: ['APT', '#ffffff'],
  ton: ['TON', '#0098ea'], tron: ['TRX', '#ff060a'], sonic: ['S', '#ff8b3d'], blast: ['BLST', '#fcfc03'], linea: ['LIN', '#61dfff'], scroll: ['SCR', '#ffeeda'],
  zksync: ['ZK', '#8c8dfc'], mantle: ['MNT', '#65b3ae'], sei: ['SEI', '#9e1f19'], monad: ['MON', '#836ef9'], berachain: ['BERA', '#f7931a'],
  unichain: ['UNI', '#f50db4'], abstract: ['ABS', '#00c26e'], megaeth: ['MEGA', '#ffffff'], bitcoin: ['BTC', '#f7931a'], near: ['NEAR', '#00ec97'],
  starknet: ['STRK', '#ec796b'], celo: ['CELO', '#fcff52'], gnosis: ['GNO', '#3e6957'], cronos: ['CRO', '#1199fa'], plasma: ['XPL', '#58e3c2'],
  story: ['IP', '#ffffff'], hyperliquid: ['HL', '#97fce4'],
  relay: ['RLY', '#7b61ff'], wormhole: ['W', '#ffffff'], debridge: ['DBR', '#ffd600'], across: ['ACX', '#6cf9d8'], layerzero: ['L0', '#ffffff'],
  mayan: ['MAY', '#4c8bf5'], stargate: ['STG', '#ffffff'], lifi: ['LIFI', '#f5b5ff'], kyberswap: ['KNC', '#31cb9e'], oneinch: ['1IN', '#94a6c3'],
  odos: ['ODOS', '#ff6b00'], okxdex: ['OKX', '#ffffff'], zerox: ['0X', '#ffffff'], cowswap: ['COW', '#65d9ff'], paraswap: ['PSP', '#3a7aff'],
  dexscreener: ['DEX', '#ffffff'], birdeye: ['BIRD', '#ff8a2a'], bubblemaps: ['BUB', '#df5fff'], gmgn: ['GMGN', '#7cf06b'], codex: ['CDX', '#adff45'],
};
const SHADES = { [LIME]: ['#eaffa3', '#8fe022'], [RED]: ['#ffb3bd', '#ee4f69'], [AMBER]: ['#ffe9a3', '#f2a81f'], [GREY]: ['#d6dbd6', '#7d857d'], '#dfe6ee': ['#ffffff', '#9fb3c8'] };
async function drawElpida(name) {
  if (name === 'home') {
    const mark = readFileSync(new URL('brand/favicon.svg', ROOT), 'utf8').match(/<g fill="#adff45"([^>]*)>([\s\S]*?)<\/g>/);
    const grad = '<linearGradient id="m" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#eaffa3"/><stop offset="1" stop-color="#8fe022"/></linearGradient>';
    return sharp(Buffer.from(dark(`<defs>${grad}</defs><g filter="url(#gl)"><g transform="translate(-1 0) scale(2.12)"><g fill="url(#m)"${mark[1]}>${mark[2]}</g></g></g>`))).png().toBuffer();
  }
  if (CHAINS[name]) {
    const logo = await sharp(await sharp(readFileSync(new URL(`chains/${CHAINS[name]}`, ROOT)), { density: 300 }).resize(62, 62, { fit: 'contain', background: { r: 0, g: 0, b: 0, alpha: 0 } }).png().toBuffer())
      .composite([{ input: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="62" height="62"><circle cx="31" cy="31" r="31"/></svg>'), blend: 'dest-in' }]).png().toBuffer();
    const shine = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="100" height="100"><defs><linearGradient id="h" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#fff" stop-opacity=".22"/><stop offset=".5" stop-color="#fff" stop-opacity="0"/></linearGradient></defs><rect x="3" y="3" width="94" height="94" rx="28" fill="url(#h)"/></svg>');
    return sharp(Buffer.from(dark('', { rim: '#ffffff', glow: '#ffffff' }))).composite([{ input: logo, left: 19, top: 19 }, { input: shine }]).png().toBuffer();
  }
  if (/^seg(full|half|empty)$/.test(name)) {
    // Bar pieces: side by side they make one bar (a bonding curve's progress), so they have no tile of their own.
    const fill = name === 'segfull' ? 100 : name === 'seghalf' ? 50 : 0;
    return sharp(Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="100" height="100"><defs><linearGradient id="f" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#eaffa3"/><stop offset="1" stop-color="#7ccf14"/></linearGradient><linearGradient id="e" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#2a3026"/><stop offset="1" stop-color="#111410"/></linearGradient></defs>
<rect x="0" y="33" width="100" height="34" fill="url(#e)"/><rect x="0" y="33" width="${fill}" height="34" fill="url(#f)"/><rect x="0" y="33" width="100" height="6" fill="#fff" fill-opacity=".18"/><rect x="98" y="33" width="2" height="34" fill="#050605" fill-opacity=".6"/></svg>`)).png().toBuffer();
  }
  if (/^brand\d$/.test(name)) {
    // Elpida's wordmark across three tiles (brand1 brand2 brand3 in a row), on one dark glass pill.
    const i = Number(name.slice(5)) - 1, wm = readFileSync(new URL('brand/elpida-wordmark-dark.svg', ROOT), 'utf8');
    const strip = Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="300" height="100"><defs><linearGradient id="t" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#262c22"/><stop offset="1" stop-color="#050605"/></linearGradient><linearGradient id="h" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#fff" stop-opacity=".2"/><stop offset=".5" stop-color="#fff" stop-opacity="0"/></linearGradient></defs><rect x="2" y="8" width="296" height="84" rx="42" fill="url(#t)"/><rect x="2" y="8" width="296" height="84" rx="42" fill="url(#h)"/><rect x="3" y="9" width="294" height="82" rx="41" fill="none" stroke="${LIME}" stroke-opacity=".45" stroke-width="2"/></svg>`);
    const word = await sharp(Buffer.from(wm), { density: 600 }).resize(236, 64, { fit: 'contain', background: { r: 0, g: 0, b: 0, alpha: 0 } }).png().toBuffer();
    const full = await sharp(strip).composite([{ input: word, left: 32, top: 18 }]).png().toBuffer();
    return sharp(full).extract({ left: i * 100, top: 0, width: 100, height: 100 }).png().toBuffer();
  }
  if (/^s\d+$/.test(name) || /^pct\d+$/.test(name)) {
    const v = Number(name.replace(/\D/g, '')), score = name.startsWith('s');
    const c = score ? (v >= 7 ? LIME : v >= 4 ? AMBER : RED) : LIME, label = score ? `${v}/10` : `${v}%`, [top, bottom] = SHADES[c];
    const grad = `<linearGradient id="m" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${top}"/><stop offset="1" stop-color="${bottom}"/></linearGradient>`;
    const size = label.length >= 5 ? 27 : label.length === 4 ? 31 : 36;
    return sharp(Buffer.from(dark(`<defs>${grad}</defs><g filter="url(#gl)"><text x="50" y="${50 + size * 0.36}" text-anchor="middle" font-family="DejaVu Sans, Arial, sans-serif" font-weight="bold" font-size="${size}" letter-spacing="-1" fill="url(#m)">${label}</text></g>`, { rim: c, glow: c }))).png().toBuffer();
  }
  if (VENUE_ICON_NAMES.includes(name)) {
    if (name === 'elpida') return drawElpida('home');
    const file = ['png', 'svg'].map(x => new URL(`venues/${name}.${x}`, ROOT)).find(u => existsSync(u));
    if (file) return stockLogo(await sharp(readFileSync(file), { density: 300 }).png().toBuffer());
    const [label, colour] = VENUE_BADGES[name] ?? [name.slice(0, 3).toUpperCase(), LIME], size = label.length <= 2 ? 38 : label.length === 3 ? 31 : label.length === 4 ? 25 : 21;
    const grad = `<linearGradient id="m" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#ffffff"/><stop offset="1" stop-color="${colour}"/></linearGradient>`;
    return sharp(Buffer.from(dark(`<defs>${grad}</defs><g filter="url(#gl)"><text x="50" y="${50 + size * 0.36}" text-anchor="middle" font-family="DejaVu Sans, Arial, sans-serif" font-weight="bold" font-size="${size}" fill="url(#m)">${label}</text></g>`, { rim: colour, glow: colour }))).png().toBuffer();
  }
  if (STOCK_LOGOS.has(name)) return stockLogo(STOCK_LOGOS.get(name).bytes);
  if (/^t[a-z0-9]+$/.test(name) && !GLYPHS[name]) {
    // A tokenized stock's ticker badge (the same for every issuer), in Elpida's colours rather than the company's logo.
    const t = name.slice(1).toUpperCase(), size = t.length <= 2 ? 40 : t.length === 3 ? 33 : t.length === 4 ? 27 : 22;
    const grad = '<linearGradient id="m" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#ffffff"/><stop offset="1" stop-color="#d9ffa1"/></linearGradient>';
    return sharp(Buffer.from(dark(`<defs>${grad}</defs><text x="50" y="${54 + size * 0.18}" text-anchor="middle" font-family="DejaVu Sans, Arial, sans-serif" font-weight="bold" font-size="${size}" letter-spacing="-.5" fill="url(#m)">${t}</text><path d="M28 74 h44" stroke="${LIME}" stroke-width="4" stroke-linecap="round" opacity=".85" filter="url(#gl)"/>`))).png().toBuffer();
  }
  if (/^n\d+$/.test(name) || name === 'new') {
    const c = RANKS[name] ?? LIME, n = name === 'new' ? 'NEW' : name.slice(1);
    const grad = `<linearGradient id="m" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#ffffff" stop-opacity=".95"/><stop offset=".25" stop-color="${c}"/><stop offset="1" stop-color="${c}"/></linearGradient>`;
    return sharp(Buffer.from(dark(`<defs>${grad}</defs><g filter="url(#gl)"><text x="50" y="${n.length > 2 ? 62 : n.length > 1 ? 67 : 69}" text-anchor="middle" font-family="DejaVu Sans, Arial, sans-serif" font-weight="bold" font-size="${n.length > 2 ? 30 : n.length > 1 ? 46 : 56}" fill="url(#m)">${n}</text></g>`, { rim: c, glow: c }))).png().toBuffer();
  }
  const [g, colour] = GLYPHS[name], { body, filled } = glyph(g), [top, bottom] = SHADES[colour];
  const grad = `<linearGradient id="m" gradientUnits="userSpaceOnUse" x1="0" y1="2" x2="0" y2="22"><stop offset="0" stop-color="${top}"/><stop offset="1" stop-color="${bottom}"/></linearGradient>`;
  const attrs = filled ? 'fill="url(#m)"' : 'fill="none" stroke="url(#m)" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"';
  const inner = `<g filter="url(#gl)"><g transform="translate(21 21) scale(2.42)" ${attrs}><defs>${grad}</defs>${body.replace(/currentColor/g, 'url(#m)')}</g></g>`;
  return sharp(Buffer.from(dark(inner, { rim: colour, glow: colour }))).png().toBuffer();
}

/** A token's own icon as a 100×100 emoji: fitted, cut to a circle with a little room, kept under Telegram's 64 KB. */
async function stockLogo(bytes) {
  const d = 94, mask = Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${d}" height="${d}"><circle cx="${d / 2}" cy="${d / 2}" r="${d / 2}"/></svg>`);
  const round = await sharp(await sharp(bytes).resize(d, d, { fit: 'cover' }).png().toBuffer()).composite([{ input: mask, blend: 'dest-in' }]).png().toBuffer();
  const blank = { create: { width: 100, height: 100, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } };
  let png = await sharp(blank).composite([{ input: round, left: 3, top: 3 }]).png({ compressionLevel: 9 }).toBuffer();
  if (png.length > 60_000) png = await sharp(png).png({ palette: true, compressionLevel: 9 }).toBuffer();
  return png;
}

async function draw(name) {
  if (STYLE === 'elpida') return drawElpida(name);
  if (STYLE === 'glass') return drawGlass(name);
  if (name === 'home') return sharp(readFileSync(new URL('brand/favicon.svg', ROOT))).resize(100, 100).png().toBuffer();
  if (CHAINS[name]) {
    // Square logos (Base, Robinhood) are cut to a circle so every network looks alike.
    const circle = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64"><circle cx="32" cy="32" r="32"/></svg>');
    const logo = await sharp(await sharp(readFileSync(new URL(`chains/${CHAINS[name]}`, ROOT)), { density: 300 }).resize(64, 64, { fit: 'contain', background: { r: 0, g: 0, b: 0, alpha: 0 } }).png().toBuffer())
      .composite([{ input: circle, blend: 'dest-in' }]).png().toBuffer();
    return sharp(Buffer.from(tile(''))).composite([{ input: logo, left: 18, top: 18 }]).png().toBuffer();
  }
  const [g, colour] = GLYPHS[name], { body, filled } = glyph(g);
  const attrs = filled ? `fill="${colour}"` : `fill="none" stroke="${colour}" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"`;
  const inner = `<g transform="translate(20 20) scale(2.5)" ${attrs} color="${colour}">${body.replace(/currentColor/g, colour)}</g>`;
  return sharp(Buffer.from(tile(inner))).png().toBuffer();
}

const out = process.argv[2];
if (!out || out.startsWith('--')) { console.error('Usage: node scripts/bot-icons-draw.mjs <output folder>'); process.exit(2); }
mkdirSync(out, { recursive: true });
// The stocks' own token icons, read from the Elpida server (the line and glass drafts have no stock icons).
const STOCK_LOGOS = new Map(), stockReport = [];
if (STYLE === 'elpida') {
  const issuers = stockIssuers(), tickers = [...issuers.keys()].filter(t => ICON_NAMES.includes(stockIconName(t)));
  const site = process.argv.includes('--site') ? process.argv[process.argv.indexOf('--site') + 1] : `http://127.0.0.1:${process.env.PORT || 3000}`;
  const got = await fetchStockIcons({ site, tickers, issuers });
  if (got.unreachable) { console.error(`Could not reach the Elpida server at ${site}. Start Elpida, or pass --site with its address.`); process.exit(1); }
  for (const [t, icon] of got.icons) STOCK_LOGOS.set(stockIconName(t), icon);
  for (const t of tickers) stockReport.push({ ticker: t, icon: `${stockIconName(t)}.png`, source: got.icons.get(t)?.source ?? 'none (Elpida badge)', tokens: issuers.get(t).map(x => x.symbol) });
  writeFileSync(join(out, 'stock-icons.json'), `${JSON.stringify(stockReport, null, 2)}\n`);
}
const drawn = [];
for (const name of ICON_NAMES) { if (STYLE !== 'elpida' && !GLYPHS[name] && !CHAINS[name] && name !== 'home') continue; const png = await draw(name); writeFileSync(join(out, `${name}.png`), png); drawn.push({ name, png }); }
// Preview sheets of 48 icons each on Telegram's dark background, and the first page on its light one.
const cols = 8, cell = 130, page = 48;
const sheet = async (items, bg) => {
  const rows = Math.ceil(items.length / cols), w = cols * cell, h = rows * cell;
  const labels = items.map((d, i) => `<text x="${(i % cols) * cell + cell / 2}" y="${Math.floor(i / cols) * cell + 122}" font-family="sans-serif" font-size="13" text-anchor="middle" fill="${bg === '#ffffff' ? '#333' : '#bbb'}">${d.name}</text>`).join('');
  return sharp(Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}"><rect width="100%" height="100%" fill="${bg}"/>${labels}</svg>`))
    .composite(items.map((d, i) => ({ input: d.png, left: (i % cols) * cell + 15, top: Math.floor(i / cols) * cell + 6 }))).png().toBuffer();
};
const pages = Math.ceil(drawn.length / page);
for (let p = 0; p < pages; p++) writeFileSync(join(out, `preview-${p + 1}.png`), await sheet(drawn.slice(p * page, (p + 1) * page), '#17212b'));
writeFileSync(join(out, 'preview-light.png'), await sheet(drawn.slice(0, page), '#ffffff'));
const stocks = drawn.filter(d => stockReport.some(r => r.icon === `${d.name}.png`)).map(d => { const r = stockReport.find(x => x.icon === `${d.name}.png`); return { ...d, name: `${r.ticker} · ${r.source.split(' ')[0]}` }; });
if (stocks.length) writeFileSync(join(out, 'preview-stocks.png'), await sheet(stocks, '#17212b'));
console.log(`Drew ${drawn.length} icons and ${pages} preview pages in ${out}`);
if (stockReport.length) {
  const none = stockReport.filter(r => r.source.startsWith('none')).map(r => r.ticker);
  console.log(`Stock icons: ${stockReport.length - none.length} of ${stockReport.length} are the tokens' own (preview-stocks.png).${none.length ? ` No icon found, so Elpida's badge stays for: ${none.join(', ')}.` : ''}`);
}
