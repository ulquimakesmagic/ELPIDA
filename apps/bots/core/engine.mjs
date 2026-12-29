// The shared bot core (Malik, 21 December 2026): one conversation engine behind every chat front-end (Telegram now,
// Discord next). A front-end turns its updates into events and renders what the engine sends back:
//
//   event = { userId: 'tg:123', platform: 'telegram', account: '@name', type: 'command'|'text'|'button'|'photo',
//             command, args, text, data, photo: { dataUrl } }
//   io    = { send({ text, buttons, secret, deleteAfterMs, input }) → Promise, deleteIncoming() → Promise }
//
// `input` says the engine now waits for typed text ({ label, max, long, secret }) or a picture ({ kind: 'image' }): chat
// front-ends just take the next message; Discord, where nobody types into a slash-command app, opens a form for it.
//
// Text uses a small markup every front-end can render: **bold** and `code`. Buttons are rows of { label, data } with
// data under 64 bytes. Nothing that moves money happens without a review card and a Confirm press; withdrawals and key
// exports also need an authenticator code. Coordinated multi-wallet buying right after a launch is deliberately not
// offered (Malik, 21 Dec 2026), nor anything meant to fake volume or hide one holder behind many wallets.
import { GmgnSource } from './gmgn.mjs';
import { randomBytes } from 'node:crypto';
import { ZeroAddress } from 'ethers';
import { V2 } from '../../../packages/core/v2-economics.mjs';
import { KINDS, shortAddress, MAX_WALLETS_PER_KIND } from './wallets.mjs';
import { launchNetworks, launchTiers, quoteLaunch, executeLaunch, fmt, parseNative, supplyPercent, feeSplitText, launchesLeft } from './evm-launch.mjs';
import { installTokenTools, TOKEN_FLOWS, SLIPPAGES, parsePercent, shareOf } from './tokens.mjs';
import { installAmounts, readAmount, toUnits, parseSlippage, presetText, MIN_SLIPPAGE_BPS, MAX_SLIPPAGE_BPS } from './amounts.mjs';
import { installSolanaLaunch, SOLANA_CHAIN, GAS_RESERVE as SOL_LAUNCH_RESERVE } from './solana-flow.mjs';
import { installMarketTools, MarketFeed, WINDOWS } from './market.mjs';
import { installAnyToken } from './any-token-flow.mjs';
import { installPosition } from './position.mjs';
import { installAdmin } from './admin.mjs';
import { installCash } from './cash-flow.mjs';
import { installPayouts } from './payouts.mjs';
import { installSwap } from './swap.mjs';
import { installNotify } from './notify.mjs';
import { installTokenInfo } from './token-info.mjs';
import { installGuide, GUIDE_BUTTON } from './guide.mjs';
import { installOrders } from './orders.mjs';
import { installAlerts } from './alerts.mjs';
import { installTokenWatch } from './token-watch.mjs';
import { installNav, navKind, fitsRow } from './nav.mjs';
import { installPnl } from './pnl-card.mjs';
import { installRewards } from './rewards.mjs';
import { installStats } from './stats.mjs';
import { installTranslate } from './translate.mjs';
import { installTrades } from './trades.mjs';
import { installProfiles } from './profiles.mjs';
import { installSendUser } from './send-user.mjs';
import { feeAddress } from './relay.mjs';
import { addressKind } from './any-token.mjs';
import { chainIcon, quoteIcon } from './icons.mjs';
import { CASH_TOKEN } from './cash.mjs';
import { DEAD } from './evm-trade.mjs';
import { EvmMover, SolanaMover, planSplit, planConsolidate, checkEvmAddress, checkSolanaAddress, SOL_RENT_FLOOR } from './transfers.mjs';
import { EvmTokenMover, SolanaTokenMover, evmTokenInfo, solanaTokenInfo, evmHoldings, solanaHoldings, planTokenSplit, planTokenConsolidate, MAX_ASSETS_SHOWN } from './token-movers.mjs';
import { readFileSync } from 'node:fs';
import { carryUnit } from './numbers.mjs';

export const SESSION_MS = 20 * 60_000, CONFIRM_MS = 2 * 60_000, SECRET_SHOW_MS = 60_000;
/** The most wallets made in one tap. */
export const MAX_GENERATE = 10;
export const LAUNCHES_PER_HOUR = 5, EVENTS_PER_MINUTE = 40, BALANCE_WALLETS = 10;
const FEE_CHOICES = [100, 125, 150, 200, 300, 400];
const SOLANA = 'solana';

