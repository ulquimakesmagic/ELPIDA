// Amounts on the trade buttons and typed after Custom (Ulquiorra, 29 Dec 2026: "native sell buttons should be in (0.5, 1,
// 5, custom) sol and for usdc sell buttons (50, 100, 500, custom)", "when user goes for custom they should be able to
// input amount in percentage or chain balance e.g 25% or 0.2 (sol) or 30 (usdc)", "settings button so users can also
// personalize the sell and buy buttons").
//
// These amounts spend real money, so a typed one is read one way only:
// - "25%" is a share; "0.5 SOL", "$30" and "30 USDC" name their unit. A unit that is not the button's own is refused.
// - A bare number is an amount of the coin the button names. On a sale, where a bare number used to mean a percent, one
//   from 1 to 100 is never guessed: the user picks between the share and the amount.
// Presets are kept in bot_settings under `tradePresets`: { buy: { SOL: ['0.5', '1', '25%'] }, sell: { USD: [...] } }.
import { parseNative } from './evm-launch.mjs';

/** Three amounts per coin, for sales and for cash on both sides. SOL and dollars are Ulquiorra's; the other coins are about the same worth on 29 Dec 2026. */
export const DEFAULT_PRESETS = Object.freeze({
  SOL: Object.freeze(['0.5', '1', '5']), ETH: Object.freeze(['0.02', '0.05', '0.2']), BNB: Object.freeze(['0.1', '0.2', '0.5']),
  HYPE: Object.freeze(['0.5', '1', '5']), OKB: Object.freeze(['0.5', '1', '5']), USD: Object.freeze(['50', '100', '500']),
});
/** The green buy buttons have four and X, three on top and two below (Ulquiorra, 30 Dec 2026: "native buy 5 buttons 3 up and 2 down", "start from 0.5"). */
export const DEFAULT_BUYS = Object.freeze({
  SOL: Object.freeze(['0.5', '1', '2', '5']), ETH: Object.freeze(['0.02', '0.05', '0.1', '0.2']), BNB: Object.freeze(['0.1', '0.2', '0.5', '1']),
  HYPE: Object.freeze(['0.5', '1', '2', '5']), OKB: Object.freeze(['0.5', '1', '2', '5']),
});
const isBuys = (side, coin) => side === 'buy' && coin !== 'USD';
/** The amounts a side and coin start with; how many there are is how many a user sets. */
export const defaultsOf = (side, coin) => [...(isBuys(side, coin) ? DEFAULT_BUYS[coin] ?? DEFAULT_BUYS.SOL : DEFAULT_PRESETS[coin] ?? FALLBACK)];
const NUMBER = { 3: 'three', 4: 'four' };
const FALLBACK = Object.freeze(['0.5', '1', '5']), SIDES = new Set(['buy', 'sell']);
/** The slippage a user can set, in basis points. The top is the most KyberSwap takes without switching its cap off. */
export const MIN_SLIPPAGE_BPS = 10, MAX_SLIPPAGE_BPS = 2000;
export const validSlippage = v => Number.isInteger(v) && v >= MIN_SLIPPAGE_BPS && v <= MAX_SLIPPAGE_BPS;
/** "2.5", "2.5%" → 250. */
export function parseSlippage(text) {
  const raw = String(text ?? '').trim().replace(/\s*%$/, '').replace(/^(\d+),(\d+)$/, '$1.$2'), bps = /^\d+(\.\d{1,2})?$/.test(raw) ? Math.round(Number(raw) * 100) : NaN;
  if (!validSlippage(bps)) throw new Error(`Send a percent from ${MIN_SLIPPAGE_BPS / 100} to ${MAX_SLIPPAGE_BPS / 100}, for example 2.5.`);
  return bps;
}

const PLAIN = /^\d{1,9}(\.\d{1,9})?$/, isPct = v => String(v).endsWith('%');
/** A share above 0 and up to 100, with at most two decimals; null when it is not one. */
const share = v => { const n = /^\d{1,3}(\.\d{1,2})?$/.test(v) ? Number(v) : NaN; return n > 0 && n <= 100 ? n : null; };
/** Whether a kept preset can go on a button: "25%" or a plain amount above zero, short enough for its data. */
export const validPreset = v => typeof v === 'string' && v.length <= 10 && (isPct(v) ? share(v.slice(0, -1)) !== null : PLAIN.test(v) && Number(v) > 0);

