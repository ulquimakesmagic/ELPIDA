// Trading and token tools in the chat bots (PR 3): /buy, /sell, /send, /burn, /lock and /tokens (holdings with profit
// and loss). Installed onto BotEngine (engine.mjs). Each flow asks network → token → wallet → amount (→ address or lock
// length) → review → Confirm. A send to an address outside the user's own wallets also needs the authenticator code.
// Trades use one wallet at a time.
import { formatUnits } from 'ethers';
import { shortAddress } from './wallets.mjs';
import { chainIcon } from './icons.mjs';
import { findToken, quoteTrade, executeTrade, sendToken, lockToken, tokenBalance, DEAD, MAX_LOCK_DAYS, DEFAULT_SLIPPAGE_BPS } from './evm-trade.mjs';
import { ELPIDA_BOT_FEE_BPS } from './any-token.mjs';
import { EvmMover } from './transfers.mjs';
import { fmt, parseNative } from './evm-launch.mjs';
import { checkEvmAddress } from './transfers.mjs';
import { addressKind } from './any-token.mjs';
import { SolanaTokenMover, solanaTokenInfo } from './token-movers.mjs';
import { pairRows } from './engine.mjs';
import { pnlText, isUp } from './position.mjs';

export const TOKEN_FLOWS = new Set(['buy', 'sell', 'send', 'burn', 'lock']);
export const SLIPPAGES = Object.freeze([100, 300, 500, 1000]);
const TITLES = { buy: 'Buy a token', sell: 'Sell a token', send: 'Send a token', burn: 'Burn a token', lock: 'Lock a token' };
const LOCK_DAYS = [30, 90, 180, 365];
const esc = s => String(s ?? '').replace(/[*`{}]/g, '');
const pctOf = (v, p) => v * BigInt(p) / 100n;
export const DEFAULT_SELL_PRESETS = Object.freeze([25, 50, 100]);
/** Three whole percents from 1 to 100, or the defaults when the saved value is missing or bad. */
export function sellPresets(value) {
  const list = Array.isArray(value) ? value.map(Number) : [];
  return list.length === 3 && list.every(n => Number.isInteger(n) && n >= 1 && n <= 100) ? list : [...DEFAULT_SELL_PRESETS];
}
/** Parses what a user types for their sell buttons ("10 33 100", "10%, 33%, 100%"), or throws with a plain reason. */
export function parseSellPresets(text) {
  const parts = String(text ?? '').split(/[\s,;/]+/).map(x => x.replace(/%$/, '')).filter(Boolean);
  if (parts.length !== 3) throw new Error('Send three percents, for example: 10 33 100');
  const nums = parts.map(Number);
  if (!nums.every(n => Number.isInteger(n) && n >= 1 && n <= 100)) throw new Error('Each one must be a whole number from 1 to 100, for example: 10 33 100');
  return nums;
}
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
  P.slippageOf = function (userId) { const v = Number(this.store.settings(userId).slippageBps); return SLIPPAGES.includes(v) ? v : DEFAULT_SLIPPAGE_BPS; };
  /** The user's three sell buttons, in percent (Malik, 21 Dec 2026: "sell buttons should be 25%, 50%, X% in which they can be customized by each user"). */
  P.sellPresetsOf = function (userId) { return sellPresets(this.store.settings(userId).sellPresets); };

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
        if (s.flow === 'buy') {
          const bal = await provider.getBalance(w.address);
          return io.send({ text: `How much ${sym} do you want to spend on **${esc(d.token.symbol)}**? ${esc(w.label)} holds ${fmt(bal, 18)} ${sym}.`,
            buttons: [['0.01', '0.05'].map(v => ({ label: `${v} ${sym}`, data: `ka:${v}` })), ['0.1', '0.5'].map(v => ({ label: `${v} ${sym}`, data: `ka:${v}` })), [{ label: 'Cancel', data: 'cancel', icon: 'cancel' }]], input: { label: `${sym} to spend`, max: 30 } });
        }
        const bal = await t.tokenBalance(provider, d.token.address, w.address); d.balance = bal.toString();
        return io.send({ text: `How much **${esc(d.token.symbol)}**? ${esc(w.label)} holds ${fmt(bal, 18, 2)}. Tap a share or type an amount.`,
          buttons: [(s.flow === 'sell' ? this.sellPresetsOf(userId) : [25, 50, 100]).map(p => ({ label: `${p}%`, data: `ka:${p}%` })), [{ label: 'Cancel', data: 'cancel', icon: 'cancel' }]], input: { label: `${d.token.symbol} amount`, max: 40 } });
      }
      case 'to': return io.send({ text: 'Send it to which address? Paste it, or pick one of your own wallets.', buttons: this.store.wallets(userId, 'evm').filter(w => w.id !== d.wallet).slice(0, 4).map(w => [{ label: `${w.label} · ${shortAddress(w.address)}`, data: `kto:${w.id}` }]), input: { label: 'EVM address', max: 42 } });
      case 'days': return io.send({ text: 'Lock it for how long? It cannot be withdrawn before the date, and the date can only move later.', buttons: [LOCK_DAYS.slice(0, 2).map(n => ({ label: `${n} days`, data: `kd:${n}` })), LOCK_DAYS.slice(2).map(n => ({ label: n === 365 ? '1 year' : `${n} days`, data: `kd:${n}` })), [{ label: 'Cancel', data: 'cancel', icon: 'cancel' }]], input: { label: `Days (1 to ${MAX_LOCK_DAYS})`, max: 4 } });
      case 'review': return this.tokenReview(userId, io);
      default: return undefined;
    }
  };

  P.tokenReview = async function (userId, io) {
    const s = this.session(userId), d = s.draft, op = s.flow, net = this.netByKey(d.chain), provider = this.providerFor(net), w = this.store.wallet(userId, d.wallet), sym = net.nativeCurrency.symbol, t = this.tools();
    const amount = BigInt(d.amount), tok = esc(d.token.symbol), lines = [];
    if (op === 'buy' || op === 'sell') {
      // The bot's 0.45% (Malik, 21 Dec 2026), on top of the token's own trading fee: taken from what is spent on a buy,
      // from what comes back on a sell, and sent to the treasury the launchpad's fees go to.
      const botFee = this.outsideFee(net.key, ELPIDA_BOT_FEE_BPS), slippageBps = this.slippageOf(userId);
      const feeIn = op === 'buy' ? amount * BigInt(botFee.bps) / 10000n : 0n;
      const q = await t.quoteTrade({ provider, token: d.token, side: op, amountIn: amount - feeIn, slippageBps });
      const feeOut = op === 'sell' ? q.out * BigInt(botFee.bps) / 10000n : 0n;
      lines.push(`{e:${op}} **Review your ${op}**`, '', op === 'buy' ? `Spend ${fmt(amount, 18)} ${sym} on ${tok} on ${net.name}` : `Sell ${fmt(amount, 18, 2)} ${tok} on ${net.name}`,
        op === 'buy' ? `You get about ${fmt(q.out, 18, 2)} ${tok}` : `You get about ${fmt(q.out - feeOut, 18)} ${sym}`, `Wallet: ${esc(w.label)} \`${w.address}\``);
      return this.ask(io, userId, { action: op, payload: { ...d, slippageBps, botFee }, text: lines.join('\n') });
    }
    if (op === 'send') {
      const own = this.store.wallets(userId, 'evm').some(x => x.address.toLowerCase() === d.to.toLowerCase());
      lines.push('{e:send} **Review your send**', '', `${fmt(amount, 18, 2)} ${tok} on ${net.name}`, `From: ${esc(w.label)} \`${w.address}\``, `To: \`${d.to}\`${own ? ' (one of your wallets)' : ''}`, '', own ? '' : 'Check the address carefully: a transfer cannot be reversed. After you confirm, I will ask for your authenticator code.');
      return this.ask(io, userId, { action: 'send', needsCode: !own, payload: { ...d }, text: lines.join('\n').trim() });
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
    if (key === 'ka' && s.step === 'amount') return this.tokenInput({ userId, type: 'text', text: arg }, io);
    if (key === 'kto' && s.step === 'to') { const w = this.store.wallet(userId, arg); if (!w) throw new Error('Wallet not found.'); d.to = w.address; s.step = 'review'; return this.tokenStep(userId, io); }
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
        let amount;
        if (/^\d{1,3}%$/.test(text) && s.flow !== 'buy') { const p = Number(text.slice(0, -1)); if (p < 1 || p > 100) throw new Error('Choose a share from 1% to 100%.'); amount = pctOf(BigInt(d.balance), p); }
        else amount = parseNative(text, 18);
        if (amount <= 0n) throw new Error('Enter an amount above zero.');
        if (s.flow !== 'buy' && amount > BigInt(d.balance)) throw new Error('That is more than this wallet holds.');
        d.amount = amount.toString();
        s.step = s.flow === 'send' ? 'to' : s.flow === 'lock' ? 'days' : 'review';
        return this.tokenStep(userId, io);
      }
      case 'to': d.to = checkEvmAddress(text); if (d.to.toLowerCase() === DEAD.toLowerCase()) throw new Error('Use /burn to burn tokens.'); s.step = 'review'; return this.tokenStep(userId, io);
      case 'days': { const n = Number(text); if (!Number.isInteger(n) || n < 1 || n > MAX_LOCK_DAYS) throw new Error(`Choose 1 to ${MAX_LOCK_DAYS} days.`); d.days = n; s.step = 'review'; return this.tokenStep(userId, io); }
      default: return io.send({ text: 'Tap one of the buttons above, or send /cancel.' });
    }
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
      const r = await t.executeTrade({ signer, token: p.token, side: action, amountIn: amount - feeIn, slippageBps: SLIPPAGES.includes(p.slippageBps) ? p.slippageBps : DEFAULT_SLIPPAGE_BPS, progress });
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
    if (action === 'send' || action === 'burn') {
      const to = action === 'burn' ? DEAD : p.to, hash = await t.sendToken({ signer, token: p.token.address, to, amount });
      this.store.audit(userId, action, { network: net.key, token: p.token.address, from: w.address, to, amount: p.amount, tx: hash });
      return io.send({ text: `${action === 'burn' ? `Burned ${fmt(amount, 18, 2)} ${tok}` : `Sent ${fmt(amount, 18, 2)} ${tok} to \`${to}\``} on ${net.name}.\n${this.txLink(net.key, hash)}`, buttons: [[{ label: 'Home', data: 'menu', icon: 'home' }]] });
    }
    if (action === 'lock') {
      const unlockAt = Math.floor((this.now() + p.days * 86_400_000) / 1000);
      const r = await t.lockToken({ signer, lockAddress: net.tokenLock.address, token: p.token.address, amount, unlockAt, progress });
      this.store.audit(userId, 'lock', { network: net.key, token: p.token.address, wallet: w.address, amount: p.amount, unlockAt, tx: r.hash });
      return io.send({ text: `Locked ${fmt(amount, 18, 2)} ${tok} on ${net.name} until ${new Date(unlockAt * 1000).toUTCString().slice(5, 16)}. It shows on the token page.\n${this.txLink(net.key, r.hash)}`, buttons: [[{ label: 'Home', data: 'menu', icon: 'home' }]] });
    }
    return undefined;
  };

  /** The live profit line for a held token bought here (the token card's figures), or null. */
  P.holdingPnl = async function (userId, card, held) {
    if (held <= 0n) return null;
    const p = await this.positionFor(userId, { ...card, dex: await this.marketOf(card) }, { held }).catch(() => null), text = p && !p.unknown ? pnlText(p, this.nativeOf(card.chain).symbol) : null;
    return text && `  {e:${isUp(p) ? 'up' : 'down'}} PnL: ${text}`;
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
      for (const w of this.store.wallets(userId, 'solana')) held += await m.balance(w.address).catch(() => 0n);
      const card = { chain: 'solana', address: info.address, symbol: info.symbol, name: '', decimals: info.decimals, program: info.program, taxBps: info.taxBps ?? null, elpida: null, dex: null };
      return { card, line: [`**$${esc(info.symbol)}** on Solana: ${fmt(held, info.decimals, 2)} held`, await this.holdingPnl(userId, card, held)].filter(Boolean).join('\n') };
    }
    const net = this.netByKey(k.network); if (!net) return null;
    const provider = this.providerFor(net);
    if (this.canTrade(net.key) && await this.tools().findToken(net, provider, k.token).then(() => true, () => false)) return undefined;
    const info = await this.anyTools().evmToken(provider, k.token); if (!info) return null;
    let held = 0n; for (const w of this.store.wallets(userId, 'evm')) held += await this.tools().tokenBalance(provider, info.address, w.address).catch(() => 0n);
    const card = { chain: net.key, address: info.address, symbol: info.symbol, name: info.name ?? '', decimals: info.decimals, program: null, taxBps: null, elpida: null, dex: null };
    return { card, line: [`**$${esc(info.symbol)}** on ${net.name}: ${fmt(held, info.decimals, 2)} held`, await this.holdingPnl(userId, card, held)].filter(Boolean).join('\n') };
  };

  /** Holdings across the user's EVM wallets for every token they launched or traded here, with profit and loss. */
  P.showTokens = async function (userId, io) {
    const known = this.store.knownTokens(userId), t = this.tools(), lines = [], cards = [];
    if (!known.length) return io.send({ text: 'You have not launched or traded a token here yet. Use /buy or /launch.', buttons: [[{ label: 'Home', data: 'menu', icon: 'home' }]] });
    await io.send({ text: 'Checking your tokens…' });
    for (const k of known.slice(0, 15)) {
      // Tokens Elpida did not launch (bought through the token card): what the wallets hold; the card has the price.
      const outside = await this.outsideHolding(userId, k).catch(() => undefined);
      if (outside !== undefined) { if (outside) { lines.push(outside.line); cards.push(outside.card); } continue; }
      const net = this.netByKey(k.network); if (!net) continue;
      const provider = this.providerFor(net);
      try {
        const token = await t.findToken(net, provider, k.token);
        let held = 0n; for (const w of this.store.wallets(userId, 'evm')) held += await t.tokenBalance(provider, token.address, w.address).catch(() => 0n);
        cards.push({ chain: net.key, address: token.address, symbol: token.symbol, name: token.name ?? '', decimals: 18, program: null, taxBps: null, elpida: { feeBps: token.feeBps, native: token.native }, dex: null });
        const value = held > 0n && token.native ? (await t.quoteTrade({ provider, token, side: 'sell', amountIn: held }).catch(() => ({ out: 0n }))).out : 0n;
        const p = profitOf(this.store.trades(userId, net.key, token.address), held, value), sym = net.nativeCurrency.symbol;
        const sign = p.pnl >= 0n ? '+' : '-', abs = p.pnl >= 0n ? p.pnl : -p.pnl;
        lines.push(`**${esc(token.symbol)}** on ${net.name}: ${fmt(held, 18, 2)} held, worth about ${fmt(value, 18)} ${sym}`,
          p.spent > 0n ? `  Profit and loss: ${sign}${fmt(abs, 18)} ${sym}${p.pnlPct === null ? '' : ` (${sign}${Math.abs(p.pnlPct).toFixed(1)}%)`}, spent ${fmt(p.spent, 18)} ${sym}, got back ${fmt(p.received, 18)} ${sym}` : '  No buys recorded here, so no profit figure.');
      } catch { lines.push(`${shortAddress(k.token)} on ${net.name}: could not read right now`); }
    }
    // A button per token opens its card, with the position and the buy and sell buttons.
    const open = [];
    cards.slice(0, 8).forEach((c, i) => { if (i % 2 === 0) open.push([]); open.at(-1).push({ label: `$${esc(c.symbol)}`.slice(0, 13), data: `xr:${this.keepCard(userId, c)}`, icon: chainIcon(c.chain) }); });
    await io.send({ text: ['{e:positions} **Your positions**', ...lines, '', ...(open.length ? ['Tap a token to open its card.'] : []), 'Profit counts trades made here, at the price now.'].join('\n'), buttons: [...open, [{ label: 'Buy', data: 'go:buy', icon: 'buy', style: 'success' }, { label: 'Sell', data: 'go:sell', icon: 'sell', style: 'danger' }], [{ label: 'Home', data: 'menu', icon: 'home' }]] });
  };
}