const esc = s => String(s ?? '').replace(/[*`{}]/g, '');
const pct = bps => `${(bps / 100).toFixed(2)}%`;

/** Where a first visit came from: ref:<code> (a referral or token share link), start:<parameter> (an ad's link), or direct. */
export function sourceOf(event) {
  const arg = event.type === 'command' && event.command === 'start' ? String(event.args?.[0] ?? '') : '';
  const ref = arg.match(/^ref_([a-z0-9_]{3,32})(-[A-Za-z0-9]{10})?$/i);
  if (ref) return `${ref[2] ? 'share' : 'ref'}:${ref[1].toLowerCase()}`;
  const clean = arg.replace(/[^A-Za-z0-9_-]/g, '').slice(0, 32);
  return clean ? `start:${clean}` : 'direct';
}

export class BotEngine {
  /**
   * networks: EVM networks (apps/api/evm-networks.mjs). providerFor(net): an ethers provider. solanaConnection(): a
   * web3.js Connection or null. publishMetadata(net, body): an ipfs:// URI. siteUrl: e.g. https://elpida.fun.
   */
  constructor({ store, wallets, codes, networks = [], providerFor, solanaConnection = () => null, publishMetadata, siteUrl = 'https://elpida.fun', now = () => Date.now(), log = () => {}, launcher = { quote: quoteLaunch, execute: executeLaunch }, eventsPerMinute = EVENTS_PER_MINUTE, solanaLauncher = null, market = null, links = {}, jupiterKey = null, fetchImpl = fetch, admins = [], deliver = null, relayKey = null, relayBackupKey = null, relayFeeAddress = null, cashTools = null, codexKey = null, gmgnKey = null, ffmpegPath = 'ffmpeg' }) {
    // Cash (cash-flow.mjs): Relay's API key and the EVM address Relay pays Elpida's 1% app fee to.
    Object.assign(this, { codexKey, ffmpegPath, relayKey, relayBackupKey, relayFeeAddress: feeAddress(relayFeeAddress), cashTools });
    // GMGN's token security data, off unless the server switches it on (gmgn.mjs).
    this.gmgn = gmgnKey ? new GmgnSource({ key: gmgnKey, fetchImpl, now, log }) : null;
    Object.assign(this, { jupiterKey, fetchImpl, deliver, admins: new Set(admins), solanaLauncher, store, wallets, codes, networks, providerFor, solanaConnection, publishMetadata, siteUrl: siteUrl.replace(/\/$/, ''), now, log, launcher, eventsPerMinute });
    // market(): every indexed Elpida token with its activity (apps/bots/core/market.mjs). links: Docs, X and support pages.
    this.market = typeof market === 'function' ? new MarketFeed(market, { now }) : null;
    this.links = { docs: `${this.siteUrl}/#/docs`, x: 'https://x.com/elpidadotfun', support: 'https://t.me/elpidadotfun', ...Object.fromEntries(Object.entries(links ?? {}).filter(([, v]) => /^https:\/\/[^\s]+$/.test(String(v)))) };
    this.watchVolume();
    this.sessions = new Map();
    this.busy = new Set();
    this.rate = new Map();
  }

  /* ---------- plumbing ---------- */
  session(userId) {
    const s = this.sessions.get(userId);
    if (s && s.expires > this.now()) return s;
    const fresh = { flow: null, step: null, draft: {}, pending: null, expires: this.now() + SESSION_MS };
    this.sessions.set(userId, fresh);
    return fresh;
  }
  reset(userId) { this.sessions.delete(userId); }
  limited(userId) {
    const minute = Math.floor(this.now() / 60_000), r = this.rate.get(userId);
    if (!r || r.minute !== minute) { this.rate.set(userId, { minute, n: 1 }); if (this.rate.size > 10_000) this.rate.clear(); return false; }
    return ++r.n > this.eventsPerMinute;
  }
  launchNets() { return launchNetworks(this.networks); }
  netByKey(key) { return this.networks.find(n => n.key === key) ?? null; }
  mover(chain) {
    if (chain === SOLANA) { const c = this.solanaConnection(); if (!c) throw new Error('Solana is not connected on this server right now.'); return new SolanaMover(c); }
    const net = this.netByKey(chain); if (!net) throw new Error('Unknown network.');
    return new EvmMover(net, this.providerFor(net));
  }
  /** The mover for what a split or consolidation moves: the native coin, or `asset` (a token from the asset step). */
  assetMover(chain, asset) {
    if (!asset) return this.mover(chain);
    if (chain === SOLANA) { const c = this.solanaConnection(); if (!c) throw new Error('Solana is not connected on this server right now.'); return new SolanaTokenMover(c, asset); }
    const net = this.netByKey(chain); return new EvmTokenMover(net, this.providerFor(net), asset);
  }
  /** Token names Elpida knows (its own tokens from the market list), by address, for Solana mints with no symbol here. */
  async tokenNames(chain) { const out = {}; for (const r of await this.market?.rows().catch(() => []) ?? []) if (r.chain === chain && r.symbol) out[r.address] = r.symbol; return out; }
  /** The addresses of a chain's tokenized stocks. */
  chainStocks(chain) { try { return (JSON.parse(readFileSync(new URL(`../../../config/stocks/${chain}.json`, import.meta.url), 'utf8')).stocks ?? []).map(x => x.address); } catch { return []; } }
  /** Tokens an EVM wallet may hold: the chain's dollar, those the user launched, traded or was sent here, and the chain's tokenized stocks. */
  evmCandidates(userId, chain) {
    const dollar = this.netByKey(chain)?.payoutStable?.address;
    return [...(dollar ? [dollar] : []), ...this.store.knownTokens(userId).filter(k => k.network === chain).map(k => k.token), ...this.store.receivedTokens(userId, chain), ...this.chainStocks(chain)];
  }
  /** What the asset step offers: tokens the wallets hold, summed. */
  async holdings(userId, chain, owners) {
    if (chain === SOLANA) { const c = this.solanaConnection(); return c ? solanaHoldings(c, owners, await this.tokenNames(chain)) : []; }
    return evmHoldings(this.providerFor(this.netByKey(chain)), owners, this.evmCandidates(userId, chain));
  }
  async tokenInfo(chain, address) {
    if (chain === SOLANA) return solanaTokenInfo(this.solanaConnection(), address, await this.tokenNames(chain));
    return evmTokenInfo(this.providerFor(this.netByKey(chain)), checkEvmAddress(address));
  }
  chainName(chain) { return chain === SOLANA ? 'Solana' : this.netByKey(chain)?.name ?? chain; }
  kindOf(chain) { return chain === SOLANA ? 'solana' : 'evm'; }
  tokenUrl(net, token) { return `${this.siteUrl}/#/token/${token}?network=${encodeURIComponent(net.key)}`; }
  txUrl(chain, hash) {
    if (chain === SOLANA) return `https://solscan.io/tx/${hash}`;
    const ex = this.netByKey(chain)?.explorer; return ex ? `${ex.replace(/\/$/, '')}/tx/${hash}` : hash;
  }
  /**
   * A transaction as a named link after the receipt icon, "View on Solscan" (Malik, 25 Dec 2026: "links should be
   * embedded"; 26 Dec: "embedded link and an elpida receipt emoji/icon"). Front-ends draw
   * [text](https://…) as a link; with no explorer the hash is shown as code.
   */
  txLink(chain, hash) {
    const url = this.txUrl(chain, hash);
    if (!/^https:\/\//.test(url)) return `Transaction: \`${hash}\``;
    const host = new URL(url).hostname.replace(/^www\./, '').split('.')[0];
    return `{e:receipt} [View on ${host.charAt(0).toUpperCase()}${host.slice(1)}](${url})`;
  }
  /** Several transactions on one line, numbered links after the receipt icon (at most 10, to fit a Discord message). */
  txLinks(chain, hashes) {
    if (!hashes.length) return '';
    if (hashes.length === 1) return this.txLink(chain, hashes[0]);
    const urls = hashes.map(h => this.txUrl(chain, h)).filter(u => /^https:\/\//.test(u));
    return urls.length ? `{e:receipt} Transactions: ${urls.slice(0, 10).map((u, i) => `[${i + 1}](${u})`).join(' · ')}${urls.length > 10 ? ` and ${urls.length - 10} more` : ''}` : '';
  }
  chainButtons(prefix, { solana = true, launchOnly = false } = {}) {
    const nets = launchOnly ? this.launchNets() : this.networks.filter(n => n.kind !== 'solana');
    const items = nets.map(n => ({ label: shortName(n.name), data: `${prefix}:${n.key}`, icon: chainIcon(n.key) }));
    if (solana && !launchOnly && this.solanaConnection()) items.push({ label: 'Solana', data: `${prefix}:${SOLANA}`, icon: 'solana' });
    return pairRows(items);
  }
  walletButtons(userId, kind, prefix, { except = null } = {}) {
    const rows = this.store.wallets(userId, kind).filter(w => w.id !== except).map(w => [{ label: `${w.label} · ${shortAddress(w.address)}`, data: `${prefix}:${w.id}`, icon: 'wallets' }]);
    rows.push([CANCEL]);
    return rows;
  }
  /** Shows `m`: in place of the pressed message when `replace` and the front-end can edit, otherwise as a new message. */
  show(io, m, replace = false) { return replace && io.replace ? io.replace(m) : io.send(m); }
  /** A review card waiting for Confirm: one per user, single use, two minutes. */
  /**
   * guarded: withdrawals and the like, not key exports, which always need 2FA (Malik, 26 Dec 2026: 2FA "should be advised and suggested but doesn't
   * mean the function shouldn't work without it"). With an authenticator code on, Confirm still asks for it; without
   * one the review advises turning it on and Confirm goes ahead.
   */
  async ask(io, userId, { action, payload, text, needsCode = false, guarded = false }) {
    const s = this.session(userId), id = randomBytes(4).toString('hex'), advise = guarded && !this.codes.enabled(userId);
    if (guarded) text += advise ? `\n\n${TWO_FA_ADVICE}` : '\n\n{e:shield} After you confirm, you will be asked for your authenticator code.';
    s.pending = { id, action, payload, needsCode, guarded, expires: this.now() + CONFIRM_MS };
    s.flow = null; s.step = null;
    await io.send({ text: `${text}\n\n{e:clock} This review is valid for 2 minutes.`, buttons: [[{ label: 'Confirm', data: `ok:${id}`, icon: 'check', style: 'success' }, { label: 'Cancel', data: `no:${id}`, icon: 'cancel', style: 'danger' }], ...(advise ? [[TWO_FA_BUTTON]] : [])] });
  }

  /**
   * Every screen has a way on (Malik, 22 Dec 2026: screens "relative and navigational with each other"): one without a
   * Home, Back, Cancel or Confirm button gets Cancel while a flow is open, otherwise Home. Since 24 Dec 2026 a screen
   * opened from another one also gets Back to it (`target`, from nav.mjs). Secrets, notices and messages that delete
   * themselves are left as they are.
   */
  withNav(userId, m, event = null, target = null) {
    if (!m || m.secret || (m.notice && event?.type === 'button') || m.deleteAfterMs > 0 || m.noNav) return m;
    const all = (m.buttons ?? []).flat(), datas = all.map(b => String(b.data ?? ''));
    const s = this.sessions.get(userId), inFlow = !!(s && s.expires > this.now() && s.flow);
    const hasNav = datas.some(d => /^(menu|cancel|back|no:|ok:|go:home)/.test(d));
    const hasBack = all.some(b => /^Back\b/.test(String(b.label ?? '')));
    const row = [];
    // Back to the screen before (24 Dec 2026, nav.mjs); without a history, a screen opened from inside another one
    // goes back to it (a wallet screen goes back to Wallets).
    if (target && !hasBack) row.push({ label: 'Back', data: `back:${target.seq}`, icon: 'back' });
    // A flow's first step, a first screen whose only way out is Cancel, or a typed command with nothing before it: Home.
    else if (!hasBack && (inFlow || (event?.type === 'command' && navKind(event) !== 'root') || datas.some(d => d === 'cancel' || d.startsWith('no:')))) row.push({ label: 'Back', data: 'back:0', icon: 'back' });
    else if (!hasBack) {
      const parent = !inFlow && event?.type === 'button' ? NAV_PARENTS.find(([re]) => re.test(String(event.data ?? '')))?.[1] : null;
      if (parent && !datas.includes(parent.data)) row.push({ ...parent, label: `Back to ${parent.label}`, icon: 'back' });
    }
    // A token card carries Menu in its own text, so it gets no Home button (29 Dec 2026).
    if (!hasNav && !m.card) row.push(inFlow ? CANCEL : { label: 'Home', data: 'menu', icon: 'home' });
    if (!row.length) return m;
    // Back sits beside Home when the screen's last row has room for it.
    const rows = m.buttons ?? [], last = rows.at(-1) ?? [];
    const joined = [...last.slice(0, -1), ...row, last.at(-1)];
    if (m.card && !hasNav && last.length < 3 && fitsRow([...row, ...last])) return { ...m, buttons: [...rows.slice(0, -1), [...row, ...last]] };
    if (hasNav && last.length < 3 && last.at(-1)?.data === 'menu' && fitsRow(joined)) return { ...m, buttons: [...rows.slice(0, -1), joined] };
    return { ...m, buttons: [...rows, row] };
  }

  /* ---------- entry ---------- */
  async handle(event, raw) {
    const { userId } = event;
    if (this.limited(userId)) return;
    // Cards stay in the chat and keep updating while the user does other things (position.mjs); only the card a button
    // was pressed on holds its updates until that button's result is on screen.
    const resume = event.type === 'button' ? await this.holdLive(userId, event.messageId ?? null) : () => {};
    try { return await this.handleTurn(event, raw); } finally { resume(); }
  }
  async handleTurn(event, raw) {
    const { userId } = event;
    // Back (24 Dec 2026): the screen before, with its flow put back as it was (nav.mjs). Gone from the history: Home.
    if (event.type === 'button' && /^back:\d+$/.test(String(event.data ?? ''))) {
      const back = this.navBack(userId, Number(String(event.data).slice(5)));
      if (!back) { const s = this.sessions.get(userId); if (s) { s.flow = null; s.step = null; s.draft = {}; s.pending = null; } }
      event = back ? { ...event, ...back, data: back.data, replay: true } : { ...event, data: 'menu' };
      if (back && back.type !== 'button') delete event.data;
    }
    event = this.cardLinkEvent(event);
    const before = this.navState(userId), nav = { sent: 0, secret: false, failed: false, target: this.navTarget(userId, event, before) };
    const seen = m => { if (m && !m.notice) nav.sent++; if (m?.secret) nav.secret = true; return this.withNav(userId, m, event, nav.target); };
    // Remember what typed input the engine last asked for, so an error can ask for it again (Discord's form button).
    const io = { ...raw, send: m => { if (m.input) this.session(userId).lastInput = m.input; return raw.send(seen(m)); },
      ...(raw.replace ? { replace: m => raw.replace(seen(m)) } : {}),
      ...(raw.live ? { live: (m, at) => raw.live(this.withNav(userId, m, event, nav.target), at) } : {}),
      ...(event.replay ? { deleteIncoming: async () => {} } : {}) };
    try {
      // A banned user gets one line and nothing else (admins cannot be banned).
      if (this.store.banned(userId) && !this.isAdmin(userId)) { if (event.type !== 'button') await io.send({ text: 'Your access to this bot is paused. Contact Elpida support if you think this is a mistake.' }); return; }
      // A first visit is told to the admins once the turn has run (admin.mjs), with where the user came from.
      const fresh = !this.store.user(userId);
      this.wallets.ensureDefaults(userId, event.platform);
      if (event.platform === 'telegram' && event.account) this.store.setUsername(userId, event.account);
      this.store.touch?.(userId);
      if (fresh) this.store.setSource?.(userId, sourceOf(event));
      let result;
      if (event.type === 'command') result = await this.command(event, io);
      else if (event.type === 'button') result = await this.button(event, io);
      else if (event.type === 'clip') result = await this.pnlClip(event, io);
      else if (event.type === 'photo' || event.type === 'text') result = await this.input(event, io);
      this.navRecord(userId, event, before, nav);
      if (fresh) this.notifyNewUser?.(userId, event);
      return result;
    } catch (error) {
      this.log({ event: 'bot_error', platform: event.platform, code: String(error.code ?? error.name ?? 'Error').slice(0, 40) });
      const s = this.sessions.get(userId);
      // notice: shown apart from the screen under a pressed button, so the card the user was on stays.
      await io.send({ text: `{e:failed} ${friendly(error)}`, notice: true, ...(s?.flow && s.lastInput ? { input: s.lastInput } : {}) });
    }
  }

  /**
   * Alert, Share, Info and Menu on a card are links to this bot (any-token-flow.mjs, cardLinks): tapped, they arrive as
   * "/start t_a_<card>". They run as the buttons they stand for, so Back works. A link to a card that is not this user's
   * opens Home, like a plain /start.
   */
  cardLinkEvent(event) {
    if (event.type !== 'command' || event.command !== 'start') return event;
    // A ticker in an alert (tickerLink) opens that token's card, as the alert's Token button does.
    const [, code] = String(event.args?.[0] ?? '').match(/^t_o_([A-Za-z0-9]{10})$/) ?? [], token = code ? this.sharedToken(code) : null;
    const [, menu, op, id] = String(event.args?.[0] ?? '').match(/^t_(?:(menu)|([asi])_(c[0-9a-z]{1,10}))$/) ?? [];
    if (!menu && !op && !code) return event;
    const { command, args, ...rest } = event;
    if (token) return { ...rest, type: 'button', data: `xt:${token.chain}:${token.address}` };
    if (op) { try { this.cardOf(event.userId, id); return { ...rest, type: 'button', data: `${{ a: 'xa', s: 'xsh', i: 'xi' }[op]}:${id}` }; } catch { /* Home */ } }
    return { ...rest, type: 'command', command: 'start', args: [] };
  }
  async command(event, io) {
    const { userId } = event, name = String(event.command ?? '').toLowerCase();
    const s = this.session(userId);
    if (!['cancel'].includes(name)) { s.flow = null; s.step = null; s.draft = {}; }
    switch (name) {
      case 'start': {
        // A referral link (t.me/<bot>?start=ref_<code>) links a new user to whoever shared it.
        // A token's share link adds -<token code>: the card of that token opens after the referral is linked.
        const [, code, token] = String(event.args?.[0] ?? '').match(/^ref_([a-z0-9_]{3,32})(?:-([A-Za-z0-9]{10}))?$/i) ?? [];
        if (code && this.bindReferral(userId, code)) await io.send({ text: '{e:gift} You joined through a friend\'s link. You get cashback on every trade; see /rewards.', deleteAfterMs: 120_000 });
        const shared = token ? this.sharedToken(token) : null;
        if (shared) { try { return await this.openCard(userId, io, shared); } catch { /* the home card instead */ } }
        return this.welcome(event, io);
      }
      case 'menu': case 'home': return this.welcome(event, io);
      case 'rewards': return this.showRewards(userId, io);
      case 'cashback': return this.showRewardKind(userId, io, 'cash');
      case 'referral': return this.showRewardKind(userId, io, 'ref');
      case 'referrals': return this.showReferrals(userId, io, 0);
      case 'stats': return this.showStats(userId, io, event.args?.[0]);
      case 'help': return io.send({ text: HELP, buttons: [[GUIDE_BUTTON, { label: 'Home', data: 'menu', icon: 'home' }]] });
      case 'guide': return this.showGuide(userId, io, event.args?.[0]);
      case 'admin': return this.showAdmin(userId, io);
      case 'cancel': this.reset(userId); return io.send({ text: '{e:cancel} Cancelled. Nothing was sent.', buttons: MENU });
      case 'wallets': case 'wallet': return this.showWallets(userId, io);
      case 'profiles': case 'profile': return this.showProfiles(userId, io);
      case 'balance': case 'balances': return this.showBalances(userId, io);
      case 'generate': case 'new': return this.startGenerate(userId, io, event.args?.[0], event.args?.[1]);
      case 'import': return this.startImport(userId, io, event.args?.[0]);
      case 'export': return this.startExport(userId, io);
      case '2fa': case 'code': return this.startCodeSetup(event, io);
      case 'withdraw': return this.startTransfer(userId, io, 'withdraw');
      case 'split': return this.startTransfer(userId, io, 'split');
      case 'consolidate': return this.startTransfer(userId, io, 'consolidate');
      case 'launch': return this.startLaunch(userId, io);
      case 'launches': return this.showLaunches(userId, io);
      case 'send': return this.startSend(userId, io, event.args?.[0]);
      case 'swap': case 'bridge': return this.startSwap(userId, io);
      case 'buy': case 'sell': case 'burn': case 'lock': return this.startTokenFlow(userId, io, name, event.args?.[0]);
      case 'tokens': case 'holdings': case 'pnl': case 'positions': return this.showTokens(userId, io);
      case 'trades': case 'history': return this.showTrades(userId, io, 0);
      case 'deposit': return this.showDeposit(userId, io);
      case 'cash': return this.showCash(userId, io);
      case 'orders': return this.showOrders(userId, io);
      // /alerts: how each kind of message reaches you, with the price alerts below (28 Dec 2026).
      case 'alerts': case 'notifications': return this.showMessageSettings(userId, io);
      case 'trending': return this.showMarket(userId, io, { kind: 'trending', window: WINDOWS.includes(event.args?.[0]) ? event.args[0] : '1h' });
      case 'runners': return this.showMarket(userId, io, { kind: 'runners', window: WINDOWS.includes(event.args?.[0]) ? event.args[0] : '1h' });
      case 's': case 'search': return this.searchTokens(userId, io, (event.args ?? []).join(' '));
      case 'chains': return this.showChains(userId, io);
      case 'settings': return this.showSettings(userId, io);
      case 'docs': return io.send({ text: '{e:docs} How Elpida works, fees, rewards and risks are in the docs.', buttons: [[{ label: 'Open the docs', url: this.links.docs, icon: 'docs' }]] });
      case 'support': return io.send({ text: '{e:support} For help, message Elpida on Telegram or X. Never share a private key or authenticator code with anyone, including support.', buttons: [[{ label: 'Telegram', url: this.links.support, icon: 'support' }, { label: 'X', url: this.links.x, icon: 'x' }]] });
      case 'myid': return io.send({ text: `Your ${event.platform === 'discord' ? 'Discord' : 'Telegram'} user id is \`${String(userId).split(':')[1] ?? userId}\`.` });
      default: return io.send({ text: 'That is not a command here. Send /help to see what this bot can do.' });
    }
  }

  /** The home card (Malik, 21 Dec 2026, from Cove): addresses, balances of the default wallets, positions and links. */
  async welcome(event, io) {
    const { userId } = event, evm = this.wallets.defaultWallet(userId, 'evm'), sol = this.wallets.defaultWallet(userId, 'solana');
    const [balances, cash] = await Promise.all([this.defaultBalances(userId), this.cashLines(userId).catch(() => [])]), positions = this.store.knownTokens(userId).length;
    const funded = balances.rows.length ? balances.rows.map(r => `{e:${chainIcon(r.chain)}} ${r.text}`) : ['Nothing yet. Tap **Deposit** to fund a wallet.'];
    if (balances.failed) funded.push(`{e:warning} ${esc(nameList(balances.failedNames))} did not answer; tap Balances to try again.`);
    const code = this.codes.enabled(userId) ? '{e:shield} 2FA: on' : '{e:shield} 2FA: off. Turn it on with /2fa to protect your withdrawals. Exporting a key needs it.';
    await io.send({ text: ['{e:home} **Elpida**', (nets => (nets.length ? `Launch and trade on ${nets.join(', ')}.` : 'Your wallets, balances and tokens.'))([...this.launchNets().map(n => n.name), ...(this.solanaLaunchOn() ? ['Solana'] : [])]), '',
      `{e:wallets} **EVM** \`${evm.address}\``, `{e:solana} **Solana** \`${sol.address}\``, '',
      ...cash, ...(cash.length ? [''] : []),
      '{e:balance} **Balances**', ...funded, '',
      `{e:positions} **Positions:** ${positions ? `${positions} token${positions === 1 ? '' : 's'} launched or traded here` : 'none yet'}`,
      code, '', 'These wallets are held by Elpida for you: keep only what you need here.'].join('\n'), buttons: this.homeButtons() });
  }
  homeButtons() { return [...MENU.slice(0, -1), [...MENU.at(-1), { label: 'Support', url: this.links.support, icon: 'support' }], [GUIDE_BUTTON, { label: 'Docs', url: this.links.docs, icon: 'docs' }, { label: 'X', url: this.links.x, icon: 'x' }]]; }
  /** Non-zero balances of the default EVM and Solana wallets on every network, read side by side with a short timeout. */
  async defaultBalances(userId) {
    const rows = [], evm = this.wallets.defaultWallet(userId, 'evm'), sol = this.wallets.defaultWallet(userId, 'solana');
    const failedNames = [];
    // A network that does not answer is named on the card and logged with the kind of error (never the RPC address,
    // which can hold a key), so the server's RPC settings can be checked (Malik, 21 Dec 2026: "6 networks did not answer").
    const fail = (key, name, e) => { failedNames.push(name); this.log({ event: 'bot_balance_unavailable', network: key, error: rpcErrorKind(e) }); };
    const jobs = this.networks.filter(n => n.kind !== 'solana').map(async net => {
      try { const b = await withTimeout(this.providerFor(net).getBalance(evm.address), 6000); if (b > 0n) rows.push({ chain: net.key, text: `${net.name}: ${fmt(b, net.nativeCurrency.decimals ?? 18, 4)} ${net.nativeCurrency.symbol}` }); }
      catch (e) { fail(net.key, shortName(net.name), e); }
    });
    const conn = this.solanaConnection();
    if (conn && sol) jobs.push((async () => {
      try { const b = await withTimeout(new SolanaMover(conn).balance(sol.address), 6000); if (b > 0n) rows.push({ chain: SOLANA, text: `Solana: ${fmt(b, 9, 4)} SOL` }); }
      catch (e) { fail(SOLANA, 'Solana', e); }
    })());
    await Promise.all(jobs);
    return { rows: rows.sort((a, b) => a.text.localeCompare(b.text)), failed: failedNames.length, failedNames: failedNames.sort() };
  }
  /** Where to send coins: the default addresses, which networks each one covers, with copy buttons. */
  async showDeposit(userId, io) {
    const evm = this.wallets.defaultWallet(userId, 'evm'), sol = this.wallets.defaultWallet(userId, 'solana');
    const evmNets = this.networks.filter(n => n.kind !== 'solana');
    const lines = ['{e:deposit} **Deposit**', '', 'Send coins to your default wallet on the network you want to use.', '',
      `{e:wallets} **EVM networks**: \`${evm.address}\``, ...evmNets.map(n => `   {e:${chainIcon(n.key)}} ${n.name}: ${n.nativeCurrency.symbol}`)];
    if (this.solanaConnection() || this.solanaLaunchOn()) lines.push('', `{e:solana} **Solana**: \`${sol.address}\``, '   SOL');
    if (this.cashOn()) lines.push('', '{e:usdc} **Cash**: USDC sent on Solana to your Solana address becomes your cash, which buys any token on any network. Keep about 0.01 SOL there for fees. See /cash.');
    lines.push('', 'The EVM address is the same on every EVM network, so check the network in your wallet or exchange before sending. Other wallets are in /wallets.');
    const copy = [{ label: 'Copy EVM', copy: evm.address, icon: 'copy' }];
    if (this.solanaConnection() || this.solanaLaunchOn()) copy.push({ label: 'Copy Solana', copy: sol.address, icon: 'copy' });
    await io.send({ text: lines.join('\n'), buttons: [copy, [{ label: 'Balances', data: 'bal', icon: 'balance' }, { label: 'Wallets', data: 'wal', icon: 'wallets' }, { label: 'Home', data: 'menu', icon: 'home' }]] });
  }
  async showChains(userId, io) {
    const lines = ['{e:chains} **Networks**', ''];
    for (const n of this.networks.filter(x => x.kind !== 'solana')) {
      const tiers = launchTiers(n);
      lines.push(`{e:${chainIcon(n.key)}} **${n.name}** (${n.nativeCurrency.symbol}): ${tiers.length ? `launch at ${tiers.map(t => t.label).join(' or ')}, buy and sell` : 'balances, split, consolidate and withdraw'}`);
    }
    if (this.solanaLaunchOn()) lines.push('{e:solana} **Solana** (SOL): launch through Raydium LaunchLab; balances, split, consolidate and withdraw');
    else if (this.solanaConnection()) lines.push('{e:solana} **Solana** (SOL): balances, split, consolidate and withdraw');
    await io.send({ text: lines.join('\n'), buttons: [[{ label: 'Launch', data: 'go:launch', icon: 'launch', style: 'success' }, { label: 'Home', data: 'menu', icon: 'home' }]] });
  }
  async showSettings(userId, io) {
    const slip = this.slippageOf(userId), code = this.codes.enabled(userId), own = !SLIPPAGES.includes(slip);
    const line = side => this.presetCoins().map(c => this.presetsOf(userId, side, c).map(v => presetText(v, c)).join(', ')).slice(0, 1).concat(this.cashOn() ? [this.presetsOf(userId, side, 'USD').map(v => presetText(v, 'USD')).join(', ')] : []).join(' · ');
    await io.send({ text: ['{e:settings} **Settings**', '', `{e:chart} Trade slippage: **${slip / 100}%** (how far the price may move before a buy or sell stops)`,
      ...(slip > 1000 ? ['{e:warning} That is high: a trade can fill at a much worse price.'] : []),
      `{e:buy} Buy buttons: **${line('buy')}**`, `{e:sell} Sell buttons: **${line('sell')}**`, 'Each network\'s coin has its own. The X button, for any amount, always stays on the card.',
      `{e:${code ? 'on' : 'off'}} 2FA (authenticator code): ${code ? 'on' : 'off. Recommended: it protects your withdrawals, and exporting a key needs it'}`, '{e:wallets} Default wallets: set them in /wallets'].join('\n'),
      buttons: [[...SLIPPAGES.map(b => ({ label: `${b === slip ? '• ' : ''}${b / 100}%`, data: `slip:${b}`, style: b === slip ? 'primary' : undefined }))], [{ label: own ? `• Custom slippage: ${slip / 100}%` : 'Custom slippage', data: 'slip:x', icon: 'edit', style: own ? 'primary' : undefined }],
        [{ label: 'Buy buttons', data: 'pset:buy', icon: 'buy' }, { label: 'Sell buttons', data: 'pset:sell', icon: 'sell' }],
        [{ label: 'PnL cards', data: 'pnlset', icon: 'pnl' }, { label: 'Wallets', data: 'wal', icon: 'wallets' }],
        [...(code ? [] : [{ label: '2FA', data: 'go:2fa', icon: 'shield', style: 'primary' }]), { label: 'Home', data: 'menu', icon: 'home' }]] });
  }
  async setSlippage(userId, io, bps) {
    this.store.setSetting(userId, 'slippageBps', bps); this.store.audit(userId, 'settings', { slippageBps: bps });
    return this.showSettings(userId, io);
  }

  /* ---------- wallets ---------- */
  async showWallets(userId, io) {
    const lines = [];
    for (const kind of ['evm', 'solana']) {
      const def = this.wallets.defaultWallet(userId, kind);
      lines.push(`{e:${kind === 'solana' ? 'solana' : 'wallets'}} **${KINDS[kind]} wallets**`);
      // One wallet per block, the name over its address, with an empty line between (Malik, 21 Dec 2026: "space
      // properly when listing them").
      for (const w of this.store.wallets(userId, kind)) lines.push('', `${w.id === def?.id ? '⭐ ' : ''}**${esc(w.label)}**${w.id === def?.id ? ' (default)' : ''}${w.origin === 'imported' ? ' (imported)' : ''}`, `\`${w.address}\``);
      lines.push('', '');
    }
    await io.send({ text: lines.join('\n').trim(), buttons: [
      [{ label: 'New EVM', data: 'gen:evm', icon: 'generate' }, { label: 'New Solana', data: 'gen:solana', icon: 'solana' }],
      [{ label: 'Import', data: 'imp', icon: 'import' }, { label: 'Balances', data: 'bal', icon: 'balance' }],
      [{ label: 'Set default', data: 'def', icon: 'star' }, { label: 'Remove', data: 'rm', icon: 'trash', style: 'danger' }],
      [{ label: 'Export', data: 'exp', icon: 'key' }, { label: 'Deposit', data: 'go:deposit', icon: 'deposit' }, { label: 'Home', data: 'menu', icon: 'home' }]] });
  }
  async showBalances(userId, io) {
    await io.send({ text: 'Checking balances on every network…' });
    const rows = [];
    const jobs = [];
    for (const w of this.store.wallets(userId, 'evm').slice(0, BALANCE_WALLETS)) for (const net of this.networks.filter(n => n.kind !== 'solana')) jobs.push((async () => {
      try { const b = await withTimeout(this.providerFor(net).getBalance(w.address), 8000); if (b > 0n) rows.push(`${esc(w.label)} on ${net.name}: ${fmt(b, net.nativeCurrency.decimals ?? 18)} ${net.nativeCurrency.symbol}`); }
      catch { rows.push(`${esc(w.label)} on ${net.name}: could not read right now`); }
    })());
    const conn = this.solanaConnection();
    if (conn) for (const w of this.store.wallets(userId, 'solana').slice(0, BALANCE_WALLETS)) jobs.push((async () => {
      try { const b = await withTimeout(new SolanaMover(conn).balance(w.address), 8000); if (b > 0n) rows.push(`${esc(w.label)} on Solana: ${fmt(b, 9)} SOL`); }
      catch { rows.push(`${esc(w.label)} on Solana: could not read right now`); }
    })());
    await Promise.all(jobs);
    await io.send({ text: rows.length ? ['{e:balance} **Balances**', ...rows.sort()].join('\n') : 'All your wallets are empty. Tap Deposit to see where to send coins.', buttons: [[{ label: 'Deposit', data: 'go:deposit', icon: 'deposit' }, { label: 'Withdraw', data: 'go:withdraw', icon: 'withdraw' }, { label: 'Home', data: 'menu', icon: 'home' }]] });
  }
  /** Whether a picture from this user is wanted now (the launch's logo step), so front-ends download only then. */
  wantsPhoto(userId) { const s = this.sessions.get(userId); return !!s && s.expires > this.now() && s.flow === 'launch' && s.step === 'image'; }
  /** New wallets, one or several at once (Malik, 21 Dec 2026: "generate more wallets", then "Add both"). */
  async startGenerate(userId, io, kindArg, countArg) {
    const kind = kindArg === 'sol' || kindArg === 'solana' ? 'solana' : kindArg === 'evm' ? 'evm' : null;
    if (!kind && /^\d+$/.test(String(kindArg ?? ''))) countArg = kindArg;
    if (!kind) { const n = Number(countArg) > 0 ? `:${Math.min(MAX_GENERATE, Number(countArg))}` : ''; return io.send({ text: 'Which kind of wallet?', buttons: [[{ label: 'EVM', data: `gen:evm${n}`, icon: 'wallets' }, { label: 'Solana', data: `gen:solana${n}`, icon: 'solana' }]] }); }
    const room = MAX_WALLETS_PER_KIND - this.store.wallets(userId, kind).length;
    if (room <= 0) return io.send({ text: `{e:warning} You have ${MAX_WALLETS_PER_KIND} ${KINDS[kind]} wallets, the most you can keep. Remove one you no longer use first.`, buttons: [[{ label: 'Remove', data: 'rm', icon: 'trash' }, { label: 'Wallets', data: 'wal', icon: 'wallets' }]] });
    const count = Number(countArg);
    if (!Number.isInteger(count) || count < 1) {
      const sizes = [1, 3, 5, 10].filter(n => n <= room);
      if (room < 10 && !sizes.includes(room)) sizes.push(room);
      return io.send({ text: `How many new ${KINDS[kind]} wallets? You can add up to ${room} more.`, buttons: [sizes.map(n => ({ label: String(n), data: `gen:${kind}:${n}` })), [CANCEL]] });
    }
    const made = [];
    for (let i = 0; i < Math.min(count, room, MAX_GENERATE); i++) made.push(this.wallets.generate(userId, kind));
    for (const w of made) this.store.audit(userId, 'wallet_generated', { kind, address: w.address });
    const text = made.length === 1 ? `{e:check} New ${KINDS[kind]} wallet **${esc(made[0].label)}**:\n\`${made[0].address}\``
      : [`{e:check} **${made.length} new ${KINDS[kind]} wallets**`, ...made.map(w => `${esc(w.label)}: \`${w.address}\``), '', 'Tap Split to fund them from your default wallet.'].join('\n');
    const first = made.length === 1 ? { label: 'Make default', data: `setdef:${made[0].id}`, icon: 'star' } : { label: 'Split', data: 'go:split', icon: 'split' };
    await io.send({ text, buttons: [[first, { label: 'Wallets', data: 'wal', icon: 'wallets' }]] });
  }
  async startImport(userId, io, kindArg) {
    const kind = kindArg === 'sol' || kindArg === 'solana' ? 'solana' : kindArg === 'evm' ? 'evm' : null;
    if (!kind) return io.send({ text: 'Which kind of wallet are you importing?', buttons: [[{ label: 'EVM', data: 'imp:evm' }, { label: 'Solana', data: 'imp:solana' }]] });
    const s = this.session(userId); s.flow = 'import'; s.step = 'key'; s.draft = { kind };
    await io.send({ text: [`Paste the ${KINDS[kind]} private key${kind === 'evm' ? ' or recovery phrase' : ''} as your next message.`, '',
      'Your message is deleted as soon as it is read, and the key is stored encrypted. Only import a wallet you are happy for Elpida to hold, and never share this key with anyone else. Send /cancel to stop.'].join('\n'), input: { label: kind === 'evm' ? 'Private key or recovery phrase' : 'Private key', max: 400, long: true, secret: true } });
  }
  /** Keys are shown only with 2FA on (Malik, 26 Dec 2026): the one action that still requires it. */
  exportNeeds2fa(io) {
    return io.send({ text: '{e:shield} **Turn on 2FA to export a key.** Anyone who sees a private key can take everything in that wallet, so your authenticator code is asked for first. For safety, keys unlock 24 hours after you turn it on.', buttons: [[TWO_FA_BUTTON], [{ label: 'Home', data: 'menu', icon: 'home' }]] });
  }
  /**
   * True when an export was refused: 2FA is off, or was turned on less than 24 hours ago. The wait gives the owner time to
   * act when someone else is in their chat account and turned on 2FA with their own phone; each refusal alerts them.
   */
  async exportRefused(userId, io) {
    if (!this.codes.enabled(userId)) { await this.exportNeeds2fa(io); return true; }
    const wait = this.codes.exportWait(userId);
    if (!wait) return false;
    this.store.audit(userId, 'export_refused', { waitMs: wait });
    await io.send({ text: `{e:clock} **You can export keys in ${waitText(wait)}.** For safety, keys stay locked for 24 hours after 2FA is turned on.`, buttons: MENU });
    await this.securityAlert(userId, io, `**Someone tried to export a wallet key** from your Elpida bot. No key was shown: keys stay locked for another ${waitText(wait)}.`);
    return true;
  }
  /** A message of its own, so it notifies. Where the bot cannot message first (Discord), it follows as a reply. */
  async securityAlert(userId, io, text) {
    const m = { text: `{e:warning} ${text}\n\nIf this was you, there is nothing to do. If not, someone is using your ${userId.startsWith('dc:') ? 'Discord' : 'Telegram'} account: end its other sessions, change its password, then contact Elpida support.`, buttons: [[{ label: 'Support', url: this.links.support, icon: 'support' }]] };
    try { if (!this.deliver) throw new Error('no delivery'); await this.deliver(userId, m); }
    catch { await io.send(m); }
  }
  async startExport(userId, io) {
    if (await this.exportRefused(userId, io)) return undefined;
    const rows = [...this.store.wallets(userId, 'evm'), ...this.store.wallets(userId, 'solana')].map(w => [{ label: `${KINDS[w.kind]} · ${w.label} · ${shortAddress(w.address)}`, data: `exp:${w.id}` }]);
    // Every key of one kind at once, for a backup (Malik, 21 Dec 2026: "Add both").
    const all = ['evm', 'solana'].filter(k => this.store.wallets(userId, k).length > 1).map(k => ({ label: `All ${KINDS[k]}`, data: `exp:all-${k}`, icon: 'key' }));
    if (all.length) rows.push(all);
    rows.push([CANCEL]);
    await io.send({ text: 'Which wallet\'s key do you want to see?', buttons: rows });
  }
  async startCodeSetup(event, io) {
    const { userId } = event;
    if (this.codes.enabled(userId)) return io.send({ text: 'Your authenticator code is already on. To move it to a new phone, contact Elpida support.' });
    const { secret, uri } = this.codes.begin(userId, event.account || userId);
    const s = this.session(userId); s.flow = 'totp'; s.step = 'confirm';
    await io.send({ secret: true, deleteAfterMs: 5 * 60_000, text: ['**Set up your authenticator code**', '',
      'In Google Authenticator, Authy or 1Password, add an account with this setup key:', `\`${secret}\``, '', `Or open: ${uri}`, '',
      'Then send the 6-digit code it shows here. This message deletes itself in 5 minutes.'].join('\n'), input: { label: '6-digit code', max: 6 },
      buttons: [[{ label: 'Back', data: 'back:0', icon: 'back' }, { label: 'Cancel', data: 'cancel', icon: 'cancel' }]] });
  }

  /* ---------- launch ---------- */
  async startLaunch(userId, io) {
    if (!this.launchNets().length && !this.solanaLaunchOn()) return io.send({ text: 'Launching from chat is not available on this server right now.' });
    const since = this.now() - 3_600_000;
    if (this.store.launchesSince(userId, since) >= LAUNCHES_PER_HOUR) return io.send({ text: `You can launch up to ${LAUNCHES_PER_HOUR} tokens an hour from chat. Try again later.` });
    const s = this.session(userId); s.flow = 'launch'; s.step = 'chain'; s.draft = {};
    // Solana sits beside the others with its icon (Malik's screenshot, 21 Dec 2026: it had none and filled the row).
    const buttons = pairRows([...this.launchNets().map(n => ({ label: shortName(n.name), data: `lc:${n.key}`, icon: chainIcon(n.key) })),
      ...(this.solanaLaunchOn() ? [{ label: 'Solana', data: `lc:${SOLANA_CHAIN}`, icon: 'solana' }] : [])]);
    await io.send({ text: '**Launch a token.** Which network?', buttons });
  }
  /**
   * Before any token details are asked: whether one of the user's wallets on this network can pay the launch fee and
   * network fees. Returns the message to send when none can, or null (also when the balance cannot be read right now,
   * since the review checks again).
   */
  async launchFunding(userId, chain) {
    try {
      const kind = chain === SOLANA_CHAIN ? 'solana' : 'evm', list = this.store.wallets(userId, kind).slice(0, BALANCE_WALLETS);
      let need, sym, dec, name, extra;
      if (kind === 'solana') {
        const l = this.solanaLauncher, { PublicKey } = await import('@solana/web3.js');
        const tiers = await withTimeout(l.tiers({ net: l.net, connection: l.connection() }), 8000);
        if (!tiers.length) return null;
        need = tiers.reduce((m, t) => (BigInt(t.feeLamports) < m ? BigInt(t.feeLamports) : m), BigInt(tiers[0].feeLamports)) + SOL_LAUNCH_RESERVE;
        sym = 'SOL'; dec = 9; name = 'Solana'; extra = `the $${tiers[0].feeUsd} launch fee and about 0.05 SOL for the new accounts`;
        const balances = await Promise.all(list.map(w => withTimeout(l.connection().getBalance(new PublicKey(w.address)), 6000).then(BigInt)));
        if (balances.some(b => b >= need)) return null;
        return this.fundingCard(chain, list, balances, { need, sym, dec, name, extra });
      }
      const net = this.netByKey(chain), provider = this.providerFor(net), tier = launchTiers(net)[0];
      const balances = await Promise.all(list.map(w => withTimeout(provider.getBalance(w.address), 6000)));
      const best = balances.reduce((m, b) => (b > m ? b : m), 0n);
      const q = await withTimeout(this.launcher.quote({ net, tier: tier.id, provider }), 8000);
      need = q.launchValue + q.gasCost; sym = q.symbol; dec = q.decimals; name = net.name; extra = `the $${q.feeUsd} launch fee and network fees, plus your first buy`;
      if (best >= need) return null;
      return this.fundingCard(chain, list, balances, { need, sym, dec, name, extra });
    } catch { return null; }
  }
  fundingCard(chain, list, balances, { need, sym, dec, name, extra }) {
    const best = balances.reduce((m, b) => (b > m ? b : m), 0n), w = list[Math.max(0, balances.indexOf(best))];
    return { text: [`{e:warning} **Fund a wallet first.** Launching on ${name} needs about **${fmt(need, dec, 4)} ${sym}**: ${extra}.`,
      `Your best-funded ${name} wallet holds ${fmt(best, dec, 4)} ${sym}.`, '', `Send ${sym} on ${name} to \`${w.address}\`, then tap Check again. The token details come once a wallet can pay, so nothing you type is wasted.`].join('\n'),
      buttons: [[{ label: 'Copy address', copy: w.address, icon: 'copy' }, { label: 'Check again', data: `lc:${chain}`, icon: 'refresh', style: 'primary' }], [CANCEL]] };
  }
  async launchStep(userId, io) {
    if (this.session(userId).draft.chain === SOLANA_CHAIN && !['symbol', 'image', 'description', 'links'].includes(this.session(userId).step)) return this.solanaLaunchStep(userId, io);
    const s = this.session(userId), d = s.draft, net = this.netByKey(d.chain);
    switch (s.step) {
      case 'tier': {
        // A launchpad that is paused or full for today is left out, so nobody fills in a launch it would refuse.
        const all = launchTiers(net), left = await Promise.all(all.map(t => launchesLeft({ net, tier: t.id, provider: this.providerFor(net) })));
        const tiers = all.filter((t, i) => left[i] !== 0n);
        if (!tiers.length) { this.reset(userId); return io.send({ text: `{e:warning} Launches on ${net.name} are paused or full for today. Try again later, or pick another network.`, buttons: [[{ label: 'Launch', data: 'go:launch', icon: 'launch' }, { label: 'Home', data: 'menu', icon: 'home' }]] }); }
        if (tiers.length === 1) { d.tier = tiers[0].id; s.step = 'name'; return this.launchStep(userId, io); }
        return io.send({ text: ['Which **starting market cap**?', ...tiers.map(t => `{e:${t.id === 'lowcap' ? 'lowcap' : 'standard'}} ${t.label} start, graduates at $${t.graduationUsd.toLocaleString('en-US')}`)].join('\n'), buttons: [tiers.map(t => ({ label: `${usdShort(t.startUsd)} → ${usdShort(t.graduationUsd)}`, data: `lt:${t.id}`, icon: t.id === 'lowcap' ? 'lowcap' : 'standard' })), [CANCEL]] });
      }
      case 'name': return io.send({ text: 'What is the token\'s **name**? (up to 40 characters)', input: { label: 'Token name', max: 40 } });
      case 'symbol': return io.send({ text: 'And its **ticker**? (1 to 10 letters or digits)', input: { label: 'Ticker', max: 11 } });
      case 'image': return io.send({ text: 'Send the token\'s **logo** as a photo (square works best, PNG or JPG up to 5 MB).', input: { kind: 'image' } });
      case 'description': return io.send({ text: 'A short **description**? Send it, or tap Skip.', buttons: [[{ label: 'Skip', data: 'lskip:description' }]], input: { label: 'Description', max: 1000, long: true } });
      case 'links': return io.send({ text: 'Any **links**? Send your X, Telegram, Discord and website links in one message (one per line), or tap Skip.', buttons: [[{ label: 'Skip', data: 'lskip:links' }]], input: { label: 'Links, one per line', max: 1000, long: true } });
      case 'fee': {
        const q = await this.launcher.quote({ net, tier: d.tier, provider: this.providerFor(net) });
        d.minFeeBps = q.minFeeBps;
        const choices = FEE_CHOICES.filter(b => b >= q.minFeeBps && b <= V2.maxFeeBps);
        const rows = []; for (let i = 0; i < choices.length; i += 3) rows.push(choices.slice(i, i + 3).map(b => ({ label: pct(b), data: `lf:${b}`, ...(b === V2.defaultFeeBps ? { style: 'primary' } : {}) })));
        const model = launchTiers(net).find(t => t.id === d.tier)?.deployment?.model;
        return io.send({ text: `Choose the **trading fee**, fixed for good. It is shared ${feeSplitText(model)} (traders' share goes to the monthly airdrop). ${pct(V2.defaultFeeBps)} is the default.`, buttons: rows });
      }
      case 'wallet': {
        const list = this.store.wallets(userId, 'evm');
        if (list.length === 1) { d.wallet = list[0].id; s.step = 'buy'; return this.launchStep(userId, io); }
        return io.send({ text: 'Launch from which wallet? It pays, makes the first buy and receives your 30% creator share.', buttons: this.walletButtons(userId, 'evm', 'lw') });
      }
      case 'buy': {
        const w = this.store.wallet(userId, d.wallet), provider = this.providerFor(net);
        const q = await this.launcher.quote({ net, tier: d.tier, provider, feeBps: d.feeBps, from: w.address });
        d.cap = q.cap.toString();
        const sym = q.symbol, dec = q.decimals;
        const steps = [q.cap / 20n, q.cap / 4n, q.cap / 2n, q.cap].filter(v => v > 0n);
        return io.send({ text: [`How much ${sym} for your **first buy**? It is required, and can take at most 3% of the supply (up to ${fmt(q.cap, dec)} ${sym}).`,
          `Launch fee: about ${fmt(q.launchValue, dec)} ${sym} ($${q.feeUsd}). Wallet balance: ${fmt(q.balance, dec)} ${sym}.`, '', 'Tap an amount, or send one. A percent like 25% is a share of the wallet\'s balance.'].join('\n'),
          buttons: [steps.slice(0, 2).map(v => ({ label: `${v === q.cap ? 'Max ' : ''}${fmt(v, dec, 4)} ${sym}`, data: `lb:${v.toString()}` })), steps.slice(2).map(v => ({ label: `${v === q.cap ? 'Max ' : ''}${fmt(v, dec, 4)} ${sym}`, data: `lb:${v.toString()}` })), [{ label: `X ${sym}`, data: 'lb:x', icon: 'edit' }, CANCEL]], input: { label: `First buy in ${sym}, or a percent`, max: 30 } });
      }
      case 'review': return this.launchReview(userId, io);
      default: return undefined;
    }
  }
  async launchReview(userId, io) {
    if (this.session(userId).draft.chain === SOLANA_CHAIN) return this.solanaLaunchReview(userId, io);
    const d = this.session(userId).draft, net = this.netByKey(d.chain), w = this.store.wallet(userId, d.wallet);
    const q = await this.launcher.quote({ net, tier: d.tier, provider: this.providerFor(net), feeBps: d.feeBps, firstBuy: BigInt(d.firstBuy), from: w.address });
    const tier = launchTiers(net).find(t => t.id === d.tier), dec = q.decimals, sym = q.symbol;
    const short = q.balance < q.total + q.gasCost;
    const text = ['{e:launch} **Review your launch**', '',
      `**${esc(d.name)}** (${esc(d.symbol)}) on {e:${chainIcon(net.key)}} ${net.name}`,
      `{e:mcap} Starting market cap: ${tier.label}, graduates at $${tier.graduationUsd.toLocaleString('en-US')}`,
      `{e:fee} Trading fee: ${pct(d.feeBps)}, fixed for good (${feeSplitText(tier.deployment.model)})`,
      `{e:liquidity} Liquidity: locked from launch in a Uniswap v4 pool`,
      `{e:buy} First buy: ${fmt(q.firstBuy, dec)} ${sym}, about ${supplyPercent(q.tokens)}% of the supply`,
      `{e:receipt} Launch fee: ${fmt(q.launchValue, dec)} ${sym} ($${q.feeUsd}, any unused part is refunded by the contract)`,
      `{e:balance} Total: ${fmt(q.total, dec)} ${sym} plus about ${fmt(q.gasCost, dec)} ${sym} gas`,
      `{e:wallets} From: ${esc(w.label)} \`${w.address}\``,
      d.description ? `{e:description} Description: ${esc(d.description).slice(0, 140)}${d.description.length > 140 ? '…' : ''}` : null,
      ...['twitter', 'telegram', 'discord', 'website'].filter(k => d[k]).map(k => `${k[0].toUpperCase()}${k.slice(1)}: ${d[k]}`),
      '', 'Token details are fixed at launch and cannot be changed afterwards.'].filter(v => v !== null).join('\n');
    if (short) return io.send({ text: `${text}\n\nThis wallet holds ${fmt(q.balance, dec)} ${sym}, which is not enough. Send more ${sym} on ${net.name} to \`${w.address}\`${this.cashOn() && this.cashReaches(net.key) ? ', or pay the rest from your cash' : ''}, then tap Check again.`, buttons: [[{ label: 'Check again', data: 'lreview', icon: 'refresh', style: 'primary' }, CANCEL], ...(this.cashOn() && this.cashReaches(net.key) ? [[{ label: 'Pay from cash', data: 'cf', icon: 'usdc', style: 'primary' }]] : [])] });
    await this.ask(io, userId, { action: 'launch', payload: { ...d }, text });
  }
  async runLaunch(userId, io, d) {
    if (d.chain === SOLANA_CHAIN) return this.runSolanaLaunch(userId, io, d);
    const net = this.netByKey(d.chain), w = this.store.wallet(userId, d.wallet);
    if (!net || !w) throw new Error('That wallet or network is no longer available.');
    const signer = this.wallets.evmSigner(userId, w.id, this.providerFor(net));
    const body = { network: net.key, name: d.name, symbol: d.symbol, description: d.description ?? '', image: d.image, website: d.website ?? '', twitter: d.twitter ?? '', telegram: d.telegram ?? '', discord: d.discord ?? '', brandingCrop: { image: { x: 0.5, y: 0.5, zoom: 1, rotation: 0 } } };
    const result = await this.launcher.execute({ signer, net, tier: d.tier, name: d.name, symbol: d.symbol, feeBps: d.feeBps, firstBuy: BigInt(d.firstBuy), publish: async () => { const r = await this.publishMetadata(net, body); return typeof r === 'string' ? r : r.uri; }, progress: text => { io.send({ text: `{e:pending} ${text}` }).catch(() => {}); } });
    this.store.recordLaunch({ userId, network: net.key, tier: d.tier, token: result.token, tx: result.hash, name: d.name, symbol: d.symbol });
    if (result.token && result.bought) this.store.recordTrade({ userId, network: net.key, token: result.token, wallet: w.address, side: 'buy', native: d.firstBuy, tokens: result.bought, tx: result.hash, usd: await this.tradeUsd(net.key, BigInt(d.firstBuy)).catch(() => null) });
    this.store.audit(userId, 'launch', { network: net.key, tier: d.tier, token: result.token, tx: result.hash, wallet: w.address });
    await io.send({ text: [`{e:launch} **${esc(d.symbol)} is live on ${net.name}.**`, '', result.token ? `Token: \`${result.token}\`` : null, result.token ? `[Open the token page](${this.tokenUrl(net, result.token)})` : null, this.txLink(net.key, result.hash), '', 'Share it with your community. Your 30% creator share can be claimed on the token page.'].filter(v => v !== null).join('\n'), buttons: MENU });
  }
  async showLaunches(userId, io) {
    const rows = this.store.launches(userId);
    if (!rows.length) return io.send({ text: 'You have not launched a token from chat yet. Tap Launch to start.', buttons: MENU });
    await io.send({ text: ['{e:history} **Your launches**', ...rows.map(r => { const net = this.netByKey(r.network); return `${esc(r.symbol)} on ${net?.name ?? r.network}: ${r.token && net ? `[token page](${this.tokenUrl(net, r.token)})` : this.txLink(r.network, r.tx)}`; })].join('\n') });
  }

  /* ---------- withdraw, split, consolidate ---------- */
  async startTransfer(userId, io, kind) {
    const s = this.session(userId); s.flow = kind; s.step = 'chain'; s.draft = {};
    const title = { withdraw: 'Withdraw', split: 'Split funds across your wallets', consolidate: 'Consolidate funds into one wallet' }[kind];
    await io.send({ text: `**${title}.** Which network?`, buttons: this.chainButtons('tc') });
  }
  async transferStep(userId, io) {
    const s = this.session(userId), d = s.draft, kind = this.kindOf(d.chain), mover = this.mover(d.chain);
    if (s.flow === 'withdraw') {
      if (s.step === 'wallet') {
        const list = this.store.wallets(userId, kind);
        if (list.length === 1) { d.wallet = list[0].id; s.step = 'asset'; return this.transferStep(userId, io); }
        return io.send({ text: 'Withdraw from which wallet?', buttons: this.walletButtons(userId, kind, 'tw') });
      }
      // The coin or the network's dollar (Malik, 26 Dec 2026: "withdrawal should show sol and usdc balance in which users
      // can click which they desire to withdraw"), then the tokens the wallet holds: /send goes to usernames only, so
      // this is the way out to an address for any token.
      const dollar = this.dollarOf(d.chain), w = this.store.wallet(userId, d.wallet);
      if (s.step === 'asset') {
        const read = m => withTimeout(Promise.resolve(m.balance(w.address)), 8000).then(b => fmt(BigInt(b), m.decimals), () => null);
        const [coin, usd, held] = await Promise.all([read(mover), dollar ? read(this.assetMover(d.chain, dollar)) : null, withTimeout(this.holdings(userId, d.chain, [w.address]), 10_000).catch(() => null)]);
        const same = a => String(a).toLowerCase() === String(dollar?.address).toLowerCase(), tokens = (held ?? []).filter(t => !same(t.address)), shown = tokens.slice(0, MAX_ASSETS_SHOWN);
        const line = (icon, v, sym) => `{e:${icon}} ${v === null ? `${esc(sym)}: could not read right now` : `${v} ${esc(sym)}`}`, coinIcon = chainIcon(d.chain), usdIcon = quoteIcon(dollar?.symbol) ?? 'usdc', rows = [];
        for (let i = 0; i < shown.length; i += 2) rows.push(shown.slice(i, i + 2).map(t => ({ label: `${t.symbol}`.slice(0, 12), data: `ta:${t.address}` })));
        return io.send({ text: [`{e:withdraw} **Withdraw from ${esc(w.label)}** on ${this.chainName(d.chain)}`, '', line(coinIcon, coin, mover.symbol), ...(dollar ? [line(usdIcon, usd, dollar.symbol)] : []), ...shown.map(t => `${esc(t.symbol)}: ${fmt(t.amount, t.decimals, 4)}`),
          ...(held === null ? ['{e:warning} Your other tokens could not be read right now.'] : tokens.length > shown.length ? [`And ${tokens.length - shown.length} more: tap Other token.`] : []), '', 'Which one do you want to withdraw? Tap Other token to paste the address of one that is not listed.'].join('\n'),
          buttons: [[{ label: mover.symbol, data: 'ta:native', icon: coinIcon }, ...(dollar ? [{ label: dollar.symbol, data: 'ta:dollar', icon: usdIcon }] : [])], ...rows, [{ label: 'Other token', data: 'ta:other', icon: 'search' }, CANCEL]] });
      }
      const m = this.assetMover(d.chain, d.asset), sym = esc(m.symbol);
      if (s.step === 'amount') {
        const b = BigInt(await m.balance(w.address));
        return io.send({ text: `{e:withdraw} **${esc(w.label)}** holds ${fmt(b, m.decimals)} ${sym} on ${this.chainName(d.chain)}. How much do you want to withdraw? Tap a share, or type an amount or a percent.`,
          buttons: [[{ label: '25%', data: 'tp:25' }, { label: '50%', data: 'tp:50' }, { label: '100%', data: 'tmax' }], [{ label: 'X%', data: 'tx:pct' }, { label: `X ${m.symbol}`, data: 'tx:amt' }], [CANCEL]], input: { label: `Amount in ${m.symbol}, or a percent`, max: 30 } });
      }
      if (s.step === 'percent') return io.send({ text: `What percent of the ${sym} do you want to withdraw? Send a number from 1 to 100.`, input: { label: 'Percent to withdraw', max: 6 } });
      if (s.step === 'typed') return io.send({ text: `How much ${sym} do you want to withdraw? Send an amount, for example ${d.asset ? '25' : '0.5'}.`, input: { label: `Amount in ${m.symbol}`, max: 30 } });
      if (s.step === 'to') return io.send({ text: `Send it to which ${KINDS[kind]} address? Paste it as your next message.`, input: { label: `${KINDS[kind]} address`, max: 64 } });
      if (s.step === 'review') {
        const { value, fee } = await this.withdrawPlan(d, w);
        return this.ask(io, userId, { action: 'withdraw', guarded: true, payload: { chain: d.chain, wallet: w.id, to: d.to, value: value.toString(), asset: d.asset ?? null },
          text: ['{e:withdraw} **Review your withdrawal**', '', `${fmt(value, m.decimals)} ${sym} on ${this.chainName(d.chain)}`, ...(d.asset ? [`Token: \`${d.asset.address}\``] : []), `From: ${esc(w.label)} \`${w.address}\``, `To: \`${d.to}\``, ...(d.asset?.taxBps ? [`{e:warning} This token takes ${pct(d.asset.taxBps)} of every transfer, so less arrives.`] : []), `Network fee: about ${fmt(fee, mover.decimals)} ${mover.symbol}`, '', 'Check the address carefully: a transfer cannot be reversed.'].join('\n') });
      }
    }
    if (['split', 'consolidate'].includes(s.flow) && s.step === 'asset') {
      // Any asset the wallets hold, not only the native coin (Malik, 21 Dec 2026).
      const owners = s.flow === 'split' ? [this.store.wallet(userId, d.source).address] : this.store.wallets(userId, kind).map(w => w.address);
      const found = (await this.holdings(userId, d.chain, owners).catch(() => [])).slice(0, MAX_ASSETS_SHOWN);
      const rows = [[{ label: mover.symbol, data: 'ta:native', icon: chainIcon(d.chain) ?? 'balance' }]];
      for (let i = 0; i < found.length; i += 2) rows.push(found.slice(i, i + 2).map(t => ({ label: `${t.symbol}`.slice(0, 12), data: `ta:${t.address}` })));
      rows.push([{ label: 'Other token', data: 'ta:other', icon: 'search' }, CANCEL]);
      const lines = found.map(t => `${esc(t.symbol)}: ${fmt(t.amount, t.decimals, 4)}`);
      return io.send({ text: [`What do you want to ${s.flow === 'split' ? 'split' : 'gather'}? ${s.flow === 'split' ? `${esc(this.store.wallet(userId, d.source).label)} holds` : 'Your wallets hold'} these tokens on ${this.chainName(d.chain)}:`, ...(lines.length ? lines : ['None found among the tokens checked here. Tap Other token to paste any address.']), '', `Fees are paid in ${mover.symbol}.`].join('\n'), buttons: rows });
    }
    if (s.flow === 'split') {
      if (s.step === 'source') {
        const list = this.store.wallets(userId, kind);
        if (list.length === 1) { d.source = list[0].id; s.step = 'asset'; return this.transferStep(userId, io); }
        return io.send({ text: 'Split from which wallet?', buttons: this.walletButtons(userId, kind, 'ss') });
      }
      if (s.step === 'targets') {
        const others = this.store.wallets(userId, kind).filter(w => w.id !== d.source).length;
        const rows = [[2, 3, 5].map(n => ({ label: `${n} new`, data: `st:new:${n}`, icon: 'plus' })), [10, 20].map(n => ({ label: `${n} new`, data: `st:new:${n}`, icon: 'plus' }))];
        if (others) rows.unshift([{ label: `My other ${others} ${KINDS[kind]} wallet${others === 1 ? '' : 's'}`, data: 'st:existing' }]);
        rows.push([CANCEL]);
        return io.send({ text: 'Split into which wallets? New ones are created for you and added to /wallets.', buttons: rows });
      }
      if (s.step === 'amount') {
        const m = this.assetMover(d.chain, d.asset), held = await m.balance(this.store.wallet(userId, d.source).address).catch(() => null);
        return io.send({ text: `How much ${esc(m.symbol)} should **each** wallet receive?${held === null ? '' : ` The wallet holds ${fmt(held, m.decimals, 4)}.`} Type an amount like ${d.asset ? '100' : '0.01'}, or a percent of what the wallet holds, like 10%.`, input: { label: `${m.symbol} or a percent, for each`, max: 30 } });
      }
      if (s.step === 'review' && d.asset) {
        const src = this.store.wallet(userId, d.source), m = this.assetMover(d.chain, d.asset), each = BigInt(d.amount);
        // New wallets do not exist yet; any fresh address stands in for them when pricing their token accounts.
        const targets = d.targets === 'existing' ? this.store.wallets(userId, kind).filter(w => w.id !== src.id).map(w => w.address) : Array.from({ length: d.newCount }, () => kind === 'solana' ? SolanaMover.freshAddress() : EvmMover.freshAddress());
        const plan = await planTokenSplit(m, src.address, targets, each).catch(e => {
          if (e.short === 'token') throw new Error(`That needs ${fmt(e.total, m.decimals)} ${esc(m.symbol)}, and ${esc(src.label)} holds ${fmt(e.balance, m.decimals)}.`);
          if (e.short === 'gas') throw new Error(`${esc(src.label)} needs about ${fmt(e.fees, m.native.decimals)} ${m.native.symbol} for the network fees and holds ${fmt(e.gas, m.native.decimals)}. Send it a little ${m.native.symbol} first.`);
          throw e;
        });
        return this.ask(io, userId, { action: 'split', payload: { chain: d.chain, source: src.id, targets: d.targets, newCount: d.newCount ?? 0, each: each.toString(), asset: d.asset },
          text: ['{e:split} **Review your split**', '', `${fmt(each, m.decimals)} ${esc(m.symbol)} to each of ${targets.length} ${d.targets === 'existing' ? 'of your other wallets' : 'new wallets'} on ${this.chainName(d.chain)}`, `From: ${esc(src.label)} \`${src.address}\``, `Token: \`${d.asset.address}\``, `Total: ${fmt(plan.total, m.decimals)} ${esc(m.symbol)}`, `Network fees: about ${fmt(plan.fees, m.native.decimals)} ${m.native.symbol}${kind === 'solana' ? ', including a token account for each wallet that has none' : ''}`].join('\n') });
      }
      if (s.step === 'review') {
        const src = this.store.wallet(userId, d.source);
        const targets = d.targets === 'existing' ? this.store.wallets(userId, kind).filter(w => w.id !== src.id).map(w => w.address) : Array.from({ length: d.newCount }, (_, i) => `new wallet ${i + 1}`);
        const count = targets.length, each = BigInt(d.amount);
        const fee = await mover.feePerTransfer(), balance = await mover.balance(src.address), total = each * BigInt(count), fees = fee * BigInt(count);
        if (balance < total + fees) throw new Error(`That needs ${fmt(total + fees, mover.decimals)} ${mover.symbol} with fees, and ${esc(src.label)} holds ${fmt(balance, mover.decimals)}.`);
        return this.ask(io, userId, { action: 'split', payload: { chain: d.chain, source: src.id, targets: d.targets, newCount: d.newCount ?? 0, each: each.toString() },
          text: ['{e:split} **Review your split**', '', `${fmt(each, mover.decimals)} ${mover.symbol} to each of ${count} ${d.targets === 'existing' ? 'of your other wallets' : 'new wallets'} on ${this.chainName(d.chain)}`, `From: ${esc(src.label)} \`${src.address}\``, `Total: ${fmt(total, mover.decimals)} ${mover.symbol} plus about ${fmt(fees, mover.decimals)} ${mover.symbol} in fees`].join('\n') });
      }
    }
    if (s.flow === 'consolidate') {
      if (s.step === 'dest') return io.send({ text: 'Gather everything into which wallet?', buttons: this.walletButtons(userId, kind, 'cd') });
      if (s.step === 'review' && d.asset) {
        const dest = this.store.wallet(userId, d.dest), sources = this.store.wallets(userId, kind).filter(w => w.id !== dest.id), m = this.assetMover(d.chain, d.asset);
        if (!sources.length) throw new Error(`You have only one ${KINDS[kind]} wallet, so there is nothing to consolidate.`);
        const plan = await planTokenConsolidate(m, sources.map(w => w.address), dest.address);
        const label = a => esc(sources.find(w => w.address === a)?.label ?? shortAddress(a));
        return this.ask(io, userId, { action: 'consolidate', payload: { chain: d.chain, dest: dest.id, asset: d.asset },
          text: ['{e:consolidate} **Review your consolidation**', '', `${esc(m.symbol)} into ${esc(dest.label)} \`${dest.address}\` on ${this.chainName(d.chain)}`, ...plan.rows.map(r => `${label(r.from)}: ${fmt(r.value, m.decimals)} ${esc(m.symbol)}`),
            `Total: ${fmt(plan.total, m.decimals)} ${esc(m.symbol)}`, `Network fees: about ${fmt(plan.fees, m.native.decimals)} ${m.native.symbol}, paid by each sending wallet`,
            ...(plan.skipped.length ? ['', `{e:warning} Skipped, with no ${m.native.symbol} for the fee: ${plan.skipped.map(r => `${label(r.from)} (${fmt(r.value, m.decimals)} ${esc(m.symbol)})`).join(', ')}`] : [])].join('\n') });
      }
      if (s.step === 'review') {
        const dest = this.store.wallet(userId, d.dest), sources = this.store.wallets(userId, kind).filter(w => w.id !== dest.id);
        if (!sources.length) throw new Error(`You have only one ${KINDS[kind]} wallet, so there is nothing to consolidate.`);
        const plan = await planConsolidate(mover, sources.map(w => w.address), dest.address);
        const label = a => esc(sources.find(w => w.address === a)?.label ?? shortAddress(a));
        return this.ask(io, userId, { action: 'consolidate', payload: { chain: d.chain, dest: dest.id },
          text: ['{e:consolidate} **Review your consolidation**', '', `Into: ${esc(dest.label)} \`${dest.address}\` on ${this.chainName(d.chain)}`, ...plan.rows.map(r => `${label(r.from)}: ${fmt(r.value, mover.decimals)} ${mover.symbol}`), `Total: ${fmt(plan.total, mover.decimals)} ${mover.symbol}`, '', 'Each wallet keeps just enough for its own network fee. Amounts are read again when you confirm.'].join('\n') });
      }
    }
    return undefined;
  }
  signerFor(userId, chain, walletId) {
    if (chain === SOLANA) return this.wallets.solanaKeypair(userId, walletId);
    return this.wallets.evmSigner(userId, walletId, this.providerFor(this.netByKey(chain)));
  }
  /** The network's dollar as a token to move: USDC on Solana, the pinned payout dollar on an EVM network, or null. */
  dollarOf(chain) {
    if (chain === SOLANA) return CASH_TOKEN;
    const p = this.netByKey(chain)?.payoutStable;
    return p && /^0x[0-9a-fA-F]{40}$/.test(String(p.address ?? '')) ? { address: p.address, symbol: p.symbol ?? 'USDC', decimals: Number(p.decimals ?? 6) } : null;
  }
  /** What a withdrawal sends and its network fee, checked against what the wallet holds now; throws a plain reason. */
  async withdrawPlan(d, w) {
    const native = this.mover(d.chain), m = this.assetMover(d.chain, d.asset), sym = esc(m.symbol), balance = BigInt(await m.balance(w.address));
    if (d.asset) {
      const value = d.max ? balance : BigInt(d.amount);
      if (value <= 0n) throw new Error(`This wallet holds no ${sym}.`);
      if (value > balance) throw new Error(`This wallet holds ${fmt(balance, m.decimals)} ${sym}, less than that amount.`);
      const [gas, fee] = await Promise.all([m.gas(w.address), m.feeTo(d.to, w.address)]);
      if (BigInt(gas) < fee) throw new Error(`Sending ${sym} needs about ${fmt(fee, native.decimals)} ${native.symbol} for the network fee, and this wallet holds ${fmt(BigInt(gas), native.decimals)}. Send it a little ${native.symbol} first.`);
      return { value, fee };
    }
    const [fee, most] = await Promise.all([native.feePerTransfer(), native.sweepable(w.address)]);
    // A share of the coin leaves room for its own network fee, so 99% works as well as 100%.
    const value = d.max || (d.percent && BigInt(d.amount) > most) ? most : BigInt(d.amount);
    if (value <= 0n) throw new Error('There is nothing to withdraw after fees.');
    if (balance < value + fee) throw new Error(`This wallet holds ${fmt(balance, native.decimals)} ${native.symbol}, not enough for that amount plus the network fee.`);
    if (native instanceof SolanaMover) {
      const left = balance - value - fee;
      if (left > 0n && left < SOL_RENT_FLOOR) throw new Error('Solana does not let a wallet keep less than 0.00089 SOL. Withdraw 100%, or a smaller amount.');
      if (await native.belowRent(d.to, value)) throw new Error('That address must end up with at least 0.00089 SOL, the least a Solana wallet can hold. Send a bit more.');
    }
    return { value, fee };
  }
  /** Sets a withdrawal to `percent` of what the wallet holds. */
  async withdrawShare(userId, d, percent) {
    const w = this.store.wallet(userId, d.wallet), b = BigInt(await this.assetMover(d.chain, d.asset).balance(w.address)), value = shareOf(b, percent);
    if (value <= 0n) throw new Error('This wallet is empty.');
    d.amount = value.toString(); d.max = false; d.percent = percent;
  }
  async runWithdraw(userId, io, p) {
    const m = this.assetMover(p.chain, p.asset), w = this.store.wallet(userId, p.wallet), signer = this.signerFor(userId, p.chain, w.id), what = `${fmt(BigInt(p.value), m.decimals)} ${esc(m.symbol)}`;
    await io.send({ text: '{e:pending} Sending…' });
    let hash;
    try { hash = await m.send(signer, p.to, BigInt(p.value)); }
    catch (error) {
      // A network that goes quiet after the transfer went out must not read as "try again": that could pay twice.
      const sent = error?.hash ?? error?.signature ?? error?.transactionHash ?? null, failed = /failed on chain/i.test(String(error?.message ?? '')) || error?.receipt?.status === 0;
      const quiet = /timeout|timed out|ETIMEDOUT|ECONNRESET|fetch failed|could not detect network|not confirmed|block height exceeded|socket|429|50\d/i.test(`${error?.code ?? ''} ${error?.shortMessage ?? ''} ${error?.message ?? ''}`);
      if (failed || (!sent && !quiet)) throw error;
      this.store.audit(userId, 'withdraw_unknown', { chain: p.chain, asset: p.asset?.address ?? null, from: w.address, to: p.to, value: p.value, tx: sent });
      return io.send({ text: [`{e:warning} **This withdrawal could not be confirmed.** ${what} to \`${p.to}\` may still arrive.`, sent ? this.txLink(p.chain, sent) : '', 'Check the address and your balance before you send it again, so it is not paid twice.'].filter(Boolean).join('\n'), buttons: MENU });
    }
    this.store.audit(userId, 'withdraw', { chain: p.chain, asset: p.asset?.address ?? null, from: w.address, to: p.to, value: p.value, tx: hash });
    await io.send({ text: `{e:check} Sent ${what} to \`${p.to}\` on ${this.chainName(p.chain)}.\n${this.txLink(p.chain, hash)}`, buttons: MENU });
  }
  async runSplit(userId, io, p) {
    if (p.asset) return this.runTokenSplit(userId, io, p);
    const kind = this.kindOf(p.chain), mover = this.mover(p.chain), src = this.store.wallet(userId, p.source);
    let targets = p.targets === 'existing' ? this.store.wallets(userId, kind).filter(w => w.id !== src.id) : [];
    if (p.targets !== 'existing') {
      // Check before creating anything, so a split that cannot go through leaves no empty wallets behind.
      const each = BigInt(p.each), fee = await mover.feePerTransfer(), balance = await mover.balance(src.address);
      if (balance < (each + fee) * BigInt(p.newCount)) throw new Error(`${esc(src.label)} no longer holds enough. Nothing was sent.`);
      if (kind === 'solana' && each < SOL_RENT_FLOOR) throw new Error('Each new Solana wallet must receive at least 0.00089 SOL. Nothing was sent.');
      for (let i = 0; i < p.newCount; i++) targets.push(this.wallets.generate(userId, kind));
    }
    const plan = await planSplit(mover, src.address, targets.map(w => w.address), BigInt(p.each)).catch(e => { if (e.short) throw new Error(`${esc(src.label)} no longer holds enough. Nothing was sent.`); throw e; });
    const signer = this.signerFor(userId, p.chain, src.id), done = [];
    await io.send({ text: `Sending to ${plan.rows.length} wallets…` });
    for (const row of plan.rows) {
      try { done.push({ to: row.to, hash: await mover.send(signer, row.to, row.value) }); }
      catch (error) { this.store.audit(userId, 'split_partial', { chain: p.chain, sent: done.length, of: plan.rows.length }); throw new Error(`Stopped after ${done.length} of ${plan.rows.length} transfers: ${friendly(error)}`); }
    }
    this.store.audit(userId, 'split', { chain: p.chain, from: src.address, each: p.each, to: done.map(d => d.to), txs: done.map(d => d.hash) });
    await io.send({ text: `{e:check} Done: ${fmt(BigInt(p.each), mover.decimals)} ${mover.symbol} sent to each of ${done.length} wallets on ${this.chainName(p.chain)}.\n${this.txLinks(p.chain, done.map(d => d.hash))}`.trim(), buttons: MENU });
  }
  async runTokenSplit(userId, io, p) {
    const kind = this.kindOf(p.chain), m = this.assetMover(p.chain, p.asset), src = this.store.wallet(userId, p.source), each = BigInt(p.each);
    // Check with stand-in addresses before creating anything, so a split that cannot go through leaves no empty wallets.
    const fresh = () => kind === 'solana' ? SolanaMover.freshAddress() : EvmMover.freshAddress();
    let targets = p.targets === 'existing' ? this.store.wallets(userId, kind).filter(w => w.id !== src.id) : [];
    if (p.targets !== 'existing') {
      await planTokenSplit(m, src.address, Array.from({ length: p.newCount }, fresh), each).catch(() => { throw new Error(`${esc(src.label)} no longer holds enough ${esc(m.symbol)} or ${m.native.symbol} for the fees. Nothing was sent.`); });
      for (let i = 0; i < p.newCount; i++) targets.push(this.wallets.generate(userId, kind));
    }
    const plan = await planTokenSplit(m, src.address, targets.map(w => w.address), each).catch(e => { if (e.short) throw new Error(`${esc(src.label)} no longer holds enough ${e.short === 'gas' ? `${m.native.symbol} for the fees` : esc(m.symbol)}. Nothing was sent.`); throw e; });
    const signer = this.signerFor(userId, p.chain, src.id), done = [];
    await io.send({ text: `Sending ${esc(m.symbol)} to ${plan.rows.length} wallets…` });
    for (const row of plan.rows) {
      try { done.push({ to: row.to, hash: await m.send(signer, row.to, row.value) }); }
      catch (error) { this.store.audit(userId, 'split_partial', { chain: p.chain, token: p.asset.address, sent: done.length, of: plan.rows.length }); throw new Error(`Stopped after ${done.length} of ${plan.rows.length} transfers: ${friendly(error)}`); }
    }
    this.store.audit(userId, 'split', { chain: p.chain, token: p.asset.address, from: src.address, each: p.each, to: done.map(d => d.to), txs: done.map(d => d.hash) });
    await io.send({ text: `{e:check} Done: ${fmt(each, m.decimals)} ${esc(m.symbol)} sent to each of ${done.length} wallets on ${this.chainName(p.chain)}.\n${this.txLinks(p.chain, done.map(d => d.hash))}`.trim(), buttons: MENU });
  }
  async runTokenConsolidate(userId, io, p) {
    const kind = this.kindOf(p.chain), m = this.assetMover(p.chain, p.asset), dest = this.store.wallet(userId, p.dest);
    const sources = this.store.wallets(userId, kind).filter(w => w.id !== dest.id);
    const plan = await planTokenConsolidate(m, sources.map(w => w.address), dest.address);
    await io.send({ text: `Gathering ${esc(m.symbol)} from ${plan.rows.length} wallets…` });
    let moved = 0n, count = 0; const hashes = [];
    for (const row of plan.rows) {
      const w = sources.find(x => x.address === row.from);
      try { hashes.push(await m.send(this.signerFor(userId, p.chain, w.id), dest.address, row.value)); moved += row.value; count++; }
      catch (error) { this.log({ event: 'bot_consolidate_skip', chain: p.chain, code: String(error.code ?? 'Error').slice(0, 40) }); }
    }
    this.store.audit(userId, 'consolidate', { chain: p.chain, token: p.asset.address, to: dest.address, moved: moved.toString(), count });
    const missed = plan.rows.length - count + plan.skipped.length;
    await io.send({ text: `{e:check} Done: ${fmt(moved, m.decimals)} ${esc(m.symbol)} from ${count} wallet${count === 1 ? '' : 's'} is now in ${esc(dest.label)}.${missed ? ` ${missed} wallet${missed === 1 ? '' : 's'} kept ${missed === 1 ? 'its' : 'their'} ${esc(m.symbol)}.` : ''}\n${this.txLinks(p.chain, hashes)}`.trim(), buttons: MENU });
  }
  async runConsolidate(userId, io, p) {
    if (p.asset) return this.runTokenConsolidate(userId, io, p);
    const kind = this.kindOf(p.chain), mover = this.mover(p.chain), dest = this.store.wallet(userId, p.dest);
    const sources = this.store.wallets(userId, kind).filter(w => w.id !== dest.id);
    const plan = await planConsolidate(mover, sources.map(w => w.address), dest.address);
    await io.send({ text: `Gathering from ${plan.rows.length} wallets…` });
    let moved = 0n, count = 0; const hashes = [];
    for (const row of plan.rows) {
      const w = sources.find(x => x.address === row.from);
      try { hashes.push(await mover.send(this.signerFor(userId, p.chain, w.id), dest.address, row.value)); moved += row.value; count++; }
      catch (error) { this.log({ event: 'bot_consolidate_skip', chain: p.chain, code: String(error.code ?? 'Error').slice(0, 40) }); }
    }
    this.store.audit(userId, 'consolidate', { chain: p.chain, to: dest.address, moved: moved.toString(), count });
    await io.send({ text: `{e:check} Done: ${fmt(moved, mover.decimals)} ${mover.symbol} from ${count} wallet${count === 1 ? '' : 's'} is now in ${esc(dest.label)}.${count < plan.rows.length ? ` ${plan.rows.length - count} transfer${plan.rows.length - count === 1 ? '' : 's'} did not go through; their coins stayed where they were.` : ''}\n${this.txLinks(p.chain, hashes)}`.trim(), buttons: MENU });
  }

  /* ---------- buttons ---------- */
  async button(event, io) {
    const { userId } = event, [key, ...rest] = String(event.data ?? '').split(':'), arg = rest.join(':');
    const s = this.session(userId), d = s.draft;
    switch (key) {
      case 'cancel': this.reset(userId); return io.send({ text: '{e:cancel} Cancelled. Nothing was sent.', buttons: MENU });
      case 'menu': return this.welcome(event, io);
      case 'gd': return this.showGuide(userId, io, arg);
      case 'wal': return this.showWallets(userId, io);
      case 'bal': return this.showBalances(userId, io);
      case 'gen': { const [k, n] = arg.split(':'); return this.startGenerate(userId, io, k, n); }
      case 'imp': return this.startImport(userId, io, arg);
      case 'exp': {
        if (!arg) return this.startExport(userId, io);
        if (await this.exportRefused(userId, io)) return undefined;
        const allKind = { 'all-evm': 'evm', 'all-solana': 'solana' }[arg];
        if (allKind) {
          const n = this.store.wallets(userId, allKind).length;
          if (!n) throw new Error('Wallet not found.');
          return this.ask(io, userId, { action: 'exportAll', needsCode: true, payload: { kind: allKind }, text: `**Show the private keys of all ${n} ${KINDS[allKind]} wallets?**\n\nAnyone who sees them can take everything in these wallets. Make sure nobody is looking at your screen. The keys are shown once and deleted after a minute. After you confirm, you will be asked for your authenticator code.` });
        }
        const w = this.store.wallet(userId, arg); if (!w) throw new Error('Wallet not found.');
        return this.ask(io, userId, { action: 'export', needsCode: true, payload: { wallet: w.id }, text: `**Show the private key of ${esc(w.label)}?**\n\`${w.address}\`\n\nAnyone who sees it can take everything in this wallet. Make sure nobody is looking at your screen. The key is shown once and deleted after a minute. After you confirm, you will be asked for your authenticator code.` });
      }
      case 'def': {
        const rows = [...this.store.wallets(userId, 'evm'), ...this.store.wallets(userId, 'solana')].map(w => [{ label: `${KINDS[w.kind]} · ${w.label} · ${shortAddress(w.address)}`, data: `setdef:${w.id}` }]);
        return io.send({ text: 'Which wallet should be the default for its kind?', buttons: rows });
      }
      case 'setdef': { const w = this.wallets.setDefault(userId, arg); return io.send({ text: `${esc(w.label)} is now your default ${KINDS[w.kind]} wallet.` }); }
      case 'rm': {
        if (!arg) { const rows = [...this.store.wallets(userId, 'evm'), ...this.store.wallets(userId, 'solana')].map(w => [{ label: `${KINDS[w.kind]} · ${w.label} · ${shortAddress(w.address)}`, data: `rm:${w.id}` }]); rows.push([CANCEL]); return io.send({ text: 'Remove which wallet from your list? Export its key first if it holds anything.', buttons: rows }); }
        const w = this.store.wallet(userId, arg); if (!w) throw new Error('Wallet not found.');
        return this.ask(io, userId, { action: 'remove', payload: { wallet: w.id }, text: `**Remove ${esc(w.label)}** \`${w.address}\` from your list?\n\nIf it holds anything, export its key first with /export. Importing the same key later brings it back.` });
      }
      case 'ok': case 'no': {
        const p = s.pending;
        if (!p || p.id !== arg || p.expires < this.now()) { s.pending = null; return io.send({ text: 'That review has expired. Start again from the menu.', buttons: MENU }); }
        if (key === 'no') { s.pending = null; return io.send({ text: '{e:cancel} Cancelled. Nothing was sent.', buttons: MENU }); }
        // Read again here: a code turned on after the review was shown still counts.
        if (p.needsCode || (p.guarded && this.codes.enabled(userId))) { s.flow = 'code'; s.step = 'code'; return io.send({ text: 'Send your 6-digit authenticator code.', input: { label: '6-digit code', max: 6 } }); }
        s.pending = null;
        return this.execute(userId, io, p);
      }
      case 'lc': {
        // Only while the network question is open: a second tap on an old card used to ask for the market cap twice.
        if (s.flow !== 'launch' || s.step !== 'chain') return undefined;
        if (!(arg === SOLANA_CHAIN && this.solanaLaunchOn()) && !this.launchNets().some(n => n.key === arg)) throw new Error('Choose a network from the list.');
        const short = await this.launchFunding(userId, arg);
        if (short) return io.send(short);
        d.chain = arg; s.step = 'tier'; return this.launchStep(userId, io);
      }
      case 'lt': { if (s.flow !== 'launch' || s.step !== 'tier') return undefined; if (!(d.chain === SOLANA_CHAIN ? (d.solTiers ?? []) : launchTiers(this.netByKey(d.chain))).some(t => t.id === arg)) throw new Error('Choose a starting market cap from the list.'); d.tier = arg; s.step = 'name'; return this.launchStep(userId, io); }
      case 'lskip': { if (s.flow !== 'launch' || s.step !== arg) return undefined; s.step = arg === 'description' ? 'links' : 'fee'; return this.launchStep(userId, io); }
      case 'lf': { if (s.flow !== 'launch' || s.step !== 'fee') return undefined; const bps = Number(arg); if (!FEE_CHOICES.includes(bps) || bps < (d.minFeeBps ?? 100)) throw new Error('Choose a fee from the list.'); d.feeBps = bps; s.step = 'wallet'; return this.launchStep(userId, io); }
      case 'lw': { if (s.flow !== 'launch' || s.step !== 'wallet') return undefined; const w = this.store.wallet(userId, arg); if (w?.kind !== (d.chain === SOLANA_CHAIN ? 'solana' : 'evm')) throw new Error('Choose a wallet from the list.'); d.wallet = w.id; s.step = 'buy'; return this.launchStep(userId, io); }
      case 'lb': {
        if (s.flow !== 'launch' || s.step !== 'buy') return undefined;
        if (arg === 'x') { const sym = this.nativeOf(d.chain === SOLANA_CHAIN ? SOLANA : d.chain).symbol; return io.send({ text: `How much ${sym} for your first buy? Send an amount, like 0.2, or a percent of this wallet's ${sym}, like 25%.`, input: { label: `First buy in ${sym}, or a percent`, max: 30 } }); }
        return this.setFirstBuy(userId, io, BigInt(arg));
      }
      case 'lreview': { if (!d.firstBuy) return undefined; s.flow = 'launch'; s.step = 'review'; return this.launchReview(userId, io); }
      case 'tc': {
        if (!['withdraw', 'split', 'consolidate'].includes(s.flow) || s.step !== 'chain') return undefined;
        if (arg !== SOLANA && !this.netByKey(arg)) throw new Error('Choose a network from the list.');
        d.chain = arg; s.step = s.flow === 'withdraw' ? 'wallet' : s.flow === 'split' ? 'source' : 'asset';
        return this.transferStep(userId, io);
      }
      case 'tw': { if (s.flow !== 'withdraw' || s.step !== 'wallet') return undefined; const w = this.store.wallet(userId, arg); if (!w) throw new Error('Wallet not found.'); d.wallet = w.id; s.step = 'asset'; return this.transferStep(userId, io); }
      case 'tmax': { if (s.flow !== 'withdraw' || s.step !== 'amount') return undefined; d.max = true; delete d.percent; s.step = 'to'; return this.transferStep(userId, io); }
      case 'tp': {
        if (s.flow !== 'withdraw' || s.step !== 'amount') return undefined;
        const p = Number(arg); if (![25, 50].includes(p)) throw new Error('Choose 25%, 50% or 100%.');
        await this.withdrawShare(userId, d, p); s.step = 'to'; return this.transferStep(userId, io);
      }
      case 'tx': {
        if (s.flow !== 'withdraw' || s.step !== 'amount' || !['pct', 'amt'].includes(arg)) return undefined;
        s.step = arg === 'pct' ? 'percent' : 'typed'; return this.transferStep(userId, io);
      }
      case 'slip': {
        if (arg === 'x') {
          s.flow = 'slip'; s.step = 'input'; s.draft = {};
          return io.send({ text: `{e:chart} Your trade slippage is ${this.slippageOf(userId) / 100}%. Send a new percent from ${MIN_SLIPPAGE_BPS / 100} to ${MAX_SLIPPAGE_BPS / 100}, for example 2.5. A high one lets a trade fill at a much worse price.`, input: { label: 'Slippage in percent', max: 6 } });
        }
        const b = Number(arg); if (!SLIPPAGES.includes(b)) throw new Error('Choose a slippage from the list.');
        return this.setSlippage(userId, io, b);
      }
      // sellset: the sell buttons' editor on messages sent before 29 Dec 2026.
      case 'pset': return this.presetButton(userId, io, arg);
      case 'sellset': return this.presetButton(userId, io, 'sell');
      case 'mk': { const [k, w, c, r] = arg.split(':'); return this.showMarket(userId, io, { kind: k === 'r' ? 'runners' : 'trending', window: w, chain: c || 'all', replace: r === 'r' }); }
      case 'qb': return this.quickBuy(userId, io, arg);
      case 'ss': { if (s.flow !== 'split' || s.step !== 'source') return undefined; const w = this.store.wallet(userId, arg); if (!w) throw new Error('Wallet not found.'); d.source = w.id; s.step = 'asset'; return this.transferStep(userId, io); }
      case 'st': { if (s.flow !== 'split' || s.step !== 'targets') return undefined; const [mode, n] = arg.split(':'); d.targets = mode === 'existing' ? 'existing' : 'new'; d.newCount = mode === 'new' ? Math.min(20, Math.max(1, Number(n) || 0)) : 0; s.step = 'amount'; return this.transferStep(userId, io); }
      case 'ta': {
        if (s.flow === 'withdraw' && s.step === 'asset') {
          if (arg === 'other') { s.step = 'assetAddress'; return io.send({ text: `Paste the token's address on ${this.chainName(d.chain)}.`, input: { label: 'Token address', max: 64 } }); }
          d.asset = arg === 'native' ? null : arg === 'dollar' ? this.dollarOf(d.chain) : await this.tokenInfo(d.chain, arg); s.step = 'amount'; return this.transferStep(userId, io);
        }
        if (!['split', 'consolidate'].includes(s.flow) || s.step !== 'asset') return undefined;
        if (arg === 'other') { s.step = 'assetAddress'; return io.send({ text: `Paste the token's address on ${this.chainName(d.chain)}.`, input: { label: 'Token address', max: 64 } }); }
        d.asset = arg === 'native' ? null : await this.tokenInfo(d.chain, arg);
        s.step = s.flow === 'split' ? 'targets' : 'dest';
        return this.transferStep(userId, io);
      }
      case 'cd': { if (s.flow !== 'consolidate' || s.step !== 'dest') return undefined; const w = this.store.wallet(userId, arg); if (!w) throw new Error('Wallet not found.'); d.dest = w.id; s.step = 'review'; return this.transferStep(userId, io); }
      case 'kc': case 'kt': case 'kw': case 'ka': case 'kd': return this.tokenButton(key, arg, event, io);
      case 'sn': return this.sendButton(arg, event, io);
      case 'sw': return this.swapButton(arg, event, io);
      case 'nt': return this.messageButton(arg, event, io);
      case 'xc': case 'xb': case 'xs': case 'xr': case 'xx': case 'xi': case 'xsh': return this.cardButton(key, arg, event, io);
      case 'wc': return this.walletChooser(userId, io, arg);
      case 'prf': return this.profilesButton(arg, event, io);
      case 'ad': return this.adminButton(arg, event, io);
      case 'rw': return this.rewardsButton(arg, event, io);
      case 'stt': case 'stc': case 'rwl': return this.statsButton(key, arg, event, io);
      case 'trd': return this.tradesButton(key, arg, event, io);
      case 'cash': case 'cb': case 'cx': case 'cs': case 'cm': return this.cashButton(key, arg, event, io);
      case 'cma': return this.moveAllReview(userId, io);
      case 'cf': return this.fundLaunchFromCash(userId, io);
      case 'orders': case 'xo': case 'oc': case 'os': case 'ox': return this.orderButton(key, arg, event, io);
      case 'alerts': case 'xa': case 'al': case 'alx': case 'xt': return this.alertButton(key, arg, event, io);
      case 'xp': case 'pv': case 'pf': case 'pm': case 'pnlset': return this.pnlButton(key, arg, event, io);
      case 'go': return this.command({ ...event, command: arg }, io);
      default: return undefined;
    }
  }

  async setFirstBuy(userId, io, value) {
    const s = this.session(userId), d = s.draft;
    if (value < 0n || (value === 0n && d.chain !== SOLANA_CHAIN)) throw new Error('The first buy is required: enter an amount above zero.');
    if (d.cap && value > BigInt(d.cap)) throw new Error('That is more than 3% of the supply. Choose a smaller amount.');
    d.firstBuy = value.toString(); s.step = 'review';
    return this.launchReview(userId, io);
  }

  /* ---------- typed input ---------- */
  async input(event, io) {
    const { userId } = event, s = this.session(userId), d = s.draft, text = String(event.text ?? '').trim();
    if (s.flow === 'import' && s.step === 'key') {
      await io.deleteIncoming();
      let w;
      try { w = this.wallets.import(userId, d.kind, text); }
      catch (error) { return io.send({ text: `${friendly(error)} Your message was deleted. Try again or send /cancel.`, input: this.session(userId).lastInput }); }
      this.reset(userId);
      this.store.audit(userId, 'wallet_imported', { kind: w.kind, address: w.address });
      return io.send({ text: `Imported **${esc(w.label)}**:\n\`${w.address}\`\n\nYour message with the key has been deleted.`, buttons: [[{ label: 'Make default', data: `setdef:${w.id}`, icon: 'star' }, { label: 'Wallets', data: 'wal', icon: 'wallets' }]] });
    }
    if (s.flow === 'totp') {
      await io.deleteIncoming();
      this.codes.check(userId, text);
      this.reset(userId);
      this.store.audit(userId, 'code_enabled', {});
      await io.send({ text: 'Your authenticator code is on. You will be asked for it before every withdrawal and key export. For safety, you can export keys from 24 hours from now.', buttons: MENU });
      return this.securityAlert(userId, io, '**2FA was just turned on** for your Elpida bot wallets.');
    }
    if (s.flow === 'code' && s.pending) {
      await io.deleteIncoming();
      const p = s.pending;
      if (p.expires < this.now()) { s.pending = null; return io.send({ text: 'That review has expired. Start again from the menu.', buttons: MENU }); }
      this.codes.check(userId, text);
      s.pending = null; s.flow = null; s.step = null;
      return this.execute(userId, io, p);
    }
    if (s.flow === 'search' && s.step === 'query') return this.searchTokens(userId, io, text);
    if (s.flow === 'card' && s.step === 'amount') return this.cardInput(userId, io, text);
    if (s.flow === 'profile' && s.step === 'name') return this.profileInput(userId, io, text);
    if (s.flow === 'alert' && s.step === 'level') return this.alertInput(userId, io, text);
    if (s.flow === 'pset') return this.presetInput(userId, io, text);
    if (s.flow === 'slip') { const bps = parseSlippage(text); s.flow = null; s.step = null; return this.setSlippage(userId, io, bps); }
    if (s.flow === 'order') return this.orderInput(userId, io, text);
    if (s.flow === 'cash' && s.step === 'amount') return this.cashInput(userId, io, text);
    if (s.flow === 'admin') return this.adminInput(userId, io, text);
    if (s.flow === 'launch') return this.launchInput(event, io);
    if (s.flow === 'send') return this.sendInput(userId, io, text);
    if (s.flow === 'swap') return this.swapInput(userId, io, text);
    if (TOKEN_FLOWS.has(s.flow)) return this.tokenInput(event, io);
    if (['split', 'consolidate'].includes(s.flow) && s.step === 'assetAddress') {
      d.asset = await this.tokenInfo(d.chain, text);
      s.step = s.flow === 'split' ? 'targets' : 'dest';
      return this.transferStep(userId, io);
    }
    if (s.flow === 'withdraw') {
      if (s.step === 'assetAddress' || (s.step === 'asset' && addressKind(text))) { d.asset = await this.tokenInfo(d.chain, text); s.step = 'amount'; return this.transferStep(userId, io); }
      if (s.step === 'percent' || (s.step === 'amount' && /%$/.test(text))) { await this.withdrawShare(userId, d, parsePercent(text)); s.step = 'to'; return this.transferStep(userId, io); }
      if (s.step === 'amount' || s.step === 'typed') {
        const m = this.assetMover(d.chain, d.asset), value = parseNative(text, m.decimals), held = BigInt(await m.balance(this.store.wallet(userId, d.wallet).address));
        if (value <= 0n) throw new Error('Enter an amount above zero.');
        if (value > held) throw new Error(`This wallet holds ${fmt(held, m.decimals)} ${esc(m.symbol)}, less than that.`);
        d.amount = value.toString(); d.max = false; delete d.percent; s.step = 'to';
        return this.transferStep(userId, io);
      }
      if (s.step === 'to') {
        const to = this.kindOf(d.chain) === 'solana' ? checkSolanaAddress(text) : checkEvmAddress(text), same = a => String(a ?? '').toLowerCase() === to.toLowerCase();
        if (same(this.store.wallet(userId, d.wallet).address)) throw new Error('That is the wallet you are withdrawing from. Paste another address.');
        if (same(d.asset?.address) || same(ZeroAddress) || same(DEAD)) throw new Error('Coins sent to that address would be lost. Paste a wallet address.');
        d.to = to; s.step = 'review';
        return this.transferStep(userId, io);
      }
    }
    if (s.flow === 'split' && s.step === 'amount') {
      const m = this.assetMover(d.chain, d.asset), value = /%$/.test(text) ? shareOf(BigInt(await m.balance(this.store.wallet(userId, d.source).address)), parsePercent(text)) : parseNative(text, m.decimals);
      if (value <= 0n) throw new Error('Enter an amount above zero.');
      d.amount = value.toString(); d.max = false; s.step = 'review';
      return this.transferStep(userId, io);
    }
    if (event.type === 'text' && /^(0x)?[0-9a-fA-F]{64}$|^[1-9A-HJ-NP-Za-km-z]{80,90}$/.test(text)) {
      await io.deleteIncoming();
      return io.send({ text: 'That looked like a private key, so it was deleted. To import a wallet, use /import first.' });
    }
    // Paste-to-trade (Malik, 21 Dec 2026): a contract address on its own opens its token card, whichever network.
    if (event.type === 'text' && addressKind(text)) return this.pasteAddress(userId, io, text);
    return io.send({ text: 'Tap a button or send /menu to see what this bot can do.', buttons: MENU });
  }
  async launchInput(event, io) {
    const { userId } = event, s = this.session(userId), d = s.draft, text = String(event.text ?? '').trim();
    switch (s.step) {
      case 'name':
        if (d.chain === SOLANA_CHAIN ? (!text || new TextEncoder().encode(text).length > 32) : (!text || text.length > 40 || new TextEncoder().encode(text).length > 64)) throw new Error(d.chain === SOLANA_CHAIN ? 'Use a name of up to 32 characters.' : 'Use a name of 1 to 40 characters.');
        d.name = text; s.step = 'symbol'; return this.launchStep(userId, io);
      case 'symbol': {
        const sym = text.replace(/^\$/, '').toUpperCase();
        if (!V2.tickerPattern.test(sym)) throw new Error('The ticker must be 1 to 10 letters or digits.');
        d.symbol = sym; s.step = 'image'; return this.launchStep(userId, io);
      }
      case 'image':
        if (event.type !== 'photo' || !event.photo?.dataUrl) return io.send({ text: 'Send the logo as a photo, not a file or link.', input: { kind: 'image' } });
        d.image = event.photo.dataUrl; s.step = 'description'; return this.launchStep(userId, io);
      case 'description':
        if (text.length > 1000) throw new Error('Keep the description to 1,000 characters.');
        d.description = text; s.step = 'links'; return this.launchStep(userId, io);
      case 'links': {
        Object.assign(d, sortLinks(text));
        s.step = 'fee'; return this.launchStep(userId, io);
      }
      case 'buy': {
        const chain = d.chain === SOLANA_CHAIN ? SOLANA : d.chain, nat = this.nativeOf(chain);
        // Zero is allowed here on Solana (no first buy); setFirstBuy refuses it elsewhere.
        if (/^0+([.,]0+)?$/.test(text)) return this.setFirstBuy(userId, io, 0n);
        const v = readAmount(text, { coin: nat.symbol, side: 'buy' });
        return this.setFirstBuy(userId, io, v.pct ? shareOf(BigInt(await this.mover(chain).balance(this.store.wallet(userId, d.wallet).address)), v.pct) : toUnits(v.amount, nat.decimals, nat.symbol));
      }
      default: return io.send({ text: 'Tap one of the buttons above, or send /cancel.' });
    }
  }

  /* ---------- confirmed actions ---------- */
  async execute(userId, io, p) {
    if (this.busy.has(userId)) return io.send({ text: 'Your previous action is still running. Wait for it to finish.' });
    this.busy.add(userId);
    try {
      if (p.action === 'launch') return await this.runLaunch(userId, io, p.payload);
      // A sale that closes the position brings its PnL card (26 Dec 2026).
      if (p.action === 'xtrade') { const out = await this.runCardTrade(userId, io, p.payload); if (p.payload.side === 'sell') await this.afterSale(userId, io, p.payload.card); return out; }
      if (p.action === 'xmulti') { const out = await this.runMultiTrade(userId, io, p.payload); if (p.payload.side === 'sell') await this.afterSale(userId, io, p.payload.card); return out; }
      if (p.action === 'cash') { const out = await this.runCash(userId, io, p.payload); if (p.payload.kind === 'sell') await this.afterSale(userId, io, p.payload.card); return out; }
      if (p.action === 'cashall') return await this.runMoveAll(userId, io, p.payload);
      if (p.action === 'order') return await this.runOrder(userId, io, p.payload);
      if (p.action === 'rclaim') return await this.runClaim(userId, io, p.payload);
      if (['broadcast', 'admindm', 'adminban', 'adminunban'].includes(p.action)) return await this.runAdmin(userId, io, p.action, p.payload);
      if (p.action === 'withdraw') return await this.runWithdraw(userId, io, p.payload);
      if (p.action === 'split') return await this.runSplit(userId, io, p.payload);
      if (p.action === 'consolidate') return await this.runConsolidate(userId, io, p.payload);
      if (p.action === 'send') return await this.runSend(userId, io, p.payload);
      if (p.action === 'swap') return await this.runSwap(userId, io, p.payload);
      if (TOKEN_FLOWS.has(p.action)) {
        const out = await this.runTokenAction(userId, io, p.action, p.payload);
        if (p.action === 'sell' && p.payload?.token?.address) { const net = this.netByKey(p.payload.chain); if (net) await this.afterSale(userId, io, { chain: net.key, address: p.payload.token.address, symbol: p.payload.token.symbol, name: p.payload.token.name ?? '', decimals: 18, program: null, elpida: { feeBps: p.payload.token.feeBps, native: p.payload.token.native }, dex: null }); }
        return out;
      }
      if (p.action === 'remove') { const w = this.store.wallet(userId, p.payload.wallet); this.wallets.remove(userId, p.payload.wallet); this.store.audit(userId, 'wallet_removed', { address: w?.address }); return io.send({ text: 'Removed from your list.', buttons: MENU }); }
      // Again here, whatever led to it: 2FA may have been moved since the review.
      if (['export', 'exportAll'].includes(p.action) && await this.exportRefused(userId, io)) return undefined;
      if (p.action === 'export') {
        const w = this.store.wallet(userId, p.payload.wallet), secret = this.wallets.secret(userId, w.id);
        this.store.audit(userId, 'key_exported', { kind: w.kind, address: w.address });
        return io.send({ secret: true, deleteAfterMs: SECRET_SHOW_MS, text: `**Private key of ${esc(w.label)}**\n\`${secret}\`\n\nThis message deletes itself in 1 minute. Never share it.` });
      }
      if (p.action === 'exportAll') {
        const list = this.store.wallets(userId, p.payload.kind), lines = list.map(w => `${esc(w.label)}: \`${w.address}\`\n\`${this.wallets.secret(userId, w.id)}\``);
        this.store.audit(userId, 'keys_exported', { kind: p.payload.kind, count: list.length });
        // In parts of at most 1,800 characters, so each fits one Discord message (Telegram allows more).
        const parts = [];
        for (const line of lines) { if (!parts.length || parts.at(-1).length + line.length + 2 > 1800) parts.push(''); parts[parts.length - 1] += `${parts.at(-1) ? '\n\n' : ''}${line}`; }
        for (const [i, part] of parts.entries()) await io.send({ secret: true, deleteAfterMs: SECRET_SHOW_MS, text: `**Private keys of your ${KINDS[p.payload.kind]} wallets${parts.length > 1 ? ` (${i + 1} of ${parts.length})` : ''}**\n\n${part}\n\nThis message deletes itself in 1 minute. Never share these keys.` });
        return undefined;
      }
      return undefined;
    } finally { this.busy.delete(userId); }
  }
}

/** Splits a links message into the fields the token details take. */
export function sortLinks(text) {
  const out = {};
  for (const raw of String(text ?? '').split(/[\s,]+/).filter(Boolean)) {
    let url; try { url = new URL(/^https?:\/\//i.test(raw) ? raw : `https://${raw}`); } catch { continue; }
    if (url.protocol !== 'https:') url.protocol = 'https:';
    const host = url.hostname.toLowerCase().replace(/^www\./, '');
    if (['x.com', 'twitter.com'].includes(host)) out.twitter = url.href;
    else if (['t.me', 'telegram.me'].includes(host)) out.telegram = url.href;
    else if (['discord.gg', 'discord.com'].includes(host)) out.discord = url.href;
    else if (host.includes('.')) out.website = url.href;
  }
  return out;
}

/** A message safe to show: plain-language errors pass through; RPC and contract noise becomes a short reason. */
export function friendly(error) {
  const text = String(error?.shortMessage ?? error?.reason ?? error?.message ?? '');
  if (/insufficient funds/i.test(text)) return 'Not enough funds for this transaction and its network fee. Nothing was sent.';
  if (/nonce|replacement/i.test(text)) return 'Another transaction from this wallet is still pending. Wait a minute and try again.';
  // 429 only as a status of its own: an address or hash in the message can hold the digits 429 (29 Dec 2026: a refused
  // send to such an address read as "the network did not answer").
  if (/timeout|ETIMEDOUT|ECONNRESET|fetch failed|could not detect network|\b429\b|too many requests/i.test(text)) return 'The network did not answer in time. Try again in a moment.';
  if (/execution reverted|CALL_EXCEPTION/i.test(text)) return 'The network rejected this transaction, so nothing changed. Check the amounts and try again.';
  if (text && text.length < 300 && !/0x[0-9a-fA-F]{60,}/.test(text) && !/[1-9A-HJ-NP-Za-km-z]{80,}/.test(text)) return text;
  return 'Something went wrong. Nothing was sent. Try again in a moment.';
}

/** "Base", "Base and BNB", "Base, BNB and Solana", or "Base, BNB and 4 more". */
const nameList = n => n.length <= 1 ? (n[0] ?? '') : n.length > 3 ? `${n.slice(0, 2).join(', ')} and ${n.length - 2} more` : `${n.slice(0, -1).join(', ')} and ${n.at(-1)}`;
/** What kind of failure an RPC read had, for the log: never the message itself, which can hold the RPC address and key. */
export function rpcErrorKind(e) {
  const text = `${e?.code ?? ''} ${e?.shortMessage ?? ''} ${e?.message ?? ''}`, status = e?.info?.responseStatus ?? text.match(/\b(?:HTTP|status)[ :=]*(\d{3})\b/i)?.[1];
  if (/timeout|TIMEOUT/.test(text)) return 'timeout';
  if (/429|rate.?limit|too many requests/i.test(text)) return 'rate limited (429)';
  if (status) return `HTTP ${String(status).slice(0, 3)}`;
  if (/ENOTFOUND|EAI_AGAIN/.test(text)) return 'address not found (DNS)';
  if (/ECONNREFUSED|ECONNRESET|fetch failed|network|socket/i.test(text)) return 'could not connect';
  if (/capacity|exceeded|quota|monthly/i.test(text)) return 'plan limit reached';
  if (/unauthori[sz]ed|forbidden|api key|invalid key/i.test(text)) return 'key refused';
  return 'other error';
}
/** Buttons two to a row, then Cancel: beside the last one when it is alone, so no button fills a row by itself. */
export function pairRows(items) {
  const rows = []; for (let i = 0; i < items.length; i += 2) rows.push(items.slice(i, i + 2));
  if (rows.length && rows.at(-1).length === 1) rows.at(-1).push(CANCEL); else rows.push([CANCEL]);
  return rows;
}
const withTimeout = (p, ms) => Promise.race([p, new Promise((_, reject) => setTimeout(() => reject(new Error('timeout')), ms).unref?.())]);

/** Buttons that answer one question: front-ends take a card's buttons away once one is pressed, so it cannot be pressed twice. */
/** A chain's name short enough for a button: Robinhood Chain is Robinhood, BNB Chain is BNB. */
export const shortName = name => String(name ?? '').replace(/ Chain$/, '');
/** $3K, $20K, $1.5M. */
export const usdShort = n => { const v = Number(n); return carryUnit(v >= 1e6 ? `$${+(v / 1e6).toFixed(1)}M` : v >= 1e3 ? `$${+(v / 1e3).toFixed(1)}K` : `$${v}`); };
export const ONE_TAP = /^(ok|no|xc|lc|lt|lf|lw|lb|lskip|tc|tw|tmax|tp|tx|ss|st|cd|ta|kc|kt|kw|ka|kd|sn|setdef|gen|imp):/;
/** A wait in words, rounded up: "24 hours", "1 hour", "12 minutes". */
const waitText = ms => { const min = Math.ceil(ms / 60_000), n = min > 60 ? Math.ceil(min / 60) : min, unit = min > 60 ? 'hour' : 'minute'; return `${n} ${unit}${n === 1 ? '' : 's'}`; };
export const TWO_FA_ADVICE = '{e:shield} 2FA is off. Turn it on so nobody can move your funds with your chat account alone.';
const TWO_FA_BUTTON = Object.freeze({ label: 'Turn on 2FA', data: 'go:2fa', icon: 'shield', style: 'primary' });
const CANCEL = Object.freeze({ label: 'Cancel', data: 'cancel', icon: 'cancel' });
// Screens opened from inside another screen, and the screen their Back button returns to (22 Dec 2026).
const NAV_PARENTS = [
  [/^(imp|bal|def|setdef:\d+)$/, { label: 'Wallets', data: 'wal' }],
  [/^(pset:.+|slip:x)$/, { label: 'Settings', data: 'go:settings' }],
];
/** The main buttons (the home card adds Docs, X and Support links below them). */
export const MENU = [
  [{ label: 'Launch', data: 'go:launch', icon: 'launch', style: 'success' }, { label: 'Rewards', data: 'rw', icon: 'gem', style: 'primary' }],
  [{ label: 'Buy', data: 'go:buy', icon: 'buy', style: 'success' }, { label: 'Sell', data: 'go:sell', icon: 'sell', style: 'danger' }, { label: 'Positions', data: 'go:positions', icon: 'positions' }],
  [{ label: 'Trending', data: 'mk:t:1h:all', icon: 'trending' }, { label: 'Runners', data: 'mk:r:1h:all', icon: 'runners' }, { label: 'Search', data: 'go:search', icon: 'search' }],
  [{ label: 'Cash', data: 'cash', icon: 'usdc', style: 'primary' }, { label: 'Swap', data: 'go:swap', icon: 'swap', style: 'primary' }, { label: 'Send', data: 'go:send', icon: 'send', style: 'primary' }],
  [{ label: 'Deposit', data: 'go:deposit', icon: 'deposit' }, { label: 'Withdraw', data: 'go:withdraw', icon: 'withdraw' }],
  [{ label: 'Split', data: 'go:split', icon: 'split' }, { label: 'Consolidate', data: 'go:consolidate', icon: 'consolidate' }],
  [{ label: 'Wallets', data: 'wal', icon: 'wallets' }, { label: 'Settings', data: 'go:settings', icon: 'settings' }],
];

export const HELP = ['{e:docs} **What this bot can do**', '',
  '/guide: every part of the bot explained, one short page at a time',
  '/home: your addresses, balances and positions',
  '/launch: launch a token (network, name, ticker, logo, links, fee, first buy, then review)',
  '/buy and /sell: trade an Elpida token with one of your wallets',
  '/positions: what you hold, its value and your profit or loss',
  '/trades: your past trades and what each made or lost',
  '/profiles: sets of wallets to trade with, and which one is active',
  '/trending and /runners: the most traded and fastest-rising Elpida tokens, 5m to 24h, by chain',
  '/s or /search: find an Elpida token by ticker, name or address',
  'Paste any token address (EVM or Solana) to see its card and buy or sell it. Tokens not launched on Elpida carry a 1% Elpida fee.',
  '/rewards: your tier, cashback and referral balances to claim; /referrals: the people you referred',
  '/stats: your volume, buys, sells and PnL for 24h, 7d, 30d and all time, and a stats card to share',
  '/orders: your take profit, stop loss and trailing stop orders (set them from a token card with TP / SL)',
  'PnL card: on any token you bought here, a 4K picture or a short video to share (switch artwork, glow, shade and shape on the card)',
  '/cash: one USDC balance (in your Solana wallet) that buys any token on any network, and takes sales back in',
  '/deposit: where to send coins on each network',
  '/withdraw: send a network\'s coin or its dollar (SOL, USDC) or any token you hold to an outside address, any share or amount',
  '/wallets: your wallets, new ones, imports, default, remove',
  '/generate evm 5 or /generate sol 5: make up to 10 new wallets at once (25 of each kind at most)',
  '/balance: balances across every network',
  '/split: send the same amount of a coin or any token (launched tokens, stocks, stablecoins) from one wallet to several of yours',
  '/consolidate: gather a coin or any token from your other wallets into one',
  '/send: send any coin or token you hold to someone by their Telegram @username',
  '/swap: swap any coin or token into any other, on any network (1% fee)',
  '/alerts: choose which messages reach you: On, Silent or Off (position milestones, DEX paid, migration and more), and see your token alerts',
  '/burn and /lock: burn a token for good, or lock it until a date',
  '/launches: tokens you launched here',
  '/chains: the networks and what each one supports',
  '/settings: trade slippage, your buy and sell buttons, and your authenticator code',
  '/export: show one wallet\'s private key, or all of one kind (2FA needed)',
  '/2fa: set up an authenticator code. Recommended: you are then asked for it before every withdrawal. Exporting a key needs it, from 24 hours after you turn it on',
  '/docs and /support: the docs and how to reach Elpida',
  '/cancel: stop what you are doing', '',
  '{e:fee} **Fees:** 1% of each trade; on Elpida tokens their own trading fee comes on top. 30% or more of the fee comes back to you as cashback, more as your volume grows (/rewards).',
  '{e:usdc} **Blue buttons** on a token card buy with your cash (USDC, or USDG on Robinhood Chain); the red row below them sells into it.',
  '**X SOL**, **$X** and **Custom** let you type any amount: they take a percent like 25%, or an amount like 0.2 SOL or $30. Set your own buttons in /settings.',
  '**Slippage:** how far the price may move before a trade stops. Set it in /settings.', '',
  'Every launch, trade and transfer shows a review first and needs your Confirm. Wallets here are held by Elpida for you: keep only what you need.'].join('\n');

installAmounts(BotEngine);
installTokenTools(BotEngine);
installSolanaLaunch(BotEngine);
installMarketTools(BotEngine);
installAnyToken(BotEngine);
installPosition(BotEngine);
installProfiles(BotEngine);
installAdmin(BotEngine);
installCash(BotEngine);
installOrders(BotEngine);
installAlerts(BotEngine);
installTokenWatch(BotEngine);
installNav(BotEngine);
installPnl(BotEngine);
installRewards(BotEngine);
installStats(BotEngine);
installTranslate(BotEngine);
installTrades(BotEngine);
installSendUser(BotEngine);
installPayouts(BotEngine);
installSwap(BotEngine);
installNotify(BotEngine);
installTokenInfo(BotEngine);
installGuide(BotEngine);