/** The user's presets for a side and coin. Three buy amounts set before 30 Dec 2026, when there were three, stay. Sell percents set before 29 Dec 2026 stay as they were chosen. */
export function presetsOf(settings, side, coin) {
  const mine = settings?.tradePresets?.[side]?.[coin];
  if (Array.isArray(mine) && (mine.length === 3 || mine.length === defaultsOf(side, coin).length) && mine.every(validPreset)) return mine;
  const old = side === 'sell' && Array.isArray(settings?.sellPresets) ? settings.sellPresets.map(Number) : [];
  if (old.length === 3 && old.every(n => Number.isInteger(n) && n >= 1 && n <= 100) && old.join() !== '25,50,100') return old.map(n => `${n}%`);
  return defaultsOf(side, coin);
}

/** Button data for a preset or a picked amount: "p25" is a share, "a0.5" an amount. */
export const amountData = v => (isPct(v) ? `p${String(v).slice(0, -1)}` : `a${v}`);
/** The other way: { pct } or { amount: '0.5' }. `bare`: what a number alone meant on cards sent before ('pct' or 'amount'). */
export function readAmountData(value, bare) {
  const [, kind, v] = String(value ?? '').match(/^([pa]?)(\d{1,9}(?:\.\d{1,9})?)$/) ?? [];
  if (!v) return null;
  if (kind === 'p' || (!kind && bare === 'pct')) { const pct = share(v); return pct === null ? null : { pct }; }
  return Number(v) > 0 ? { amount: v } : null;
}

/** What the user may call each coin; the wrapped coin is worth the same. */
const unitsOf = (coin, dollar) => (coin === 'USD' ? ['$', 'USD', dollar] : [coin, `W${coin}`]);
/**
 * Reads one typed amount. `coin`: the button's coin (its symbol, or USD), `dollar`: the dollar it spends (USDC or USDG),
 * `side`: buy or sell, `token`: the token's own ticker (a sale may be typed in tokens). Returns { pct }, { amount: '0.5' },
 * (`bare` when no unit was typed), { tokens: '1000' } (`count`: the coin is itself counted in tokens) or { ask: '25' } when a sale's number could be a share or an amount. Throws with what to send.
 */
export function readAmount(text, { coin, dollar = 'USDC', side, token = null, count = false }) {
  const name = coin === 'USD' ? dollar : coin, eg = coin === 'USD' ? '30' : '0.2';
  const help = `Send a percent like 25%, or an amount like ${eg} ${name}.`;
  let v = String(text ?? '').trim();
  const pct = v.match(/^([\d.,]+)\s*(?:%|percent)$/i);
  if (pct) {
    const n = share(pct[1].replace(/^(\d+),(\d+)$/, '$1.$2'));
    if (n === null) throw new Error('Send a percent above 0% and up to 100%, for example 25%.');
    return { pct: n };
  }
  let unit = null;
  const lead = v.match(/^\$\s*(\d.*)$/); if (lead) { unit = '$'; v = lead[1]; }
  const m = v.match(/^([\d.,]+)\s*(\$?[^\s\d.,%][^\s%]*)?$/);
  if (!m) throw new Error(help);
  if (m[2]) { if (unit && !['USD', dollar].includes(m[2].toUpperCase())) throw new Error(help); unit = m[2]; }
  let num = m[1];
  if (/^[1-9]\d{0,2}(,\d{3})+(\.\d+)?$/.test(num)) {
    // 1,000 is a thousand in dollars and tokens; for a coin worth tens or thousands it is as likely a decimal comma.
    if (coin !== 'USD' && !count && !(unit && token && sameUnit(unit, token)) && !num.includes('.') && num.split(',').length === 2) throw new Error(`Is that ${num.replace(',', '')} or ${num.replace(',', '.')}? Send it without a comma.`);
    num = num.replace(/,/g, '');
  } else if (/^\d+,\d+$/.test(num)) num = num.replace(',', '.');
  if (!/^\d{1,30}(\.\d{1,18})?$/.test(num)) throw new Error(help);
  if (!(Number(num) > 0)) throw new Error('Enter an amount above zero.');
  if (unit) {
    if (unitsOf(coin, dollar).some(u => sameUnit(u, unit))) return { amount: num };
    if (side === 'sell' && token && sameUnit(unit, token)) return { tokens: num };
    throw new Error(`This button is in ${name}, not ${unit.toUpperCase().slice(0, 12)}. ${help}`);
  }
  if (side === 'sell' && Number(num) >= 1 && Number(num) <= 100) return { ask: num };
  return { amount: num, bare: true };
}
const sameUnit = (a, b) => String(a).replace(/^\$(?=.)/, '').toUpperCase() === String(b).replace(/^\$(?=.)/, '').toUpperCase();

