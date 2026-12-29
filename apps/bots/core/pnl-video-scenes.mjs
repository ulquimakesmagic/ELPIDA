// The bot's two PnL videos (Ulquiorra, 26 Dec 2026: "a standard image pnl, a trade replay pnl or a video edit pnl (all
// these from elpida's)"). Pure: it returns drawing operations for pnl-scene.mjs's SVG renderer. pnl-card.mjs renders them.
// - Trade replay: the token's real price line, drawn from just before the first buy to the last sale (or to now while
//   something is held), with each of the user's trades on it and the PnL running as it did.
// - Video edit: fast cuts between Elpida's artworks, with the ticker, what went in, the return, then the card.
// Each video is layers: the background, `still` (drawn once) and `frame(i)` (what moves).
import { brandOps, userOps, pctText, formatUsd, formatPct, glyphWidth, designSize, themeOf, lookOf, nextTheme, GAIN, LOSS, INK } from '../../web/pnl-scene.mjs';
import { carryUnit } from './numbers.mjs';

// Slower than the first cut (Malik, 26 Dec 2026: "pnl trade replay seems too fast compared to other apps"): 14 seconds of
// trade instead of 8, and a longer rest on the result.
export const REPLAY = Object.freeze({ fps: 30, intro: .8, play: 14, outro: 4 });
export const EDIT = Object.freeze({ fps: 30, shots: [.9, 1.2, 1.2, 1.2, 1.7, 3.2] });
const clamp = (x, a = 0, b = 1) => Math.min(b, Math.max(a, x)), ease = x => 1 - (1 - clamp(x)) ** 3, f1 = n => Math.round(n * 10) / 10;
const clip = (s, n) => { const t = [...String(s ?? '')]; return t.length > n ? `${t.slice(0, n - 1).join('')}…` : t.join(''); };
const text = (x, y, s, body, { fill = INK, w = 700, a = 'start', o = 1, ls = 0 } = {}) => ({ t: 'text', x, y, s, w, ls, a, fill, o, text: body });
const svg = body => ({ t: 'svg', svg: body });
/** Numerals centred on x. */
const figure = (body, x, y, h, color, { o = 1, sw = 11 } = {}) => ({ t: 'glyphs', text: body, x: x - glyphWidth(body) * h / 200, y, h, stroke: color, sw, core: true, o });
/** Dollars, or a market cap when the supply is known. */
/** A grid line's value, short: $92K, $1.4M. */
const axisLabel = v => carryUnit(v >= 1e9 ? `$${+(v / 1e9).toFixed(2)}B` : v >= 1e6 ? `$${+(v / 1e6).toFixed(2)}M` : v >= 1e4 ? `$${Math.round(v / 1e3)}K` : v >= 1e3 ? `$${+(v / 1e3).toFixed(1)}K` : unitPrice(v));
export const unitPrice = n => (n == null ? '-' : formatUsd(n));

/* ---------- the trade replay ---------- */

/**
 * The replay's timeline. bars: priceHistory() candles; trades: [{ t (s), side, usd, tokens }], oldest first; from, to:
 * seconds; supply: tokens in circulation, or null (prices are then shown instead of market caps); priceUsd: the price at
 * `to`, or null. A trade's `part` is the share of it that counts in the running PnL (all of it without one).
 */
