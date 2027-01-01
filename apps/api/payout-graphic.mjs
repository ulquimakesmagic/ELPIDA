// The picture of a month's trader airdrop: the preview of a shared /payouts/<month> link and the file to post on X.
// Every circle is one payment, larger for a larger value and marked with its chain, laid out like the seeds of a sunflower (a few payments stand in a ring).
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';
import { assetsText, payoutHeadline, plural } from './airdrop-payouts.mjs';

const W = 1200, H = 630, SCALE = 2, MAX_CIRCLES = 600;
const here = path => fileURLToPath(new URL(path, import.meta.url));
const esc = value => String(value ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' }[c]));
const ICONS = { solana: 'solana.svg', bnb: 'bnb.svg', base: 'base.png', ethereum: 'ethereum.png', robinhood: 'robinhood.png', hyperevm: 'hyperevm.svg', elysium: 'elysium.svg', xlayer: 'xlayer.svg', ink: 'ink.svg', arbitrum: 'arbitrum-one.svg' };

// A font file given to one text picture is known to every later one in this process.
let fonts = null;
const loadFonts = () => (fonts ??= Promise.all([['Elpida Card', 'regular'], ['Elpida Card Bold', 'semibold']].map(([font, file]) =>
  sharp({ text: { text: 'e', font, fontfile: here(`./fonts/elpida-card-${file}.ttf`) } }).png().toBuffer())).catch(() => null));

const iconCache = new Map();
/** A chain's icon as a round picture of `size` (in card pixels), as a data address; null when there is none. */
async function chainIcon(network, size) {
  const file = ICONS[String(network).split('-')[0]]; if (!file) return null;
  const key = `${file}:${size}`;
  if (!iconCache.has(key)) iconCache.set(key, (async () => {
    const px = Math.round(size * SCALE), mask = Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${px}" height="${px}"><circle cx="${px / 2}" cy="${px / 2}" r="${px / 2}"/></svg>`);
    const png = await sharp(await readFile(here(`../web/assets/chains/${file}`)), { density: 300 }).resize(px, px, { fit: 'contain', background: '#00000000' }).composite([{ input: mask, blend: 'dest-in' }]).png().toBuffer();
    return `data:image/png;base64,${png.toString('base64')}`;
  })().catch(() => null));
  return iconCache.get(key);
}

/** Where each payment's circle goes: the largest in the middle, 137.5° apart, never overlapping. */
export function circles(payouts, { x = 922, y = 292, radius = 232 } = {}) {
  const value = p => p.usd ?? 0, rows = [...payouts].sort((a, b) => value(b) - value(a)).slice(0, MAX_CIRCLES);
  if (rows.length === 1) return [{ x, y, r: 118, network: rows[0].network }];
  if (rows.length < 8) {
    // A ring: each circle as large as its neighbours and the edge allow.
    const s = Math.sin(Math.PI / rows.length), d = radius / (1 + s), most = Math.min(radius - d, 104), top = value(rows[0]);
    return rows.map((p, i) => { const a = -Math.PI / 2 + i * 2 * Math.PI / rows.length; return { x: x + Math.cos(a) * d, y: y + Math.sin(a) * d, r: most * 0.92 * (top > 0 ? Math.max(0.2, Math.sqrt(value(p) / top)) : 1), network: p.network }; });
  }
  const step = radius / (Math.sqrt(rows.length) + 0.65), biggest = value(rows[0]);
  return rows.map((p, i) => {
    const d = step * Math.sqrt(i + 0.5), a = i * 2.399963;
    return { x: x + Math.cos(a) * d, y: y + Math.sin(a) * d, r: step * 0.66 * (biggest > 0 ? Math.max(0.2, Math.sqrt(value(p) / biggest)) : 1), network: p.network };
  });
}

/** `month`: one of payoutReport's months; `payouts`: that month's payments; `origin`: the site's address. PNG, 2400 × 1260. */
export async function payoutGraphic({ month, payouts, origin }) {
  await loadFonts();
  const test = payouts.some(p => !p.mainnet), paid = month.chains.filter(c => c.payments), shown = paid.length > 6 ? paid.slice(0, 5) : paid;
  const headline = payoutHeadline(month), big = Math.min(148, Math.floor(1020 / Math.max(1, headline.length)));
  const seeds = circles(payouts), wordmark = await readFile(here('../web/assets/brand/elpida-wordmark-dark.svg'));
  const body = [];
  for (const [i, c] of seeds.entries()) {
    const at = `cx="${c.x.toFixed(1)}" cy="${c.y.toFixed(1)}"`;
    body.push(`<circle ${at} r="${c.r.toFixed(1)}" fill="${c.r < 20 ? '#8fd53a' : 'url(#seed)'}" stroke="#d4ff8a" stroke-opacity=".55" stroke-width="${Math.min(1.5, c.r / 12).toFixed(2)}" opacity="${(1 - 0.45 * i / seeds.length).toFixed(2)}"/>`);
    const wide = Math.round(c.r * 0.92), icon = c.r >= 20 ? await chainIcon(c.network, wide) : null;
    if (icon) body.push(`<image href="${icon}" x="${(c.x - wide / 2).toFixed(1)}" y="${(c.y - wide / 2).toFixed(1)}" width="${wide}" height="${wide}"/>`);
  }
  const perRow = shown.length > 3 ? 2 : 1, rowHeight = 40, top = Math.round(222 + big * 0.71 + 120), size = perRow === 1 ? 23 : 20;
  for (const [i, c] of shown.entries()) {
    const x = 66 + (i % perRow) * 262, y = top + Math.floor(i / perRow) * rowHeight, icon = await chainIcon(c.network, 28);
    if (icon) body.push(`<image href="${icon}" x="${x}" y="${y - 21}" width="28" height="28"/>`);
    body.push(`<text x="${x + 40}" y="${y}" font-size="${size}" fill="#f2f1ed">${esc(c.name)}<tspan dx="10" fill="#9aa191">${esc(perRow === 1 ? assetsText(c.assets) : plural(c.wallets, 'trader'))}</tspan></text>`);
  }
  if (shown.length < paid.length) body.push(`<text x="${66 + (shown.length % perRow) * 262}" y="${top + Math.floor(shown.length / perRow) * rowHeight}" font-size="${size}" fill="#9aa191">and ${paid.length - shown.length} more chains</text>`);
  const caption = payouts.length > MAX_CIRCLES ? `The ${MAX_CIRCLES} largest payments, larger for more` : payouts.length === 1 ? 'One payment' : 'Each circle is one payment, larger for more';
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${W * SCALE}" height="${H * SCALE}" viewBox="0 0 ${W} ${H}">
    <defs><linearGradient id="bg" x2="1" y2="1"><stop stop-color="#1b2415"/><stop offset=".62" stop-color="#0b0d0b"/><stop offset="1" stop-color="#08090b"/></linearGradient>
      <radialGradient id="glow"><stop stop-color="#adff45" stop-opacity=".2"/><stop offset="1" stop-color="#adff45" stop-opacity="0"/></radialGradient>
      <radialGradient id="seed" cx=".35" cy=".3" r=".9"><stop stop-color="#3d5a1c"/><stop offset="1" stop-color="#172010"/></radialGradient></defs>
    <rect width="${W}" height="${H}" fill="url(#bg)"/><circle cx="922" cy="292" r="330" fill="url(#glow)"/>
    <g fill="none" stroke="#adff45">${Array.from({ length: 9 }, (_, i) => `<ellipse cx="922" cy="292" rx="${246 + i * 5}" ry="${236 + i * 2}" transform="rotate(${i * 20} 922 292)" opacity="${(0.2 - i * 0.017).toFixed(3)}"/>`).join('')}</g>
    <g font-family="Elpida Card, Geist, Arial, DejaVu Sans, sans-serif">
      <text x="66" y="196" font-family="Elpida Card Bold, Geist, Arial, DejaVu Sans, sans-serif" font-size="25" fill="#b8ff5c">${test ? 'Test only, no value. ' : ''}Trader airdrop, ${esc(month.label)}</text>
      <text x="60" y="${222 + big * 0.71}" font-family="Elpida Card Bold, Geist, Arial, DejaVu Sans, sans-serif" font-size="${big}" letter-spacing="${(-big * 0.045).toFixed(1)}" fill="#f2f1ed">${esc(headline)}</text>
      <text x="66" y="${222 + big * 0.71 + 62}" font-size="30" fill="#c9c8c2">paid to ${plural(month.wallets, 'trader')}</text>
      ${body.join('\n')}
      <text x="66" y="574" font-size="20" fill="#9aa191">${esc(new URL(origin).host)}/payouts/${esc(month.month)}</text>
      <text x="922" y="574" text-anchor="middle" font-size="18" fill="#9aa191">${caption}</text>
    </g></svg>`;
  const logo = await sharp(wordmark, { density: 300 }).resize({ height: 46 * SCALE }).png().toBuffer();
  return sharp(Buffer.from(svg)).composite([{ input: logo, left: 64 * SCALE, top: 62 * SCALE }]).png().toBuffer();
}
