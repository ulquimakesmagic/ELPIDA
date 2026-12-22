// Each person's own sell buttons on the site, like the bot's (Malik, 21 Dec 2026: "sell buttons should be 25%, 50%, X%
// in which they can be customized by each user … this update should apply to both live site and bot"). Three shares,
// saved in this browser, plus X% for any other share.
export const SELL_PRESETS_KEY = 'elpida.sellPresets';
export const DEFAULT_SELL_PRESETS = Object.freeze([25, 50, 100]);
export function sellPresets(storage = globalThis.localStorage) {
  let list = null; try { list = JSON.parse(storage?.getItem(SELL_PRESETS_KEY) ?? 'null'); } catch { list = null; }
  return Array.isArray(list) && list.length === 3 && list.every(n => Number.isInteger(n) && n >= 1 && n <= 100) ? list : [...DEFAULT_SELL_PRESETS];
}
/** Reads three whole percents ("10 33 100" or "10%, 33%, 100%"), or throws a plain reason. */
export function parseSellPresets(text) {
  const parts = String(text ?? '').split(/[\s,;/]+/).map(x => x.replace(/%$/, '')).filter(Boolean);
  if (parts.length !== 3) throw new Error('Enter three percents, for example: 10 33 100');
  const nums = parts.map(Number);
  if (!nums.every(n => Number.isInteger(n) && n >= 1 && n <= 100)) throw new Error('Each one must be a whole number from 1 to 100.');
  return nums;
}
export function saveSellPresets(list, storage = globalThis.localStorage) { try { storage?.setItem(SELL_PRESETS_KEY, JSON.stringify(list)); } catch {} }
/** A typed share: above 0 and up to 100, with up to two decimals. */
export function parsePercent(text) {
  const v = Number(String(text ?? '').trim().replace(/%$/, ''));
  if (!Number.isFinite(v) || v <= 0 || v > 100) throw new Error('Enter a percent above 0 and up to 100.');
  return Math.round(v * 100) / 100;
}
/** A share of an amount in base units (percent with up to two decimals). */
export const shareOfUnits = (units, pct) => units * BigInt(Math.round(pct * 100)) / 10000n;