export function buildReplay({ bars, seconds, trades, from, to, supply = null, priceUsd = null }) {
  // Each candle's close, at the end of that candle; the first candle's open starts the line.
  const line = [{ t: Math.max(from, bars[0].t), p: bars[0].o }];
  for (const b of bars) { const t = Math.min(to, b.t + seconds); if (t > line.at(-1).t) line.push({ t, p: b.c }); else line.at(-1).p = b.c; }
  if (priceUsd) { if (line.at(-1).t < to) line.push({ t: to, p: priceUsd }); else line.at(-1).p = priceUsd; }
  else if (line.at(-1).t < to) line.push({ t: to, p: line.at(-1).p });
  const start = line[0].t, end = line.at(-1).t, k = supply ?? 1;
  const at = t => {
    if (t <= start) return line[0].p; if (t >= end) return line.at(-1).p;
    let lo = 0, hi = line.length - 1; while (hi - lo > 1) { const m = (lo + hi) >> 1; if (line[m].t <= t) lo = m; else hi = m; }
    return line[lo].p + (line[hi].p - line[lo].p) * (t - line[lo].t) / (line[hi].t - line[lo].t);
  };
  const marks = trades.map(x => ({ ...x, t: clamp(x.t, start, end) }));
  const live = t => {
    let inUsd = 0, outUsd = 0, tokens = 0;
    for (const x of marks) if (x.t <= t) { const n = x.part ?? 1; if (x.side === 'buy') { inUsd += x.usd * n; tokens += x.tokens * n; } else { outUsd += x.usd * n; tokens = Math.max(0, tokens - x.tokens * n); } }
    const pnl = outUsd + tokens * at(t) - inUsd;
    return { inUsd, pnl: inUsd ? pnl : 0, pct: inUsd ? pnl / inUsd * 100 : 0 };
  };
  const avg = side => { const l = trades.filter(x => x.side === side && x.tokens > 0), n = l.reduce((a, x) => a + x.tokens, 0); return n ? l.reduce((a, x) => a + x.usd, 0) / n * k : null; };
  // The highest close after the first buy.
  const first = marks.find(x => x.side === 'buy')?.t ?? start;
  let peak = null; for (const q of line) if (q.t >= first && (!peak || q.p > peak.p)) peak = q;
  return { line, start, end, at, marks, live, k, cap: supply != null, entry: avg('buy'), exit: avg('sell'), now: line.at(-1).p * k, peak };
}
const span = s => (s >= 172_800 ? `${Math.round(s / 86_400)}d` : s >= 7200 ? `${Math.round(s / 3600)}h` : s >= 120 ? `${Math.round(s / 60)}m` : `${Math.round(s)}s`);

