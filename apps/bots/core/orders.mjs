// Take profit, stop loss and trailing stop (Malik, 21 Dec 2026: "for trades add trailing stop loss/take profits").
// Set from a token card: the user picks the kind, the level and how much to sell, reviews it and confirms. That confirm
// is their go-ahead for the sale when the level is reached, which the bot then makes without asking again.
// - Price: what the wallet's holding would sell for right now (the same quote a sale uses), per whole token, in the
//   network's coin. Set at confirm as the reference.
// - Take profit fires at reference × (1 + level); stop loss at reference × (1 − level); a trailing stop follows the
//   highest price seen since it was set and fires when the price falls the level below it.
// - The sale is an ordinary trade (the token's own fee and the bot's fee apply), to the network's coin. When an order
//   sells everything, the user's other orders on that token and wallet are cancelled.
// - Prices are checked every ORDER_CHECK_MS by the server holding the failover lock only. A sale can land below the level
//   when the price moves fast; the user's slippage setting still applies.
import { SOL_MINT } from './any-token.mjs';
import { fmt } from './evm-launch.mjs';
import { SolanaTokenMover } from './token-movers.mjs';
import { chainIcon } from './icons.mjs';

export const ORDER_CHECK_MS = 30_000, MAX_ORDERS_PER_USER = 20, ORDERS_PER_TICK = 100;
export const LEVELS = Object.freeze({ tp: [2500, 5000, 10000, 20000], sl: [1000, 2000, 3000, 5000], trail: [1000, 1500, 2000, 3000] });
/** The levels Custom takes, in basis points: a rise up to 100x, a fall short of everything. */
const RANGE = { tp: [100, 990_000], sl: [100, 9_900], trail: [100, 9_900] };
export const validLevel = (kind, bps) => !!RANGE[kind] && Number.isInteger(bps) && bps >= RANGE[kind][0] && bps <= RANGE[kind][1];
const validShare = p => Number.isInteger(p) && p >= 1 && p <= 100;
const NAMES = { tp: 'Take profit', sl: 'Stop loss', trail: 'Trailing stop' };
const SOLANA = 'solana';
const esc = s => String(s ?? '').replace(/[*`{}]/g, '');
const pctText = bps => `${bps / 100}%`;
/** Whether `price` sets off an order, given its reference and the highest price seen. */
export function triggered(kind, bps, ref, high, price) {
  const b = BigInt(bps);
  if (kind === 'tp') return price * 10000n >= ref * (10000n + b);
  if (kind === 'sl') return price * 10000n <= ref * (10000n - b);
  return price * 10000n <= high * (10000n - b);
}
export const triggerPrice = (kind, bps, ref, high) => (kind === 'tp' ? ref * (10000n + BigInt(bps)) : kind === 'sl' ? ref * (10000n - BigInt(bps)) : high * (10000n - BigInt(bps))) / 10000n;

export function installOrders(Engine) {
  const P = Engine.prototype;
  P.orderNative = function (card) { return this.nativeOf(card.chain); };
  /** What `wallet` holds of the card's token and what it would sell for: { held, out, price } (price per whole token). */
  P.positionQuote = async function (userId, card, walletId) {
    const w = this.store.wallet(userId, walletId); if (!w) throw new Error('That wallet is no longer available.');
    const t = this.anyTools(), unit = 10n ** BigInt(card.decimals ?? 18);
    let held, out;
    if (card.chain === SOLANA) {
      const conn = this.solanaConnection(); if (!conn) throw new Error('Solana is not connected on this server right now.');
      held = await new SolanaTokenMover(conn, { address: card.address, program: card.program, decimals: card.decimals, symbol: card.symbol }).balance(w.address);
      if (held <= 0n) return { w, held, out: 0n, price: 0n };
      out = (await t.solOrder({ apiKey: this.jupiterKey, inputMint: card.address, outputMint: SOL_MINT, amount: held, slippageBps: this.slippageOf(userId), fetchImpl: this.fetchImpl })).out;
    } else {
      const net = this.netByKey(card.chain), provider = this.providerFor(net);
      held = BigInt(await this.tools().tokenBalance(provider, card.address, w.address));
      if (held <= 0n) return { w, held, out: 0n, price: 0n };
      if (card.elpida) out = (await this.tools().quoteTrade({ provider, token: await this.tools().findToken(net, provider, card.address), side: 'sell', amountIn: held })).out;
      else out = (await t.evmQuote({ net, token: card.address, side: 'sell', amountIn: held, fee: null, fetchImpl: this.fetchImpl })).out;
    }
    return { w, held, out, price: out * unit / held };
  };

  /** The order menu for a token card. */
  P.showOrderMenu = async function (userId, io, id) {
    const card = this.cardOf(userId, id), nat = this.orderNative(card), open = this.store.orders(userId).filter(o => o.chain === card.chain && o.token === card.address);
    const row = kind => LEVELS[kind].map(b => ({ label: `${kind === 'tp' ? '+' : '-'}${pctText(b)}`, data: `oc:${id}:${kind}:${b}`, style: kind === 'tp' ? 'success' : 'danger' }));
    return io.send({ text: [`{e:${chainIcon(card.chain)}} **Orders for $${esc(card.symbol)}**`, '',
      `The bot sells for ${nat.symbol} by itself when the price reaches your level, checked about every ${ORDER_CHECK_MS / 1000} seconds.`,
      '**Take profit:** sells when the price rises by the level.', '**Stop loss:** sells when it falls by the level.', '**Trailing stop:** follows the highest price and sells when it falls by the level from there.',
      ...(open.length ? ['', `Active on this token: ${open.map(o => `${NAMES[o.kind]} ${pctText(o.bps)}`).join(', ')}. See /orders.`] : [])].join('\n'),
      buttons: [row('tp'), row('sl'), LEVELS.trail.map(b => ({ label: `Trail ${pctText(b)}`, data: `oc:${id}:trail:${b}` })),
        [{ label: 'Custom +%', data: `oc:${id}:tp:x`, style: 'success' }, { label: 'Custom -%', data: `oc:${id}:sl:x`, style: 'danger' }, { label: 'Trail %', data: `oc:${id}:trail:x` }],
        [{ label: 'My orders', data: 'orders', icon: 'history' }, { label: 'Token', data: `xr:${id}`, icon: 'refresh' }]] });
  };

  /** The review: current value, the level in price, how much sells. Confirm creates the order. */
  P.orderReview = async function (userId, io, id, kind, bps, sellPct) {
    if (!validLevel(kind, bps) || !validShare(sellPct)) return undefined;
    const card = this.cardOf(userId, id), nat = this.orderNative(card), kindOf = card.chain === SOLANA ? 'solana' : 'evm', w = this.wallets.defaultWallet(userId, kindOf);
    if (this.store.orders(userId).length >= MAX_ORDERS_PER_USER) throw new Error(`You have ${MAX_ORDERS_PER_USER} active orders, the most at once. Cancel one in /orders first.`);
    this.tradeFee(card);   // refuses here, as a trade would, when this network has no fee wallet
    const q = await this.positionQuote(userId, card, w.id);
    if (q.held <= 0n) throw new Error(`Your default wallet holds no $${esc(card.symbol)}. Buy some first, then set an order.`);
    const at = triggerPrice(kind, bps, q.price, q.price), unit = 10n ** BigInt(card.decimals ?? 18);
    return this.ask(io, userId, { action: 'order', payload: { card: { ...card, dex: null }, kind, bps, sellPct, wallet: w.id }, text: [
      `{e:${kind === 'tp' ? 'up' : 'down'}} **Review your ${NAMES[kind].toLowerCase()}**`, '',
      `$${esc(card.symbol)} on ${this.chainName(card.chain)}, in ${esc(w.label)} \`${w.address}\``,
      `Now: ${fmt(q.held, card.decimals, 2)} held, worth about ${fmt(q.out, nat.decimals, 6)} ${nat.symbol}`,
      kind === 'trail' ? `Sells if the price falls ${pctText(bps)} from its highest point after now (today that is about ${fmt(at * q.held / unit, nat.decimals, 6)} ${nat.symbol} for this holding)`
        : `Sells when the price is ${kind === 'tp' ? 'up' : 'down'} ${pctText(bps)}: this holding worth about ${fmt(at * q.held / unit, nat.decimals, 6)} ${nat.symbol}`,
      `Sells: ${sellPct}% of what the wallet holds then, for ${nat.symbol}`,
      `${card.elpida ? 'The token\'s own trading fee and the 1% bot fee apply' : 'The 1% Elpida fee applies'}, and your ${this.slippageOf(userId) / 100}% slippage.`,
      '', 'By confirming you let the bot make this sale by itself when the level is reached. A fast move can fill below the level. Cancel any time in /orders.'].join('\n') });
  };
  P.runOrder = async function (userId, io, p) {
    const q = await this.positionQuote(userId, p.card, p.wallet);
    if (q.held <= 0n) throw new Error(`Your wallet no longer holds $${esc(p.card.symbol)}. No order was set.`);
    const id = this.store.addOrder({ userId, chain: p.card.chain, token: p.card.address, wallet: p.wallet, card: p.card, kind: p.kind, bps: p.bps, sellPct: p.sellPct, refPrice: q.price });
    this.store.audit(userId, 'order_set', { id, chain: p.card.chain, token: p.card.address, kind: p.kind, bps: p.bps, sellPct: p.sellPct });
    return io.send({ text: `{e:check} ${NAMES[p.kind]} set on $${esc(p.card.symbol)}: sells ${p.sellPct}% at ${p.kind === 'tp' ? '+' : '-'}${pctText(p.bps)}${p.kind === 'trail' ? ' from the highest price' : ''}. I will message you when it runs.`,
      buttons: [[{ label: 'My orders', data: 'orders', icon: 'history' }, { label: 'Home', data: 'menu', icon: 'home' }]] });
  };
  P.showOrders = async function (userId, io) {
    const list = this.store.orders(userId);
    if (!list.length) return io.send({ text: 'You have no active orders. Open a token (paste its address) and tap **TP / SL** to set one.', buttons: [[{ label: 'Home', data: 'menu', icon: 'home' }]] });
    return io.send({ text: ['{e:history} **Your orders**', '', ...list.map((o, i) => `${i + 1}. ${NAMES[o.kind]} ${o.kind === 'tp' ? '+' : '-'}${pctText(o.bps)} on $${esc(o.card.symbol)} (${this.chainName(o.chain)}), sells ${o.sell_pct}%`)].join('\n'),
      buttons: [...list.slice(0, 10).map((o, i) => [{ label: `Cancel ${i + 1}: ${NAMES[o.kind]} $${esc(o.card.symbol).slice(0, 8)}`, data: `ox:${o.id}`, style: 'danger' }]), [{ label: 'Home', data: 'menu', icon: 'home' }]] });
  };
  P.askOrderShare = function (userId, io, id, kind, bps) {
    const card = this.cardOf(userId, id);
    return io.send({ text: `How much of your $${esc(card.symbol)} should the ${NAMES[kind].toLowerCase()} sell at ${kind === 'tp' ? '+' : '-'}${pctText(Number(bps))}?`, buttons: [[...[25, 50, 100].map(p => ({ label: `${p}%`, data: `os:${id}:${kind}:${bps}:${p}` })), { label: 'Custom', data: `os:${id}:${kind}:${bps}:x` }], [{ label: 'Cancel', data: 'cancel', icon: 'cancel' }]] });
  };
  /** A typed level or share for an order. */
  P.orderInput = async function (userId, io, text) {
    const s = this.session(userId), { id, kind, bps } = s.draft, raw = String(text).trim().replace(/^[+-]/, '').replace(/\s*%$/, '').replace(/^(\d+),(\d+)$/, '$1.$2'), n = /^\d+(\.\d{1,2})?$/.test(raw) ? Number(raw) : NaN;
    if (s.step === 'level') {
      const level = Math.round(n * 100), [lo, hi] = RANGE[kind];
      if (!validLevel(kind, level)) throw new Error(`Send a percent from ${lo / 100} to ${hi / 100}.`);
      s.flow = null; s.step = null;
      return this.askOrderShare(userId, io, id, kind, level);
    }
    if (!validShare(n)) throw new Error('Send a whole number from 1 to 100.');
    s.flow = null; s.step = null;
    return this.orderReview(userId, io, id, kind, bps, n);
  };
  P.orderButton = async function (key, arg, event, io) {
    const { userId } = event, [id, kind, bps, share] = arg.split(':');
    if (key === 'orders') return this.showOrders(userId, io);
    if (key === 'xo') return this.showOrderMenu(userId, io, id);
    if (key === 'oc') {
      if (bps === 'x' && RANGE[kind]) {
        const card = this.cardOf(userId, id), s = this.session(userId), [lo, hi] = RANGE[kind];
        s.flow = 'order'; s.step = 'level'; s.draft = { id, kind };
        return io.send({ text: `At what level should the ${NAMES[kind].toLowerCase()} on $${esc(card.symbol)} sell? Send a percent from ${lo / 100} to ${hi / 100}, for example ${kind === 'tp' ? '40 for up 40%' : '15 for down 15%'}.`, input: { label: 'Percent', max: 8 } });
      }
      if (!validLevel(kind, Number(bps))) return undefined;
      return this.askOrderShare(userId, io, id, kind, bps);
    }
    if (key === 'os' && share === 'x' && validLevel(kind, Number(bps))) {
      const s = this.session(userId); s.flow = 'order'; s.step = 'share'; s.draft = { id, kind, bps: Number(bps) };
      return io.send({ text: 'What percent of what the wallet holds should it sell? Send a whole number from 1 to 100.', input: { label: 'Percent to sell', max: 4 } });
    }
    if (key === 'os') return this.orderReview(userId, io, id, kind, Number(bps), Number(share));
    if (key === 'ox') {
      const o = this.store.order(Number(arg));
      if (!o || o.user_id !== userId) throw new Error('That order is not yours or no longer exists.');
      if (!this.store.setOrderState(o.id, 'active', 'cancelled', 'by user')) throw new Error('That order already ran or was cancelled.');
      this.store.audit(userId, 'order_cancelled', { id: o.id });
      await io.send({ text: `{e:cancel} Cancelled your ${NAMES[o.kind].toLowerCase()} on $${esc(o.card.symbol)}.` });
      return this.showOrders(userId, io);
    }
    return undefined;
  };

  /**
   * One pass over the active orders: price each position once, move trailing highs, fire what is reached. Runs only
   * on the server holding the lock (startBots). `this.orderTicking` keeps passes from overlapping.
   */
  P.ordersTick = async function () {
    if (this.orderTicking) return;
    this.orderTicking = true;
    try {
      const quotes = new Map();
      for (const o of this.store.activeOrders(ORDERS_PER_TICK)) {
        const key = `${o.user_id}|${o.wallet}|${o.chain}|${o.token}`;
        let q = quotes.get(key);
        if (!q) { q = await this.positionQuote(o.user_id, o.card, o.wallet).catch(e => ({ error: e })); quotes.set(key, q); }
        if (q.error) continue;
        if (q.held <= 0n) { if (this.store.setOrderState(o.id, 'active', 'cancelled', 'nothing held')) this.notifyOrder(o.user_id, `{e:info} Your ${NAMES[o.kind].toLowerCase()} on $${esc(o.card.symbol)} was cancelled: the wallet no longer holds it.`); continue; }
        const ref = BigInt(o.ref_price); let high = BigInt(o.high_price);
        if (o.kind === 'trail' && q.price > high) { high = q.price; this.store.setOrderHigh(o.id, high); }
        if (!triggered(o.kind, o.bps, ref, high, q.price)) continue;
        if (!this.store.setOrderState(o.id, 'active', 'running')) continue;
        await this.fireOrder(o, q);
        quotes.delete(key);
      }
    } finally { this.orderTicking = false; }
  };
  P.notifyOrder = function (userId, text, buttons, kind = 'orders') { return this.deliver ? this.deliverAs(userId, kind, { text, ...(buttons ? { buttons } : {}) }).catch(() => {}) : undefined; };
  /** Sells for a reached order, through the same code a confirmed sale uses, and tells the user. */
  P.fireOrder = async function (o, q) {
    // Discord users cannot be messaged first: their sale still runs, and the result shows in /orders.
    const io = { send: m => (this.deliver ? this.deliverAs(o.user_id, 'orders', m) : Promise.resolve(null)).catch(() => null), deleteIncoming: async () => {} };
    const amount = q.held * BigInt(o.sell_pct) / 100n, slippageBps = this.slippageOf(o.user_id);
    try {
      await io.send({ text: `{e:bell} Your ${NAMES[o.kind].toLowerCase()} on $${esc(o.card.symbol)} was reached. Selling ${o.sell_pct}%…` }).catch(() => {});
      if (o.card.elpida && o.card.chain !== SOLANA) {
        const net = this.netByKey(o.chain), token = await this.tools().findToken(net, this.providerFor(net), o.card.address);
        await this.runTokenAction(o.user_id, io, 'sell', { chain: o.chain, wallet: o.wallet, token, amount: amount.toString(), slippageBps, botFee: this.tradeFee(o.card) });
      } else {
        await this.runCardTrade(o.user_id, io, { card: o.card, side: 'sell', amount: amount.toString(), wallet: o.wallet, slippageBps, fee: this.tradeFee(o.card) });
      }
      this.store.setOrderState(o.id, 'running', 'done');
      this.store.audit(o.user_id, 'order_filled', { id: o.id, kind: o.kind, amount: amount.toString() });
      if (o.sell_pct === 100) for (const other of this.store.orders(o.user_id).filter(x => x.chain === o.chain && x.token === o.token && x.wallet === o.wallet))
        if (this.store.setOrderState(other.id, 'active', 'cancelled', 'position sold')) this.notifyOrder(o.user_id, `{e:info} Your ${NAMES[other.kind].toLowerCase()} on $${esc(o.card.symbol)} was cancelled: the position was sold.`);
    } catch (e) {
      this.store.setOrderState(o.id, 'running', 'failed', String(e.message ?? e).slice(0, 200));
      this.log({ event: 'bot_order_failed', id: o.id, code: String(e.code ?? e.name ?? 'Error').slice(0, 40) });
      this.notifyOrder(o.user_id, `{e:failed} Your ${NAMES[o.kind].toLowerCase()} on $${esc(o.card.symbol)} could not sell: ${String(e.message ?? 'the trade failed').slice(0, 160)} The order is off; set it again if you still want it.`);
    }
  };
  /** Starts the checks; `canRun()` says whether this server holds the lock. Returns a stop function. */
  P.startOrders = function ({ canRun = () => true, everyMs = ORDER_CHECK_MS } = {}) {
    // Alerts and the token watch ride on the same check (22 and 29 Dec 2026).
    const timer = setInterval(() => { if (canRun()) this.ordersTick().then(() => Promise.all([this.alertsTick?.(), this.watchTick?.()])).catch(e => this.log({ event: 'bot_orders_tick_failed', code: String(e.code ?? e.name ?? 'Error').slice(0, 40) })); }, everyMs);
    timer.unref?.();
    return () => clearInterval(timer);
  };
}