/** "0.5 SOL" in base units, with a plain reason when it has more decimals than the coin. */
export function toUnits(amount, decimals, symbol) {
  if ((String(amount).split('.')[1] ?? '').length > decimals) throw new Error(`${symbol} has at most ${decimals} decimals.`);
  return parseNative(amount, decimals);
}
/** "0.5 SOL", "$50" or "25%". */
export const presetText = (v, coin) => (isPct(v) ? v : coin === 'USD' ? `$${v}` : `${v} ${coin}`);

/**
 * Reads the typed presets, four for a buy in the network's coin and three otherwise ("0.5 1 5", "25% 50% 100%",
 * "0.5 SOL, 1 SOL, 100%"). Returns { list }, or { ask: [n, n, n] }
 * when sell numbers could be shares or amounts.
 */
export function readPresets(text, { coin, dollar, side }) {
  // A unit typed after a space belongs to the number before it.
  const joined = String(text ?? '').trim().replace(/(\d)\s+(?=%|\$?[a-z])/gi, '$1').replace(/\$\s+(?=\d)/g, '$');
  let parts = joined.split(/[\s;/]+/).map(x => x.replace(/,+$/, '')).filter(Boolean);
  if (parts.length === 1) parts = joined.split(',').map(x => x.trim()).filter(Boolean);
  const start = defaultsOf(side, coin), eg = start.join(' '), shares = start.length === 4 ? '10% 25% 50% 100%' : '25% 50% 100%';
  if (parts.length !== start.length) throw new Error(`Send ${NUMBER[start.length]} values with a space between them, for example ${eg}, or ${shares}.`);
  const read = parts.map(p => readAmount(p, { coin, dollar, side })), clear = read.filter(r => !r.ask);
  if (read.some(r => r.ask)) {
    // With one clearly an amount and none a share, the bare ones are amounts too.
    if (!clear.length) return { ask: read.map(r => r.ask) };
    if (clear.some(r => r.pct)) throw new Error(`Add % or ${coin === 'USD' ? '$' : coin} to each one, for example 25% 50% 100%.`);
  }
  const list = read.map(r => (r.pct ? `${r.pct}%` : r.amount ?? r.ask).replace(/^0+(?=\d)/, ''));
  if (!list.every(validPreset)) throw new Error(`Those are too long for a button. Send shorter ones, for example ${eg}.`);
  return { list };
}

/**
 * Two quotes of one pool give its curve: for a constant-product pool 1/out is a straight line in 1/units, so the units
 * for `target` can be read off it. Null when the two do not describe such a pool; the next quote then scales plainly.
 */
function curveUnits(a, b, target) {
  if (!a || a.units === b.units) return null;
  const [ua, oa, ub, ob] = [a.units, a.out, b.units, b.out].map(Number), slope = (1 / oa - 1 / ob) / (1 / ua - 1 / ub), base = 1 / ob - slope / ub, u = slope / (1 / Number(target) - base);
  return slope > 0 && Number.isFinite(u) && u >= 1 ? BigInt(Math.floor(u)) : null;
}

/** How far a sale's result may be from the amount asked for before another quote is asked. */
const NEAR_BPS = 50n;
/**
 * The token units whose sale brings about `target`: starts from `guess`, then at most three more quotes, each worked out
 * from what the ones before returned. `quote(units)` → { out, ... }. Returns { units, quote } or { short: quote } when everything
 * held brings less.
 */
