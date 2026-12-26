// Send (Ulquiorra, 26 Dec 2026: "a feature called send in which you can transfer native chain token, usdc, or any token on
// any chain in holding to another user from just knowing their username"). Installed onto BotEngine.
// /send → network → coin or token → wallet → amount → @username (or an address) → review → Confirm → receipts.
//
// A transfer cannot be reversed, so:
// - A Telegram username can change hands. The name the bot last saw only finds a candidate; Telegram is then asked who
//   that user id is now (getChat), and the send goes on only when the same id still holds the name. It is asked again on
//   Confirm, and the address must still be the one on the review. No answer means no send.
// - Someone who has never opened the bot has no wallet here. The sender gets an invite link; nothing is held for them.
// - When the network stops answering after a transfer went out, the bot says the result is unknown and never "try again".
import { ZeroAddress } from 'ethers';
import { KINDS, shortAddress } from './wallets.mjs';
import { chainIcon, quoteIcon } from './icons.mjs';
import { fmt, parseNative } from './evm-launch.mjs';
import { DEAD } from './evm-trade.mjs';
import { parsePercent, shareOf } from './tokens.mjs';
import { SolanaMover, checkEvmAddress, checkSolanaAddress, SOL_RENT_FLOOR } from './transfers.mjs';
import { planTokenSplit, SOLANA_KNOWN, MAX_ASSETS_SHOWN } from './token-movers.mjs';
import { addressKind } from './any-token.mjs';
import { friendly } from './engine.mjs';

const SOLANA = 'solana';
/** How long to wait for a transfer to confirm before calling its result unknown. */
export const SEND_WAIT_MS = 120_000;
const CANCEL = Object.freeze({ label: 'Cancel', data: 'cancel', icon: 'cancel' });
const HOME = Object.freeze({ label: 'Home', data: 'menu', icon: 'home' });
const esc = s => String(s ?? '').replace(/[*`{}]/g, '');
/** An amount to show: six decimals, or all of them when six would show zero. */
const amt = (v, decimals) => { const s = fmt(v, decimals); return s === '0' && v > 0n ? fmt(v, decimals, decimals) : s; };
const withTimeout = (p, ms) => Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(new Error('timeout')), ms).unref?.())]);

/** A typed Telegram username (@name, name or t.me/name) without its @, or null. */
export function parseUsername(text) {
  return /^(?:(?:https?:\/\/)?t\.me\/|@)?([A-Za-z][A-Za-z0-9_]{3,31})\/?$/.exec(String(text ?? '').trim())?.[1] ?? null;
}
/** A person's Telegram name, safe to print: no markup, and no dots or slashes that Telegram would turn into a link. */
export const cleanName = s => String(s ?? '').replace(/[*`{}[\]()<>./\\:@\p{C}]/gu, ' ').replace(/\s+/g, ' ').trim().slice(0, 32);

