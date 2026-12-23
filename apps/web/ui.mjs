import { nowSeconds } from './clock.mjs';
import { freshUsd } from './discovery.mjs';
// Small DOM and formatting helpers shared by every Elpida view. All dynamic text goes through
// textContent; no untrusted value is ever inserted as HTML.
import { normalizeMetadata } from './metadata.mjs';
import { tr } from './i18n.mjs';

export const $ = selector => document.querySelector(selector);
export const $$ = selector => [...document.querySelectorAll(selector)];
const SVG = 'http://www.w3.org/2000/svg';

/** h('div.class#id', {attrs, on: {click}}, ...children). Strings become text nodes. */
export function h(spec, attrs, ...children) {
  if (attrs === null || typeof attrs !== 'object' || attrs instanceof Node || Array.isArray(attrs)) { if (attrs !== undefined && attrs !== null) children.unshift(attrs); attrs = {}; }
  const [, tag = 'div', rest = ''] = spec.match(/^([a-z0-9-]*)(.*)$/i);
  const node = document.createElement(tag || 'div');
  for (const part of rest.match(/[.#][^.#]+/g) ?? []) part[0] === '.' ? node.classList.add(part.slice(1)) : (node.id = part.slice(1));
  for (const [key, value] of Object.entries(attrs)) {
    if (value === undefined || value === null || value === false) continue;
    if (key === 'on') for (const [event, handler] of Object.entries(value)) node.addEventListener(event, handler);
    else if (key === 'class') node.className += ` ${value}`;
    else if (key === 'text') node.textContent = tr(value);
    else if (key === 'aria-label' || key === 'placeholder' || key === 'title') node.setAttribute(key, tr(String(value)));
    // `element.style` is read-only, so assigning it throws and the catch below falls back to a style
    // attribute, which `style-src 'self'` blocks. Write through CSSOM instead: allowed by CSP.
    else if (key === 'style') { if (typeof value === 'string') node.style.cssText = value; else Object.assign(node.style, value); }
    else if (key in node && !key.startsWith('aria') && !key.startsWith('data') && key !== 'list' && key !== 'for') { try { node[key] = value; } catch { node.setAttribute(key, value); } }
    else node.setAttribute(key, value === true ? '' : value);
  }
  append(node, children);
  return node;
}
export function append(node, children) {
  for (const child of children.flat(Infinity)) {
    if (child === undefined || child === null || child === false) continue;
    // Interface text is translated (i18n.mjs); numbers and anything not in the dictionary stay as they are.
    node.append(child instanceof Node ? child : document.createTextNode(typeof child === 'string' ? tr(child) : String(child)));
  }
  return node;
}
export function icon(name, cls = '') {
  const svg = document.createElementNS(SVG, 'svg');
  svg.setAttribute('class', `icon ${cls}`.trim()); svg.setAttribute('aria-hidden', 'true');
  const use = document.createElementNS(SVG, 'use'); use.setAttribute('href', `/assets/icons.svg#i-${name}`);
  svg.append(use); return svg;
}
export const short = value => value ? `${value.slice(0, 6)}…${value.slice(-4)}` : '—';
export const number = (value, max = 2) => Number(value || 0).toLocaleString('en-US', { maximumFractionDigits: max });
export const compact = value => Number(value || 0).toLocaleString('en-US', { notation: 'compact', maximumFractionDigits: 2 });
const SUBSCRIPT = '₀₁₂₃₄₅₆₇₈₉';
/** DEX-style price: $0.0₅51 means $0.0000051. */
export function formatPrice(value, prefix = '$') {
  if (!Number.isFinite(value) || value <= 0) return '—';
  if (value >= 0.01) return `${prefix}${number(value, 4)}`;
  const [mantissa, exponent] = value.toExponential(3).split('e');
  const zeros = -Number(exponent) - 1;
  if (zeros < 4) return `${prefix}${Number(value.toPrecision(4))}`;
  return `${prefix}0.0${[...String(zeros)].map(d => SUBSCRIPT[d]).join('')}${mantissa.replace('.', '').replace(/0+$/, '')}`;
}
/** Price and market values for a token, in its trading pair (the native coin or the paired asset). No dollar conversion. */
export function pricing(token) {
  const supply = Number(token.supply), sold = Number(token.sold), reserve = Number(token.reserve);
  const price = Number(token.spotPrice ?? (supply - sold > 0 ? reserve / (supply - sold) : 0));
  // Elpida's headline cap uses the current total supply, including inventory in the curve or pool.
  const circulating = Number(token.circulatingSupply ?? NaN);
  return { price, fdv: price * supply, marketCap: price * supply, circulating, supply };
}
/** The dollar rate to display (see `freshUsd`: a missed price refresh does not blank every dollar value). */
export function usdRate(token) { return freshUsd(token, nowSeconds()); }
// Price, market cap, liquidity and volume are only ever shown in dollars (Malik, 6 November 2026): never in the pair
// asset. Without any dollar reference they show a dash.
export const fmtPrice = token => usdRate(token)!==null ? formatPrice(pricing(token).price*usdRate(token)) : '—';
export const fmtValue = (value, token) => usdRate(token)!==null ? '$'+compact(Number(value)*usdRate(token)) : '—';
export function progressOf(token) {
  const cap = Number(token.saleCap ?? token.supply);
  return Math.min(100, Math.max(0, cap > 0 ? Number(token.sold) / cap * 100 : 0));
}
/** Lifecycle in plain words, shared by cards, the token page and the portfolio. */
export function lifecycle(token) {
  if (token.graduated) return { key: 'dex', label: 'Graduated', chip: 'chip-positive' };
  if (token.complete) return { key: 'complete', label: 'Migrating', chip: 'chip-dawn' };
  return { key: 'curve', label: 'On bonding curve', chip: '' };
}
export function bar(percent, done = false, label = 'Bonding curve progress') {
  const track = h('div.bar', { role: 'progressbar', 'aria-valuemin': '0', 'aria-valuemax': '100', 'aria-valuenow': String(Math.round(percent)), 'aria-label': label, 'data-state': done ? 'done' : 'open' });
  const fill = h('span'); track.append(fill);
  requestAnimationFrame(() => { fill.style.width = `${percent}%`; });
  return track;
}
export function safeImage(src) { try { return normalizeMetadata({ image: src }).image; } catch { return ''; } }
/** Displayed size of each avatar style, in CSS pixels; the server sends a thumbnail at least twice that wide. */
const AVATAR_SIZES = { 'tc-image': 256, 'avatar-xl': 256, 'koth-avatar': 96, 'lc-avatar': 82 };
/**
 * A logo stored on this server (`/api/content/<cid>`) as a small WebP thumbnail instead of the uploaded original, which
 * can be megabytes (PageSpeed, 14 Nov). Other image URLs are returned unchanged.
 */
/**
 * An image Elpida itself served under its former Railway address (a test token launched before elpida.fun had its own
 * domain still points there; that address now refuses requests, PageSpeed 14 Nov) becomes the same path on this site.
 */
export function ownImagePath(src) {
  try {
    const u = new URL(String(src));
    if (u.protocol === 'https:' && /^elpida[a-z0-9-]*\.up\.railway\.app$/.test(u.hostname) && /^\/(assets|api\/content)\//.test(u.pathname)) return u.pathname + u.search;
  } catch { /* relative or invalid: unchanged */ }
  return src;
}
export function thumbnailUrl(src, cssPixels = 64, fit = 'cover') {
  src = ownImagePath(src);
  if (!/^\/api\/content\/[A-Za-z0-9]+$/.test(String(src))) return src;
  return `${src}?w=${Math.min(512, Math.ceil(cssPixels * 2))}${fit === 'inside' ? '&fit=inside' : ''}`;
}
export function avatarThumbnailUrl(src, cls = '', fit = cls === 'tc-image' ? 'inside' : 'cover') {
  return thumbnailUrl(src, AVATAR_SIZES[cls] ?? 64, fit);
}
export function artworkVariantUrl(src, width, kind = 'image', format = 'webp') {
  src = ownImagePath(src);
  return /^\/api\/content\/[A-Za-z0-9]+$/.test(String(src)) ? `${src}?asset=${kind}&w=${width}&format=${format}` : src;
}

function fallbackAsset(img, source, onMissing) {
  img.removeAttribute('srcset');
  if (img.getAttribute('src') !== source && !img.dataset.original) {
    img.dataset.original = 'true'; img.src = source; return;
  }
  const cid = source.match(/\/ipfs\/([a-zA-Z0-9]+)$/)?.[1];
  if (cid && !img.dataset.gateway) {
    img.dataset.gateway = 'true';
    img.src = `https://dweb.link/ipfs/${cid}`;
    return;
  }
  onMissing();
}

export function tokenBanner(token, { priority = false, compact = false, onMissing } = {}) {
  let source;
  try { source = normalizeMetadata({ banner: token?.metadata?.banner }).banner; } catch { return null; }
  if (!source) return null;
  const animate = !compact && token.metadata.animatedBanner && !matchMedia('(prefers-reduced-motion: reduce)').matches;
  const img = h('img.token-banner', { alt: '', src: animate ? source : artworkVariantUrl(source, compact ? 600 : 900, 'banner'), decoding: 'async', loading: priority ? 'eager' : 'lazy', referrerPolicy: 'no-referrer' });
  if (!compact && !animate && artworkVariantUrl(source, 600, 'banner') !== source) {
    img.srcset = [600, 900, 1500].map(width => `${artworkVariantUrl(source, width, 'banner')} ${width}w`).join(', ');
    img.sizes = '(max-width: 680px) calc(100vw - 32px), 900px';
  }
  if (priority) img.fetchPriority = 'high';
  img.addEventListener('error', () => fallbackAsset(img, source, () => onMissing ? onMissing() : img.remove()));
  return img;
}
export function avatar(token, cls = '', { priority = false, fit, size } = {}) {
  const box = h(`div.avatar${cls ? '.' + cls : ''}`);
  const image = safeImage(token?.metadata?.image ?? token?.image ?? '');
  const initials = h('span.initials', { text: (token?.symbol || token?.name || '?').slice(0, 2).toUpperCase() });
  if (image) {
    const sizes = { 'avatar-xl': 512, 'avatar-lg': 512, 'tc-image': 64, 'koth-avatar': 128, 'lc-avatar': 64, 'analytics-avatar': 32 };
    const standard = token?.metadata?.brandingVersion === 'v1';
    const animate = cls === 'avatar-lg' && token?.metadata?.animatedImage && !matchMedia('(prefers-reduced-motion: reduce)').matches;
    const thumb = animate ? image : standard ? artworkVariantUrl(image, size ?? sizes[cls] ?? 64) : avatarThumbnailUrl(image, cls, fit);
    const img = h('img', { alt: '', src: thumb, referrerPolicy: 'no-referrer', loading: priority ? 'eager' : 'lazy', decoding: 'async' });
    if (priority) img.setAttribute('fetchpriority', 'high');
    // A thumbnail that fails falls back to the original once; an original that fails shows the initials.
    img.addEventListener('error', () => fallbackAsset(img, image, () => img.replaceWith(initials)));
    box.append(img);
  } else box.append(initials);
  return box;
}
export function metadataLinks(metadata) {
  const links = h('div.links');
  let safe; try { safe = normalizeMetadata(metadata ?? {}); } catch { return links; }
  for (const [field, label, glyph] of [['website', 'Website', 'globe'], ['twitter', 'X', 'at-sign'], ['telegram', 'Telegram', 'send'], ['discord', 'Discord', 'message-circle']]) {
    if (!safe[field]) continue;
    links.append(h('a', { href: safe[field], target: '_blank', rel: 'noopener noreferrer' }, icon(glyph, 'icon-sm'), label));
  }
  return links;
}
export function copyButton(value, label = short(value)) {
  return h('button.copy', { type: 'button', 'aria-label': `Copy ${value}`, on: { click: async () => { try { await navigator.clipboard.writeText(value); toast('Copied to clipboard.', { kind: 'success' }); } catch { toast(value); } } } }, label, icon('copy', 'icon-sm'));
}
export function callout(kind, glyph, ...content) { return h(`div.callout${kind ? '.callout-' + kind : ''}`, { role: kind === 'error' ? 'alert' : undefined }, icon(glyph), h('div', ...content)); }
export function field({ label, optional, hint, control, error, id }) {
  // Wrappers (an input with a unit suffix) label their inner form control.
  const target = control.matches('input, select, textarea') ? control : control.querySelector('input, select, textarea') ?? control;
  const fid = id ?? (target.id || `f-${Math.random().toString(36).slice(2, 8)}`);
  target.id = fid;
  const hintNode = hint ? h('p.hint', { id: `${fid}-hint` }, hint) : null;
  const errorNode = h('p.error-text', { id: `${fid}-error`, role: 'alert' }, error ?? '');
  target.setAttribute('aria-describedby', [hintNode && `${fid}-hint`, `${fid}-error`].filter(Boolean).join(' '));
  return h('div.field', h('label', { for: fid }, label, optional ? h('span.opt', 'Optional') : null), control, hintNode, errorNode);
}
export function setError(control, message) {
  const node = document.getElementById(`${control.id}-error`);
  if (node) node.textContent = message ?? '';
  control.setAttribute('aria-invalid', message ? 'true' : 'false');
}
export function errorText(error) {
  if (error?.code === 4001 || error?.code === 'ACTION_REJECTED' || /user rejected|rejected the request|denied/i.test(error?.message ?? '')) return 'You cancelled the request in your wallet. Nothing was submitted.';
  const text = error?.reason ?? error?.shortMessage ?? error?.message ?? 'Something went wrong. Try again.';
  // ethers' "could not coalesce error": the wallet's own words are inside; show those instead (24 Nov 2026).
  if(/could not coalesce/i.test(text)){const inner=error?.error?.message??error?.info?.error?.message??error?.payload?.error?.message;return inner?`Your wallet refused: ${String(inner).slice(0,160)}`:'Your wallet answered in a form Elpida could not read. Unlock it, make sure the account shown above is selected, and try again.';}
  if(/missing revert data/i.test(text))return 'The network could not simulate this transaction and returned no explanation. Refresh and retry. If you already confirmed a request, check wallet activity before retrying.';
  if(/StaleOraclePrice|stale oracle/i.test(text))return 'The launch price feed is stale. Wait for its next update, then refresh and retry.';
  if(/FeeQuoteMoved/i.test(text))return 'The fee moved beyond your 1% cap. Refresh the quote and try again.';
  if(/InvalidOracleRound|OracleUnavailable/i.test(text))return 'A verified launch price is unavailable. Refresh later; no launch was submitted.';
  if(/["'(\s]token address["')]/i.test(text)||/^token address$/i.test(text))return 'This launch could not pick a token address for that pair from your wallet right now. Nothing was submitted. Try again after the next launch on Elpida, or pair it with ETH or USDC.';
  if (/insufficient funds/i.test(text)) return 'Your wallet does not have enough funds for this transaction and its network fee.';
  return text;
}

let toastId = 0;
/** Notifications: kind = info | success | error; link = {href, label}. */
export function toast(message, { kind = 'info', link, duration } = {}) {
  const region = $('#toasts'); if (!region) return;
  const id = ++toastId;
  const item = h('div.toast', { 'data-kind': kind, 'data-id': String(id) }, icon(kind === 'error' ? 'circle-alert' : kind === 'success' ? 'circle-check' : 'info'),
    h('div', h('span.toast-text', message), link ? h('div', h('a', { href: link.href, target: '_blank', rel: 'noopener noreferrer' }, link.label ?? 'View transaction')) : null),
    h('button', { type: 'button', 'aria-label': 'Dismiss', on: { click: () => item.remove() } }, icon('x', 'icon-sm')));
  region.append(item);
  while (region.children.length > 3) region.firstChild.remove();
  setTimeout(() => item.remove(), duration ?? (kind === 'error' ? 12000 : link ? 14000 : 6000));
  return item;
}
export function closeOnBackdrop(dialog) {
  dialog.addEventListener('click', event => {
    if (event.target !== dialog) return;
    const r = dialog.getBoundingClientRect();
    if (event.clientX < r.left || event.clientX > r.right || event.clientY < r.top || event.clientY > r.bottom) dialog.close();
  });
}
export const storage = {
  get(key) { try { return JSON.parse(sessionStorage.getItem(key)); } catch { return null; } },
  set(key, value) { try { sessionStorage.setItem(key, JSON.stringify(value)); } catch {} },
  remove(key) { try { sessionStorage.removeItem(key); } catch {} },
};

/**
 * Large values the session store cannot hold, such as a launch draft's logo and banner (Malik, 19 December 2026: "the
 * token launch draft ... retains only text and not the icon/banner"). Kept in IndexedDB, which has room for images;
 * every call resolves, to null when the browser has no IndexedDB or refuses it.
 */
const ART_DB = 'elpida', ART_STORE = 'kv';
let artDb = null;
function openArt() {
  if (artDb) return artDb;
  artDb = new Promise(resolve => {
    try {
      const req = globalThis.indexedDB?.open(ART_DB, 1);
      if (!req) return resolve(null);
      req.onupgradeneeded = () => { if (!req.result.objectStoreNames.contains(ART_STORE)) req.result.createObjectStore(ART_STORE); };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    } catch { resolve(null); }
  });
  return artDb;
}
async function artCall(mode, run) {
  const db = await openArt();
  if (!db) return null;
  return new Promise(resolve => {
    try {
      const req = run(db.transaction(ART_STORE, mode).objectStore(ART_STORE));
      req.onsuccess = () => resolve(req.result ?? null);
      req.onerror = () => resolve(null);
    } catch { resolve(null); }
  });
}
export const artStore = {
  get: key => artCall('readonly', st => st.get(key)),
  set: (key, value) => artCall('readwrite', st => st.put(value, key)),
  remove: key => artCall('readwrite', st => st.delete(key)),
};

/** Market cap in dollars only (see fmtPrice). */
export const fmtMarketCap = (token, value = pricing(token).marketCap) => usdRate(token) === null ? '—' : '$' + compact(Number(value) * usdRate(token));