export async function unitsWorth({ target, held, guess = null, quote }) {
  let units = guess != null && guess > 0n ? (guess < held ? guess : held) : held, q = null, last = null;
  for (let i = 0; i < 4; i++) {
    // A first guess from a wrong market price can be too small to quote: everything held is then the start.
    const guessed = i === 0 && units < held;
    try { q = await quote(units); } catch (e) { if (!guessed) throw e; q = null; }
    if (guessed && !(q?.out > 0n)) { units = held; continue; }
    if (q.out <= 0n) throw new Error('No price for this sale right now. Try again shortly.');
    const off = q.out > target ? q.out - target : target - q.out;
    if (off * 10000n <= target * NEAR_BPS) return { units, quote: q };
    if (units === held && q.out < target) return { short: q };
    if (i === 3) break;
    const next = curveUnits(last, { units, out: q.out }, target) ?? units * target / q.out;
    last = { units, out: q.out };
    units = next < 1n ? 1n : next > held ? held : next;
  }
  // A thin pool: within a tenth is shown as it is on the review, further off is refused.
  const off = q.out > target ? q.out - target : target - q.out;
  if (off * 10n > target) throw new Error('This pool is too thin to sell exactly that much. Sell a percent instead, like 25%.');
  return { units, quote: q };
}

/** 0.132%, 1.25%, <0.001%. */
export const impactText = p => (p <= 0 ? '0%' : p < 0.001 ? '<0.001%' : `${+p.toFixed(p < 1 ? 3 : 2)}%`);

