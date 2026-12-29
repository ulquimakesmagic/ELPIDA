// Elpida PnL share cards, version 2 (Malik, 21 Dec 2026: "new designs for the bot, much much more better 4k designs …
// capable of making pnl unto short videos … both live site and bot"). One scene for the site and the bot: this module is
// pure (no DOM, no Node APIs). It returns the artwork as SVG and the card's text and figures as drawing operations, which
// the bot turns into SVG for sharp (apps/bots/core/pnl-card.mjs) and the site draws on a canvas (pnl-share.mjs).
// The artwork is Elpida's own, drawn from code: lanterns, aurora, dawn, nebula, tide, neon city, bloom, crystal, and
// since 26 Dec 2026 candles, comet, summit, fireflies, dunes and gold.
// The big figure uses Elpida's own line numerals (GLYPHS), so it looks the same on every server and browser.

// Adding an artwork: one row here (key: lower-case letters, name of at most 12 characters, accent: a light colour that
// reads on dark) and one ART function of the same key, (W, H, P, r) => SVG markup, drawn in design units for landscape
// (1920 × 1080) and portrait (P true, 1080 × 1920). Use r() for randomness, never Math.random, so every render matches.
// Give gradients short ids and use no text or outside images. Fade with gradients, not blur filters: one wide blur takes
// the server about 10 seconds at 4K. A finished artwork should take under 4 (time it with sharp, as pnl-card.mjs does).
// The card's text covers the left 60% in landscape and everything below 40% of the height in portrait, under a dark
// shade: put the subject on the right (x near .72 W), or in the top 40% in portrait. H and W include a video's bleed.
export const SCENE_THEMES = Object.freeze([
  { key: 'lantern', name: 'Lanterns', accent: '#ffb547' },
  { key: 'aurora', name: 'Aurora', accent: '#4dffc3' },
  { key: 'dawn', name: 'Dawn', accent: '#ff8a4c' },
  { key: 'nebula', name: 'Nebula', accent: '#c77dff' },
  { key: 'tide', name: 'Tide', accent: '#6ad7ff' },
  { key: 'city', name: 'Neon city', accent: '#ff4fd8' },
  { key: 'bloom', name: 'Bloom', accent: '#ff86b0' },
  { key: 'crystal', name: 'Crystal', accent: '#8ab4ff' },
  // 26 Dec 2026: "add more 4k pnl card templates".
  { key: 'candles', name: 'Candles', accent: '#3dffa2' },
  { key: 'comet', name: 'Comet', accent: '#7fe7ff' },
  { key: 'summit', name: 'Summit', accent: '#ffd166' },
  { key: 'fireflies', name: 'Fireflies', accent: '#d4ff5a' },
  { key: 'dunes', name: 'Dunes', accent: '#ffb26b' },
  { key: 'gold', name: 'Gold', accent: '#f5c542' },
]);
export const themeOf = key => SCENE_THEMES.find(t => t.key === key) ?? SCENE_THEMES[0];
export const nextTheme = (key, step = 1) => SCENE_THEMES[(SCENE_THEMES.indexOf(themeOf(key)) + step + SCENE_THEMES.length) % SCENE_THEMES.length].key;

export const GAIN = '#3dffa2', LOSS = '#ff4d6d', INK = '#ffffff';
export const FONT = "Inter, 'Bricolage Grotesque', 'IBM Plex Sans', 'DejaVu Sans', Arial, sans-serif";
/** The design space: every operation is in these units, and a renderer scales it to the output size. */
export const designSize = portrait => (portrait ? { W: 1080, H: 1920 } : { W: 1920, H: 1080 });
/** Output pixels for an edge (3840 = 4K): landscape 3840 × 2160, portrait 2160 × 3840. */
export function sceneSize(portrait, edge = 3840) {
  const long = Math.round(edge), short = Math.round(edge * 9 / 16);
  return portrait ? { width: short, height: long } : { width: long, height: short };
}
/** Settings a user can change, with defaults. */
export const DEFAULT_LOOK = Object.freeze({ theme: 'lantern', glow: true, overlay: true, portrait: false, name: true });
export function lookOf(v = {}) {
  const o = v && typeof v === 'object' ? v : {};
  return { theme: themeOf(o.theme).key, glow: o.glow !== false, overlay: o.overlay !== false, portrait: o.portrait === true, name: o.name !== false };
}
/** Video length in seconds and frames per second. */
export const VIDEO = Object.freeze({ seconds: 6, fps: 30 });

/** Network icon files in apps/web/assets/chains, by the first part of a network key (base-mainnet → base). */
export const CHAIN_ICON_FILES = Object.freeze({ base: 'base.svg', bnb: 'bnb.svg', ethereum: 'ethereum.png', hyperevm: 'hyperevm.svg', robinhood: 'robinhood.png', elysium: 'elysium.svg', solana: 'solana.svg', arbitrum: 'arbitrum-one.svg' });
export const chainIconFile = key => CHAIN_ICON_FILES[String(key ?? '').split('-')[0]] ?? null;

/* ---------- numbers ---------- */

const group3 = s => s.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
/** Dollars for the card: "$12,345", "$1,234.56", "$123.4K", "$1.23M", "$0.004521". signed adds + or -. */
export function formatUsd(n, signed = false) {
  if (n == null || !Number.isFinite(Number(n))) return '—';
  const v = Number(n), a = Math.abs(v), sign = signed ? (v > 0 ? '+' : v < 0 ? '-' : '') : v < 0 ? '-' : '';
  let body;
  // Each unit starts where the one below would round up to 1000 of itself: $1.00M, never $1000.0K.
  if (a >= 999_995_000) body = `${(a / 1e9).toFixed(2)}B`;
  else if (a >= 999_950) body = `${(a / 1e6).toFixed(2)}M`;
  else if (a >= 1e5) body = `${(a / 1e3).toFixed(1)}K`;
  else if (a >= 1e3) body = group3(a.toFixed(0));
  else if (a >= 1 || a === 0) body = a.toFixed(2);
  else body = a.toPrecision(3).replace(/0+$/, '');
  return `${sign}$${body}`;
}
export function formatPct(n) {
  if (n == null || !Number.isFinite(Number(n))) return '—';
  const v = Number(n), a = Math.abs(v), sign = v > 0 ? '+' : v < 0 ? '-' : '';
  const body = a >= 1e4 ? `${(a / 1e3).toFixed(1)}K` : a >= 1000 ? group3(a.toFixed(0)) : a.toFixed(a >= 100 ? 1 : 2);
  return `${sign}${body}%`;
}

/* ---------- Elpida line numerals ---------- */

// Centre lines on a 100-unit-high cell, drawn with round caps and joins. Advance is the cell width.
const circle = (x, y, rx, ry = rx) => `M${x - rx} ${y} a${rx} ${ry} 0 1 0 ${2 * rx} 0 a${rx} ${ry} 0 1 0 ${-2 * rx} 0`;
export const GLYPHS = Object.freeze({
  0: ['M10 30 Q10 8 30 8 Q50 8 50 30 V70 Q50 92 30 92 Q10 92 10 70 Z', 60],
  1: ['M17 25 L33 8 V92', 52],
  2: ['M11 28 Q11 8 30 8 Q50 8 50 28 Q50 44 36 57 L11 92 H51', 60],
  3: ['M11 16 Q19 8 30 8 Q49 8 49 27 Q49 47 29 47 Q50 47 50 69 Q50 92 29 92 Q17 92 10 84', 60],
  4: ['M41 92 V8 L9 64 H53', 60],
  5: ['M48 8 H15 L12 45 Q20 39 30 39 Q50 39 50 65 Q50 92 29 92 Q17 92 10 84', 60],
  6: ['M46 15 Q39 8 30 8 Q10 8 10 38 V70 Q10 92 30 92 Q50 92 50 70 Q50 48 30 48 Q10 48 10 63', 60],
  7: ['M10 8 H50 L23 92', 60],
  8: ['M30 47 Q12 47 12 27.5 Q12 8 30 8 Q48 8 48 27.5 Q48 47 30 47 Q10 47 10 69.5 Q10 92 30 92 Q50 92 50 69.5 Q50 47 30 47 Z', 60],
  9: ['M14 85 Q21 92 30 92 Q50 92 50 62 V30 Q50 8 30 8 Q10 8 10 30 Q10 52 30 52 Q50 52 50 37', 60],
  '.': ['M11 90 L11 90.01', 22],
  ',': ['M12 88 L7 101', 22],
  '$': ['M47 21 Q41 11 30 11 Q13 11 13 28 Q13 45 30 48 Q48 51 48 70 Q48 89 30 89 Q16 89 11 79 M30 1 V99', 60],
  '%': [`M47 8 L13 92 ${circle(18, 23, 9, 13)} ${circle(42, 77, 9, 13)}`, 62],
  '+': ['M30 28 V72 M8 50 H52', 60],
  '-': ['M10 50 H50', 60],
  K: ['M11 8 V92 M49 8 L11 57 M25 42 L51 92', 60],
  M: ['M8 92 V8 L30 58 L52 8 V92', 62],
  B: ['M11 8 V92 H32 Q51 92 51 70 Q51 48 30 48 H11 M11 8 H28 Q46 8 46 28 Q46 48 28 48', 60],
  ' ': ['', 26],
});
/** How wide a numeral string is at 100 units high. */
export const glyphWidth = text => [...String(text)].reduce((w, c) => w + (GLYPHS[c === '−' ? '-' : c]?.[1] ?? 40), 0);
/** The glyphs of a string placed at x (left, centre or right), y (top), height h: [{ d, x, y, k }] with k the scale. */
export function glyphRun(text, x, y, h, align = 'start') {
  const k = h / 100, width = glyphWidth(text) * k;
  let cx = align === 'middle' ? x - width / 2 : align === 'end' ? x - width : x;
  const out = [];
  for (const ch of String(text)) {
    const g = GLYPHS[ch === '−' ? '-' : ch]; if (!g) { cx += 40 * k; continue; }
    if (g[0]) out.push({ d: g[0], x: cx, y, k });
    cx += g[1] * k;
  }
  return { glyphs: out, width };
}

