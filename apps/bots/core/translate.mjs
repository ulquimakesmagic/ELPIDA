// English for tickers and names in other scripts (Malik, 26 Dec 2026: "I want you to make translation for tickets not in
// English"), so a card shows $我要一杯 (I want a cup). Tickers and names are public token data. The translation comes from
// MyMemory's public API (api.mymemory.translated.net, free, no key, a few thousand words a day per server); the source
// language is read from the script, since the API wants one. Each text is asked once per server and kept.

const API = 'https://api.mymemory.translated.net/get';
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

/** The English of `text`, or null when it is already in Latin script, the service did not answer or gave it back unchanged. */
export async function toEnglish(text, { fetchImpl = fetch } = {}) {
  const q = clean(text).slice(0, 120), lang = sourceLanguage(q);
  if (!q || !lang) return null;
  try {
    const r = await fetchImpl(`${API}?${new URLSearchParams({ q, langpair: `${lang}|en` })}`, { redirect: 'error', signal: AbortSignal.timeout(5_000), headers: { accept: 'application/json' } });
    if (!r.ok) return null;
    const j = await r.json(), out = clean(j?.responseData?.translatedText).slice(0, 60);
    if (Number(j?.responseStatus) !== 200 || !out || /MYMEMORY|QUERY LENGTH|INVALID/i.test(out) || sourceLanguage(out) || out.toLowerCase() === q.toLowerCase()) return null;
    return out;
  } catch { return null; }
}

export function installTranslate(Engine) {
  const P = Engine.prototype;
  /** The English of a ticker or name, from the cache only (for screens drawn without waiting); null when none yet. */
  P.englishNow = function (text) { return this.englishCache?.get(clean(text)) ?? null; };
  /** Fetches and keeps the English of each text in another script; waits at most `ms`. */
  P.translate = async function (texts, ms = 2_500) {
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
