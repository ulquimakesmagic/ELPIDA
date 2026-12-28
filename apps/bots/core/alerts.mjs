// Position alerts (Malik, 22 Dec 2026: "when in a position/trade let's add option to alert when a trade hits +25%, +50%
// or custom percentage either in profit or loss so they can also keep track of positions to get alerted").
// - Set from a token card (Alert): the level is a move in the holding's value, up or down, from what it would sell for
//   when the alert is set (the same quote a sale and the orders use). Nothing is sold and nothing is spent, so there is
//   no review: a tap sets it.
// - Checked with the orders, every ORDER_CHECK_MS, on the server holding the failover lock. An alert fires once and the
//   user gets a message; if the wallet no longer holds the token the alert is dropped with a note.
import { fmt } from './evm-launch.mjs';

export const ALERT_LEVELS = Object.freeze({ up: [2500, 5000, 10000], down: [2500, 5000] });
export const MAX_ALERTS_PER_USER = 20, ALERTS_PER_TICK = 100;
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

export function installAlerts(Engine) {
  const P = Engine.prototype;

  P.showAlertMenu = async function (userId, io, id) {
    const card = this.cardOf(userId, id), open = this.store.alerts(userId).filter(a => a.chain === card.chain && a.token === card.address);
    return io.send({ text: [`{e:bell} **Alert for $${esc(card.symbol)}**`, '',
      'I message you when what your holding would sell for moves by your level from now, up or down. Nothing is sold.',
      ...(open.length ? ['', `Active on this token: ${open.map(a => signed(a.bps)).join(', ')}. See /alerts.`] : [])].join('\n'),
      buttons: [ALERT_LEVELS.up.map(b => ({ label: signed(b), data: `al:${id}:${b}`, style: 'success' })),
        [...ALERT_LEVELS.down.map(b => ({ label: signed(-b), data: `al:${id}:${-b}`, style: 'danger' })), { label: 'Custom', data: `al:${id}:x` }],
        [{ label: 'My alerts', data: 'alerts', icon: 'bell' }, { label: 'Token', data: `xr:${id}`, icon: 'refresh' }]] });
  };
  /** Sets an alert at the holding's value now. */
  P.setAlert = async function (userId, io, id, bps) {
    const card = this.cardOf(userId, id), nat = this.nativeOf(card.chain), w = this.wallets.defaultWallet(userId, card.chain === 'solana' ? 'solana' : 'evm');
    if (this.store.alerts(userId).length >= MAX_ALERTS_PER_USER) throw new Error(`You have ${MAX_ALERTS_PER_USER} alerts, the most at once. Remove one in /alerts first.`);
    const q = await this.positionQuote(userId, card, w.id);
    if (q.held <= 0n) throw new Error(`Your default wallet holds no $${esc(card.symbol)}. Alerts follow a position, so buy some first.`);
    const alertId = this.store.addAlert({ userId, chain: card.chain, token: card.address, wallet: w.id, card: { ...card, dex: null }, bps, refPrice: q.price, refValue: q.out });
    this.store.audit(userId, 'alert_set', { id: alertId, chain: card.chain, token: card.address, bps });
    return io.send({ text: `{e:check} Alert set: I'll message you when your $${esc(card.symbol)} is ${bps > 0 ? 'up' : 'down'} ${Math.abs(bps) / 100}% from now (worth about ${fmt(q.out, nat.decimals, 6)} ${nat.symbol} today).`,
      buttons: [[{ label: 'My alerts', data: 'alerts', icon: 'bell' }, { label: 'Token', data: `xr:${id}`, icon: 'refresh' }]] });
  };
  P.showAlerts = async function (userId, io) {
    const list = this.store.alerts(userId);
    if (!list.length) return io.send({ text: 'You have no alerts. Open a token you hold (paste its address) and tap **Alert** to set one.', buttons: [[{ label: 'Home', data: 'menu', icon: 'home' }]] });
    return io.send({ text: ['{e:bell} **Your alerts**', '', ...list.map((a, i) => `${i + 1}. $${esc(a.card.symbol)} (${this.chainName(a.chain)}) at ${signed(a.bps)}`)].join('\n'),
      buttons: [...list.slice(0, 10).map((a, i) => [{ label: `Remove ${i + 1}: $${esc(a.card.symbol).slice(0, 8)} ${signed(a.bps)}`, data: `alx:${a.id}`, style: 'danger' }]), [{ label: 'Home', data: 'menu', icon: 'home' }]] });
  };
  P.alertButton = async function (key, arg, event, io) {
    const { userId } = event;
    if (key === 'alerts') return this.showAlerts(userId, io);
    if (key === 'xa') return this.showAlertMenu(userId, io, arg);
    if (key === 'al') {
      const [id, level] = String(arg).split(':');
      if (level === 'x') {
        const card = this.cardOf(userId, id), s = this.session(userId);
        s.flow = 'alert'; s.step = 'level'; s.draft = { id };
        return io.send({ text: `What move should I alert you at for $${esc(card.symbol)}? Send a percent: **+30** for up 30%, **-15** for down 15%.`, input: { label: 'Percent, like +30 or -15', max: 10 } });
      }
      const bps = Number(level);
      if (![...ALERT_LEVELS.up, ...ALERT_LEVELS.down.map(b => -b)].includes(bps)) return undefined;
      return this.setAlert(userId, io, id, bps);
    }
    if (key === 'alx') {
      const a = this.store.alert(Number(arg));
      if (!a || a.user_id !== userId) throw new Error('That alert is not yours or no longer exists.');
      if (!this.store.setAlertState(a.id, 'active', 'cancelled')) throw new Error('That alert already went off or was removed.');
      await io.send({ text: `{e:cancel} Removed your ${signed(a.bps)} alert on $${esc(a.card.symbol)}.` });
      return this.showAlerts(userId, io);
    }
    return undefined;
  };
  P.alertInput = async function (userId, io, text) {
    const s = this.session(userId), bps = parseAlertLevel(text), id = s.draft?.id;
    s.flow = null; s.step = null; s.draft = {};
    return this.setAlert(userId, io, id, bps);
  };

  /** One pass over the active alerts, pricing each position once. `quotes` may hold prices the orders just fetched. */
  P.alertsTick = async function (quotes = new Map()) {
    if (this.alertTicking) return;
    this.alertTicking = true;
    try {
      for (const a of this.store.activeAlerts(ALERTS_PER_TICK)) {
        const key = `${a.user_id}|${a.wallet}|${a.chain}|${a.token}`;
        let q = quotes.get(key);
        if (!q) { q = await this.positionQuote(a.user_id, a.card, a.wallet).catch(e => ({ error: e })); quotes.set(key, q); }
        if (q.error) continue;
        if (q.held <= 0n) { if (this.store.setAlertState(a.id, 'active', 'cancelled')) this.notifyOrder(a.user_id, `{e:info} Your ${signed(a.bps)} alert on $${esc(a.card.symbol)} was removed: the wallet no longer holds it.`, undefined, 'price'); continue; }
        if (!alertReached(a.bps, BigInt(a.ref_price), q.price)) continue;
        if (!this.store.setAlertState(a.id, 'active', 'done')) continue;
        const nat = this.nativeOf(a.chain), move = Number((q.price - BigInt(a.ref_price)) * 10000n / BigInt(a.ref_price)) / 100;
        this.notifyOrder(a.user_id, [`{e:bell} **$${esc(a.card.symbol)} is ${move >= 0 ? 'up' : 'down'} ${Math.abs(move)}%** since you set your ${signed(a.bps)} alert (${this.chainName(a.chain)}).`,
          `Your holding would sell for about ${fmt(q.out, nat.decimals, 6)} ${nat.symbol} now. It was about ${fmt(BigInt(a.ref_value), nat.decimals, 6)} ${nat.symbol} then.`,
          'Paste the token address to open it and trade.'].join('\n'), [[{ label: 'My alerts', data: 'alerts', icon: 'bell' }, { label: 'Home', data: 'menu', icon: 'home' }]], 'price');
        this.store.audit(a.user_id, 'alert_fired', { id: a.id });
      }
    } finally { this.alertTicking = false; }
  };
}