const COIN_NAMES = { USD: 'Cash' };
export function installAmounts(Engine) {
  const P = Engine.prototype;
  P.presetsOf = function (userId, side, coin) { return presetsOf(this.store.settings(userId), side, coin); };
  /** The coins the bot trades with, for the preset editor: one per network coin, and dollars. */
  P.presetCoins = function () {
    const coins = this.networks.filter(n => n.kind !== 'solana').map(n => n.nativeCurrency.symbol);
    return [...new Set([...(this.solanaConnection() ? ['SOL'] : []), ...coins, ...(this.cashOn?.() ? ['USD'] : [])])];
  };
  P.savePresets = function (userId, side, coin, list) {
    const all = this.store.settings(userId).tradePresets ?? {};
    this.store.setSetting(userId, 'tradePresets', { ...all, [side]: { ...all[side], [coin]: list } });
    this.store.audit(userId, 'settings', { tradePresets: { side, coin, list } });
  };
  /** pset:<side>[:<coin>[:r | :<data>,<data>,...]]: the coins, one coin's values, back to the defaults, or a picked reading. */
  P.presetButton = async function (userId, io, arg) {
    const [side, coin, value] = String(arg ?? '').split(':');
    if (!SIDES.has(side)) return undefined;
    const word = side === 'buy' ? 'Buy' : 'Sell', coins = this.presetCoins();
    if (!coin) {
      const items = coins.map(c => ({ label: COIN_NAMES[c] ?? c, data: `pset:${side}:${c}`, icon: c === 'USD' ? 'usdc' : undefined })), rows = [];
      for (let i = 0; i < items.length; i += 3) rows.push(items.slice(i, i + 3));
      return io.send({ text: [`{e:${side}} **${word} buttons**`, '', ...coins.map(c => `${COIN_NAMES[c] ?? c}: **${this.presetsOf(userId, side, c).map(v => presetText(v, c)).join(', ')}**`), '', 'Which ones do you want to change? The X button, for any amount, always stays on the card.'].join('\n'),
        buttons: [...rows, [{ label: 'Settings', data: 'go:settings', icon: 'settings' }, { label: 'Home', data: 'menu', icon: 'home' }]] });
    }
    if (!coins.includes(coin)) throw new Error('Choose a coin from the list.');
    const done = async () => { const s = this.session(userId); s.flow = null; s.step = null; s.draft = {};
      await io.send({ text: `{e:check} ${word} buttons for ${COIN_NAMES[coin] ?? coin}: ${this.presetsOf(userId, side, coin).map(v => presetText(v, coin)).join(', ')}.` }); return this.showSettings(userId, io); };
    if (value === 'r') { this.savePresets(userId, side, coin, defaultsOf(side, coin)); return done(); }
    if (value) {
      const list = value.split(',').map(x => readAmountData(x, null)).map(r => (r?.pct ? `${r.pct}%` : r?.amount));
      if (list.length !== defaultsOf(side, coin).length || !list.every(v => validPreset(v))) return undefined;
      this.savePresets(userId, side, coin, list); return done();
    }
    const s = this.session(userId); s.flow = 'pset'; s.step = 'input'; s.draft = { side, coin };
    const now = this.presetsOf(userId, side, coin), start = defaultsOf(side, coin), n = NUMBER[start.length];
    const eg = coin === 'USD' ? '$20 $75 $250' : start.length === 4 ? `${start[0]} ${coin}, ${start[1]} ${coin}, 25%, 100%` : `${start[0]} ${coin}, 25%, 100%`;
    return io.send({ text: `{e:${side}} Your ${word.toLowerCase()} buttons for ${COIN_NAMES[coin] ?? coin} are **${now.map(v => presetText(v, coin)).join(', ')}**. Send ${n} new ones: amounts, percents or both. For example: ${eg}`,
      input: { label: `${n[0].toUpperCase()}${n.slice(1)} amounts or percents`, max: 60 }, buttons: [[{ label: 'Reset', data: `pset:${side}:${coin}:r`, icon: 'refresh' }, { label: 'Cancel', data: 'cancel', icon: 'cancel' }]] });
  };
  P.presetInput = async function (userId, io, text) {
    const { side, coin } = this.session(userId).draft, r = readPresets(text, { coin, dollar: 'USDC', side });
    if (r.ask) {
      const unit = r.ask.map(v => presetText(v, coin)).join(', ');
      return io.send({ text: `Do you mean percents of your holding, or amounts in ${coin === 'USD' ? 'dollars' : coin}?`, buttons: [
        [{ label: r.ask.map(v => `${v}%`).join(', '), data: `pset:${side}:${coin}:${r.ask.map(v => `p${v}`).join(',')}` }],
        [{ label: unit, data: `pset:${side}:${coin}:${r.ask.map(v => `a${v}`).join(',')}` }], [{ label: 'Cancel', data: 'cancel', icon: 'cancel' }]] });
    }
    return this.presetButton(userId, io, `${side}:${coin}:${r.list.map(amountData).join(',')}`);
  };
  /**
   * The preset buttons and X: one row, or for a buy in the network's coin three on top and the rest below. X takes any amount ("X SOL", "$X"; Ulquiorra, 29 Dec 2026: "custom text should be
   * replace with X(sol, or any other chains), for usdc/usdg $X"). `prefix`: the data before the amount; `word`: put before
   * the first button only ("sell text should only be in the first sell button").
   */
  P.presetRow = function (userId, side, coin, { prefix, custom, style, icon, word = '' }) {
    const list = this.presetsOf(userId, side, coin), extra = { style, ...(icon ? { icon } : {}) };
    // In one row the first sell button has no room for the coin's name; the buttons beside it carry it.
    const make = short => [...list.map((v, i) => ({ label: word && !i ? `${word} ${short && !isPct(v) && coin !== 'USD' ? v : presetText(v, coin)}` : presetText(v, coin), data: `${prefix}:${amountData(v)}`, ...extra })), { label: presetText('X', coin), data: custom, ...extra }];
    // Three to a row where every label fits a third of a phone's width, else two.
    if (isBuys(side, coin)) { const all = make(false), n = all.every(b => [...b.label].length <= 11) ? 3 : 2, rows = []; for (let i = 0; i < all.length; i += n) rows.push(all.slice(i, i + n)); return rows; }
    const row = make(true);
    // Too wide for one row on a phone: two rows.
    return row.every(b => [...b.label].length + (b.icon ? 2 : 0) <= 8) ? [row] : (r => [r.slice(0, 2), r.slice(2)])(make(false));
  };
}
