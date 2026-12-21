#!/usr/bin/env node
// Draws the first set of Elpida's Telegram custom emoji (Malik, 21 Dec 2026: "Draft them for me"): one 100×100 PNG per
// icon in apps/bots/core/icons.mjs, in the site's style: a dark rounded tile (#08090b, as the favicon) with a lime
// (#adff45) line glyph from the site's own icon set (Lucide, ISC licence: apps/web/assets/LUCIDE-LICENSE.txt). Sell,
// cancel, falls and burns are red (#f77787), warnings amber (#f5c542); networks use their logos from
// apps/web/assets/chains; home is Elpida's mark.
// --style glass (Malik, 21 Dec 2026: "make another set for me to compare with … as professional or best looking as it
// can get"): glossy gradient squircles coloured by meaning (green to act, red to sell or burn, blue for money and
// wallets, violet for tools, orange for heat and alerts) with bold white glyphs, a top light and a soft glyph shadow.
// Usage: node scripts/bot-icons-draw.mjs <output folder> [--style glass]
import { readFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import sharp from 'sharp';
import { ICON_NAMES } from '../apps/bots/core/icons.mjs';

const ROOT = new URL('../apps/web/assets/', import.meta.url);
const SPRITE = readFileSync(new URL('icons.svg', ROOT), 'utf8');
const LIME = '#adff45', RED = '#f77787', AMBER = '#f5c542', TILE = '#08090b', EDGE = '#22281d';
// Glyphs the sprite does not have, drawn the Lucide way (24×24, round strokes).
const EXTRA = {
  rocket: '<path d="M4.5 16.5c-1.5 1.26-2 5-2 5s3.74-.5 5-2c.71-.84.7-2.13-.09-2.91a2.18 2.18 0 0 0-2.91-.09z"/><path d="m12 15-3-3a22 22 0 0 1 2-3.95A12.88 12.88 0 0 1 22 2c0 2.72-.78 7.5-6 11a22.35 22.35 0 0 1-4 2z"/><path d="M9 12H4s.55-3.03 2-4c1.62-1.08 5 0 5 0"/><path d="M12 15v5s3.03-.55 4-2c1.08-1.62 0-5 0-5"/>',
  'arrow-down-right': '<path d="m7 7 10 10"/><path d="M17 7v10H7"/>',
  'arrow-down-to-line': '<path d="M12 17V3"/><path d="m6 11 6 6 6-6"/><path d="M19 21H5"/>',
  'arrow-up-from-line': '<path d="m18 9-6-6-6 6"/><path d="M12 3v14"/><path d="M5 21h14"/>',
  split: '<path d="M16 3h5v5"/><path d="M8 3H3v5"/><path d="M12 22v-8.3a4 4 0 0 0-1.172-2.872L3 3"/><path d="m15 9 6-6"/>',
  merge: '<path d="m8 6 4-4 4 4"/><path d="M12 2v10.3a4 4 0 0 1-1.172 2.872L4 22"/><path d="m20 22-5-5"/>',
  key: '<path d="M2.586 17.414A2 2 0 0 0 2 18.828V21a1 1 0 0 0 1 1h3a1 1 0 0 0 1-1v-1a1 1 0 0 1 1-1h1a1 1 0 0 0 1-1v-1a1 1 0 0 1 1-1h.172a2 2 0 0 0 1.414-.586l.814-.814a6.5 6.5 0 1 0-4-4z"/><circle cx="16.5" cy="7.5" r="1" fill="currentColor"/>',
};
/** icon name → [glyph, colour] */
const GLYPHS = {
  launch: ['rocket', LIME], buy: ['arrow-up-right', LIME], sell: ['arrow-down-right', RED], positions: ['briefcase', LIME],
  trending: ['flame', LIME], runners: ['zap', LIME], search: ['search', LIME], deposit: ['arrow-down-to-line', LIME],
  withdraw: ['arrow-up-from-line', LIME], wallets: ['wallet', LIME], split: ['split', LIME], consolidate: ['merge', LIME],
  settings: ['sliders-horizontal', LIME], docs: ['book-open', LIME], x: ['x-logo', LIME], support: ['message-circle', LIME],
  balance: ['coins', LIME], send: ['send', LIME], burn: ['flame', RED], lock: ['lock', LIME], key: ['key', LIME],
  shield: ['shield-check', LIME], chart: ['chart-line', LIME], chains: ['globe', LIME], copy: ['copy', LIME],
  refresh: ['refresh-cw', LIME], check: ['circle-check', LIME], cancel: ['x', RED], warning: ['triangle-alert', AMBER],
  clock: ['clock', LIME], up: ['trending-up', LIME], down: ['trending-down', RED], gift: ['gift', LIME],
};
const CHAINS = { base: 'base.svg', bnb: 'bnb.svg', robinhood: 'robinhood.png', ethereum: 'ethereum.png', hyperevm: 'hyperevm.svg', elysium: 'elysium.svg', solana: 'solana.svg' };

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

async function draw(name) {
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
const drawn = [];
for (const name of ICON_NAMES) { const png = await draw(name); writeFileSync(join(out, `${name}.png`), png); drawn.push({ name, png }); }
// A preview sheet on Telegram's dark and light backgrounds, with each icon's name.
const cols = 8, cell = 130, rows = Math.ceil(drawn.length / cols), w = cols * cell, h = rows * cell;
const sheet = async bg => {
  const labels = drawn.map((d, i) => `<text x="${(i % cols) * cell + cell / 2}" y="${Math.floor(i / cols) * cell + 122}" font-family="sans-serif" font-size="13" text-anchor="middle" fill="${bg === '#ffffff' ? '#333' : '#bbb'}">${d.name}</text>`).join('');
  return sharp(Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}"><rect width="100%" height="100%" fill="${bg}"/>${labels}</svg>`))
    .composite(drawn.map((d, i) => ({ input: d.png, left: (i % cols) * cell + 15, top: Math.floor(i / cols) * cell + 6 }))).png().toBuffer();
};
const [dark, light] = [await sheet('#17212b'), await sheet('#ffffff')];
await sharp({ create: { width: w, height: h * 2, channels: 4, background: '#000' } }).composite([{ input: dark, left: 0, top: 0 }, { input: light, left: 0, top: h }]).png().toFile(join(out, 'preview.png'));
console.log(`Drew ${drawn.length} icons and preview.png in ${out}`);
