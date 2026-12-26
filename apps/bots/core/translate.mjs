// English for tickers and names in other scripts (Malik, 26 Dec 2026: "I want you to make translation for tickets not in
// English"), so a card shows $我要一杯 (I want a cup). Tickers and names are public token data. The translation comes from
// MyMemory's public API (api.mymemory.translated.net, free, no key, a few thousand words a day per server; the source
// language is read from the script, since the API wants one) and Google Translate's public web endpoint
// (translate.googleapis.com, client=gtx, no key), asked side by side: the first good answer wins (26 Dec 2026: MyMemory
// alone left $我要一杯 untranslated live). Each text is asked once per server and kept.

const API = 'https://api.mymemory.translated.net/get', GOOGLE = 'https://translate.googleapis.com/translate_a/single';
const SCRIPTS = [
  [/[\u3040-\u30ff]/, 'ja'],            // kana means Japanese, even with kanji
  [/[\uac00-\ud7af\u1100-\u11ff]/, 'ko'],
  [/[\u4e00-\u9fff\u3400-\u4dbf]/, 'zh-CN'],
  [/[\u0400-\u04ff]/, 'ru'],
  [/[\u0600-\u06ff]/, 'ar'],
  [/[\u0e00-\u0e7f]/, 'th'],
  [/[\u0590-\u05ff]/, 'he'],
  [/[\u0900-\u097f]/, 'hi'],
  [/[\u0370-\u03ff]/, 'el'],
  [/[\u0980-\u09ff]/, 'bn'],
];
/** The language to translate from, read from the text's script; null for Latin script, digits, symbols and emoji. */
export function sourceLanguage(text) {
  const s = String(text ?? '');
  for (const [re, lang] of SCRIPTS) if (re.test(s)) return lang;
  return null;
}
const clean = s => String(s ?? '').replace(/[\u0000-\u001f*`{}[\]<>]/g, '').replace(/\s+/g, ' ').trim();

const good = (out, q) => { const o = clean(out).slice(0, 60); return o && !/MYMEMORY|QUERY LENGTH|INVALID|LIMIT/i.test(o) && !sourceLanguage(o) && o.toLowerCase() !== q.toLowerCase() ? o : null; };
async function myMemory(q, lang, fetchImpl) {
  const r = await fetchImpl(`${API}?${new URLSearchParams({ q, langpair: `${lang}|en` })}`, { redirect: 'error', signal: AbortSignal.timeout(6_000), headers: { accept: 'application/json' } });
  if (!r.ok) throw new Error(`MyMemory ${r.status}`);
  const j = await r.json(), out = Number(j?.responseStatus) === 200 ? good(j?.responseData?.translatedText, q) : null;
  if (!out) throw new Error('MyMemory gave no English');
  return out;
}
async function google(q, fetchImpl) {
  const r = await fetchImpl(`${GOOGLE}?${new URLSearchParams({ client: 'gtx', sl: 'auto', tl: 'en', dt: 't', q })}`, { redirect: 'error', signal: AbortSignal.timeout(6_000), headers: { accept: 'application/json' } });
  if (!r.ok) throw new Error(`Google ${r.status}`);
  const j = await r.json(), out = Array.isArray(j?.[0]) ? good(j[0].map(x => (Array.isArray(x) ? x[0] : '')).join(''), q) : null;
  if (!out) throw new Error('Google gave no English');
  return out;
}
/** The English of `text`, or null when it is already in Latin script or neither service gave English back. */
export async function toEnglish(text, { fetchImpl = fetch } = {}) {
  const q = clean(text).slice(0, 120), lang = sourceLanguage(q);
  if (!q || !lang) return null;
  return Promise.any([myMemory(q, lang, fetchImpl), google(q, fetchImpl)]).catch(() => null);
}

export function installTranslate(Engine) {
  const P = Engine.prototype;
  /** The English of a ticker or name, from the cache only (for screens drawn without waiting); null when none yet. */
  P.englishNow = function (text) { return this.englishCache?.get(clean(text)) ?? null; };
  /** Fetches and keeps the English of each text in another script; waits at most `ms`. */
  P.translate = async function (texts, ms = 4_000) {
    this.englishCache ??= new Map(); this.englishAsked ??= new Map();
    const todo = [...new Set(texts.map(clean))].filter(t => t && sourceLanguage(t) && !this.englishCache.has(t));
    const jobs = todo.map(t => {
      if (!this.englishAsked.has(t)) {
        this.englishAsked.set(t, (this.translator ?? toEnglish)(t, { fetchImpl: this.fetchImpl }).then(v => { if (v) this.englishCache.set(t, v); else setTimeout(() => this.englishAsked.delete(t), 10 * 60_000).unref?.(); return v; }, () => null));
        if (this.englishAsked.size > 2000) this.englishAsked.delete(this.englishAsked.keys().next().value);
        if (this.englishCache.size > 2000) this.englishCache.delete(this.englishCache.keys().next().value);
      }
      return this.englishAsked.get(t);
    });
    if (jobs.length) await Promise.race([Promise.all(jobs), new Promise(r => { const t = setTimeout(r, ms); t.unref?.(); })]);
  };
  /** "$我要一杯 (I want a cup)", or "$PEPE" when there is nothing to translate. */
  P.tickerText = function (symbol) { const en = this.englishNow(symbol); return `$${clean(symbol)}${en ? ` (${en})` : ''}`; };
  P.nameText = function (name) { const en = this.englishNow(name); return `${clean(name)}${en ? ` (${en})` : ''}`; };
}