/** The replay as layers: { seconds, fps, still, frame(i) }. card: the PnL card's figures; r: buildReplay(). */
export function replayScene(card, look, r) {
  const L = lookOf(look), P = L.portrait, { W, H } = designSize(P), theme = themeOf(L.theme), m = P ? 80 : 110;
  const box = P ? { x: 50, y: 660, w: W - 100, h: 830 } : { x: 770, y: 190, w: W - 770 - 80, h: 660 };
  // The grid's market caps sit in a gutter left of the plot, so the line and its markers never run over them (Malik,
  // 26 Dec 2026: "on trade replay the line overlaps on market cap").
  const gutter = 104, plot = { x: box.x + 24 + gutter, y: box.y + 110, w: box.w - 214 - gutter, h: box.h - 220 };
  const { intro, play, outro, fps } = REPLAY, seconds = intro + play + outro, frames = Math.round(seconds * fps);
  const hy = P ? 120 : 110, ty = P ? 204 : 206, icon = P ? 120 : 116, sy = P ? 1570 : 874, fy = H - (P ? 100 : 46);
  const chain = 68, hold = Number(card.holdUsd) > 0;
  const still = [
    { t: 'shade', dir: 'y', stops: [[0, .5], [1, .72]] }, ...brandOps(m, hy),
    text(W - m - (card.chainIcon ? chain + 26 : 0), hy + 10, 28, card.test ? 'TRADE REPLAY · TEST' : 'TRADE REPLAY', { a: 'end', ls: 6, fill: theme.accent }),
    ...(card.chainIcon ? [{ t: 'image', key: 'chain', x: W - m - chain, y: hy - chain / 2, w: chain, h: chain, o: 1, fallback: '', ring: null }] : []),
    { t: 'image', key: 'icon', x: m, y: ty, w: icon, h: icon, o: 1, fallback: String(card.symbol ?? '?').slice(0, 2).toUpperCase(), ring: theme.accent },
    text(m + icon + 28, ty + icon * .5 + 4, 62, `$${clip(card.symbol, P ? 14 : 9)}`, { w: 800 }), text(m + icon + 30, ty + icon * .5 + 48, 28, clip(card.name, P ? 34 : 22), { w: 500, o: .72 }),
    { t: 'rect', x: box.x, y: box.y, w: box.w, h: box.h, r: 34, fill: '#05070d', o: .74, stroke: '#ffffff', so: .14, sw: 2 },
    text(box.x + 40, box.y + 56, 24, r.cap ? 'MARKET CAP' : 'PRICE', { ls: 5, o: .6 }),
    ...(L.name && card.user ? userOps(card.user, m, fy, theme.accent) : []), text(W - m, fy, 30, 'elpida.fun', { w: 800, ls: 2, a: 'end', fill: theme.accent }),
  ];
  const total = r.end - r.start || 1, tAt = i => r.start + clamp((i / fps - intro) / play) * total;
  // The camera: the line fills the plot from a quarter of the trade on, and the height follows what is visible, smoothly.
  const xEnd = i => Math.max(tAt(i), r.start + total * .22), views = [];
  { let lo = null, hi = null;
    for (let i = 0; i < frames; i++) {
      const t = tAt(i); let a = r.at(t), b = a; for (const q of r.line) { if (q.t > t) break; if (q.p < a) a = q.p; if (q.p > b) b = q.p; }
      const pad = Math.max((b - a) * .12, b * .015); a -= pad; b += pad;
      const s = lo == null ? 1 : .16; lo = lo == null ? a : Math.min(lo + (a - lo) * s, r.at(t) - pad * .3); hi = hi == null ? b : Math.max(hi + (b - hi) * s, r.at(t) + pad * .3); views.push([lo, hi]);
    } }
  // What went in so far, the average entry, and where it is now (or the average exit once everything is sold).
  const statRow = (o, invested, t) => {
    const third = hold ? ['NOW', r.at(t) * r.k] : ['AVG EXIT', r.marks.some(x => x.side === 'sell' && x.t <= t) ? r.exit : null], cols = [['INVESTED', invested], ['AVG ENTRY', invested ? r.entry : null], third], cw = (W - 2 * m) / 3;
    return cols.flatMap(([n, v], i) => [{ t: 'rect', x: m + i * cw, y: sy, w: 4, h: 88, r: 2, fill: i === 2 ? theme.accent : '#ffffff', o: (i === 2 ? .9 : .35) * o[i] }, text(m + i * cw + 24, sy + 26, 24, n, { ls: 5, o: .66 * o[i] }), text(m + i * cw + 24, sy + 78, 46, unitPrice(v), { o: o[i] })]);
  };
  const frame = i => {
    const time = i / fps, t = tAt(i), done = clamp((time - intro - play) / .5), [lo, hi] = views[i], xe = xEnd(i), ops = [];
    const X = v => plot.x + (v - r.start) / (xe - r.start) * plot.w, Y = p => plot.y + (hi - p) / (hi - lo) * plot.h;
    // The figures: as they were at this moment of the trade; the last stretch settles on the card's own numbers.
    const l = r.live(t), w = clamp((time - intro - play * .96) / (play * .04)), pnl = l.pnl + (Number(card.pnlUsd) - l.pnl) * w, pct = l.pct + (Number(card.pnlPct ?? 0) - l.pct) * w;
    const neg = pnl < 0, color = neg ? LOSS : GAIN, big = formatUsd(pnl, true), maxW = P ? W - 2 * m : box.x - m - 40;
    const hTop = P ? 392 : 420, hMax = P ? 136 : 130, h = Math.min(hMax, maxW / glyphWidth(big) * 100), punch = 1 + .06 * Math.sin(Math.PI * clamp((time - intro - play) / .35));
    ops.push(text(m, hTop - 14, 26, done > 0 && !hold ? 'REALIZED PNL' : 'PNL', { ls: 9, o: .75 }));
    ops.push({ t: 'glyphs', text: big, x: m, y: hTop + 12 + (hMax - h) / 2, h: h * punch, stroke: color, sw: 11, core: true, o: 1, halo: true });
    ops.push(...pctText(formatPct(pct), { x: m, y: hTop + (P ? 166 : 170), h: 88, neg }));
    // Price grid, line and the area under it.
    // Each grid line carries its market cap, and the title the market cap at this moment of the replay (Malik, 26 Dec
    // 2026: "trade replay should show live market cap in graph aswell").
    let grid = ''; for (let g = 0; g <= 3; g++) { const p = lo + (hi - lo) * (g + .5) / 4, y = Y(p); grid += `<line x1="${plot.x}" x2="${plot.x + plot.w}" y1="${f1(y)}" y2="${f1(y)}" stroke="#fff" stroke-opacity=".07" stroke-width="2"/>`; ops.push(text(plot.x - 14, y + 7, 21, axisLabel(p * r.k), { w: 600, o: .5, a: 'end' })); }
    ops.push(text(box.x + (r.cap ? 292 : 172), box.y + 58, 30, unitPrice(r.at(t) * r.k), { w: 800, fill: color }));
    const pts = r.line.filter(q => q.t < t); pts.push({ t, p: r.at(t) });
    let d = ''; pts.forEach((q, n) => { d += `${n ? 'L' : 'M'}${f1(X(q.t))} ${f1(Y(q.p))}`; });
    const cx = X(t), cy = Y(r.at(t)), base = plot.y + plot.h + 24;
    ops.push(svg(`<defs><linearGradient id="ar" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${color}" stop-opacity=".34"/><stop offset="1" stop-color="${color}" stop-opacity="0"/></linearGradient></defs>${grid}` +
      `<path d="${d}L${f1(cx)} ${base}L${f1(X(r.line[0].t))} ${base}Z" fill="url(#ar)"/><g fill="none" stroke="${color}" stroke-linejoin="round" stroke-linecap="round"><path d="${d}" stroke-width="20" stroke-opacity=".12"/><path d="${d}" stroke-width="11" stroke-opacity=".2"/><path d="${d}" stroke-width="5"/></g>` +
      `<line x1="${plot.x}" x2="${plot.x + plot.w + 14}" y1="${f1(cy)}" y2="${f1(cy)}" stroke="${color}" stroke-opacity=".55" stroke-width="2.5" stroke-dasharray="10 12"/>` +
      `<circle cx="${f1(cx)}" cy="${f1(cy)}" r="${f1(15 + 5 * Math.sin(time * 9) * (1 - done))}" fill="${color}" fill-opacity=".28"/><circle cx="${f1(cx)}" cy="${f1(cy)}" r="8" fill="#fff"/>`));
    const tag = unitPrice(r.at(t) * r.k), tw = Math.max(120, tag.length * 17 + 30), tx = Math.min(plot.x + plot.w + 18, box.x + box.w - tw - 14);
    ops.push({ t: 'rect', x: tx, y: cy - 25, w: tw, h: 50, r: 13, fill: color, o: 1 }, text(tx + tw / 2, cy + 10, 27, tag, { a: 'middle', w: 800, fill: '#04120b' }));
    // How long into the trade, under the chart (never a date).
    for (const g of [.5, 1]) ops.push(text(plot.x + plot.w * g, box.y + box.h - 30, 24, span((xe - r.start) * g), { a: 'middle', w: 500, o: .5 }));
    ops.push(text(plot.x, box.y + box.h - 30, 24, '0', { w: 500, o: .5 }));
    // The high since the first buy, once the line has passed it.
    if (r.peak && t > r.peak.t + total * .012 && r.peak.p > r.at(r.marks[0]?.t ?? r.start) * 1.02) {
      const o = clamp((t - r.peak.t) / total * 25), px = X(r.peak.t), py = Y(r.peak.p), mult = r.entry ? r.peak.p * r.k / r.entry : null;
      const label = `HIGH ${unitPrice(r.peak.p * r.k)}${mult && mult >= 1.1 ? ` · ${mult >= 100 ? Math.round(mult) : mult.toFixed(1)}x` : ''}`, half = label.length * 7.6;
      ops.push(svg(`<circle cx="${f1(px)}" cy="${f1(py)}" r="9" fill="none" stroke="#ffd36e" stroke-width="4" opacity="${o.toFixed(2)}"/>`), text(clamp(px, plot.x + half, box.x + box.w - half - 20), Math.max(py - 26, box.y + 92), 24, label, { a: 'middle', w: 800, fill: '#ffd36e', o }));
    }
    // The trades: a badge on the line, a ring as it lands and the amount rising from it.
    for (const x of r.marks) {
      if (x.t > t) continue;
      const since = (t - x.t) / total * play + Math.max(0, time - intro - play), pop = ease(since / .25), buy = x.side === 'buy', c = buy ? GAIN : '#ff6a3d', px = X(x.t), py = Y(r.at(x.t)), by = py + (buy ? 40 : -40);
      const ring = clamp(since / .7);
      ops.push(svg(`${ring < 1 ? `<circle cx="${f1(px)}" cy="${f1(py)}" r="${f1(12 + 80 * ease(ring))}" fill="none" stroke="${c}" stroke-width="4" opacity="${(1 - ring).toFixed(2)}"/>` : ''}<circle cx="${f1(px)}" cy="${f1(by)}" r="${f1(22 * pop)}" fill="${c}" stroke="#05070d" stroke-width="4"/>`));
      if (pop > .6) ops.push(text(px, by + 9, 25, buy ? 'B' : 'S', { a: 'middle', w: 800, fill: '#04120b' }));
      if (since < 1.1) ops.push(text(clamp(px, plot.x + 60, box.x + box.w - 90), by + (buy ? 72 : -36) + (buy ? 24 : -24) * ease(since / 1.1), 34, `${buy ? 'BUY' : 'SELL'} ${formatUsd(x.usd)}`, { a: 'middle', w: 800, fill: c, o: clamp((1.1 - since) / .4) }));
    }
    ops.push(...statRow([0, 1, 2].map(n => ease((time - .2 - n * .12) / .4)), l.inUsd + (Number(card.boughtUsd) - l.inUsd) * w, t));
    const fade = clamp(1 - time / .3); if (fade > 0) ops.push({ t: 'rect', x: 0, y: 0, w: W, h: H, fill: '#04050b', o: fade });
    return { W, H, ops };
  };
  return { seconds, fps, frames, W, H, still: { W, H, ops: still }, frame };
}

