// Trading and token tools in the chat bots (PR 3): /buy, /sell, /burn, /lock and /tokens (holdings with profit
// and loss). Installed onto BotEngine (engine.mjs). Each flow asks network → token → wallet → amount (→ lock
// length) → review → Confirm. /send is in send-user.mjs.
// Trades use one wallet at a time.
import { formatUnits } from 'ethers';
import { shortAddress } from './wallets.mjs';
import { chainIcon } from './icons.mjs';
import { findToken, quoteTrade, executeTrade, sendToken, lockToken, tokenBalance, DEAD, MAX_LOCK_DAYS, DEFAULT_SLIPPAGE_BPS } from './evm-trade.mjs';
import { ELPIDA_BOT_FEE_BPS } from './any-token.mjs';
import { EvmMover } from './transfers.mjs';
import { fmt } from './evm-launch.mjs';
import { addressKind } from './any-token.mjs';
import { SolanaTokenMover, solanaTokenInfo } from './token-movers.mjs';
import { pairRows } from './engine.mjs';
import { holdingLines } from './position.mjs';
import { validSlippage, readAmount, readAmountData, toUnits, unitsWorth, amountData, presetText } from './amounts.mjs';

export const TOKEN_FLOWS = new Set(['buy', 'sell', 'burn', 'lock']);
/** The slippages offered as buttons in /settings; Custom takes any other (amounts.mjs). */
export const SLIPPAGES = Object.freeze([100, 300, 500, 1000]);
const TITLES = { buy: 'Buy a token', sell: 'Sell a token', burn: 'Burn a token', lock: 'Lock a token' };
const LOCK_DAYS = [30, 90, 180, 365];
const esc = s => String(s ?? '').replace(/[*`{}]/g, '');
/** A typed share of a holding: "37", "37%" or "12.5" percent, more than 0 and at most 100. */
export function parsePercent(text) {
  // 12,5 is 12.5 (a decimal comma); anything else that is not a plain number is refused.
  const raw = String(text ?? '').trim().replace(/%$/, '').replace(/^(\d+),(\d+)$/, '$1.$2');
  const v = /^\d+(\.\d+)?$/.test(raw) ? Number(raw) : NaN;
  if (!Number.isFinite(v) || v <= 0 || v > 100) throw new Error('Send a percent above 0 and up to 100, for example 37.');
  return Math.round(v * 100) / 100;
}
/** A share of an amount in base units, for a percent with up to two decimals. */
export const shareOf = (v, pct) => v * BigInt(Math.round(pct * 100)) / 10000n;

/** The default trading tools: real chain calls. Tests replace them. */
export const chainTools = { findToken, quoteTrade, executeTrade, sendToken, lockToken, tokenBalance };

/** Profit and loss of one token from the bot's own trades and the wallets' current balances. Amounts are base units. */
export function profitOf(trades, held, valueNow) {
  let spent = 0n, received = 0n, bought = 0n, sold = 0n;
  for (const t of trades) { if (t.side === 'buy') { spent += BigInt(t.native); bought += BigInt(t.tokens); } else { received += BigInt(t.native); sold += BigInt(t.tokens); } }
  const pnl = received + valueNow - spent;
  return { spent, received, bought, sold, held, valueNow, pnl, pnlPct: spent > 0n ? Number(pnl * 10000n / spent) / 100 : null };
}

export function installTokenTools(Engine) {
  const P = Engine.prototype;
  P.tools = function () { return this.tokenTools ?? chainTools; };

  /** Whether buy and sell work on this network from chat (Elpida's EVM launchpads). */
  P.canTrade = function (chain) { return this.launchNets().some(n => n.key === chain); };
  /** The user's trade slippage in basis points (/settings), 3% unless they changed it. */
  P.slippageOf = function (userId) { const v = Number(this.store.settings(userId).slippageBps); return validSlippage(v) ? v : DEFAULT_SLIPPAGE_BPS; };

  P.startTokenFlow = async function (userId, io, op, tokenArg, chain = null) {
    const s = this.session(userId); s.flow = op; s.step = 'chain'; s.draft = tokenArg ? { tokenArg } : {};
    const nets = this.launchNets().filter(n => op !== 'lock' || n.tokenLock?.address), anyToken = op === 'buy' || op === 'sell';
    if (!nets.length && !anyToken) return io.send({ text: op === 'lock' ? 'Token locks are not set up on any network here yet.' : 'Trading from chat is not available on this server right now.' });
    // From a list (trending, runners, search): the network is known, so go straight to the token.
    if (chain && nets.some(n => n.key === chain)) { s.draft.chain = chain; s.step = 'token'; return this.tokenStep(userId, io); }
    // Buy and sell any token (Malik, 21 Dec 2026): every EVM network here and Solana, not only the launchpads.
    const trade = op === 'buy' || op === 'sell';
    const items = (trade ? this.networks.filter(n => n.kind !== 'solana') : nets).map(n => ({ label: String(n.name).replace(/ Chain$/, ''), data: `kc:${n.key}`, icon: chainIcon(n.key) }));
    if (trade && this.solanaConnection()) items.push({ label: 'Solana', data: 'kc:solana', icon: 'solana' });
    await io.send({ text: `**${TITLES[op]}.** Which network? You can also paste a token address at any time.`, buttons: pairRows(items) });
  };

  P.tokenStep = async function (userId, io) {
    const s = this.session(userId), d = s.draft, net = this.netByKey(d.chain), provider = net ? this.providerFor(net) : null, t = this.tools();
    switch (s.step) {
      case 'token': {
        if (d.tokenArg) { const arg = d.tokenArg; delete d.tokenArg; return this.tokenInput({ userId, type: 'text', text: arg }, io); }
        const recent = this.store.knownTokens(userId).filter(k => k.network === net.key).slice(-4);
        const buttons = []; for (let i = 0; i < recent.length; i += 2) buttons.push(recent.slice(i, i + 2).map(k => ({ label: shortAddress(k.token), data: `kt:${k.token}` })));
        return io.send({ text: `Paste the token's contract address on ${net.name}.`, buttons, input: { label: 'Token address', max: 42 } });
      }
      case 'wallet': {
        let list = this.store.wallets(userId, 'evm');
        if (s.flow !== 'buy') {
          const held = await Promise.all(list.map(async w => ({ w, b: await t.tokenBalance(provider, d.token.address, w.address).catch(() => 0n) })));
          list = held.filter(x => x.b > 0n).map(x => x.w);
          if (!list.length) { this.reset(userId); return io.send({ text: `None of your wallets holds ${esc(d.token.symbol)} on ${net.name}.` }); }
        }
        if (list.length === 1) { d.wallet = list[0].id; s.step = 'amount'; return this.tokenStep(userId, io); }
        const rows = list.slice(0, 20).map(w => [{ label: `${w.label} · ${shortAddress(w.address)}`, data: `kw:${w.id}` }]); rows.push([{ label: 'Cancel', data: 'cancel', icon: 'cancel' }]);
        return io.send({ text: s.flow === 'buy' ? 'Buy with which wallet?' : `Which wallet's ${esc(d.token.symbol)}?`, buttons: rows });
      }
      case 'amount': {
        const w = this.store.wallet(userId, d.wallet), sym = net.nativeCurrency.symbol;
        // The user's own amounts, and Custom, as on the token card (Ulquiorra, 29 Dec 2026: "any part involving
        // amounts/balance should not be limited to buttons there so there should also be a custom button").
        const cancel = { label: 'Cancel', data: 'cancel', icon: 'cancel' }, custom = { label: s.flow === 'buy' || s.flow === 'sell' ? `X ${sym}` : 'Custom', data: 'ka:x', icon: 'edit' };
        const rows = side => { const l = this.presetsOf(userId, side, sym).map(v => ({ label: presetText(v, sym), data: `ka:${amountData(v)}` })); return side === 'buy' ? [l.slice(0, 3), [...l.slice(3), custom], [cancel]] : [l.slice(0, 2), [l[2], custom], [cancel]]; };
        if (s.flow === 'buy') {
          const bal = await provider.getBalance(w.address); d.balance = bal.toString();
          return io.send({ text: `How much ${sym} do you want to spend on **${esc(d.token.symbol)}**? ${esc(w.label)} holds ${fmt(bal, 18)} ${sym}. Tap an amount, or send one: ${sym}, or a percent like 25%.`,
            buttons: rows('buy'), input: { label: `${sym} to spend, or a percent`, max: 30 } });
        }
        const bal = await t.tokenBalance(provider, d.token.address, w.address); d.balance = bal.toString();
        if (s.flow === 'sell') return io.send({ text: `How much **${esc(d.token.symbol)}** do you want to sell? ${esc(w.label)} holds ${fmt(bal, 18, 2)}. Tap what the sale should bring, or send a percent like 25%, an amount like 0.5 ${sym}, or a count like 1000 ${esc(d.token.symbol)}.`,
          buttons: rows('sell'), input: { label: `Percent, ${sym} or ${d.token.symbol}`.slice(0, 45), max: 40 } });
        return io.send({ text: `How much **${esc(d.token.symbol)}**? ${esc(w.label)} holds ${fmt(bal, 18, 2)}. Tap a share, or send a percent or a number of tokens.`,
          buttons: [[25, 50, 100].map(p => ({ label: `${p}%`, data: `ka:p${p}` })), [custom, cancel]], input: { label: `${d.token.symbol} amount or percent`.slice(0, 45), max: 40 } });
      }
      case 'days': return io.send({ text: 'Lock it for how long? It cannot be withdrawn before the date, and the date can only move later.', buttons: [LOCK_DAYS.slice(0, 2).map(n => ({ label: `${n} days`, data: `kd:${n}` })), LOCK_DAYS.slice(2).map(n => ({ label: n === 365 ? '1 year' : `${n} days`, data: `kd:${n}` })), [{ label: 'Cancel', data: 'cancel', icon: 'cancel' }]], input: { label: `Days (1 to ${MAX_LOCK_DAYS})`, max: 4 } });
      case 'review': return this.tokenReview(userId, io);
      default: return undefined;
    }
  };

  P.tokenReview = async function (userId, io) {
    const s = this.session(userId), d = s.draft, op = s.flow, net = this.netByKey(d.chain), provider = this.providerFor(net), w = this.store.wallet(userId, d.wallet), sym = net.nativeCurrency.symbol, t = this.tools();
    const amount = BigInt(d.amount), tok = esc(d.token.symbol), lines = [];
    if (op === 'buy' || op === 'sell') {
      // The bot's 1% (0.45% from 21 Dec 2026, 1% from 28 Dec 2026), on top of the token's own trading fee: taken from what is spent on a buy,
      // from what comes back on a sell, and sent to the treasury the launchpad's fees go to.
      const botFee = this.outsideFee(net.key, ELPIDA_BOT_FEE_BPS), slippageBps = this.slippageOf(userId);
      const feeIn = op === 'buy' ? amount * BigInt(botFee.bps) / 10000n : 0n;
      const q = await t.quoteTrade({ provider, token: d.token, side: op, amountIn: amount - feeIn, slippageBps });
      const feeOut = op === 'sell' ? q.out * BigInt(botFee.bps) / 10000n : 0n;
      lines.push(`{e:${op}} **Review your ${op}**`, '', op === 'buy' ? `Spend ${fmt(amount, 18)} ${sym} on ${tok} on ${net.name}` : `Sell ${fmt(amount, 18, 2)} ${tok} on ${net.name}`,
        op === 'buy' ? `You get about ${fmt(q.out, 18, 2)} ${tok}` : `You get about ${fmt(q.out - feeOut, 18)} ${sym}`, `Wallet: ${esc(w.label)} \`${w.address}\``);
      return this.ask(io, userId, { action: op, payload: { ...d, slippageBps, botFee }, text: lines.join('\n') });
    }
    if (op === 'burn') return this.ask(io, userId, { action: 'burn', payload: { ...d }, text: ['{e:burn} **Review your burn**', '', `Burn ${fmt(amount, 18, 2)} ${tok} on ${net.name} for good`, `From: ${esc(w.label)} \`${w.address}\``, '', 'Burned tokens are sent to the dead address and can never be recovered.'].join('\n') });
    if (op === 'lock') {
      const until = new Date(this.now() + d.days * 86_400_000);
      return this.ask(io, userId, { action: 'lock', payload: { ...d }, text: ['{e:lock} **Review your lock**', '', `Lock ${fmt(amount, 18, 2)} ${tok} on ${net.name} until ${until.toUTCString().slice(5, 16)}`, `From: ${esc(w.label)} \`${w.address}\``, '', 'Locked tokens show on the token page. Nobody can move them before that date, you included.'].join('\n') });
    }
    return undefined;
  };

  P.tokenButton = async function (key, arg, event, io) {
    const { userId } = event, s = this.session(userId), d = s.draft;
    if (!TOKEN_FLOWS.has(s.flow)) return undefined;
    if (key === 'kc') {
      if (s.step !== 'chain') return undefined;
      const trade = s.flow === 'buy' || s.flow === 'sell';
      if (trade && (arg === 'solana' || (!this.canTrade(arg) && this.netByKey(arg)))) { d.chain = arg; s.step = 'token'; return io.send({ text: `Paste the token's address on ${this.chainName(arg)}.`, input: { label: 'Token address', max: 64 } }); }
      if (!this.launchNets().some(n => n.key === arg)) throw new Error('Choose a network from the list.');
      d.chain = arg; s.step = 'token'; return this.tokenStep(userId, io);
    }
    if (key === 'kt' && s.step === 'token') return this.tokenInput({ userId, type: 'text', text: arg }, io);
    if (key === 'kw') { if (s.step !== 'wallet') return undefined; const w = this.store.wallet(userId, arg); if (w?.kind !== 'evm') throw new Error('Choose an EVM wallet.'); d.wallet = w.id; s.step = 'amount'; return this.tokenStep(userId, io); }
    if (key === 'ka' && s.step === 'amount') {
      const sym = this.netByKey(d.chain).nativeCurrency.symbol, tok = esc(d.token.symbol);
      if (arg === 'x') return io.send({ text: s.flow === 'buy' ? `Send an amount in ${sym}, like 0.2, or a percent of your ${sym}, like 25%.` : s.flow === 'sell' ? `Send a percent like 25%, an amount like 0.2 ${sym}, or a count like 1000 ${tok}.` : `Send a percent like 25%, or a number of ${tok}, like 1000.`, input: { label: 'Amount or percent', max: 40 } });
      const v = arg[0] === 't' ? { tokens: readAmountData(arg.slice(1), 'amount')?.amount } : readAmountData(arg.replace(/%$/, ''), /%$/.test(arg) ? 'pct' : 'amount');
      return v && (v.pct || v.amount || v.tokens) ? this.tokenAmount(userId, io, v) : undefined;
    }
    if (key === 'kd' && s.step === 'days') return this.tokenInput({ userId, type: 'text', text: arg }, io);
    return undefined;
  };

  P.tokenInput = async function (event, io) {
    const { userId } = event, s = this.session(userId), d = s.draft, text = String(event.text ?? '').trim(), net = this.netByKey(d.chain);
    // Any token, on any network (Malik, 21 Dec 2026): an address of the other kind (a Solana address in an EVM step, or
    // the reverse), or a token Elpida did not launch, opens its token card instead of an error.
    if (s.step === 'token' && (s.flow === 'buy' || s.flow === 'sell')) {
      const kind = addressKind(text), here = d.chain === 'solana' ? 'solana' : 'evm';
      if (kind && (kind !== here || d.chain === 'solana' || !this.canTrade(d.chain))) return this.pasteAddress(userId, io, text, kind === here ? d.chain : null);
      if (kind === 'evm') { const found = await this.tools().findToken(net, this.providerFor(net), text).catch(() => null); if (!found) return this.pasteAddress(userId, io, text, d.chain); }
    }
    if (!net) return io.send({ text: 'Choose a network first.' });
    switch (s.step) {
      case 'token': {
        const token = await this.tools().findToken(net, this.providerFor(net), text);
        if ((s.flow === 'buy' || s.flow === 'sell') && !token.native) throw new Error(`${token.symbol} trades against a token, not ${net.nativeCurrency.symbol}. Trade it on elpida.fun.`);
        d.token = token; s.step = 'wallet'; return this.tokenStep(userId, io);
      }
      case 'amount': {
        const sym = net.nativeCurrency.symbol, burnOrLock = s.flow !== 'buy' && s.flow !== 'sell', tok = d.token.symbol;
        // Burn and lock count the token itself, so a bare number is a number of tokens.
        const v = burnOrLock ? readAmount(text, { coin: tok, side: 'buy', count: true }) : readAmount(text, { coin: sym, side: s.flow, token: tok });
        // A number alone on a sale could be a share, coins or tokens here: the user picks.
        if (s.flow === 'sell' && (v.ask || v.bare)) {
          const n = v.ask ?? v.amount, label = x => `Sell ${x}`.slice(0, 30);
          return io.send({ text: `What do you mean by ${n}?`, buttons: [...(v.ask ? [[{ label: label(`${n}%`), data: `ka:p${n}`, style: 'danger' }]] : []), [{ label: label(`${n} ${sym} worth`), data: `ka:a${n}`, style: 'danger' }], [{ label: label(`${n} ${tok}`), data: `ka:t${n}`, style: 'danger' }], [{ label: 'Cancel', data: 'cancel', icon: 'cancel' }]] });
        }
        return this.tokenAmount(userId, io, v);
      }
      case 'days': { const n = Number(text); if (!Number.isInteger(n) || n < 1 || n > MAX_LOCK_DAYS) throw new Error(`Choose 1 to ${MAX_LOCK_DAYS} days.`); d.days = n; s.step = 'review'; return this.tokenStep(userId, io); }
      default: return io.send({ text: 'Tap one of the buttons above, or send /cancel.' });
    }
  };

  /** Sets the amount step from { pct }, { amount } (the coin; the token when burning or locking) or { tokens }. */
  P.tokenAmount = async function (userId, io, v) {
    const s = this.session(userId), d = s.draft, net = this.netByKey(d.chain), sym = net.nativeCurrency.symbol, held = BigInt(d.balance), tok = esc(d.token.symbol);
    let amount;
    if (s.flow === 'buy') {
      amount = v.pct ? this.spendable(net.key, held, v.pct) : toUnits(v.amount, 18, sym);
      if (amount <= 0n) throw new Error(`This wallet has too little ${sym} for a buy and its network fee.`);
      if (amount > held) throw new Error(`This wallet holds ${fmt(held, 18)} ${sym}, less than that. Send a smaller amount, or a percent like 25%.`);
    } else if (v.pct) amount = shareOf(held, v.pct);
    else if (v.tokens || s.flow !== 'sell') amount = toUnits(v.tokens ?? v.amount, 18, tok);
    else {
      const target = toUnits(v.amount, 18, sym), r = await unitsWorth({ target, held, quote: await this.curveSaleQuote({ chain: net.key, address: d.token.address, elpida: { native: true } }) });
      if (r.short) return this.worthLess(io, { symbol: d.token.symbol }, `${fmt(r.short.out, 18, 4)} ${sym}`, `${fmt(target, 18)} ${sym}`, 'ka:p100');
      amount = r.units;
    }
    if (amount <= 0n) throw new Error('Enter an amount above zero.');
    if (amount > held) throw new Error('That is more than this wallet holds.');
    d.amount = amount.toString();
    s.step = s.flow === 'lock' ? 'days' : 'review';
    return this.tokenStep(userId, io);
  };

  P.runTokenAction = async function (userId, io, action, p) {
    const net = this.netByKey(p.chain), w = this.store.wallet(userId, p.wallet), t = this.tools();
    if (!net || !w) throw new Error('That wallet or network is no longer available.');
    const signer = this.wallets.evmSigner(userId, w.id, this.providerFor(net)), amount = BigInt(p.amount), tok = esc(p.token.symbol), sym = net.nativeCurrency.symbol;
    const progress = text => { io.send({ text }).catch(() => {}); };
    if (action === 'buy' || action === 'sell') {
      // The fee must still be the one shown on the review.
      const botFee = this.outsideFee(net.key, ELPIDA_BOT_FEE_BPS);
      if (botFee.bps !== p.botFee?.bps || botFee.receiver !== p.botFee?.receiver) throw new Error('The fee changed since your review. Nothing was sent; start again.');
      const feeIn = action === 'buy' ? amount * BigInt(botFee.bps) / 10000n : 0n;
      const provider = this.providerFor(net), before = action === 'buy' ? await t.tokenBalance(provider, p.token.address, w.address) : await provider.getBalance(w.address);
      const r = await t.executeTrade({ signer, token: p.token, side: action, amountIn: amount - feeIn, slippageBps: validSlippage(p.slippageBps) ? p.slippageBps : DEFAULT_SLIPPAGE_BPS, progress });
      const after = action === 'buy' ? await t.tokenBalance(provider, p.token.address, w.address) : await provider.getBalance(w.address);
      let got = action === 'buy' ? after - before : (after > before ? after - before : r.minimum);
      const owed = action === 'buy' ? feeIn : got * BigInt(botFee.bps) / 10000n;
      if (owed > 0n) {
        // The treasury's part, then the rewards wallet's part (cashback and referral, 22 Dec 2026).
        const feeMover = this.evmFeeSender?.(net) ?? new EvmMover(net, provider);
        try { await this.payTradeFee({ userId, chain: net.key, owed, fee: botFee, tx: r.hash, send: async parts => { for (const x of parts) if (x.value > 0n) await feeMover.send(signer, x.to, x.value); } }); if (action === 'sell') got -= owed; }
        catch (e) { this.log({ event: 'bot_trade_fee_failed', chain: net.key, code: String(e.code ?? e.name ?? 'Error').slice(0, 40) }); this.store.audit(userId, 'trade_fee_unpaid', { chain: net.key, token: p.token.address, owed: owed.toString(), tx: r.hash }); }
      }
      this.store.recordTrade({ userId, network: net.key, token: p.token.address, wallet: w.address, side: action, native: action === 'buy' ? amount : got, tokens: action === 'buy' ? got : amount, tx: r.hash, usd: await this.tradeUsd(net.key, action === 'buy' ? amount : got).catch(() => null) });
      this.store.audit(userId, action, { network: net.key, token: p.token.address, wallet: w.address, amount: p.amount, tx: r.hash });
      const elpida = { feeBps: p.token.feeBps, native: p.token.native }, id = this.keepCard(userId, { chain: net.key, address: p.token.address, symbol: p.token.symbol, name: p.token.name ?? '', decimals: 18, program: null, elpida, dex: null });
      return io.send({ text: `{e:check} ${action === 'buy' ? `Bought about ${fmt(got, 18, 2)} $${tok} for ${fmt(amount, 18)} ${sym}` : `Sold ${fmt(amount, 18, 2)} $${tok} for about ${fmt(got, 18)} ${sym}`} on ${net.name}.\n${this.txLink(net.key, r.hash)}`,
        buttons: [[{ label: 'Token', data: `xr:${id}`, icon: 'refresh' }, { label: 'Positions', data: 'go:positions', icon: 'positions' }, { label: 'Home', data: 'menu', icon: 'home' }]] });
    }
    if (action === 'burn') {
      const hash = await t.sendToken({ signer, token: p.token.address, to: DEAD, amount });
      this.store.audit(userId, action, { network: net.key, token: p.token.address, from: w.address, to: DEAD, amount: p.amount, tx: hash });
      return io.send({ text: `Burned ${fmt(amount, 18, 2)} ${tok} on ${net.name}.\n${this.txLink(net.key, hash)}`, buttons: [[{ label: 'Home', data: 'menu', icon: 'home' }]] });
    }
    if (action === 'lock') {
      const unlockAt = Math.floor((this.now() + p.days * 86_400_000) / 1000);
      const r = await t.lockToken({ signer, lockAddress: net.tokenLock.address, token: p.token.address, amount, unlockAt, progress });
      this.store.audit(userId, 'lock', { network: net.key, token: p.token.address, wallet: w.address, amount: p.amount, unlockAt, tx: r.hash });
      return io.send({ text: `Locked ${fmt(amount, 18, 2)} ${tok} on ${net.name} until ${new Date(unlockAt * 1000).toUTCString().slice(5, 16)}. It shows on the token page.\n${this.txLink(net.key, r.hash)}`, buttons: [[{ label: 'Home', data: 'menu', icon: 'home' }]] });
    }
    return undefined;
  };

  /**
   * A held token bought here, by its ticker (Malik, 26 Dec 2026: "Positions or holding should be shown by ticker and not by
   * contract addresses and the positions should also average entry mc and current mc and pnl"): { card, line }. The ticker
   * comes from the market's data when the chain's own metadata has none.
   */
  P.holdingEntry = async function (userId, card, held, chainName) {
    const dex = await this.marketOf(card), named = { ...card, symbol: dex?.symbol || card.symbol, name: dex?.name || card.name, dex };
    await this.translate?.([named.symbol]);
    const p = held > 0n ? await this.positionFor(userId, named, { held }).catch(() => null) : null, ok = p && !p.unknown;
    const worth = ok && p.valueUsd != null ? ` · worth $${p.valueUsd >= 1 ? p.valueUsd.toFixed(2) : p.valueUsd.toPrecision(2)}` : '';
    return { card: named, held, line: [`**${esc(this.tickerText(named.symbol))}** on ${chainName}: ${fmt(held, card.decimals, 2)} held${worth}`, ...(ok ? holdingLines(p, this.nativeOf(card.chain).symbol) : [])].join('\n') };
  };
  /**
   * A token Elpida did not launch: { line, card } for one held or traded, null when it cannot be read, or undefined for an
   * Elpida token (shown with profit and loss below).
   */
  P.outsideHolding = async function (userId, k) {
    if (k.network === 'solana') {
      const conn = this.solanaConnection(); if (!conn) return null;
      const info = await solanaTokenInfo(conn, k.token, await this.tokenNames('solana').catch(() => ({})));
      const m = new SolanaTokenMover(conn, info); let held = 0n;
      for (const w of this.profileWallets(userId, 'solana')) held += await m.balance(w.address).catch(() => 0n);
      const card = { chain: 'solana', address: info.address, symbol: info.symbol, name: '', decimals: info.decimals, program: info.program, taxBps: info.taxBps ?? null, elpida: null, dex: null };
      return this.holdingEntry(userId, card, held, 'Solana');
    }
    const net = this.netByKey(k.network); if (!net) return null;
    const provider = this.providerFor(net);
    if (this.canTrade(net.key) && await this.tools().findToken(net, provider, k.token).then(() => true, () => false)) return undefined;
    const info = await this.anyTools().evmToken(provider, k.token); if (!info) return null;
    let held = 0n; for (const w of this.profileWallets(userId, 'evm')) held += await this.tools().tokenBalance(provider, info.address, w.address).catch(() => 0n);
    const card = { chain: net.key, address: info.address, symbol: info.symbol, name: info.name ?? '', decimals: info.decimals, program: null, taxBps: null, elpida: null, dex: null };
    return this.holdingEntry(userId, card, held, net.name);
  };

  /** Holdings across the user's EVM wallets for every token they launched or traded here, with profit and loss. */
  P.showTokens = async function (userId, io) {
    const known = this.store.knownTokens(userId), t = this.tools(), lines = [], cards = [];
    if (!known.length) return io.send({ text: 'You have not launched or traded a token here yet. Use /buy or /launch.', buttons: [[{ label: 'Home', data: 'menu', icon: 'home' }]] });
    await io.send({ text: 'Checking your tokens…' });
    for (const k of known.slice(0, 15)) {
      // Tokens Elpida did not launch (bought through the token card): what the wallets hold; the card has the price.
      const outside = await this.outsideHolding(userId, k).catch(() => undefined);
      // Only what is still held (Malik, 26 Dec 2026: "a closed position shouldn't be in the position menu anymore"); past
      // positions are on /trades.
      if (outside !== undefined) { if (outside && outside.held > 0n) { lines.push(outside.line); cards.push(outside.card); } continue; }
      const net = this.netByKey(k.network); if (!net) continue;
      const provider = this.providerFor(net);
      try {
        const token = await t.findToken(net, provider, k.token);
        let held = 0n; for (const w of this.profileWallets(userId, 'evm')) held += await t.tokenBalance(provider, token.address, w.address).catch(() => 0n);
        if (held === 0n) continue;
        cards.push({ chain: net.key, address: token.address, symbol: token.symbol, name: token.name ?? '', decimals: 18, program: null, taxBps: null, elpida: { feeBps: token.feeBps, native: token.native }, dex: null });
        const value = held > 0n && token.native ? (await t.quoteTrade({ provider, token, side: 'sell', amountIn: held }).catch(() => ({ out: 0n }))).out : 0n;
        const p = profitOf(this.profileTrades(userId, net.key, token.address), held, value), sym = net.nativeCurrency.symbol;
        const sign = p.pnl >= 0n ? '+' : '-', abs = p.pnl >= 0n ? p.pnl : -p.pnl;
        lines.push(`**${esc(token.symbol)}** on ${net.name}: ${fmt(held, 18, 2)} held, worth about ${fmt(value, 18)} ${sym}`,
          p.spent > 0n ? `  Profit and loss: ${sign}${fmt(abs, 18)} ${sym}${p.pnlPct === null ? '' : ` (${sign}${Math.abs(p.pnlPct).toFixed(1)}%)`}, spent ${fmt(p.spent, 18)} ${sym}, got back ${fmt(p.received, 18)} ${sym}` : '  No buys recorded here, so no profit figure.');
      } catch { lines.push(`${shortAddress(k.token)} on ${net.name}: could not read right now`); }
    }
    // A button per token opens its card, with the position and the buy and sell buttons.
    const open = [];
    cards.slice(0, 8).forEach((c, i) => { if (i % 2 === 0) open.push([]); open.at(-1).push({ label: `$${esc(c.symbol)}`.slice(0, 13), data: `xr:${this.keepCard(userId, c)}`, icon: chainIcon(c.chain) }); });
    if (!lines.length) return io.send({ text: '{e:positions} You have no open positions. Your past trades and their PnL are on /trades.', buttons: [[{ label: 'Trades', data: 'go:trades', icon: 'history' }, { label: 'Buy', data: 'go:buy', icon: 'buy', style: 'success' }], [{ label: 'Home', data: 'menu', icon: 'home' }]] });
    await io.send({ text: ['{e:positions} **Your positions**', ...lines, '', ...(open.length ? ['Tap a token to open its card.'] : []), 'Profit counts trades made here, at the price now. Closed positions are on /trades.'].join('\n'), buttons: [...open, [{ label: 'Buy', data: 'go:buy', icon: 'buy', style: 'success' }, { label: 'Sell', data: 'go:sell', icon: 'sell', style: 'danger' }], [{ label: 'Trades', data: 'go:trades', icon: 'history' }, { label: 'Home', data: 'menu', icon: 'home' }]] });
  };
}