/* ---------- artwork ---------- */

const EMBLEM_PATH = 'M0 -1 C.12 -.3 .3 -.12 1 0 C.3 .12 .12 .3 0 1 C-.12 .3 -.3 .12 -1 0 C-.3 -.12 -.12 -.3 0 -1 Z';
function rng(seed) { let a = seed >>> 0; return () => { a = (a + 0x6D2B79F5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
const f1 = n => Math.round(n * 10) / 10;
const stars = (r, W, H, n, maxY = 1, color = '#ffffff') => Array.from({ length: n }, () => {
  const x = r() * W, y = r() * H * maxY, s = r() ** 3 * 2.4 + .5;
  return `<circle cx="${f1(x)}" cy="${f1(y)}" r="${f1(s)}" fill="${color}" opacity="${(.25 + r() * .75).toFixed(2)}"/>`;
}).join('');
/** A ridge line across the width: a filled silhouette from y0 with gentle peaks. */
function ridge(r, W, H, y0, amp, fill, steps = 48) {
  const a = r() * 6, b = r() * 6, c = r() * 6;
  let d = `M0 ${H} L0 ${f1(y0)}`;
  for (let i = 0; i <= steps; i++) {
    const x = W * i / steps, u = i / steps * Math.PI * 2;
    d += ` L${f1(x)} ${f1(y0 - amp * (.55 * Math.sin(u * 1.3 + a) + .3 * Math.sin(u * 3.1 + b) + .15 * Math.sin(u * 7.7 + c)))}`;
  }
  return `<path d="${d} L${W} ${H} Z" fill="${fill}"/>`;
}
const radial = (id, stops) => `<radialGradient id="${id}">${stops.map(([o, c, a = 1]) => `<stop offset="${o}" stop-color="${c}" stop-opacity="${a}"/>`).join('')}</radialGradient>`;
const linear = (id, stops, x2 = 0, y2 = 1) => `<linearGradient id="${id}" x1="0" y1="0" x2="${x2}" y2="${y2}">${stops.map(([o, c, a = 1]) => `<stop offset="${o}" stop-color="${c}" stop-opacity="${a}"/>`).join('')}</linearGradient>`;
const blur = (id, s) => `<filter id="${id}" x="-50%" y="-50%" width="200%" height="200%"><feGaussianBlur stdDeviation="${s}"/></filter>`;

const ART = {
  lantern(W, H, P, r) {
    const fx = P ? W * .5 : W * .74, fy = P ? H * .2 : H * .3;
    const lanterns = Array.from({ length: P ? 16 : 22 }, (_, i) => {
      const depth = r(), s = 14 + depth * 40, x = P ? r() * W : W * .38 + r() * W * .62, y = (P ? .03 + r() * .5 : .04 + r() * .66) * H;
      return `<g opacity="${(.45 + depth * .55).toFixed(2)}"><circle cx="${f1(x)}" cy="${f1(y + s * .5)}" r="${f1(s * 2.6)}" fill="url(#lg)"/>` +
        `<path d="M${f1(x - s * .5)} ${f1(y)} L${f1(x + s * .5)} ${f1(y)} L${f1(x + s * .38)} ${f1(y + s * 1.25)} L${f1(x - s * .38)} ${f1(y + s * 1.25)} Z" fill="url(#lb)"/>` +
        `<rect x="${f1(x - s * .2)}" y="${f1(y + s * 1.2)}" width="${f1(s * .4)}" height="${f1(s * .14)}" rx="${f1(s * .07)}" fill="#ffe3a3"/></g>`;
    }).join('');
    return `<defs>${linear('sky', [[0, '#070a1f'], [.55, '#1b1140'], [1, '#4a1d3f']])}${radial('lg', [[0, '#ffbf5a', .55], [1, '#ff8a2a', 0]])}${linear('lb', [[0, '#fff1c1'], [.5, '#ffb247'], [1, '#e0602a']])}${radial('moon', [[0, '#fff4d6', .9], [.12, '#ffe2a8', .5], [1, '#ffcf7a', 0]])}</defs>
<rect width="${W}" height="${H}" fill="url(#sky)"/>${stars(r, W, H, 220, .7)}<circle cx="${f1(fx)}" cy="${f1(fy)}" r="${f1(Math.min(W, H) * .5)}" fill="url(#moon)"/>
${ridge(r, W, H, H * .8, H * .05, '#25143a')}${lanterns}${ridge(r, W, H, H * .88, H * .04, '#160c26')}${ridge(r, W, H, H * .95, H * .03, '#0b0616')}`;
  },
  aurora(W, H, P, r) {
    const ribbons = [['#4dffc3', '#29b6ff'], ['#7cff6b', '#3dffa2'], ['#b77dff', '#4dd8ff']].map(([a, b], i) => {
      const y = H * (P ? .14 + i * .1 : .2 + i * .09), amp = H * (.06 + r() * .05), top = [], bottom = [], n = 28;
      for (let k = 0; k <= 24; k++) top.push([W * (k / 20 - .1), y + amp * Math.sin(k / 24 * Math.PI * 2.2 + i + r() * .2)]);
      for (let k = 24; k >= 0; k--) bottom.push([W * (k / 20 - .1), y + H * .22 + amp * .6 * Math.sin(k / 24 * Math.PI * 2.2 + i + 1)]);
      // Soft edges from many faint ribbons, each a little narrower than the last (a wide blur takes 10 seconds at 4K).
      const ribbon = q => `M${[...top.map(([x, v]) => [x, v + H * (q * .15 - .03)]), ...bottom.map(([x, v]) => [x, v + H * (.03 - q * .13)])].map(([x, v]) => `${f1(x)} ${f1(v)}`).join(' L')} Z`;
      return `${linear(`ar${i}`, [[0, a], [.45, a], [1, b]])}${Array.from({ length: n }, (_, q) => `<path d="${ribbon(q / n)}" fill="url(#ar${i})" fill-opacity="${(.018 + .02 * (1 - q / n)).toFixed(3)}"/>`).join('')}`;
    }).join('');
    return `<defs>${linear('sky', [[0, '#01060f'], [.6, '#041b2c'], [1, '#08324a']])}</defs>
<rect width="${W}" height="${H}" fill="url(#sky)"/>${stars(r, W, H, 260, .75)}${ribbons}
${ridge(r, W, H, H * .84, H * .07, '#03141f')}${ridge(r, W, H, H * .93, H * .04, '#010a11')}`;
  },
  dawn(W, H, P, r) {
    const cx = P ? W * .5 : W * .72, cy = H * (P ? .4 : .66), R = Math.min(W, H) * (P ? .36 : .3);
    const rays = Array.from({ length: 18 }, (_, i) => { const a = Math.PI + Math.PI * i / 17; return `<path d="M${f1(cx)} ${f1(cy)} L${f1(cx + Math.cos(a - .03) * W)} ${f1(cy + Math.sin(a - .03) * W)} L${f1(cx + Math.cos(a + .03) * W)} ${f1(cy + Math.sin(a + .03) * W)} Z" fill="#ffd9a0" opacity="${(.03 + r() * .05).toFixed(3)}"/>`; }).join('');
    return `<defs>${linear('sky', [[0, '#12072a'], [.45, '#5a1a52'], [.78, '#e0573f'], [1, '#ffc27a']])}${linear('sun', [[0, '#fff2c4'], [1, '#ff8a4c']])}${radial('halo', [[0, '#ffcf8a', .7], [1, '#ff6a3d', 0]])}</defs>
<rect width="${W}" height="${H}" fill="url(#sky)"/>${stars(r, W, H, 90, .3)}${rays}<circle cx="${f1(cx)}" cy="${f1(cy)}" r="${f1(R * 2.4)}" fill="url(#halo)"/><circle cx="${f1(cx)}" cy="${f1(cy)}" r="${f1(R)}" fill="url(#sun)"/>
${ridge(r, W, H, cy + R * .25, H * .06, '#7a2a55')}${ridge(r, W, H, cy + R * .5, H * .07, '#4a1846')}${ridge(r, W, H, H * .9, H * .05, '#240b2c')}`;
  },
  nebula(W, H, P, r) {
    const fx = P ? W * .55 : W * .72, fy = P ? H * .24 : H * .42, R = Math.min(W, H);
    const blobs = [['#c77dff', .62], ['#3a7bff', .5], ['#ff4fa3', .4], ['#29e0ff', .35]].map(([c, s], i) =>
      `<circle cx="${f1(fx + (r() - .5) * R * .9)}" cy="${f1(fy + (r() - .5) * R * .7)}" r="${f1(R * s * (.6 + r() * .4) + R * .2)}" fill="url(#nb${i})" opacity="${(.28 + i * .04).toFixed(2)}"/>${radial(`nb${i}`, [[0, c], [.4, c, .96], [.58, c, .74], [.72, c, .4], [.86, c, .12], [1, c, 0]])}`).join('');
    const px = fx + R * .12, py = fy + R * .02, pr = R * .13;
    return `<defs>${radial('bg', [[0, '#120a2a'], [1, '#02020a']])}${linear('pl', [[0, '#ffd1f2'], [.5, '#a35cff'], [1, '#2b1460']], 1, 1)}</defs>
<rect width="${W}" height="${H}" fill="url(#bg)"/>${blobs}${stars(r, W, H, 420)}
<ellipse cx="${f1(px)}" cy="${f1(py)}" rx="${f1(pr * 2.1)}" ry="${f1(pr * .45)}" fill="none" stroke="#e6c8ff" stroke-width="${f1(pr * .06)}" opacity=".55" transform="rotate(-18 ${f1(px)} ${f1(py)})"/>
<circle cx="${f1(px)}" cy="${f1(py)}" r="${f1(pr)}" fill="url(#pl)"/>`;
  },
  tide(W, H, P, r) {
    const sea = H * (P ? .46 : .6), mx = P ? W * .5 : W * .72, my = sea - H * (P ? .2 : .32);
    const waves = Array.from({ length: 34 }, (_, i) => {
      const y = sea + (H - sea) * (i / 34) ** 1.4, amp = 2 + i * .5; let d = `M0 ${f1(y)}`;
      for (let k = 0; k <= 40; k++) d += ` L${f1(W * k / 40)} ${f1(y + amp * Math.sin(k * .9 + i * 1.7))}`;
      return `<path d="${d}" fill="none" stroke="#6ad7ff" stroke-width="${f1(1 + i * .06)}" opacity="${(.08 + .25 * (1 - i / 34)).toFixed(2)}"/>`;
    }).join('');
    const glints = Array.from({ length: 60 }, () => { const y = sea + r() * (H - sea), w = 10 + r() * 60 * (1 + (y - sea) / H * 2); return `<rect x="${f1(mx - w / 2 + (r() - .5) * 80)}" y="${f1(y)}" width="${f1(w)}" height="2.4" rx="1.2" fill="#dff6ff" opacity="${(.2 + r() * .6).toFixed(2)}"/>`; }).join('');
    return `<defs>${linear('sky', [[0, '#02051a'], [1, '#0d2c55']])}${linear('sea', [[0, '#06264a'], [1, '#010814']])}${radial('mh', [[0, '#e8f7ff', .8], [.1, '#aee6ff', .4], [1, '#4aa8ff', 0]])}</defs>
<rect width="${W}" height="${H}" fill="url(#sky)"/>${stars(r, W, H, 200, P ? .45 : .58)}<circle cx="${f1(mx)}" cy="${f1(my)}" r="${f1(Math.min(W, H) * .42)}" fill="url(#mh)"/><circle cx="${f1(mx)}" cy="${f1(my)}" r="${f1(Math.min(W, H) * .07)}" fill="#f2fbff"/>
<rect y="${f1(sea)}" width="${W}" height="${f1(H - sea)}" fill="url(#sea)"/>${waves}${glints}`;
  },
  city(W, H, P, r) {
    const hz = H * (P ? .5 : .62), vx = P ? W * .5 : W * .7;
    let grid = '';
    for (let i = -14; i <= 14; i++) grid += `<line x1="${f1(vx + i * W * .012)}" y1="${f1(hz)}" x2="${f1(vx + i * W * .16)}" y2="${H}" stroke="#ff4fd8" stroke-width="2" opacity=".5"/>`;
    for (let k = 1; k <= 16; k++) { const y = hz + (H - hz) * (k / 16) ** 2.2; grid += `<line x1="0" y1="${f1(y)}" x2="${W}" y2="${f1(y)}" stroke="#ff4fd8" stroke-width="${f1(1 + k * .15)}" opacity="${(.25 + k * .03).toFixed(2)}"/>`; }
    let towers = '', x = 0;
    while (x < W) {
      const w = 40 + r() * 90, h = H * (.08 + r() ** 2 * (P ? .3 : .38)), near = Math.abs(x - vx) / W;
      towers += `<rect x="${f1(x)}" y="${f1(hz - h)}" width="${f1(w)}" height="${f1(h)}" fill="#14072a"/>`;
      for (let wy = hz - h + 12; wy < hz - 10; wy += 18) for (let wx = x + 8; wx < x + w - 10; wx += 16) if (r() < .32 - near * .1) towers += `<rect x="${f1(wx)}" y="${f1(wy)}" width="7" height="9" fill="${r() < .5 ? '#ffd36e' : '#6ae4ff'}" opacity="${(.5 + r() * .5).toFixed(2)}"/>`;
      x += w + 6;
    }
    return `<defs>${linear('sky', [[0, '#05010d'], [.7, '#2a0748'], [1, '#5c0d63']])}${linear('floor', [[0, '#2a0236'], [1, '#05000a']])}${radial('hg', [[0, '#ff4fd8', .55], [1, '#ff4fd8', 0]])}</defs>
<rect width="${W}" height="${H}" fill="url(#sky)"/>${stars(r, W, H, 140, .5)}<ellipse cx="${f1(vx)}" cy="${f1(hz)}" rx="${f1(W * .6)}" ry="${f1(H * .22)}" fill="url(#hg)"/>${towers}
<rect y="${f1(hz)}" width="${W}" height="${f1(H - hz)}" fill="url(#floor)"/>${grid}<line x1="0" y1="${f1(hz)}" x2="${W}" y2="${f1(hz)}" stroke="#ffb3f0" stroke-width="3"/>`;
  },
  bloom(W, H, P, r) {
    const cx = P ? W * .5 : W * .74, cy = P ? H * .26 : H * .48, R = Math.min(W, H) * (P ? .44 : .42);
    let petals = '';
    for (const [ring, n, len, wid, op] of [[0, 12, 1, .32, .55], [1, 12, .78, .26, .7], [2, 10, .55, .2, .85], [3, 8, .32, .14, 1]]) {
      for (let i = 0; i < n; i++) {
        const a = 360 * i / n + ring * 15;
        petals += `<ellipse cx="${f1(cx)}" cy="${f1(cy - R * len / 2)}" rx="${f1(R * wid / 2)}" ry="${f1(R * len / 2)}" fill="url(#pt${ring})" opacity="${op}" transform="rotate(${a} ${f1(cx)} ${f1(cy)})"/>`;
      }
    }
    const rings = [1.15, 1.32, 1.5].map((k, i) => `<circle cx="${f1(cx)}" cy="${f1(cy)}" r="${f1(R * k)}" fill="none" stroke="#ffc6dc" stroke-width="2" stroke-dasharray="${2 + i * 3} ${10 + i * 6}" opacity="${.35 - i * .08}"/>`).join('');
    return `<defs>${radial('bg', [[0, '#2a0f2a'], [1, '#07040c']])}${[['#ff86b0', '#7a1f5c'], ['#ffb38a', '#a33a5c'], ['#ffd38a', '#d0577a'], ['#fff1c7', '#ff9a6b']].map(([a, b], i) => linear(`pt${i}`, [[0, a], [1, b]])).join('')}${radial('core', [[0, '#fff6d8'], [1, '#ffb347', 0]])}</defs>
<rect width="${W}" height="${H}" fill="url(#bg)"/>${stars(r, W, H, 120)}${rings}${petals}<circle cx="${f1(cx)}" cy="${f1(cy)}" r="${f1(R * .2)}" fill="url(#core)"/>`;
  },
  crystal(W, H, P, r) {
    const fx = P ? W * .5 : W * .72, fy = P ? H * .26 : H * .46, R = Math.min(W, H) * .55;
    const colors = ['#8ab4ff', '#b48aff', '#6af0ff', '#ffffff'];
    const shards = Array.from({ length: 34 }, () => {
      const a = r() * Math.PI * 2, d = R * r() ** .7, x = fx + Math.cos(a) * d, y = fy + Math.sin(a) * d * .8, s = R * (.08 + r() * .22), t = r() * Math.PI * 2;
      const p = [0, 1, 2].map(k => `${f1(x + Math.cos(t + k * 2.1 + r() * .5) * s)} ${f1(y + Math.sin(t + k * 2.1 + r() * .5) * s * 1.4)}`).join(' L');
      return `<path d="M${p} Z" fill="${colors[Math.floor(r() * 4)]}" opacity="${(.06 + r() * .22).toFixed(2)}" stroke="#dfe9ff" stroke-opacity=".35" stroke-width="1.2"/>`;
    }).join('');
    return `<defs>${radial('bg', [[0, '#16204a'], [1, '#03040d']])}${radial('core', [[0, '#cfe0ff', .6], [1, '#5a7dff', 0]])}</defs>
<rect width="${W}" height="${H}" fill="url(#bg)"/>${stars(r, W, H, 180)}<circle cx="${f1(fx)}" cy="${f1(fy)}" r="${f1(R * .8)}" fill="url(#core)"/>${shards}`;
  },
  // Six more artworks (Malik, 26 Dec 2026: "add more 4k pnl card templates"), drawn from code like the first eight:
  // a glowing candle chart, a comet, a summit at sunrise, fireflies in a forest, dunes under the moon, and gold coins.
  candles(W, H, P, r) {
    const x0 = P ? W * .08 : W * .57, x1 = P ? W * .92 : W * .95, yTop = P ? H * .13 : H * .22, yBot = P ? H * .37 : H * .84;
    const n = P ? 22 : 24, step = (x1 - x0) / n, bw = step * .56;
    let grid = '', candles = '', line = '', price = yBot - (yBot - yTop) * .08;
    for (let i = 0; i <= 6; i++) { const y = yTop + (yBot - yTop) * i / 6; grid += `<line x1="${f1(x0 - step)}" y1="${f1(y)}" x2="${f1(x1 + step)}" y2="${f1(y)}" stroke="#3dffa2" stroke-width="1.4" opacity=".08"/>`; }
    for (let i = 0; i <= n; i += 3) grid += `<line x1="${f1(x0 + i * step)}" y1="${f1(yTop - 20)}" x2="${f1(x0 + i * step)}" y2="${f1(yBot + 20)}" stroke="#3dffa2" stroke-width="1.4" opacity=".05"/>`;
    for (let i = 0; i < n; i++) {
      const trend = (yBot - yTop) * .86 / n, up = r() < .72, move = trend * (.6 + r() * 1.6) * (up ? 1 : -.7);
      const open = price, close = Math.min(yBot - 4, Math.max(yTop + 4, price - move));
      const hi = Math.min(open, close) - r() * trend * 1.4 - 4, lo = Math.max(open, close) + r() * trend * 1.2 + 4;
      const x = x0 + i * step + step / 2, c = close < open ? '#3dffa2' : '#ff4d6d', depth = .45 + .55 * i / n;
      candles += `<g opacity="${depth.toFixed(2)}"><line x1="${f1(x)}" y1="${f1(hi)}" x2="${f1(x)}" y2="${f1(lo)}" stroke="${c}" stroke-width="3"/>` +
        `<rect x="${f1(x - bw / 2)}" y="${f1(Math.min(open, close))}" width="${f1(bw)}" height="${f1(Math.max(4, Math.abs(close - open)))}" rx="3" fill="${c}"/></g>`;
      line += `${i ? ' L' : 'M'}${f1(x)} ${f1(close)}`;
      price = close;
    }
    return `<defs>${radial('bg', [[0, '#062a1c'], [1, '#010604']])}${blur('cg', Math.min(W, H) * .012)}${radial('pk', [[0, '#3dffa2', .35], [1, '#3dffa2', 0]])}</defs>
<rect width="${W}" height="${H}" fill="url(#bg)"/>${stars(r, W, H, 90, 1, '#bfffe0')}${grid}<circle cx="${f1(x1 - step * 2)}" cy="${f1(price)}" r="${f1(Math.min(W, H) * .32)}" fill="url(#pk)"/>
<g filter="url(#cg)" opacity=".9">${candles}</g>${candles}<path d="${line}" fill="none" stroke="#c9ffe6" stroke-width="3" stroke-linejoin="round" opacity=".55"/>
<circle cx="${f1(x0 + (n - .5) * step)}" cy="${f1(price)}" r="10" fill="#eafff4"/><circle cx="${f1(x0 + (n - .5) * step)}" cy="${f1(price)}" r="26" fill="none" stroke="#3dffa2" stroke-width="3" opacity=".7"/>`;
  },
  comet(W, H, P, r) {
    // The head low in the open side of the card, its tail streaming up and away past the top right corner.
    const hx = P ? W * .4 : W * .66, hy = P ? H * .34 : H * .58, ang = P ? -1.05 : -.55, len = Math.max(W, H) * (P ? .6 : .7);
    const tx = hx + Math.cos(ang) * len, ty = hy + Math.sin(ang) * len;
    const nx = -Math.sin(ang), ny = Math.cos(ang), wide = Math.min(W, H) * .07;
    const tail = `M${f1(hx + nx * 14)} ${f1(hy + ny * 14)} L${f1(tx + nx * wide)} ${f1(ty + ny * wide)} L${f1(tx - nx * wide)} ${f1(ty - ny * wide)} L${f1(hx - nx * 14)} ${f1(hy - ny * 14)} Z`;
    const dust = Array.from({ length: 70 }, () => { const k = r(), s = (r() - .5) * wide * 2 * k; return `<circle cx="${f1(hx + (tx - hx) * k + nx * s)}" cy="${f1(hy + (ty - hy) * k + ny * s)}" r="${f1(1 + r() * 3)}" fill="#bff3ff" opacity="${(.15 + (1 - k) * .6).toFixed(2)}"/>`; }).join('');
    const pr = W * (P ? 1.4 : 1.1), py = H + pr * (P ? .82 : .86);
    return `<defs>${linear('sky', [[0, '#030418'], [.6, '#0d1240'], [1, '#1b1b5a']])}<linearGradient id="tl" gradientUnits="userSpaceOnUse" x1="${f1(hx)}" y1="${f1(hy)}" x2="${f1(hx + (tx - hx) * .8)}" y2="${f1(hy + (ty - hy) * .8)}"><stop offset="0" stop-color="#ffffff" stop-opacity=".95"/><stop offset=".3" stop-color="#7fe7ff" stop-opacity=".45"/><stop offset="1" stop-color="#7f8cff" stop-opacity="0"/></linearGradient>${radial('hd', [[0, '#ffffff'], [.25, '#d6f8ff', .8], [1, '#7fe7ff', 0]])}${blur('tb', Math.min(W, H) * .01)}${radial('pl', [[.9, '#2a3a9a', .0], [.97, '#7fe7ff', .55], [1, '#7fe7ff', 0]])}</defs>
<rect width="${W}" height="${H}" fill="url(#sky)"/>${stars(r, W, H, 380)}<path d="${tail}" fill="url(#tl)" filter="url(#tb)"/>${dust}
<circle cx="${f1(hx)}" cy="${f1(hy)}" r="${f1(Math.min(W, H) * .09)}" fill="url(#hd)"/><circle cx="${f1(hx)}" cy="${f1(hy)}" r="9" fill="#ffffff"/>
<circle cx="${f1(W * .5)}" cy="${f1(py)}" r="${f1(pr)}" fill="#070a24"/><circle cx="${f1(W * .5)}" cy="${f1(py)}" r="${f1(pr * 1.03)}" fill="url(#pl)"/>`;
  },
  summit(W, H, P, r) {
    const px = P ? W * .55 : W * .72, py = H * (P ? .2 : .26), base = H * (P ? .52 : .78);
    const peak = `M${f1(px - W * (P ? .7 : .38))} ${f1(base)} L${f1(px - W * .06)} ${f1(py + H * .08)} L${f1(px - W * .02)} ${f1(py + H * .05)} L${f1(px)} ${f1(py)} L${f1(px + W * .03)} ${f1(py + H * .06)} L${f1(px + W * .08)} ${f1(py + H * .1)} L${f1(px + W * (P ? .7 : .4))} ${f1(base)} Z`;
    const snow = `M${f1(px - W * .045)} ${f1(py + H * .075)} L${f1(px - W * .02)} ${f1(py + H * .05)} L${f1(px)} ${f1(py)} L${f1(px + W * .03)} ${f1(py + H * .06)} L${f1(px + W * .05)} ${f1(py + H * .085)} L${f1(px + W * .02)} ${f1(py + H * .07)} L${f1(px)} ${f1(py + H * .09)} L${f1(px - W * .02)} ${f1(py + H * .07)} Z`;
    const pole = H * .07, flag = `<line x1="${f1(px)}" y1="${f1(py)}" x2="${f1(px)}" y2="${f1(py - pole)}" stroke="#fff3cf" stroke-width="4"/><path d="M${f1(px)} ${f1(py - pole)} L${f1(px + pole * .7)} ${f1(py - pole * .82)} L${f1(px)} ${f1(py - pole * .62)} Z" fill="#ffd166"/>`;
    return `<defs>${linear('sky', [[0, '#081430'], [.5, '#28407a'], [.8, '#d9867a'], [1, '#ffd1a1']])}${radial('sun', [[0, '#fff1c9', .9], [.2, '#ffd166', .5], [1, '#ff9a5a', 0]])}${linear('rock', [[0, '#3a4a7a'], [1, '#141c38']], 1, 1)}${radial('fg', [[0, '#ffd166', .9], [1, '#ffd166', 0]])}</defs>
<rect width="${W}" height="${H}" fill="url(#sky)"/>${stars(r, W, H, 120, .35)}<circle cx="${f1(px + W * .05)}" cy="${f1(py + H * .12)}" r="${f1(Math.min(W, H) * .45)}" fill="url(#sun)"/>
${ridge(r, W, H, base - H * .06, H * .06, '#4a5d92')}<path d="${peak}" fill="url(#rock)"/><path d="${snow}" fill="#eef3ff" opacity=".9"/><circle cx="${f1(px + pole * .3)}" cy="${f1(py - pole * .8)}" r="${f1(pole * 1.2)}" fill="url(#fg)" opacity=".5"/>${flag}
${ridge(r, W, H, base + H * .02, H * .05, '#26315c')}${ridge(r, W, H, H * .9, H * .05, '#141a36')}${ridge(r, W, H, H * .97, H * .03, '#0a0e20')}`;
  },
  fireflies(W, H, P, r) {
    const tree = (x, base, h, fill) => { let d = `M${f1(x)} ${f1(base - h)}`; const tiers = 6; for (let i = 1; i <= tiers; i++) { const y = base - h + h * i / tiers, w = h * .09 * i; d += ` L${f1(x + w)} ${f1(y)} L${f1(x + w * .45)} ${f1(y)}`; } for (let i = tiers; i >= 1; i--) { const y = base - h + h * i / tiers, w = h * .09 * i; d += ` L${f1(x - w * .45)} ${f1(y)} L${f1(x - w)} ${f1(y)}`; } return `<path d="${d} Z" fill="${fill}"/>`; };
    const row = (n, base, hMin, hMax, fill, from = 0) => Array.from({ length: n }, () => tree(from + r() * (W - from), base + r() * H * .03, hMin + r() * (hMax - hMin), fill)).join('');
    const fx = P ? 0 : W * .55;
    const flies = Array.from({ length: P ? 70 : 90 }, () => { const x = fx + r() * (W - fx), y = H * (.25 + r() * .7), s = 2 + r() * 4; return `<circle cx="${f1(x)}" cy="${f1(y)}" r="${f1(s * 7)}" fill="url(#ff)" opacity="${(.3 + r() * .5).toFixed(2)}"/><circle cx="${f1(x)}" cy="${f1(y)}" r="${f1(s)}" fill="#f4ffb0"/>`; }).join('');
    return `<defs>${linear('sky', [[0, '#020a10'], [.6, '#08261f'], [1, '#0f3a2a']])}${radial('ff', [[0, '#d4ff5a', .8], [1, '#d4ff5a', 0]])}${radial('mn', [[0, '#e9ffd8', .7], [1, '#9cffb0', 0]])}${linear('mist', [[0, '#9cffc8', 0], [.5, '#9cffc8', .12], [1, '#9cffc8', 0]])}</defs>
<rect width="${W}" height="${H}" fill="url(#sky)"/>${stars(r, W, H, 160, .5)}<circle cx="${f1(P ? W * .5 : W * .74)}" cy="${f1(H * (P ? .16 : .24))}" r="${f1(Math.min(W, H) * .3)}" fill="url(#mn)"/>
${row(P ? 14 : 22, H * .74, H * .28, H * .42, '#0d2d23')}<rect y="${f1(H * .62)}" width="${W}" height="${f1(H * .16)}" fill="url(#mist)"/>${row(P ? 10 : 16, H * .86, H * .32, H * .5, '#071b15')}${flies}${row(P ? 6 : 9, H * 1.02, H * .45, H * .7, '#020b08')}`;
  },
  dunes(W, H, P, r) {
    const mx = P ? W * .55 : W * .74, my = H * (P ? .2 : .3), R = Math.min(W, H) * (P ? .2 : .19);
    const dune = (y0, amp, fill, lift) => { const a = r() * 6; let d = `M0 ${H} L0 ${f1(y0)}`; for (let i = 0; i <= 40; i++) { const x = W * i / 40, u = i / 40; d += ` Q${f1(x - W / 80)} ${f1(y0 - amp * Math.sin(u * Math.PI * 1.6 + a) - lift)} ${f1(x)} ${f1(y0 - amp * Math.sin(u * Math.PI * 1.6 + a))}`; } return `<path d="${d} L${W} ${H} Z" fill="${fill}"/>`; };
    return `<defs>${linear('sky', [[0, '#0a0620'], [.55, '#2a1450'], [1, '#7a3a5a']])}${radial('mh', [[0, '#fff1d6', .7], [.3, '#ffb26b', .25], [1, '#ff7a3d', 0]])}${linear('moon', [[0, '#fff6e6'], [1, '#ffcf99']], 1, 1)}${linear('d1', [[0, '#c46a52'], [1, '#5a2440']])}${linear('d2', [[0, '#8a3e4e'], [1, '#2e1230']])}${linear('d3', [[0, '#4a1c3a'], [1, '#120615']])}</defs>
<rect width="${W}" height="${H}" fill="url(#sky)"/>${stars(r, W, H, 300, .7)}<circle cx="${f1(mx)}" cy="${f1(my)}" r="${f1(R * 3.2)}" fill="url(#mh)"/><circle cx="${f1(mx)}" cy="${f1(my)}" r="${f1(R)}" fill="url(#moon)"/>
<circle cx="${f1(mx - R * .3)}" cy="${f1(my - R * .2)}" r="${f1(R * .16)}" fill="#e8c9a0" opacity=".45"/><circle cx="${f1(mx + R * .35)}" cy="${f1(my + R * .25)}" r="${f1(R * .1)}" fill="#e8c9a0" opacity=".4"/>
${dune(H * (P ? .58 : .7), H * .08, 'url(#d1)', 14)}${dune(H * (P ? .7 : .8), H * .09, 'url(#d2)', 16)}${dune(H * .92, H * .07, 'url(#d3)', 18)}`;
  },
  gold(W, H, P, r) {
    const fx = P ? W * .5 : W * .74, fy = P ? H * .24 : H * .44, R = Math.min(W, H);
    const coin = (x, y, s, tilt, o) => {
      const ry = s * (.25 + .75 * Math.abs(Math.cos(tilt))), mark = s * .42;
      return `<g opacity="${o.toFixed(2)}" transform="rotate(${f1(tilt * 40)} ${f1(x)} ${f1(y)})"><ellipse cx="${f1(x)}" cy="${f1(y + s * .08)}" rx="${f1(s)}" ry="${f1(ry)}" fill="#8a5a12"/>` +
        `<ellipse cx="${f1(x)}" cy="${f1(y)}" rx="${f1(s)}" ry="${f1(ry)}" fill="url(#cn)" stroke="#fff0b3" stroke-opacity=".6" stroke-width="${f1(s * .05)}"/>` +
        `<ellipse cx="${f1(x)}" cy="${f1(y)}" rx="${f1(s * .74)}" ry="${f1(ry * .74)}" fill="none" stroke="#a8741c" stroke-width="${f1(s * .06)}" opacity=".7"/>` +
        `<path d="${EMBLEM_PATH}" transform="translate(${f1(x)} ${f1(y)}) scale(${f1(mark)} ${f1(mark * ry / s)})" fill="#fff4c4" opacity=".85"/></g>`;
    };
    const coins = Array.from({ length: P ? 16 : 22 }, () => { const depth = r(), a = r() * Math.PI * 2, d = R * (.1 + r() * .55); return [depth, fx + Math.cos(a) * d * 1.2, fy + Math.sin(a) * d * .8, R * (.025 + depth * .07), r() * Math.PI]; })
      .map(([depth, x, y, s, t]) => [depth, P ? x : Math.max(W * .6 + s, x), y, s, t])   // clear of the text on the left
      .sort((a, b) => a[0] - b[0]).map(([depth, x, y, s, t]) => coin(x, y, s, t, .35 + depth * .65)).join('');
    const bokeh = Array.from({ length: 40 }, () => `<circle cx="${f1(r() * W)}" cy="${f1(r() * H)}" r="${f1(R * (.01 + r() * .05))}" fill="#ffd27a" opacity="${(.04 + r() * .12).toFixed(2)}"/>`).join('');
    return `<defs>${radial('bg', [[0, '#2a1a05'], [1, '#050302']])}${radial('gl', [[0, '#ffd27a', .55], [1, '#ff9a2a', 0]])}${linear('cn', [[0, '#fff2b0'], [.45, '#f5c542'], [1, '#b8791a']], 1, 1)}</defs>
<rect width="${W}" height="${H}" fill="url(#bg)"/>${bokeh}<circle cx="${f1(fx)}" cy="${f1(fy)}" r="${f1(R * .55)}" fill="url(#gl)"/>${stars(r, W, H, 80, 1, '#ffe7a8')}${coins}`;
  },
};

/**
 * A shape's own opacity makes the bot's renderer blend a whole 4K layer for it; the same value as fill or stroke opacity
 * looks alike and is far quicker. Shapes with a filter, or with both a fill and a stroke, keep theirs.
 */
const quick = svg => svg.replace(/<(?:circle|rect|line|path|ellipse)\b[^>]*>/g, tag => (/ filter=| (?:fill|stroke)-opacity=/.test(tag) || (/ stroke="/.test(tag) && !/ fill="none"/.test(tag) && !tag.startsWith('<line')) ? tag : tag.replace(/ opacity="([^"]+)"/, ' fill-opacity="$1" stroke-opacity="$1"')));

/**
 * The artwork for a theme as a whole SVG document, drawn in design units and scaled to width × height pixels. `bleed`
 * draws a margin around the card (a share of each side) so a video can drift across it.
 */
export function backgroundSvg(themeKey, { portrait = false, width, height, bleed = 0, seed = 7 } = {}) {
  const { W, H } = designSize(portrait), bx = W * bleed, by = H * bleed;
  const out = sceneSize(portrait, 1920);
  const w = width ?? out.width, h = height ?? out.height;
  const body = quick(ART[themeOf(themeKey).key](W + 2 * bx, H + 2 * by, portrait, rng(seed)));
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${Math.round(w * (1 + 2 * bleed))}" height="${Math.round(h * (1 + 2 * bleed))}" viewBox="0 0 ${f1(W + 2 * bx)} ${f1(H + 2 * by)}">${body}</svg>`;
}

/* ---------- the card ---------- */

const ease = x => 1 - (1 - Math.min(1, Math.max(0, x))) ** 3;
const span = (t, a, b) => (t == null ? 1 : Math.min(1, Math.max(0, (t - a) / (b - a))));
const clip = (s, n) => { const t = String(s ?? ''); return t.length > n ? `${t.slice(0, n - 1)}…` : t; };
/** Elpida's mark (assets/brand/elpida-mark-dark.svg) on its 48 × 48 grid, and its brand colours. */
export const ELPIDA_MARK = 'M5.58 19.37 L5.16 20.25 L4.65 21.70 L4.39 22.78 L4.18 24.39 L4.18 26.30 L4.34 27.75 L4.85 30.08 L5.37 31.68 L5.94 33.08 L6.98 35.10 L7.91 36.55 L8.94 37.89 L10.60 39.60 L12.15 40.84 L13.91 41.93 L15.77 42.81 L16.96 43.22 L18.51 43.64 L20.07 43.90 L21.05 44.00 L23.64 44.00 L26.28 43.64 L27.88 43.22 L29.12 42.81 L30.99 42.03 L33.06 40.95 L34.61 39.96 L36.01 38.93 L37.56 37.58 L38.64 36.50 L38.59 36.45 L37.25 37.17 L36.47 37.48 L35.49 37.79 L34.50 38.00 L33.52 38.10 L32.59 38.10 L31.55 38.00 L30.21 37.69 L28.71 37.12 L27.57 36.55 L25.81 35.46 L23.69 33.81 L21.21 31.37 L18.77 28.48 L17.38 26.46 L16.86 25.58 L16.39 24.65 L16.03 23.66 L15.88 22.89 L15.93 21.90 L16.19 21.08 L16.65 20.35 L17.32 19.73 L18.26 19.21 L19.29 18.90 L20.17 18.80 L21.57 18.85 L23.33 19.21 L20.90 17.56 L18.77 16.32 L16.55 15.28 L14.84 14.76 L13.86 14.61 L12.10 14.61 L11.43 14.71 L9.87 15.23 L8.99 15.69 L8.11 16.32 L6.82 17.56 L6.15 18.44Z M9.56 12.07 L9.61 12.12 L10.08 11.81 L11.68 11.09 L13.39 10.62 L14.22 10.52 L16.08 10.52 L17.17 10.68 L19.03 11.24 L20.43 11.92 L21.21 12.38 L22.45 13.26 L23.33 13.99 L24.78 15.38 L26.59 17.51 L28.81 20.61 L30.47 23.40 L31.04 24.65 L31.40 25.68 L31.50 26.25 L31.50 27.08 L31.30 27.91 L30.83 28.73 L29.95 29.51 L29.33 29.82 L28.09 30.13 L26.59 30.13 L24.83 29.77 L24.88 29.87 L27.52 31.68 L29.23 32.67 L30.88 33.44 L31.92 33.81 L32.95 34.06 L34.04 34.22 L35.59 34.22 L36.52 34.06 L37.56 33.75 L38.39 33.39 L39.89 32.41 L41.23 31.06 L41.75 30.39 L42.32 29.46 L42.99 27.96 L43.35 26.82 L43.66 25.32 L43.77 24.39 L43.77 23.61 L43.82 23.56 L43.82 22.11 L43.77 22.06 L43.77 21.28 L43.61 19.78 L43.04 17.09 L42.53 15.49 L41.75 13.68 L41.02 12.33 L40.09 10.88 L39.21 9.74 L38.02 8.45 L36.78 7.36 L35.38 6.38 L34.30 5.76 L33.06 5.19 L31.19 4.57 L30.05 4.31 L28.09 4.05 L26.38 4.00 L26.33 4.05 L24.62 4.10 L22.86 4.36 L21.52 4.67 L19.71 5.24 L18.67 5.66 L15.82 7.10 L14.69 7.83 L12.82 9.17 L11.06 10.62Z';
export const BRAND = Object.freeze({ lime: '#adff45', ink: '#08090b' });
/**
 * The header every card and video shares: Elpida's icon (Ulquiorra, 26 Dec 2026: "the elpida icon should be used beside
 * the elpida text in top left of pnl card") and name, centred on y from the left margin m.
 */
export function brandOps(m, y, { o = 1, glow = true, size = 64 } = {}) {
  const k = size * .725 / 48;
  return [{ t: 'rect', x: m, y: y - size / 2, w: size, h: size, r: size * .23, fill: BRAND.ink, o, stroke: BRAND.lime, so: .35 * o, sw: 1.5 },
    { t: 'path', d: ELPIDA_MARK, rule: 'evenodd', x: m + size / 2 - 24 * k, y: y - 24 * k, k, fill: BRAND.lime, o, glow: glow ? 5 : 0, glowColor: BRAND.lime },
    { t: 'text', x: m + size + 22, y: y + 12, s: 34, w: 800, ls: 9, fill: INK, o, text: 'ELPIDA' }];
}
/** Who made the card: their profile photo (images.user) in the circle, or their initial, and their name. */
export function userOps(user, m, y, accent, { o = 1, size = 60, s = 32 } = {}) {
  return [{ t: 'image', key: 'user', x: m, y: y - 11 - size / 2, w: size, h: size, o, fallback: String(user).replace(/^@/, '').slice(0, 1).toUpperCase(), ring: accent, rw: 3 },
    { t: 'text', x: m + size + 18, y, s, w: 700, fill: INK, o, text: clip(user, 24) }];
}

/** The return as plain bold text at x, y (top left of a row h high): an arrow and the number, in a softer gain or loss colour. */
export function pctText(text, { x, y, h, neg = false, o = 1 }) {
  const s = h * .6, cap = s * .727, arrow = cap * .8, fill = neg ? '#f39aaa' : '#9be8c4', ay = y + h / 2;
  const tri = neg ? 'M0 -.4 L1 -.4 L.5 .45 Z' : 'M0 .4 L1 .4 L.5 -.45 Z';
  return [{ t: 'path', d: tri, x, y: ay, k: arrow, fill, o },
    { t: 'text', x: x + arrow + s * .3, y: ay + cap / 2, s, w: 800, fill, o, text: text.replace(/^[+-]/, '') }];
}

/**
 * The card's drawing operations in design units. card: { symbol, name, chain, pnlUsd, pnlPct, boughtUsd, soldUsd,
 * holdUsd, user, icon, test }. look: lookOf(). time: seconds into the video, or null for the finished card.
 */
export function sceneOps(card, look = DEFAULT_LOOK, time = null) {
  const L = lookOf(look), P = L.portrait, { W, H } = designSize(P), theme = themeOf(L.theme);
  const neg = Number(card.pnlUsd) < 0, color = card.pnlUsd == null ? INK : neg ? LOSS : GAIN, glow = L.glow;
  const ops = [], m = P ? 90 : 120;
  if (L.overlay) ops.push(P ? { t: 'shade', dir: 'y', stops: [[0, 0], [.32, .15], [.5, .72], [1, .9]] } : { t: 'shade', dir: 'x', stops: [[0, .86], [.42, .62], [.72, .12], [1, 0]] });
  const fade = (a, b) => ease(span(time, a, b));
  // Header: Elpida's mark and name, and the network.
  const head = fade(0, .5), hy = P ? 120 : 130;
  ops.push(...brandOps(m, hy, { o: head, glow }));
  // The network as its icon (Malik, 22 Dec 2026: "the chains should be rep by their icons and not text"), with a TEST
  // tag on test networks; its name in a pill only when no icon could be loaded.
  const tag = (text, right) => { const cw = text.length * 15.5 + 44; ops.push({ t: 'rect', x: right - cw, y: hy - 26, w: cw, h: 52, r: 26, fill: '#ffffff', o: .1 * head, stroke: '#ffffff', so: .28 * head, sw: 2 }); ops.push({ t: 'text', x: right - cw / 2, y: hy + 9, s: 24, w: 700, ls: 3, fill: INK, a: 'middle', o: head, text }); return cw; };
  if (card.chainIcon) {
    const cs = 72;
    ops.push({ t: 'image', key: 'chain', x: W - m - cs, y: hy - cs / 2, w: cs, h: cs, o: head, fallback: '', ring: null });
    if (card.test) tag('TEST', W - m - cs - 16);
  } else tag(`${clip(card.chain, 22)}${card.test ? ' · TEST' : ''}`.toUpperCase(), W - m);
  // Token: icon, ticker, name.
  const tok = fade(.3, 1), slide = (1 - tok) * 40, ty = P ? 790 : 226, icon = P ? 128 : 128;
  ops.push({ t: 'image', key: 'icon', x: m - slide, y: ty, w: icon, h: icon, o: tok, fallback: String(card.symbol ?? '?').slice(0, 2).toUpperCase(), ring: theme.accent });
  ops.push({ t: 'text', x: m + icon + 32 - slide, y: ty + icon * .5, s: P ? 74 : 72, w: 800, fill: INK, o: tok, text: `$${clip(card.symbol, 12)}`, glow: glow ? 6 : 0, glowColor: '#ffffff' });
  ops.push({ t: 'text', x: m + icon + 34 - slide, y: ty + icon * .5 + 48, s: 30, w: 500, fill: INK, o: .72 * tok, text: clip(card.name, 30) });
  // The figure: PnL in dollars, counting up in a video.
  const hero = fade(.8, 2.8), label = fade(.6, 1.2), hy2 = P ? 1010 : 428;
  ops.push({ t: 'text', x: m, y: hy2, s: 30, w: 700, ls: 10, fill: INK, o: .78 * label, text: 'PNL' });
  const v = card.pnlUsd == null ? null : Number(card.pnlUsd) * (time == null ? 1 : hero);
  const big = v == null ? '-' : formatUsd(v, true), maxW = P ? W - 2 * m : 1080, top = hy2 + 32;
  let h = P ? 210 : 178; const wAt = glyphWidth(big) * h / 100; if (wAt > maxW) h *= maxW / wAt;
  ops.push({ t: 'glyphs', text: big, x: m, y: top, h, stroke: color, sw: 10.5, core: true, o: time == null ? 1 : Math.min(1, hero * 4), glow: glow ? 18 : 0, glowColor: color });
  // Return, under the figure (Ulquiorra, 26 Dec 2026: "properly visible", then "subtle but bold and not too flashy"):
  // plain bold text, with no pill and no glow, so the dollar figure stays the loudest thing on the card.
  const pct = card.pnlPct == null ? null : formatPct(Number(card.pnlPct) * (time == null ? 1 : hero)), ret = fade(1.6, 2.4);
  if (pct) ops.push(...pctText(pct, { x: m, y: P ? 1290 : 668, h: P ? 122 : 108, neg, o: ret }));
  // Bought, sold and holding.
  const stats = [['BOUGHT', card.boughtUsd], ['SOLD', card.soldUsd], ['HOLDING', card.holdUsd]];
  const sy = P ? 1480 : 830, colW = P ? (W - 2 * m) / 3 : 330;
  stats.forEach(([name, val], i) => {
    const o = fade(2.2 + i * .25, 2.8 + i * .25), x = m + i * colW;
    ops.push({ t: 'rect', x, y: sy, w: 4, h: 92, r: 2, fill: i === 2 ? theme.accent : '#ffffff', o: (i === 2 ? .9 : .35) * o });
    ops.push({ t: 'text', x: x + 24, y: sy + 26, s: 24, w: 700, ls: 5, fill: INK, o: .66 * o, text: name });
    ops.push({ t: 'text', x: x + 24, y: sy + 78, s: P ? 46 : 48, w: 700, fill: INK, o, text: formatUsd(val) });
  });
  // Footer: who, when, where.
  const foot = fade(3, 3.6), fy = H - (P ? 130 : 86);
  if (L.name && card.user) ops.push(...userOps(card.user, m, fy, theme.accent, { o: foot }));
  ops.push({ t: 'text', x: W - m, y: fy, s: 30, w: 800, ls: 2, a: 'end', fill: theme.accent, o: foot, text: 'elpida.fun', glow: glow ? 5 : 0, glowColor: theme.accent });
  // Sparks that rise through a video.
  if (time != null) {
    const r = rng(11);
    for (let i = 0; i < 46; i++) {
      const x = r() * W, speed = 60 + r() * 140, y0 = r() * H, size = 1.5 + r() * 4, phase = r() * 6;
      const y = ((y0 - speed * time) % H + H) % H;
      ops.push({ t: 'circle', fx: true, cx: x + Math.sin(time * 1.3 + phase) * 14, cy: y, r: size, fill: i % 3 ? theme.accent : color, o: (.35 + .45 * Math.sin(time * 2 + phase) ** 2) * fade(.2, 1), glow: glow ? 6 : 0, glowColor: theme.accent });
    }
  }
  return { W, H, ops, theme: theme.key, accent: theme.accent };
}

/**
 * A trader's stats card (Malik, 22 Dec 2026: "total volume and 24hr, 7d, 30d or lifetime pnl/volume with amount of buys
 * and sells txn ... like the pnl card but as a stats card"): the same artwork, header and footer as the PnL card, with
 * realized PnL as the figure and volume, buys and sells under it. card: { window, pnlUsd, volumeUsd, buys, sells,
 * user, date }.
 */
export function statsOps(card, look = DEFAULT_LOOK) {
  const L = lookOf(look), P = L.portrait, { W, H } = designSize(P), theme = themeOf(L.theme), glow = L.glow;
  const neg = Number(card.pnlUsd) < 0, color = card.pnlUsd == null ? INK : neg ? LOSS : GAIN;
  const ops = [], m = P ? 90 : 120;
  if (L.overlay) ops.push(P ? { t: 'shade', dir: 'y', stops: [[0, 0], [.32, .15], [.5, .72], [1, .9]] } : { t: 'shade', dir: 'x', stops: [[0, .86], [.42, .62], [.72, .12], [1, 0]] });
  const hy = P ? 120 : 130;
  ops.push(...brandOps(m, hy, { glow }));
  // The window, in a pill at the top right.
  const win = String(card.window ?? '').toUpperCase(), cw = win.length * 15.5 + 44;
  ops.push({ t: 'rect', x: W - m - cw, y: hy - 26, w: cw, h: 52, r: 26, fill: theme.accent, o: .22, stroke: theme.accent, so: .7, sw: 2 });
  ops.push({ t: 'text', x: W - m - cw / 2, y: hy + 9, s: 24, w: 700, ls: 3, fill: INK, a: 'middle', o: 1, text: win });
  // Title.
  const ty = P ? 820 : 280;
  ops.push({ t: 'text', x: m, y: ty, s: P ? 74 : 72, w: 800, fill: INK, o: 1, text: 'Trading stats', glow: glow ? 6 : 0, glowColor: '#ffffff' });
  // The figure: realized PnL.
  const hy2 = P ? 1010 : 440;
  ops.push({ t: 'text', x: m, y: hy2, s: 30, w: 700, ls: 10, fill: INK, o: .78, text: 'REALIZED PNL' });
  const big = card.pnlUsd == null ? '-' : formatUsd(Number(card.pnlUsd), true), maxW = P ? W - 2 * m : 1080, top = hy2 + 34;
  let h = P ? 210 : 200; const wAt = glyphWidth(big) * h / 100; if (wAt > maxW) h *= maxW / wAt;
  ops.push({ t: 'glyphs', text: big, x: m, y: top, h, stroke: color, sw: 10.5, core: true, o: 1, glow: glow ? 18 : 0, glowColor: color });
  // Volume, buys and sells.
  const cols = [['VOLUME', formatUsd(card.volumeUsd)], ['BUYS', String(card.buys ?? 0)], ['SELLS', String(card.sells ?? 0)]];
  const sy = P ? 1450 : 820, colW = P ? (W - 2 * m) / 3 : 330;
  cols.forEach(([name, val], i) => {
    const x = m + i * colW;
    ops.push({ t: 'rect', x, y: sy, w: 4, h: 92, r: 2, fill: i === 0 ? theme.accent : '#ffffff', o: i === 0 ? .9 : .35 });
    ops.push({ t: 'text', x: x + 24, y: sy + 26, s: 24, w: 700, ls: 5, fill: INK, o: .66, text: name });
    ops.push({ t: 'text', x: x + 24, y: sy + 78, s: P ? 46 : 48, w: 700, fill: INK, o: 1, text: val });
  });
  const fy = H - (P ? 130 : 86);
  if (L.name && card.user) ops.push(...userOps(card.user, m, fy, theme.accent, { o: 1 }));
  ops.push({ t: 'text', x: W - m, y: fy, s: 30, w: 800, ls: 2, a: 'end', fill: theme.accent, o: 1, text: 'elpida.fun', glow: glow ? 5 : 0, glowColor: theme.accent });
  ops.push({ t: 'text', x: W - m, y: fy + 38, s: 22, w: 500, a: 'end', fill: INK, o: .55, text: clip(card.date, 40) });
  return { W, H, ops, theme: theme.key, accent: theme.accent };
}

/** How the background moves in a video: scale and offset (shares of the bleed) at a time. */
export function drift(time) {
  if (time == null) return { scale: 1, dx: 0, dy: 0 };
  const u = Math.min(1, time / VIDEO.seconds);
  return { scale: 1.06 - .06 * ease(u), dx: -.5 + u, dy: .25 - .5 * u };
}

/* ---------- SVG renderer (the bot; the site uses its canvas twin in pnl-share.mjs) ---------- */

const xml = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
/** The operations as an SVG document of width × height pixels with a transparent background. images: { icon: data URL }. */
export function opsToSvg({ W, H, ops }, { width, height, images = {} } = {}) {
  const defs = [], body = [], filters = new Map();
  const glowFilter = s => { const k = `g${Math.round(s)}`; if (!filters.has(k)) filters.set(k, blur(k, s)); return `url(#${k})`; };
  const op = o => (o == null ? '' : ` opacity="${Math.max(0, Math.min(1, o)).toFixed(3)}"`);
  let clipN = 0;
  for (const o of ops) {
    if (o.o === 0) continue;
    if (o.t === 'shade') {
      const id = `sh${defs.length}`;
      defs.push(`<linearGradient id="${id}" x1="0" y1="0" x2="${o.dir === 'x' ? 1 : 0}" y2="${o.dir === 'y' ? 1 : 0}">${o.stops.map(([at, a]) => `<stop offset="${at}" stop-color="#04050b" stop-opacity="${a}"/>`).join('')}</linearGradient>`);
      body.push(`<rect width="${W}" height="${H}" fill="url(#${id})"/>`);
    } else if (o.t === 'rect') {
      body.push(`<rect x="${f1(o.x)}" y="${f1(o.y)}" width="${f1(o.w)}" height="${f1(o.h)}" rx="${f1(o.r ?? 0)}" fill="${o.fill}" fill-opacity="${(o.o ?? 1).toFixed(3)}"${o.stroke ? ` stroke="${o.stroke}" stroke-opacity="${(o.so ?? 1).toFixed(3)}" stroke-width="${o.sw ?? 1}"` : ''}/>`);
    } else if (o.t === 'circle') {
      // A soft halo from a gradient, not a blur filter: sparks are many and drawn on every video frame.
      const c = `<circle cx="${f1(o.cx)}" cy="${f1(o.cy)}" r="${f1(o.r)}" fill="${o.fill}"/>`;
      if (o.glow) {
        const id = `hl${String(o.glowColor ?? o.fill).replace(/[^0-9a-z]/gi, '')}`;
        if (!filters.has(id)) filters.set(id, radial(id, [[0, o.glowColor ?? o.fill, .55], [1, o.glowColor ?? o.fill, 0]]));
        body.push(`<g${op(o.o)}><circle cx="${f1(o.cx)}" cy="${f1(o.cy)}" r="${f1(o.r + o.glow * 2.2)}" fill="url(#${id})"/>${c}</g>`);
      } else body.push(`<g${op(o.o)}>${c}</g>`);
    } else if (o.t === 'svg') {
      body.push(o.svg);   // markup the bot's video scenes build themselves (numbers only; the site has no such operation)
    } else if (o.t === 'path') {
      const p = `<path d="${o.d}" transform="translate(${f1(o.x)} ${f1(o.y)}) scale(${o.k})" fill="${o.fill}"${o.rule ? ` fill-rule="${o.rule}"` : ''}/>`;
      body.push(`<g${op(o.o)}>${o.glow ? `<g filter="${glowFilter(o.glow)}">${p}</g>` : ''}${p}</g>`);
    } else if (o.t === 'text') {
      const attrs = `x="${f1(o.x)}" y="${f1(o.y)}" font-family="${xml(FONT)}" font-size="${o.s}" font-weight="${o.w ?? 400}"${o.ls ? ` letter-spacing="${o.ls}"` : ''} text-anchor="${o.a ?? 'start'}"`;
      const t = `<text ${attrs} fill="${o.fill}">${xml(o.text)}</text>`;
      body.push(`<g${op(o.o)}>${o.glow ? `<g filter="${glowFilter(o.glow)}"><text ${attrs} fill="${o.glowColor ?? o.fill}">${xml(o.text)}</text></g>` : ''}${t}</g>`);
    } else if (o.t === 'glyphs') {
      const { glyphs } = glyphRun(o.text, o.x, o.y, o.h);
      const paths = (stroke, sw) => glyphs.map(g => `<path d="${g.d}" transform="translate(${f1(g.x)} ${f1(g.y)}) scale(${g.k.toFixed(4)})" fill="none" stroke="${stroke}" stroke-width="${sw}" stroke-linecap="round" stroke-linejoin="round"/>`).join('');
      body.push(`<g${op(o.o)}>${o.glow ? `<g filter="${glowFilter(o.glow)}" opacity=".95">${paths(o.glowColor, o.sw * 1.6)}</g>` : ''}${o.halo ? `<g opacity=".16">${paths(o.stroke, o.sw * 2.6)}</g><g opacity=".2">${paths(o.stroke, o.sw * 1.8)}</g>` : ''}${paths(o.stroke, o.sw)}${o.core ? `<g opacity=".7">${paths('#ffffff', o.sw * .32)}</g>` : ''}</g>`);
    } else if (o.t === 'image') {
      const id = `c${clipN++}`, cx = o.x + o.w / 2, cy = o.y + o.h / 2, r = o.w / 2;
      defs.push(`<clipPath id="${id}"><circle cx="${f1(cx)}" cy="${f1(cy)}" r="${f1(r)}"/></clipPath>`);
      const src = images[o.key];
      const inner = src && /^data:image\/(png|jpeg|webp|gif|svg\+xml);base64,[A-Za-z0-9+/=]+$/.test(src)
        ? `<image href="${src}" x="${f1(o.x)}" y="${f1(o.y)}" width="${f1(o.w)}" height="${f1(o.h)}" preserveAspectRatio="xMidYMid ${o.ring ? 'slice' : 'meet'}"${o.ring ? ` clip-path="url(#${id})"` : ''}/>`
        : `<circle cx="${f1(cx)}" cy="${f1(cy)}" r="${f1(r)}" fill="${o.ring}"/><text x="${f1(cx)}" y="${f1(cy + r * .3)}" font-family="${xml(FONT)}" font-size="${f1(r * .85)}" font-weight="800" text-anchor="middle" fill="#0a0a12">${xml(o.fallback)}</text>`;
      body.push(`<g${op(o.o)}>${inner}${o.ring ? `<circle cx="${f1(cx)}" cy="${f1(cy)}" r="${f1(r)}" fill="none" stroke="${o.ring}" stroke-width="${o.rw ?? 4}"/>` : ''}</g>`);
    }
  }
  const w = width ?? W, h = height ?? H;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${Math.round(w)}" height="${Math.round(h)}" viewBox="0 0 ${W} ${H}"><defs>${[...filters.values(), ...defs].join('')}</defs>${body.join('')}</svg>`;
}
