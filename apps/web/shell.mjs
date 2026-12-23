import {bindSearch} from './search.mjs';
// App shell behaviour: the dock (collapsed, widened on hover or focus, or pinned), the colour theme,
// keyboard search (Ctrl/⌘ K), the phone search sheet and the "Last sale" strip in the top bar.
// Views and data stay in app.mjs; this module only drives the frame around them.
import { $, $$, h, avatar } from './ui.mjs';
import { LANGUAGES, lang, setLanguage, tr, translatePage } from './i18n.mjs';
import { nowSeconds } from './clock.mjs';
import { chainIcon } from './chain-ui.mjs';

const store = {
  get(key) { try { return localStorage.getItem(key); } catch { return null; } },
  set(key, value) { try { localStorage.setItem(key, value); } catch {} },
};

/* ---------- Theme ---------- */
export function currentTheme() { return document.documentElement.getAttribute('data-theme') === 'light' ? 'light' : 'dark'; }
/** `remember`: the visitor chose it (the toggle), so later visits open in it; otherwise the page shows it only. */
export function setTheme(theme, { remember = false } = {}) {
  document.documentElement.setAttribute('data-theme', theme);
  if (remember) store.set('elpida:theme-choice', theme);
  $$('[data-theme-toggle]').forEach(button => button.setAttribute('aria-label', tr(theme === 'light' ? 'Switch to dark mode' : 'Switch to light mode')));
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', theme === 'light' ? '#f7f8f3' : '#08090b');
}

/* ---------- Dock ---------- */
function initDock() {
  const shell = $('#app-shell'), dock = $('#dock'), pin = $('#dock-pin');
  if (!shell || !dock) return;
  const root = document.documentElement;
  let hovered = false, timer = null;
  const pinned = () => root.hasAttribute('data-dock-pinned');
  const apply = () => { shell.dataset.dock = pinned() || hovered || dock.contains(document.activeElement) ? 'open' : 'closed'; };
  const later = (fn, ms) => { clearTimeout(timer); timer = setTimeout(fn, ms); };
  dock.addEventListener('mouseenter', () => { hovered = true; later(apply, 70); });
  dock.addEventListener('mouseleave', () => { hovered = false; later(apply, 140); });
  dock.addEventListener('focusin', () => { clearTimeout(timer); apply(); });
  dock.addEventListener('focusout', event => { if (!dock.contains(event.relatedTarget)) later(apply, 0); });
  pin?.addEventListener('click', () => {
    const next = !pinned();
    root.toggleAttribute('data-dock-pinned', next);
    store.set('elpida:dock', next ? 'pinned' : 'auto');
    pin.setAttribute('aria-pressed', String(next));
    pin.setAttribute('aria-label', next ? 'Let the sidebar collapse' : 'Keep the sidebar open');
    apply();
  });
  pin?.setAttribute('aria-pressed', String(pinned()));
  apply();
}

/* ---------- Search ---------- */
function initSearch(onSearch){bindSearch({input:$('#top-search-input'),sheet:$('#search-dialog'),sheetInput:$('#sheet-search-input'),topForm:$('#top-search'),sheetForm:$('#sheet-search'),mobileButton:$('#mobile-search-button'),document,onSearch});}
/** Keeps the top bar search in step with a query typed elsewhere (the Explore filter). */
export function syncSearch(value) { for (const field of [$('#top-search-input'), $('#sheet-search-input')]) if (field && field.value !== value) field.value = value; }

/* ---------- Last sale strip ---------- */
const ago = seconds => { const s = Math.max(0, Math.round(seconds)); return s < 60 ? `${s}s ago` : s < 3600 ? `${Math.floor(s / 60)}m ago` : s < 86400 ? `${Math.floor(s / 3600)}h ago` : `${Math.floor(s / 86400)}d ago`; };
let saleSignature = '';
/** trades: [{network, address, name, symbol, image, side, timestamp}] newest first. Empty hides the strip. */
export function renderLastSale(trades, { href, networkName = () => null }) {
  const strip = $('#last-sale'), items = $('#last-sale-items');
  if (!strip || !items) return;
  // Only buys from the last 24 hours (Malik, 7 December 2026): with nothing recent the strip hides instead of showing old sales.
  const recent = nowSeconds() - 86400;
  const list = (trades ?? []).filter(t => t.side === 'buy' && Number(t.timestamp) >= recent).slice(0, 12);
  strip.hidden = !list.length;
  if (!list.length) { items.replaceChildren(); saleSignature = ''; return; }
  const now = nowSeconds();
  const item = t => {
    const network = networkName(t.network);
    return h('a.sale-item', { href: href(t), title: `${t.name ?? t.symbol}${network ? ` on ${network}` : ''} · bought ${ago(now - t.timestamp)}` },
      avatar({ symbol: t.symbol, name: t.name, metadata: { image: t.image ?? '', brandingVersion: t.brandingVersion } }, '', { size: 32 }), h('strong', t.symbol ?? t.name ?? 'Token'),
      network ? chainIcon(t.network, { label: network }) : null, h('span', { 'data-side': t.side }, `Bought ${ago(now - t.timestamp)}`));
  };
  const signature = JSON.stringify(list.map(t => [t.network, t.address, t.timestamp]));
  const rows = list.map(item);
  items.replaceChildren(...rows);
  items.removeAttribute('data-scroll');
  // Scroll only when the strip overflows: a duplicate set makes the loop seamless; ~40px per second.
  requestAnimationFrame(() => {
    const track = items.parentElement, width = items.scrollWidth;
    if (!track || width <= track.clientWidth + 4) return;
    const copies = list.map(item); copies.forEach(node => { node.setAttribute('aria-hidden', 'true'); node.tabIndex = -1; });
    items.append(...copies);
    const gap = parseFloat(getComputedStyle(items).columnGap) || 26;
    items.style.setProperty('--marquee-shift', `-${width + gap}px`);
    items.style.setProperty('--marquee-duration', `${Math.max(18, Math.round((width + gap) / 40))}s`);
    if (signature !== saleSignature || !items.hasAttribute('data-scroll')) items.setAttribute('data-scroll', '');
  });
  saleSignature = signature;
}

/* ---------- Start ---------- */
/** The language picker in the footer (23 December 2026). Each option is written in its own language. */
function initLanguage() {
  const select = $('#lang-select');
  if (!select) return;
  select.replaceChildren(...LANGUAGES.map(l => { const o = document.createElement('option'); o.value = l.code; o.textContent = l.name; o.lang = l.code; o.selected = l.code === lang; return o; }));
  select.addEventListener('change', () => setLanguage(select.value));
}

export function initShell({ onSearch = () => {}, onHow = () => {} } = {}) {
  translatePage(document.body);
  initLanguage();
  setTheme(currentTheme());
  $$('[data-theme-toggle]').forEach(button => button.addEventListener('click', () => setTheme(currentTheme() === 'light' ? 'dark' : 'light', { remember: true })));
  $$('[data-open-how]').forEach(button => button.addEventListener('click', onHow));
  initDock();
  initSearch(onSearch);
}
