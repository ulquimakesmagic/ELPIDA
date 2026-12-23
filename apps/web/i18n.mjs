// Languages (Malik, 23 December 2026: "available in multiple languages ... and also have Chinese language too").
//
// The site is written in English. A language's dictionary (assets/i18n/<code>.json) maps an English interface string to
// its translation; ui.mjs passes every text child and the aria-label, placeholder and title of h() through tr(), and
// translatePage() does the same for the static page (index.html). Strings without a translation stay in English, so a
// language can grow page by page. Token names, tickers, addresses and numbers are never in a dictionary.
//
// The language is the visitor's choice (saved in this browser) or, before they choose, the first of their browser's
// languages that Elpida offers. The dictionary loads before the first render (top-level await), so nothing flashes in
// English first; if it can't be loaded the site stays in English.

export const LANGUAGES = [
  { code: 'en', name: 'English' },
  { code: 'zh-CN', name: '简体中文' },
  { code: 'es', name: 'Español' },
  { code: 'pt', name: 'Português' },
  { code: 'ru', name: 'Русский' },
  { code: 'tr', name: 'Türkçe' },
  { code: 'ko', name: '한국어' },
  { code: 'ja', name: '日本語' },
  { code: 'vi', name: 'Tiếng Việt' },
  { code: 'fr', name: 'Français' },
  { code: 'id', name: 'Bahasa Indonesia' },
];
const CODES = new Set(LANGUAGES.map(l => l.code));
const KEY = 'elpida:lang';
/** Languages written without spaces between sentences: a translation drops the English string's edge spaces. */
const NO_SPACES = new Set(['zh-CN', 'ja']);

/** The language to show: the saved choice, else the first browser language Elpida offers, else English. */
export function pickLanguage(saved, preferred = []) {
  if (CODES.has(saved)) return saved;
  for (const raw of preferred) {
    const p = String(raw ?? '').toLowerCase();
    if (!p) continue;
    if (p.startsWith('zh')) return 'zh-CN';
    const base = p.split('-')[0];
    const hit = LANGUAGES.find(l => l.code.toLowerCase() === p || l.code.toLowerCase().split('-')[0] === base);
    if (hit) return hit.code;
  }
  return 'en';
}

let dict = null, patterns = [];
export let lang = 'en';
const escape = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/** Dictionary keys with {0}, {1}… are patterns: "Page {0} of {1}" matches "Page 2 of 5". */
const compile = d => Object.entries(d ?? {}).filter(([k]) => /\{\d\}/.test(k)).map(([k, t]) => {
  const order = [...k.matchAll(/\{(\d)\}/g)].map(m => Number(m[1]));
  return { re: new RegExp(`^${escape(k).replace(/\\\{\d\\\}/g, '(.+?)')}$`), order, t, fixed: k.replace(/\{\d\}/g, '').length };
}).sort((a, b) => b.fixed - a.fixed); // the most specific pattern first: "Page {0} of {1}" before "Page {0}"
const fill = (p, m) => p.t.replace(/\{(\d)\}/g, (_, i) => { const v = m[p.order.indexOf(Number(i)) + 1] ?? ''; return /[A-Za-z]{2}/.test(v) ? find(v) ?? v : v; });
function find(core) {
  const t = dict[core];
  if (typeof t === 'string' && t) return t;
  for (const p of patterns) { const m = core.match(p.re); if (m) return fill(p, m); }
  return null;
}

/** `text` in the current language when the dictionary has it (its leading and trailing spaces kept), else `text`. */
export function tr(text) {
  if (!dict || typeof text !== 'string') return text;
  const core = text.trim();
  if (!core) return text;
  const t = find(core);
  if (t == null) return text;
  if (NO_SPACES.has(lang)) return t;
  return text.slice(0, text.length - text.trimStart().length) + t + text.slice(text.trimEnd().length);
}

/** Use `d` as the dictionary for `code` (tests, and the loader below). */
export function useDictionary(code, d) { lang = code; dict = d && typeof d === 'object' ? d : null; patterns = compile(dict); }

/** Runs `build` with translation off: for legal text, which stays in English word for word. */
export function inEnglish(build) { const d = dict, p = patterns; dict = null; patterns = []; try { return build(); } finally { dict = d; patterns = p; } }

const ATTRS = ['aria-label', 'placeholder', 'title'];
/** Translates the text and labels already in `root` (the static page). Skips scripts, styles and [data-no-i18n]. */
export function translatePage(root = globalThis.document?.body) {
  if (!dict || !root) return;
  const skip = el => el.closest?.('script, style, [data-no-i18n]');
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (skip(node.parentElement)) continue;
    const next = tr(node.nodeValue);
    if (next !== node.nodeValue) node.nodeValue = next;
  }
  for (const el of root.querySelectorAll('[aria-label], [placeholder], [title]')) {
    if (skip(el)) continue;
    for (const a of ATTRS) if (el.hasAttribute(a)) { const v = el.getAttribute(a), next = tr(v); if (next !== v) el.setAttribute(a, next); }
  }
}

/** Saves the visitor's choice and reloads, so every page and label is built in the new language. */
export function setLanguage(code) {
  if (!CODES.has(code)) return;
  try { localStorage.setItem(KEY, code); } catch {}
  location.reload();
}

if (typeof document !== 'undefined' && typeof navigator !== 'undefined') {
  let saved = null;
  try { saved = localStorage.getItem(KEY); } catch {}
  const code = pickLanguage(saved, navigator.languages?.length ? navigator.languages : [navigator.language]);
  if (document.documentElement) document.documentElement.lang = code;
  if (code !== 'en') {
    try {
      const v = new URL(import.meta.url).searchParams.get('v');
      const r = await fetch(`/assets/i18n/${code}.json${v ? `?v=${encodeURIComponent(v)}` : ''}`);
      if (r.ok) useDictionary(code, await r.json());
    } catch {}
  }
}