/* ---------- the video edit ---------- */

/** The artworks of an edit's shots: the user's own first and last, others between. */
export function editThemes(theme) { const out = [themeOf(theme).key]; for (let i = 1; i < EDIT.shots.length - 1; i++) out.push(nextTheme(theme, i)); return [...out, out[0]]; }

/** The edit as layers: { seconds, fps, stillFrom (when `still`, the finished card, comes in), frame(i), shots }. finished: sceneOps() of the card. */
export function editScene(card, look, finished) {
  const L = lookOf(look), P = L.portrait, { W, H } = designSize(P), { fps, shots } = EDIT, themes = editThemes(L.theme);
  const starts = shots.map((_, i) => shots.slice(0, i).reduce((a, b) => a + b, 0)), seconds = starts.at(-1) + shots.at(-1), frames = Math.round(seconds * fps);
  const cx = W / 2, cy = H / 2, neg = Number(card.pnlUsd) < 0, color = neg ? LOSS : GAIN, unit = Math.min(W, H) / 1080;
  const fit = (body, h, max = W * .84) => Math.min(h, max / glyphWidth(body) * 100);
  const sold = Number(card.soldUsd) > 0 && !(Number(card.holdUsd) > Number(card.soldUsd));
  const frame = i => {
    const time = i / fps; let n = shots.length - 1; while (n > 0 && time < starts[n] - 1e-6) n--;
    const t = time - starts[n], accent = themeOf(themes[n]).accent, hit = 1 + .5 * Math.exp(-t * 16), ops = [];
    const dim = n < shots.length - 1 ? .5 : 0; if (dim) ops.push({ t: 'rect', x: 0, y: 0, w: W, h: H, fill: '#04050b', o: dim });
    const streaks = (count, col) => { let s = ''; for (let k = 0; k < count; k++) { const a = (k * 2.399) % (2 * Math.PI), v = ((((k * 7919) % 997) / 997 + t * 1.6) % 1), r0 = (.12 + v * 1.1) * W * .7, len = (40 + 260 * v) * unit; s += `<line x1="${f1(cx + Math.cos(a) * r0)}" y1="${f1(cy + Math.sin(a) * r0)}" x2="${f1(cx + Math.cos(a) * (r0 + len))}" y2="${f1(cy + Math.sin(a) * (r0 + len))}" stroke="${k % 3 ? col : '#fff'}" stroke-width="${f1(2 + 4 * v)}" stroke-linecap="round" opacity="${(v * .8).toFixed(2)}"/>`; } return svg(s); };
    const ring = col => { const u = clamp(t / .6); return svg(`<circle cx="${cx}" cy="${cy}" r="${f1((140 + 900 * ease(u)) * unit)}" fill="none" stroke="${col}" stroke-width="${f1(16 * (1 - u) + 1)}" opacity="${(1 - u).toFixed(2)}"/>`); };
    const label = (body, y, o = 1) => { const s = 44 * unit; return text(cx + 6 * unit, y, s, body, { a: 'middle', ls: 14 * unit, o: o * .9, w: 800 }); };
    const slam = (name, value, col) => { const h = fit(value, 270 * unit) * hit; ops.push(ring(col), label(name, cy - 190 * unit, ease(t / .2)), figure(value, cx, cy - h / 2 + 10 * unit, h, col)); };
    if (n === 0) {
      const size = 230 * unit * (.7 + .3 * ease(t / .5)) * (1 + .5 * clamp((t - .65) / .25) ** 2);
      ops.push(streaks(70, '#adff45'), { ...brandOps(cx - size / 2, cy, { size })[0] }, { ...brandOps(cx - size / 2, cy, { size, glow: false })[1] });
    } else if (n === 1) {
      const s = 250 * unit * hit, tick = `$${clip(card.symbol, 12)}`, fs = Math.min(200 * unit, W * .86 / (tick.length * .72)) * (.6 + .4 * hit);
      ops.push(ring(accent), { t: 'image', key: 'icon', x: cx - s / 2, y: cy - 90 * unit - s / 2, w: s, h: s, o: 1, fallback: String(card.symbol ?? '?').slice(0, 2).toUpperCase(), ring: accent }, text(cx, cy + 240 * unit, fs, tick, { a: 'middle', w: 800 }));
    } else if (n === 2) slam('BOUGHT', formatUsd(card.boughtUsd), INK);
    else if (n === 3) slam(sold ? 'SOLD' : 'HOLDING', formatUsd(sold ? card.soldUsd : card.holdUsd), accent);
    else if (n === 4) {
      const u = ease(t / .9), v = formatPct(Number(card.pnlPct ?? 0) * u), end = formatPct(card.pnlPct ?? 0), h = fit(end.length > v.length ? end : v, 330 * unit) * (1 + .12 * Math.exp(-Math.max(0, t - .9) * 14) * (t >= .9));
      ops.push(streaks(40, color), label(neg ? 'DOWN' : 'UP', cy - 230 * unit, ease(t / .2)), figure(v, cx, cy - h / 2 + 10 * unit, h, color, { sw: 13 }));
    } else ops.push(...finished.filter(o => o.fx).map((o, k) => ({ ...o, cy: ((o.cy - (90 + (k * 37) % 120) * t) % H + H) % H, cx: o.cx + Math.sin(t * 1.3 + k) * 14 })));
    // A short flash on every cut.
    const flash = n ? .75 * Math.exp(-t * 22) : 0, black = clamp(1 - time / .2); if (flash > .02) ops.push({ t: 'rect', x: 0, y: 0, w: W, h: H, fill: n % 2 ? '#ffffff' : accent, o: flash }); if (black > 0) ops.push({ t: 'rect', x: 0, y: 0, w: W, h: H, fill: '#04050b', o: black });
    return { W, H, ops };
  };
  return { seconds, fps, frames, W, H, shots, themes, stillFrom: starts.at(-1), still: { W, H, ops: finished.filter(o => !o.fx) }, frame };
}
