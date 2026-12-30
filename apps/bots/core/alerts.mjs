// Alerts a user sets on a token (Ulquiorra, 29 Dec 2026: "traders can set alert for a token e.g either for their position or
// even without having a position and want to be notified when it gets to a certain mc, also alerts for dex paid of a token
// or migration"; before that, 22 Dec 2026, alerts on a position's moves).
// - From a token card (Alert), on any token, held or not: a market cap, a move in price from now, DEX paid, or migration.
//   Nothing is sold and nothing is spent, so there is no review: a tap sets it. Each one fires once.
// - Those are checked by the token watch (token-watch.mjs), which also sends what needs no setting up: position
//   milestones, and DEX paid and migration for tokens a user holds.
// - A token with no market price anywhere can still have an alert on what the holding would sell for (kind 'hold', the
//   only kind before 29 Dec 2026; those set earlier keep working). It is checked here, with the orders, and dropped with a
//   note once the wallet no longer holds the token.
import { fmt } from './evm-launch.mjs';
import { shortUsd, tokenKey } from './token-watch.mjs';
import { DEX_CHAINS } from './any-token.mjs';

export const ALERT_LEVELS = Object.freeze({ up: [2500, 5000, 10000], down: [2500, 5000] });
export const MAX_ALERTS_PER_USER = 50, ALERTS_PER_TICK = 100;
/** Highest move up (+10,000%) and down (-99%) an alert can watch for, in basis points. */
const MAX_UP_BPS = 1_000_000, MAX_DOWN_BPS = 9900;
const esc = s => String(s ?? '').replace(/[*`{}]/g, '');
const signed = bps => `${bps > 0 ? '+' : '-'}${Math.abs(bps) / 100}%`;

/** Whether `price` has moved by `bps` (positive up, negative down) from `ref`. */
export function alertReached(bps, ref, price) {
  const b = BigInt(bps);
  return b > 0n ? price * 10000n >= ref * (10000n + b) : price * 10000n <= ref * (10000n + b);
}
/** "+30", "30%", "-15" → basis points (a bare number is a move up). */
export function parseAlertLevel(text) {
  const m = String(text ?? '').trim().replace(/\s+/g, '').match(/^([+-]?)(\d{1,5}(?:\.\d{1,2})?)%?$/);
  if (!m) throw new Error('Send the move as a percent, for example +30 for up 30% or -15 for down 15%.');
  const bps = Math.round(Number(m[2]) * 100) * (m[1] === '-' ? -1 : 1);
  if (bps === 0 || bps > MAX_UP_BPS || bps < -MAX_DOWN_BPS) throw new Error('Up can be from 0.01% to 10000%, down from 0.01% to 99%.');
  return bps;
}

/** Market caps an alert can watch for, in dollars. */
const MIN_MC = 1_000, MAX_MC = 1e13;
/** "500k", "$2.5m", "1,000,000", "1.2 billion" → dollars; null when it is not a market cap. */
export function parseMarketCap(text) {
  const m = String(text ?? '').trim().toLowerCase().match(/^\$?\s*(\d[\d,]*(?:\.\d+)?|\.\d+)\s*(k|m|mm|mil|b|bn|t|thousand|million|billion|trillion)?\s*(?:mc|mcap|usd)?$/);
  if (!m) return null;
  // Commas in groups of three separate thousands; a lone one is a decimal comma (1,5m).
  const n = /^\d{1,3}(,\d{3})+(\.\d+)?$/.test(m[1]) ? Number(m[1].replace(/,/g, '')) : /^\d+,\d+$/.test(m[1]) ? Number(m[1].replace(',', '.')) : Number(m[1]);
  const v = n * ({ k: 1e3, m: 1e6, b: 1e9, t: 1e12 }[m[2]?.[0] === 't' && m[2] === 'thousand' ? 'k' : m[2]?.[0]] ?? 1);
  return Number.isFinite(v) ? v : null;
}
/**
 * What a user typed for a custom alert: { mc } (dollars) or { bps } (a move from now). A sign or % is a move, "3x" is a
 * move to that multiple, a unit, $ or a number from 1,000 up is a market cap, and a smaller bare number is a move up.
 */
export function parseAlertInput(text) {
  const raw = String(text ?? '').trim(), x = raw.match(/^(\d{1,3}(?:\.\d{1,2})?)\s*x$/i);
  if (x) { if (!(Number(x[1]) > 1)) throw new Error('Send a multiple above 1x, for example 3x.'); return { bps: parseAlertLevel(String(Math.round((Number(x[1]) - 1) * 10000) / 100)) }; }
  const mc = /^[+-]|%/.test(raw) ? null : parseMarketCap(raw);
  if (mc != null && (mc >= MIN_MC || /[$a-z]/i.test(raw))) {
    if (mc < MIN_MC || mc > MAX_MC) throw new Error('A market cap alert can be from $1K to $10T, for example 500k or 2m.');
    return { mc };
  }
  try { return { bps: parseAlertLevel(raw) }; }
  catch (e) { if (/^Up can/.test(e.message)) throw e; throw new Error('Send a market cap like 500k or 2m, or a move as a percent like +30 or -15.'); }
}
/** Round market caps around `mc` to offer as buttons: three above, two below. */
export function mcLevels(mc) {
  if (!(mc > 0)) return { up: [], down: [] };
  const all = Array.from({ length: 11 }, (_, k) => [1, 2.5, 5].map(n => n * 10 ** (k + 3))).flat().filter(v => v <= MAX_MC);
  return { up: all.filter(v => v >= mc * 1.05).slice(0, 3), down: all.filter(v => v <= mc * 0.95).slice(-2).reverse() };
}

export function installAlerts(Engine) {
  const P = Engine.prototype;

  /** What an alert waits for, short: "+25%", "MC above $1M", "DEX paid", "Migration". */
  P.alertText = function (a) {
    if (a.kind === 'mc') return `MC ${Number(a.target) > Number(a.ref_value) ? 'above' : 'below'} ${shortUsd(a.target)}`;
    return a.kind === 'paid' ? 'DEX paid' : a.kind === 'mig' ? 'Migration' : signed(a.bps);
  };
  P.alertLine = function (a, i, plain = false) { return `${i + 1}. ${plain ? `$${esc(a.card.symbol)}` : this.tickerLink(a.user_id, a.chain, a.token, a.card.symbol)} (${this.chainName(a.chain)}) ${a.kind === 'paid' || a.kind === 'mig' ? 'on' : 'at'} ${this.alertText(a)}`; };
  P.alertsOn = function (userId, card) { return this.store.alerts(userId).filter(a => a.chain === card.chain && tokenKey(a.chain, a.token) === tokenKey(card.chain, card.address)); };
  /** Added to a reply when the user has turned this kind of message off. */
  P.offNote = function (userId, kind) { return this.messageMode(userId, kind) === 'off' ? ['', '{e:mute} This kind of message is **Off** for you. Turn it on in /alerts to receive it.'] : []; };
  P.alertRoom = function (userId) {
    // Discord bots cannot write to a user first, so an alert set there would never arrive.
    if (String(userId).startsWith('dc:')) throw new Error('Alerts reach you on Telegram only: Discord bots cannot message you first. Set it in the Telegram bot.');
    if (this.store.alerts(userId).length >= MAX_ALERTS_PER_USER) throw new Error(`You have ${MAX_ALERTS_PER_USER} alerts, the most at once. Remove one in /alerts first.`);
  };

  P.showAlertMenu = async function (userId, io, id, { replace = false } = {}) {
    const card = this.cardOf(userId, id), token = tokenKey(card.chain, card.address), row = await this.watchRow(card.chain, card.address).catch(() => null), open = this.alertsOn(userId, card);
    const held = !!this.openPosition(userId, card.chain, card.address), watch = [];
    // DEX paid and migration, while they can still happen. They need no alert on a token the user holds.
    if (!held) {
      const cap = p => Promise.race([p, new Promise(r => { const t = setTimeout(r, 3_000); t.unref?.(); })]).catch(() => {});
      await Promise.all([this.store.tokenWatch(card.chain, token).paid !== 1 && DEX_CHAINS[card.chain] ? cap(this.freshPaid(card.chain, token)) : null, cap(this.checkMigration(card.chain, token, row, { codex: 1 }).then(async news => { if (news) await this.tellNews('migration', 'mig', { chain: card.chain, token }, row); }))]);
      const s = this.store.tokenWatch(card.chain, token), on = k => open.some(a => a.kind === k);
      if (DEX_CHAINS[card.chain] && s.paid !== 1) watch.push({ label: `DEX paid: ${on('paid') ? 'on' : 'off'}`, data: `al:${id}:paid`, icon: on('paid') ? 'bell' : 'mute' });
      if (s.mig === 0) watch.push({ label: `Migration: ${on('mig') ? 'on' : 'off'}`, data: `al:${id}:mig`, icon: on('mig') ? 'bell' : 'mute' });
    }
    const mc = mcLevels(row?.mcap), mcButton = (v, style) => ({ label: `MC ${shortUsd(v)}`, data: `al:${id}:mc:${v}`, style });
    return this.show(io, { text: [`{e:bell} **Alert for ${this.tickerLink(userId, card.chain, card.address, card.symbol)}**`, '',
      ...(row ? [...(row.mcap > 0 ? [`{e:mcap} MC now: **${shortUsd(row.mcap)}**`] : []), 'You\'ll be alerted once when it reaches your level. You don\'t need to hold it. Nothing is sold.', 'Tap **X%** to type your own: a percent, or a market cap like 500k.',
        ...(held ? ['Milestones, DEX paid and migration are automatic for tokens you hold (/alerts).'] : [])]
        : ['You\'ll be alerted when what your holding would sell for moves by your level from now, up or down. Nothing is sold.']),
      ...(open.length ? ['', `Active on this token: ${open.map(a => this.alertText(a)).join(', ')}. See /alerts.`] : [])].join('\n'),
      buttons: [...(mc.up.length ? [mc.up.map(v => mcButton(v, 'success'))] : []), ...(mc.down.length ? [mc.down.map(v => mcButton(v, 'danger'))] : []),
        ALERT_LEVELS.up.map(b => ({ label: signed(b), data: `al:${id}:${b}`, style: 'success' })),
        [...ALERT_LEVELS.down.map(b => ({ label: signed(-b), data: `al:${id}:${-b}`, style: 'danger' })), { label: 'X%', data: `al:${id}:x` }],
        ...(watch.length ? [watch] : []),
        [{ label: 'My alerts', data: 'alerts', icon: 'bell' }, { label: 'Token', data: `xr:${id}`, icon: 'refresh' }]] }, replace);
  };
  /** The paid status for the alert screen: asked again only when the last answer is older than the watch would leave it. */
  P.freshPaid = async function (chain, token) {
    const s = this.store.tokenWatch(chain, token);
    if ((s.paid_at ?? 0) + 120_000 > this.now()) return;
    if (await this.checkPaid(chain, token)) await this.tellNews('dexpaid', 'paid', { chain, token }, null);
  };
  const setButtons = id => [[{ label: 'My alerts', data: 'alerts', icon: 'bell' }, { label: 'Token', data: `xr:${id}`, icon: 'refresh' }]];
  /** Sets a market cap alert: above when the level is over today's market cap, below when it is under. */
  P.setMcAlert = async function (userId, io, id, target) {
    const card = this.cardOf(userId, id); this.alertRoom(userId);
    const row = await this.watchRow(card.chain, card.address).catch(() => null);
    if (!(row?.mcap > 0)) throw new Error(`The market cap of $${esc(card.symbol)} can't be read right now. Try again in a minute.`);
    if (target === row.mcap) throw new Error(`$${esc(card.symbol)} is at that market cap now. Choose another level.`);
    const level = shortUsd(target), up = target > row.mcap;
    if (this.alertsOn(userId, card).some(a => a.kind === 'mc' && Number(a.target) === target)) throw new Error(`You already have a ${level} market cap alert on $${esc(card.symbol)}.`);
    const alertId = this.store.addTokenAlert({ userId, chain: card.chain, token: card.address, card: { ...card, dex: null }, kind: 'mc', target, refPrice: row.priceUsd, refValue: row.mcap, counted: row.counted });
    this.store.audit(userId, 'alert_set', { id: alertId, chain: card.chain, token: card.address, mc: target });
    return io.send({ text: [`{e:check} Alert set: you'll be alerted when ${this.tickerLink(userId, card.chain, card.address, card.symbol)} ${up ? 'reaches' : 'falls to'} a **${level}** market cap. It is ${shortUsd(row.mcap)} now.`, ...this.offNote(userId, 'price')].join('\n'), buttons: setButtons(id) });
  };
  /** Sets an alert on a move from now: in the token's price, or in what the holding sells for when no source prices it. */
  P.setAlert = async function (userId, io, id, bps) {
    const card = this.cardOf(userId, id), nat = this.nativeOf(card.chain); this.alertRoom(userId);
    const row = await this.watchRow(card.chain, card.address).catch(() => null);
    if (row?.priceUsd > 0) {
      const alertId = this.store.addTokenAlert({ userId, chain: card.chain, token: card.address, card: { ...card, dex: null }, kind: 'move', bps, refPrice: row.priceUsd, refValue: row.mcap ?? '', counted: row.counted });
      this.store.audit(userId, 'alert_set', { id: alertId, chain: card.chain, token: card.address, bps });
      const at = row.mcap > 0 ? `, about a **${shortUsd(row.mcap * (1 + bps / 10000))}** market cap (${shortUsd(row.mcap)} now)` : '';
      return io.send({ text: [`{e:check} Alert set: you'll be alerted when ${this.tickerLink(userId, card.chain, card.address, card.symbol)} is ${bps > 0 ? 'up' : 'down'} ${Math.abs(bps) / 100}% from now${at}.`, ...this.offNote(userId, 'price')].join('\n'), buttons: setButtons(id) });
    }
    const w = this.wallets.defaultWallet(userId, card.chain === 'solana' ? 'solana' : 'evm'), q = await this.positionQuote(userId, card, w.id);
    if (q.held <= 0n) throw new Error(`No source has a price for $${esc(card.symbol)} right now, and your default wallet holds no $${esc(card.symbol)} to follow instead. Try again later.`);
    const alertId = this.store.addAlert({ userId, chain: card.chain, token: card.address, wallet: w.id, card: { ...card, dex: null }, bps, refPrice: q.price, refValue: q.out });
    this.store.audit(userId, 'alert_set', { id: alertId, chain: card.chain, token: card.address, bps });
    return io.send({ text: [`{e:check} Alert set: you'll be alerted when your ${this.tickerLink(userId, card.chain, card.address, card.symbol)} is ${bps > 0 ? 'up' : 'down'} ${Math.abs(bps) / 100}% from now (worth about ${fmt(q.out, nat.decimals, 6)} ${nat.symbol} today).`, ...this.offNote(userId, 'price')].join('\n'), buttons: setButtons(id) });
  };
  /** Turns the DEX paid or migration alert on this token on or off, from its alert screen. */
  P.toggleWatch = async function (userId, io, id, kind) {
    const card = this.cardOf(userId, id), on = this.alertsOn(userId, card).find(a => a.kind === kind), s = this.store.tokenWatch(card.chain, tokenKey(card.chain, card.address));
    if (on) this.store.setAlertState(on.id, 'active', 'cancelled');
    else {
      this.alertRoom(userId);
      if (kind === 'paid' && s.paid === 1) throw new Error(`$${esc(card.symbol)}'s DEX is already paid.`);
      if (kind === 'mig' && s.mig !== 0) throw new Error(`$${esc(card.symbol)} is not on a launchpad curve now, so there is no migration to wait for.`);
      const name = kind === 'paid' ? 'dexpaid' : 'migration';
      if (this.messageMode(userId, name) === 'off') throw new Error(`${kind === 'paid' ? 'DEX paid' : 'Migration'} messages are Off for you. Turn them on in /alerts first.`);
      const alertId = this.store.addTokenAlert({ userId, chain: card.chain, token: card.address, card: { ...card, dex: null }, kind });
      this.store.audit(userId, 'alert_set', { id: alertId, chain: card.chain, token: card.address, kind });
    }
    return this.showAlertMenu(userId, io, id, { replace: true });
  };
  P.showAlerts = async function (userId, io) {
    const list = this.store.alerts(userId);
    if (!list.length) return io.send({ text: 'You have no alerts. Open any token (paste its address) and tap **Alert** to set one.', buttons: [[{ label: 'Home', data: 'menu', icon: 'home' }]] });
    const rows = [], remove = list.map((a, i) => ({ label: `Remove ${i + 1}`, data: `alx:${a.id}`, style: 'danger' }));
    for (let i = 0; i < remove.length; i += 3) rows.push(remove.slice(i, i + 3));
    // The links are long and a message holds 3,900 characters: with many alerts, the last ones go without.
    const lines = list.map((a, i) => this.alertLine(a, i));
    for (let i = lines.length - 1; i >= 0 && lines.join('\n').length > 3_800; i--) lines[i] = this.alertLine(list[i], i, true);
    return io.send({ text: ['{e:bell} **Your alerts**', '', ...lines].join('\n'), buttons: [...rows, [{ label: 'Home', data: 'menu', icon: 'home' }]] });
  };
  P.alertButton = async function (key, arg, event, io) {
    const { userId } = event;
    if (key === 'alerts') return this.showAlerts(userId, io);
    if (key === 'xa') return this.showAlertMenu(userId, io, arg);
    // An alert message's Token button: opens the token's card.
    if (key === 'xt') { const [chain, token] = String(arg).split(':'); return this.pasteAddress(userId, io, token, chain); }
    if (key === 'al') {
      const [id, level, value] = String(arg).split(':');
      if (level === 'x') {
        const card = this.cardOf(userId, id), s = this.session(userId);
        s.flow = 'alert'; s.step = 'level'; s.draft = { id };
        return io.send({ text: `When do you want to be alerted about $${esc(card.symbol)}? Send a market cap: **500k** or **2m**. Or a move from now: **+30** for up 30%, **-15** for down 15%, **3x**.`, input: { label: 'Like 500k, 2m, +30 or 3x', max: 20 } });
      }
      if (level === 'mc') { const v = Number(value); return v >= MIN_MC && v <= MAX_MC ? this.setMcAlert(userId, io, id, v) : undefined; }
      if (level === 'paid' || level === 'mig') return this.toggleWatch(userId, io, id, level);
      const bps = Number(level);
      if (![...ALERT_LEVELS.up, ...ALERT_LEVELS.down.map(b => -b)].includes(bps)) return undefined;
      return this.setAlert(userId, io, id, bps);
    }
    if (key === 'alx') {
      const a = this.store.alert(Number(arg));
      if (!a || a.user_id !== userId) throw new Error('That alert is not yours or no longer exists.');
      if (!this.store.setAlertState(a.id, 'active', 'cancelled')) throw new Error('That alert already went off or was removed.');
      await io.send({ text: `{e:cancel} Removed your ${this.alertText(a)} alert on $${esc(a.card.symbol)}.` });
      return this.showAlerts(userId, io);
    }
    return undefined;
  };
  P.alertInput = async function (userId, io, text) {
    const s = this.session(userId), level = parseAlertInput(text), id = s.draft?.id;
    s.flow = null; s.step = null; s.draft = {};
    return level.mc != null ? this.setMcAlert(userId, io, id, level.mc) : this.setAlert(userId, io, id, level.bps);
  };

  /** One pass over the alerts on a holding's sale value ('hold'), pricing each position once. `quotes` may hold prices the orders just fetched. */
  P.alertsTick = async function (quotes = new Map()) {
    if (this.alertTicking) return;
    this.alertTicking = true;
    try {
      // More than a pass prices: the next pass goes on from the last one.
      const list = this.store.activeAlerts(ALERTS_PER_TICK, this.alertAfter ?? 0);
      this.alertAfter = list.length === ALERTS_PER_TICK ? list.at(-1).id : 0;
      for (const a of list) {
        const key = `${a.user_id}|${a.wallet}|${a.chain}|${a.token}`;
        let q = quotes.get(key);
        if (!q) { q = await this.positionQuote(a.user_id, a.card, a.wallet).catch(e => ({ error: e })); quotes.set(key, q); }
        if (q.error) continue;
        if (q.held <= 0n) { if (this.store.setAlertState(a.id, 'active', 'cancelled')) this.notifyOrder(a.user_id, `{e:info} Your ${signed(a.bps)} alert on ${this.tickerLink(a.user_id, a.chain, a.token, a.card.symbol)} was removed: the wallet no longer holds it.`, undefined, 'price'); continue; }
        if (!alertReached(a.bps, BigInt(a.ref_price), q.price)) continue;
        if (!this.store.setAlertState(a.id, 'active', 'done')) continue;
        const nat = this.nativeOf(a.chain), move = Number((q.price - BigInt(a.ref_price)) * 10000n / BigInt(a.ref_price)) / 100;
        this.notifyOrder(a.user_id, [`{e:bell} **${this.tickerLink(a.user_id, a.chain, a.token, a.card.symbol)} is ${move >= 0 ? 'up' : 'down'} ${Math.abs(move)}%** since you set your ${signed(a.bps)} alert (${this.chainName(a.chain)}).`,
          `Your holding would sell for about ${fmt(q.out, nat.decimals, 6)} ${nat.symbol} now. It was about ${fmt(BigInt(a.ref_value), nat.decimals, 6)} ${nat.symbol} then.`].join('\n'), this.alertButtons(a.chain, a.token), 'price');
        this.store.audit(a.user_id, 'alert_fired', { id: a.id });
      }
    } finally { this.alertTicking = false; }
  };
}