/** Whether a failed send certainly moved nothing. Anything else may still go through, so it must not be repeated blindly. */
export function surelyFailed(error) {
  const text = String(error?.shortMessage ?? error?.message ?? '');
  return ['CALL_EXCEPTION', 'INSUFFICIENT_FUNDS', 'REPLACEMENT_UNDERPRICED', 'INVALID_ARGUMENT'].includes(error?.code)
    || error?.name === 'SendTransactionError' || /failed on chain|insufficient funds/i.test(text) || /^Transaction \S+ failed \(/.test(text);
}

export function installSendUser(Engine) {
  const P = Engine.prototype;

  /* ---------- who ---------- */
  /**
   * Who a Telegram user id is right now: { id, username, name, names }, or null when Telegram no longer knows them.
   * Throws when Telegram cannot be asked. telegramProfile(id) is Telegram's getChat (apps/bots/index.mjs).
   */
  P.liveProfile = async function (userId) {
    const id = String(userId).match(/^tg:(\d{1,20})$/)?.[1];
    if (!id || !this.telegramProfile) throw new Error('Sending to a username is not available on this server right now. Paste an address instead.');
    let c;
    try { c = await withTimeout(this.telegramProfile(id), 10_000); }
    catch (e) {
      if (Number(e.code) === 400 || Number(e.code) === 403) return null;
      throw new Error('I could not check that username with Telegram right now, so nothing was sent. Try again in a moment.');
    }
    if (!c || String(c.id) !== id) return null;
    return { id: userId, username: c.username ?? null, name: cleanName([c.first_name, c.last_name].filter(Boolean).join(' ')), names: [c.username, ...(c.active_usernames ?? [])].filter(Boolean).map(n => String(n).toLowerCase()) };
  };
  /** The bot user who holds this username now, or null. */
  P.findRecipient = async function (name) {
    for (const id of this.store.usersByUsername(name)) {
      const p = await this.liveProfile(id);
      if (p?.names.includes(name.toLowerCase())) return { ...p, username: p.username?.toLowerCase() === name.toLowerCase() ? p.username : name };
    }
    return null;
  };
  /** Where a bot user receives on this kind of network: their default wallet. */
  P.receivingWallet = function (userId, kind) {
    if (this.store.banned(userId)) throw new Error('That user cannot receive through the bot right now.');
    this.wallets.ensureDefaults(userId, 'telegram');
    return this.wallets.defaultWallet(userId, kind);
  };
  P.setRecipient = async function (userId, io, p) {
    const s = this.session(userId), d = s.draft;
    if (p.id === userId) throw new Error('That is you. To move coins between your own wallets, pick one of them or use /consolidate.');
    d.to = this.receivingWallet(p.id, this.kindOf(d.chain)).address;
    d.user = { id: p.id, username: p.username, name: p.name };
    s.step = 'review';
    return this.sendStep(userId, io);
  };
  P.inviteToSend = function (userId, io, name) {
    const link = this.refLink(userId), text = 'Open the Elpida bot once so I can send you crypto there.';
    return io.send({ text: [`{e:user} I can't find **@${name}** among this bot's Telegram users, so there is no wallet to send to. Nothing was sent.`, '', `Ask them to open the bot once with your link, then send again:`, `\`${link}\``, '', 'You can also type another username or paste an address.'].join('\n'),
      buttons: [[{ label: 'Invite them', url: `https://t.me/share/url?url=${encodeURIComponent(link)}&text=${encodeURIComponent(text)}`, icon: 'refer', style: 'primary' }, CANCEL]], input: { label: '@username or address', max: 64 } });
  };

  /* ---------- what ---------- */
  /** Whether Elpida knows this asset: a network's coin, its dollar, a tokenized stock or an Elpida token. */
  P.knownAsset = async function (chain, asset) {
    if (!asset) return true;
    const a = String(asset.address);
    if (chain === SOLANA) { if (Object.hasOwn(SOLANA_KNOWN, a)) return true; }
    else if ([this.netByKey(chain)?.payoutStable?.address, ...this.chainStocks(chain)].some(x => x && String(x).toLowerCase() === a.toLowerCase())) return true;
    const rows = await this.market?.rows().catch(() => []) ?? [];
    return rows.some(r => r.chain === chain && (chain === SOLANA ? r.address === a : String(r.address).toLowerCase() === a.toLowerCase()));
  };
  /** What one transfer needs, checked against the chain: { value, fee, feeSymbol, feeDecimals }, or a plain reason why not. */
  P.sendPlan = async function (d, from, label) {
    const m = this.assetMover(d.chain, d.asset), where = esc(label);
    if (d.asset) {
      const value = BigInt(d.amount);
      const plan = await planTokenSplit(m, from, [d.to], value).catch(e => {
        if (e.short === 'token') throw new Error(`${where} holds ${amt(e.balance, m.decimals)} ${esc(m.symbol)}, less than that. Nothing was sent.`);
        if (e.short === 'gas') throw new Error(`${where} needs about ${amt(e.fees, m.native.decimals)} ${m.native.symbol} for the network fee and holds ${amt(e.gas, m.native.decimals)}. Nothing was sent.`);
        throw e;
      });
      return { m, value, fee: plan.fees, feeSymbol: m.native.symbol, feeDecimals: m.native.decimals };
    }
    const [balance, fee] = [await m.balance(from), await m.feePerTransfer()];
    const value = d.max ? await m.sweepable(from) : BigInt(d.amount);
    if (value <= 0n) throw new Error(`${where} has nothing to send after the network fee.`);
    if (balance < value + fee) throw new Error(`${where} holds ${amt(balance, m.decimals)} ${m.symbol}, not enough for that amount plus the network fee. Nothing was sent.`);
    if (m instanceof SolanaMover) {
      if (await m.belowRent(d.to, value)) throw new Error('A Solana wallet must hold at least 0.00089 SOL, and theirs would have less. Send a bit more.');
      const left = balance - value - fee;
      if (left > 0n && left < SOL_RENT_FLOOR) throw new Error('This would leave less than 0.00089 SOL behind, which Solana refuses. Send 100%, or a bit less.');
    }
    return { m, value, fee, feeSymbol: m.symbol, feeDecimals: m.decimals };
  };

  /* ---------- the steps ---------- */
  P.startSend = async function (userId, io, arg = null) {
    const s = this.session(userId); s.flow = 'send'; s.step = 'chain'; s.draft = {};
    // "/send @name" keeps the name for the last step; "/send <token address>" skips the coin question.
    if (addressKind(arg)) s.draft.tokenArg = arg; else if (parseUsername(arg)) s.draft.toArg = arg;
    const to = s.draft.toArg ? ` to @${parseUsername(arg)}` : '';
    await io.send({ text: `{e:send} **Send${to}.** Any coin or token you hold, to someone's Telegram username or an address. Which network?`, buttons: this.chainButtons('sn:c') });
  };
  P.sendStep = async function (userId, io) {
    const s = this.session(userId), d = s.draft, kind = this.kindOf(d.chain), list = this.store.wallets(userId, kind);
    if (s.step === 'asset') {
      const native = this.mover(d.chain), stable = String(d.chain === SOLANA ? '' : this.netByKey(d.chain).payoutStable?.address ?? '').toLowerCase();
      const isCash = t => (d.chain === SOLANA ? SOLANA_KNOWN[t.address] === 'USDC' : t.address.toLowerCase() === stable);
      const [held, coins] = await Promise.all([this.holdings(userId, d.chain, list.map(w => w.address)).catch(() => []), Promise.all(list.map(w => withTimeout(native.balance(w.address), 8000).catch(() => 0n)))]);
      const found = [...held.filter(isCash), ...held.filter(t => !isCash(t))].slice(0, MAX_ASSETS_SHOWN);
      const items = [{ label: native.symbol, data: 'sn:t:native', icon: chainIcon(d.chain) }, ...found.map(t => ({ label: String(t.symbol).slice(0, 12), data: `sn:t:${t.address}`, ...(isCash(t) ? { icon: quoteIcon(t.symbol) ?? 'usdc' } : {}) }))];
      const rows = []; for (let i = 0; i < items.length; i += 2) rows.push(items.slice(i, i + 2));
      rows.push([{ label: 'Other token', data: 'sn:t:other', icon: 'search' }, CANCEL]);
      return io.send({ text: [`What do you want to send on ${this.chainName(d.chain)}? Your wallets hold:`, '', `${native.symbol}: ${fmt(coins.reduce((a, b) => a + BigInt(b), 0n), native.decimals, 4)}`, ...found.map(t => `${esc(t.symbol)}: ${fmt(t.amount, t.decimals, 4)}`)].join('\n'), buttons: rows });
    }
    if (s.step === 'wallet') {
      const m = this.assetMover(d.chain, d.asset);
      const rows = (await Promise.all(list.map(async w => ({ w, b: BigInt(await m.balance(w.address)) })))).filter(r => r.b > 0n);
      if (!rows.length) { s.step = 'asset'; return io.send({ text: `{e:info} None of your wallets holds ${esc(m.symbol)} on ${this.chainName(d.chain)}. Go back to choose something else, or add funds.`, buttons: [[{ label: 'Deposit', data: 'go:deposit', icon: 'deposit' }, CANCEL]] }); }
      if (rows.length === 1) { d.wallet = rows[0].w.id; s.step = 'amount'; return this.sendStep(userId, io); }
      return io.send({ text: `Send ${esc(m.symbol)} from which wallet?`, buttons: [...rows.map(({ w, b }) => [{ label: `${w.label} · ${fmt(b, m.decimals, 4)}`, data: `sn:w:${w.id}`, icon: 'wallets' }]), [CANCEL]] });
    }
    if (s.step === 'amount') {
      const w = this.store.wallet(userId, d.wallet), m = this.assetMover(d.chain, d.asset), b = await m.balance(w.address);
      return io.send({ text: `{e:send} **${esc(w.label)}** holds ${amt(b, m.decimals)} ${esc(m.symbol)}. How much do you want to send? Tap a share, or type an amount like 0.5 or a share like 37%.`,
        buttons: [[25, 50, 100].map(p => ({ label: `${p}%`, data: `sn:p:${p}` })), [CANCEL]], input: { label: `Amount in ${m.symbol}, or a %`, max: 40 } });
    }
    if (s.step === 'to') {
      if (d.toArg) { const arg = d.toArg; delete d.toArg; return this.sendInput(userId, io, arg); }
      const recent = this.telegramProfile ? this.store.recentRecipients(userId, 4).filter(r => r.username) : [], rows = [];
      for (let i = 0; i < recent.length; i += 2) rows.push(recent.slice(i, i + 2).map(r => ({ label: `@${r.username}`, data: `sn:u:${r.id}`, icon: 'user' })));
      for (const w of list.filter(w => w.id !== d.wallet).slice(0, 3)) rows.push([{ label: `${w.label} · ${shortAddress(w.address)}`, data: `sn:o:${w.id}`, icon: 'wallets' }]);
      rows.push([CANCEL]);
      return io.send({ text: `{e:user} Who gets it? Type their Telegram **@username** (they must have opened this bot), or paste ${kind === 'solana' ? 'a Solana' : 'an EVM'} address.`, buttons: rows, input: { label: '@username or address', max: 64 } });
    }
    if (s.step === 'review') return this.sendReview(userId, io);
    return undefined;
  };
  P.sendReview = async function (userId, io) {
    const d = this.session(userId).draft, w = this.store.wallet(userId, d.wallet), kind = this.kindOf(d.chain);
    let plan;
    // An amount that cannot be sent goes back to the amount question, so the next message is read as a new amount.
    try { plan = await this.sendPlan(d, w.address, w.label); }
    catch (e) { const s = this.session(userId); s.step = 'amount'; s.lastInput = { label: 'Another amount, or a %', max: 40 }; throw Object.assign(e, { message: `${friendly(e)} Type another amount, or go back.` }); }
    const { m, value, fee, feeSymbol, feeDecimals } = plan, own = !d.user && this.store.wallets(userId, kind).find(x => x.address === d.to), coded = this.codes.enabled(userId);
    const known = await this.knownAsset(d.chain, d.asset);
    const to = d.user ? [`{e:user} To: **@${d.user.username}**${d.user.name ? ` (${d.user.name})` : ''}`, `Their ${KINDS[kind]} wallet: \`${d.to}\``] : [`To: \`${d.to}\`${own ? ` (your wallet ${esc(own.label)})` : ''}`];
    const lines = ['{e:send} **Review your send**', '', `**${amt(value, m.decimals)} ${esc(m.symbol)}** on ${this.chainName(d.chain)}`, ...(d.asset && !known ? [`Token: \`${d.asset.address}\``] : []),
      ...to, `From: ${esc(w.label)} \`${w.address}\``, `Network fee: about ${amt(fee, feeDecimals)} ${feeSymbol}`];
    if (!own) {
      lines.push('', `{e:warning} ${d.user ? 'Check that this is the right person' : 'Check the address carefully'}: a transfer cannot be reversed.`);
      lines.push(coded ? '{e:shield} After you confirm, I will ask for your authenticator code.' : '{e:shield} Your account has no authenticator code. We strongly recommend turning it on with /2fa: without it, anyone holding your phone can send your funds.');
    }
    return this.ask(io, userId, { action: 'send', needsCode: coded && !own, payload: { chain: d.chain, wallet: w.id, asset: d.asset ?? null, amount: value.toString(), to: d.to, user: d.user ?? null, known }, text: lines.join('\n') });
  };

  P.sendButton = async function (arg, event, io) {
    const { userId } = event, s = this.session(userId), d = s.draft, [op, ...rest] = arg.split(':'), v = rest.join(':');
    if (s.flow !== 'send') return undefined;
    if (op === 'c' && s.step === 'chain') {
      if (v !== SOLANA && !this.netByKey(v)) throw new Error('Choose a network from the list.');
      this.mover(v);   // throws when Solana is not connected
      d.chain = v; s.step = 'asset';
      if (d.tokenArg) { const a = d.tokenArg; delete d.tokenArg; return this.setSendAsset(userId, io, a); }
      return this.sendStep(userId, io);
    }
    if (op === 't' && s.step === 'asset') {
      if (v === 'other') { s.step = 'assetAddress'; return io.send({ text: `Paste the token's address on ${this.chainName(d.chain)}.`, input: { label: 'Token address', max: 64 } }); }
      return this.setSendAsset(userId, io, v === 'native' ? null : v);
    }
    if (op === 'w' && s.step === 'wallet') { const w = this.store.wallet(userId, v); if (w?.kind !== this.kindOf(d.chain)) throw new Error('Choose a wallet from the list.'); d.wallet = w.id; s.step = 'amount'; return this.sendStep(userId, io); }
    if (op === 'p' && s.step === 'amount') return this.sendInput(userId, io, `${v}%`);
    if (op === 'o' && s.step === 'to') { const w = this.store.wallet(userId, v); if (w?.kind !== this.kindOf(d.chain)) throw new Error('Wallet not found.'); d.to = w.address; delete d.user; s.step = 'review'; return this.sendStep(userId, io); }
    if (op === 'u' && s.step === 'to') {
      if (!this.store.recentRecipients(userId, 4).some(r => r.id === v)) return undefined;
      const p = await this.liveProfile(v);
      if (!p?.username) throw new Error('That user no longer has a username. Ask them for their address, or type another username.');
      return this.setRecipient(userId, io, p);
    }
    return undefined;
  };
  P.setSendAsset = async function (userId, io, address) {
    const s = this.session(userId), d = s.draft;
    if (address) { s.step = 'assetAddress'; d.asset = await this.tokenInfo(d.chain, address); } else d.asset = null;
    s.step = 'wallet';
    return this.sendStep(userId, io);
  };
  P.sendInput = async function (userId, io, text) {
    const s = this.session(userId), d = s.draft, kind = this.kindOf(d.chain);
    if (s.step === 'assetAddress') return this.setSendAsset(userId, io, text);
    if (s.step === 'amount') {
      const w = this.store.wallet(userId, d.wallet), m = this.assetMover(d.chain, d.asset), b = BigInt(await m.balance(w.address));
      let value; d.max = false;
      if (/%$/.test(text)) { const p = parsePercent(text); d.max = p === 100 && !d.asset; value = p === 100 ? b : shareOf(b, p); }
      else { try { value = parseNative(text, m.decimals); } catch (e) { throw /decimals/i.test(e.message) ? new Error(`${esc(m.symbol)} has at most ${m.decimals} decimals.`) : e; } }
      if (value <= 0n) throw new Error('Enter an amount above zero.');
      if (value > b) throw new Error(`That is more than this wallet holds (${amt(b, m.decimals)} ${esc(m.symbol)}).`);
      d.amount = value.toString(); s.step = 'to';
      return this.sendStep(userId, io);
    }
    if (s.step === 'to') {
      const name = addressKind(text) ? null : parseUsername(text);
      if (name) { const p = await this.findRecipient(name); return p ? this.setRecipient(userId, io, p) : this.inviteToSend(userId, io, name); }
      if (!addressKind(text)) throw new Error(`Type a Telegram username like @name, or paste ${kind === 'solana' ? 'a Solana' : 'an EVM'} address.`);
      const to = kind === 'solana' ? checkSolanaAddress(text) : checkEvmAddress(text);
      if ([DEAD, ZeroAddress].some(x => x.toLowerCase() === to.toLowerCase())) throw new Error('Nobody can use that address. To burn tokens, use /burn.');
      if (d.asset && d.asset.address.toLowerCase() === to.toLowerCase()) throw new Error('That is the token\'s own address. Coins sent there are lost, so choose another one.');
      if (this.store.wallet(userId, d.wallet).address === to) throw new Error('That is the wallet you are sending from.');
      d.to = to; delete d.user; s.step = 'review';
      return this.sendStep(userId, io);
    }
    return io.send({ text: 'Tap one of the buttons above, or send /cancel.' });
  };

  /* ---------- after Confirm ---------- */
  P.runSend = async function (userId, io, p) {
    const w = this.store.wallet(userId, p.wallet), kind = this.kindOf(p.chain);
    if (!w) throw new Error('That wallet is no longer in your list. Nothing was sent.');
    if (p.user) {
      // The same person must still hold the name, and still receive at the address on the review.
      const now = await this.liveProfile(p.user.id);
      if (!now?.names.includes(p.user.username.toLowerCase())) throw new Error(`@${p.user.username} changed hands since your review. Nothing was sent; start again.`);
      if (this.receivingWallet(p.user.id, kind).address !== p.to) throw new Error(`@${p.user.username} changed their wallet since your review. Nothing was sent; start again.`);
    }
    const { m, value } = await this.sendPlan({ chain: p.chain, asset: p.asset, amount: p.amount, to: p.to }, w.address, w.label);
    const what = `${amt(value, m.decimals)} ${esc(m.symbol)}`, whom = p.user ? `@${p.user.username}` : `\`${p.to}\``;
    const trail = { chain: p.chain, token: p.asset?.address ?? 'native', from: w.address, to: p.to, toUser: p.user?.id ?? null, amount: p.amount };
    this.store.audit(userId, 'send_started', trail);
    await io.send({ text: `Sending ${what} to ${whom}…` }).catch(() => {});
    let hash;
    try { hash = await m.send(this.signerFor(userId, p.chain, w.id), p.to, value, { waitMs: SEND_WAIT_MS }); }
    catch (e) {
      const failed = surelyFailed(e);
      this.store.audit(userId, failed ? 'send_failed' : 'send_unknown', { ...trail, tx: e.hash ?? null });
      if (failed) throw e;
      return io.send({ text: [`{e:warning} **I could not confirm this transfer.** ${what} to ${whom} may still arrive.`, '', `Do not send it again until you have checked ${e.hash ? 'the transaction' : 'your balance'}.`, ...(e.hash ? [this.txLink(p.chain, e.hash)] : [])].join('\n'), buttons: [[{ label: 'Balances', data: 'bal', icon: 'balance' }, HOME]] });
    }
    // The money has moved: from here on nothing may be reported as a failed send.
    const safely = async (step, fn) => { try { return await fn(); } catch (e) { this.log({ event: 'bot_send_after', step, code: String(e.code ?? e.name ?? 'Error').slice(0, 40) }); return null; } };
    await safely('audit', () => this.store.audit(userId, 'send', { ...trail, tx: hash }));
    let told = null;
    if (p.user) {
      await safely('record', () => this.store.recordTransfer({ from: userId, to: p.user.id, network: p.chain, token: p.asset?.address ?? null, kind: !p.asset ? 'native' : p.known && !this.isDollar(p.chain, p.asset) ? 'token' : 'other', amount: value, tx: hash }));
      told = await safely('notify', () => this.notifyReceived(userId, p, what, hash));
    }
    const receipt = { text: ['{e:check} **Sent**', '', `${what} to ${whom} on ${this.chainName(p.chain)}`, ...(p.user ? [`Their wallet: \`${p.to}\``] : []), this.txLink(p.chain, hash),
      ...(p.user && !told ? ['', `I could not message @${p.user.username}, so tell them it has arrived.`] : [])].join('\n'), buttons: [[{ label: 'Send again', data: 'go:send', icon: 'send' }, HOME]] };
    if (await safely('receipt', async () => { await io.send(receipt); return true; })) return undefined;
    return safely('receipt', () => this.deliver?.(userId, receipt));
  };
  P.isDollar = function (chain, asset) { return chain === SOLANA ? Object.hasOwn(SOLANA_KNOWN, asset.address) : String(this.netByKey(chain)?.payoutStable?.address ?? '').toLowerCase() === asset.address.toLowerCase(); };
  /** Tells the recipient, in their own chat. True when Telegram took the message. */
  P.notifyReceived = async function (userId, p, what, hash) {
    if (!this.deliver) return false;
    const name = String(userId).startsWith('tg:') ? this.store.username(userId) : null, kind = this.kindOf(p.chain);
    const wallet = this.store.wallets(p.user.id, kind).find(w => w.address === p.to);
    // A token's name proves nothing (anyone can call one USDC), so one Elpida does not know comes with its address.
    const lines = ['{e:gift} **You received a transfer**', '', `**${what}** on ${this.chainName(p.chain)}`, `From: ${name ? `**@${name}**` : 'another Elpida user'}`, `To: ${esc(wallet?.label ?? 'your wallet')} \`${p.to}\``, this.txLink(p.chain, hash)];
    if (p.asset && !p.known) lines.push('', `{e:warning} Elpida does not know this token. Anyone can make a token with any name, so check its address before you trade it: \`${p.asset.address}\``);
    await withTimeout(this.deliver(p.user.id, { text: lines.join('\n'), buttons: [[{ label: 'Balances', data: 'bal', icon: 'balance' }, HOME]] }), 15_000);
    return true;
  };
}
