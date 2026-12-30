// The token watch behind the alerts (Ulquiorra, 29 Dec 2026: "traders can set alert for a token e.g either for their
// position or even without having a position ... when it gets to a certain mc, also alerts for dex paid of a token or
// migration and also alerts for position milestones which are +25%, +50%, 2x, 5x, 10x, 20x, and so on"). Installed onto
// BotEngine; runs with the orders, every ORDER_CHECK_MS, on the server holding the failover lock.
//
// Cost grows with the number of different tokens watched, not with users or alerts:
// - Prices: one DexScreener request covers 30 tokens of a network (300 requests a minute allowed). MAX_BATCHES a pass;
//   past that the tokens take turns. A token DexScreener does not list is read from Elpida's own index, then alone
//   through the card's lookup, a few a pass.
// - DEX paid: one request per token (60 a minute allowed, shared with the token cards), so PAID_PER_PASS a pass, the one
//   checked longest ago first.
// - Migration: read off the same price answer (the pool a token trades in). Codex is asked only at a token's first
//   sight, to confirm a migration, and every CODEX_EVERY_MS for a launchpad DexScreener does not name.
// - Wallets are read only when a message is about to go out.
//
// Once each: a user's alert closes when it fires; a milestone is kept per position (the highest one told), so a price
// moving around a level says it once; DEX paid and migration are kept per token. What was already true when the watch
// first saw a token is not news and is not sent.
import { PublicKey } from '@solana/web3.js';
import { openTrades, positionOf, holdingLines } from './position.mjs';
import { DEX_CHAINS, DEX_BATCH, pricesApart } from './any-token.mjs';
import { venueOf } from './token-info.mjs';

const SOLANA = 'solana', MIN = 60_000;
export const MAX_BATCHES = 40, SINGLE_PER_PASS = 10, META_PER_PASS = 5, PAID_PER_PASS = 12, CODEX_PER_PASS = 2, SUPPLY_PER_PASS = 5;
export const PAID_EVERY_MS = 2 * MIN, CODEX_EVERY_MS = 15 * MIN, CODEX_UNKNOWN_MS = 6 * 60 * MIN, SINGLE_EVERY_MS = MIN, SINGLE_MISS_MS = 5 * MIN;
/** A holder who bought within this long after a token was last seen unpaid (or on its curve) is still told. */
export const NEWS_MS = 15 * MIN;
/** How long a token's supply is kept, and when one that was not answered is asked again. */
export const SUPPLY_EVERY_MS = 60 * MIN, SUPPLY_MISS_MS = 15 * MIN;
const SEND_GAP_MS = 50, READ_MS = 5_000;
const esc = s => String(s ?? '').replace(/[*`{}[\]]/g, '');
const sleep = ms => new Promise(r => setTimeout(r, ms));
export const tokenKey = (chain, token) => (chain === SOLANA ? String(token) : String(token).toLowerCase());

/** Milestones as multiples of the average entry: +25%, +50%, 2x, 5x, 10x, 20x, 50x, 100x … 1,000,000x. */
export const MILESTONES = Object.freeze([1.25, 1.5, 2, ...[1, 10, 100, 1e3, 1e4, 1e5].flatMap(k => [5 * k, 10 * k, 20 * k]), 1e6].filter((v, i, a) => a.indexOf(v) === i && v <= 1e6));
/** The highest milestone a price has reached over an entry, 0 below the first. */
export const milestoneAt = multiple => MILESTONES.findLast(m => multiple >= m * (1 - 1e-9)) ?? 0;
export const milestoneText = m => (m < 2 ? `+${Math.round((m - 1) * 100)}%` : `${m.toLocaleString('en-US')}x`);

/** A dollar figure, short: $950, $47.36M, $1M (never $1000K). */
export function shortUsd(n) {
  const v = Number(n); if (!Number.isFinite(v) || v <= 0) return '$0';
  const units = [[1, ''], [1e3, 'K'], [1e6, 'M'], [1e9, 'B'], [1e12, 'T']];
  let i = Math.max(0, units.findLastIndex(([d]) => v >= d));
  if (i < units.length - 1 && +(v / units[i][0]).toFixed(2) >= 1000) i++;
  return v < 1 ? `$${+v.toPrecision(3)}` : `$${+(v / units[i][0]).toFixed(2)}${units[i][1]}`;
}

/**
 * DexScreener's ids for launchpad curves, and where each one's tokens go. A token that leaves its curve for its own
 * destination has migrated; a pool anywhere else can be opened by anyone, so that counts only once Codex says so.
 */
export const CURVES = Object.freeze({ pumpfun: ['pumpswap'], launchlab: ['raydium'], letsbonk: ['raydium'], meteoradbc: ['meteora'], fourmeme: ['pancakeswap'], moonshot: ['raydium', 'meteora'], moonit: ['raydium', 'meteora'], boop: ['raydium'], believe: ['meteora'] });
const plain = s => String(s ?? '').toLowerCase().replace(/[^a-z0-9]/g, '');
export const curveOf = dexId => (Object.hasOwn(CURVES, plain(dexId)) ? plain(dexId) : null);

export function installTokenWatch(Engine) {
  const P = Engine.prototype;

  /* ---------- prices ---------- */
  /** Market rows for tokens ([{ chain, token }]), as a Map of "chain|token" → row, within one pass's budget. */
  P.watchRows = async function (tokens) {
    const out = new Map(), t = this.anyTools(), byChain = new Map(), single = [];
    for (const x of tokens) { if (!byChain.has(x.chain)) byChain.set(x.chain, []); byChain.get(x.chain).push(x.token); }
    const batches = [];
    for (const [chain, list] of byChain) {
      if (!t.prices || !DEX_CHAINS[chain]) { single.push(...list.map(token => ({ chain, token }))); continue; }
      for (let i = 0; i < list.length; i += DEX_BATCH) batches.push({ chain, list: list.slice(i, i + DEX_BATCH) });
    }
    // More than a pass can ask for: the batches take turns.
    const from = batches.length > MAX_BATCHES ? (this.watchTurn = ((this.watchTurn ?? 0) + MAX_BATCHES) % batches.length) : 0;
    const now = [...batches.slice(from), ...batches.slice(0, from)].slice(0, MAX_BATCHES);
    for (let i = 0; i < now.length; i += 4) await Promise.all(now.slice(i, i + 4).map(async b => {
      const rows = await t.prices(b.chain, b.list, { fetchImpl: this.fetchImpl }).catch(() => null);
      if (!rows) return;
      for (const token of b.list) { const row = rows.get(token.toLowerCase()); if (row?.priceUsd > 0) out.set(`${b.chain}|${token}`, row); else single.push({ chain: b.chain, token }); }
    }));
    await this.watchSingles(single, out);
    for (const [key, row] of out) out.set(key, this.countedRow(key, row));
    return out;
  };
  /**
   * A row with its market cap counted as on the card: its price times the supply behind the card's figure. DexScreener,
   * which the batches come from, can count another supply (30 Dec 2026: 1B STONK where the chain has 747.7M, so an alert
   * read $63M when the card said $47M). The row as it is while that supply is not known.
   */
  P.countedRow = function (key, row) { const supply = this.watchSupply?.get(key)?.supply; return supply > 0 && row?.priceUsd > 0 ? { ...row, mcap: row.priceUsd * supply, counted: true } : row; };
  /** Keeps the supply behind the card's market cap (`all`: the card's own lookup). Only Codex counts one of its own. */
  P.keepSupply = function (key, all) {
    this.watchSupply ??= new Map();
    const supply = all?.source === 'codex' && all.mcap > 0 && all.priceUsd > 0 ? all.mcap / all.priceUsd : null, old = this.watchSupply.get(key)?.supply ?? null;
    if (this.watchSupply.size > 5000) this.watchSupply.clear();
    this.watchSupply.set(key, { supply: supply ?? old, next: this.now() + (supply ? SUPPLY_EVERY_MS : SUPPLY_MISS_MS) });
  };
  /** Asks the supply of the tokens whose turn it is ([key, { chain, token }]), a few a pass, those waiting longest first. */
  P.checkSupply = async function (tokens) {
    if (!this.codexKey) return;
    const at = k => this.watchSupply?.get(k)?.next ?? 0;
    const due = tokens.filter(([k]) => at(k) <= this.now()).sort((a, b) => at(a[0]) - at(b[0])).slice(0, SUPPLY_PER_PASS);
    await Promise.all(due.map(async ([key, x]) => this.keepSupply(key, await this.marketOf({ chain: x.chain, address: x.token }).catch(() => null))));
  };
  /** Tokens no batch had: Elpida's index first (free), then the card's own lookup, those waiting longest first. */
  P.watchSingles = async function (list, out) {
    this.watchNext ??= new Map();
    const now = this.now(), left = [];
    for (const x of list) { const row = await this.elpidaMarket(x.chain, x.token).catch(() => null); if (row) out.set(`${x.chain}|${x.token}`, row); else left.push(x); }
    const due = left.map(x => ({ ...x, key: `${x.chain}|${x.token}` })).filter(x => (this.watchNext.get(x.key) ?? 0) <= now).sort((a, b) => (this.watchNext.get(a.key) ?? 0) - (this.watchNext.get(b.key) ?? 0)).slice(0, SINGLE_PER_PASS);
    await Promise.all(due.map(async x => {
      const row = (await this.anyTools().lookup(x.token, { fetchImpl: this.fetchImpl, codexKey: this.codexKey }).catch(() => [])).find(r => r.chain === x.chain);
      if (row?.priceUsd > 0) out.set(x.key, row);
      this.watchNext.set(x.key, now + (row ? SINGLE_EVERY_MS : SINGLE_MISS_MS));
    }));
    if (this.watchNext.size > 5000) this.watchNext.clear();
  };
  /**
   * A row before something is told or set by it: when the sources together put the price somewhere else, theirs. The
   * batch answers with one pool a token, which can be one with a wrong price. Its market cap is the card's.
   */
  P.sureRow = async function (chain, token, row) {
    if (!(row?.priceUsd > 0)) return row;
    const all = await this.marketOf({ chain, address: token }).catch(() => null);
    const key = `${chain}|${token}`; this.keepSupply(key, all);
    return this.countedRow(key, pricesApart(all?.priceUsd, row.priceUsd) ? all : row);
  };
  /** One token's market row now, from the source the watch itself uses, so an alert is set against what it is checked with. */
  P.watchRow = async function (chain, address) {
    const token = tokenKey(chain, address); this.watchNext?.delete(`${chain}|${token}`);
    return this.sureRow(chain, token, (await this.watchRows([{ chain, token }])).get(`${chain}|${token}`) ?? null);
  };

  /* ---------- open positions ---------- */
  /** Every position opened here and not sold out: { userId, chain, token, trades }. Only new trades are read each time. */
  P.openPositions = function () {
    this.watchPos ??= { last: 0, map: new Map() };
    for (const r of this.store.tradesAfter(this.watchPos.last)) {
      this.watchPos.last = Number(r.id);
      const key = `${r.user_id}|${r.network}|${r.token}`, old = this.watchPos.map.get(key), open = openTrades([...(old?.trades ?? []), r]);
      if (open.some(t => t.side === 'buy')) this.watchPos.map.set(key, { userId: r.user_id, chain: r.network, token: r.token, trades: open }); else this.watchPos.map.delete(key);
    }
    return [...this.watchPos.map.values()];
  };
  P.openPosition = function (userId, chain, address) { this.openPositions(); return this.watchPos.map.get(`${userId}|${chain}|${tokenKey(chain, address)}`) ?? null; };
  /** What all of a user's wallets hold, whichever profile is active; null when a wallet did not answer (never zero). */
  P.heldAll = async function (userId, chain, token) {
    const wallets = this.store.wallets(userId, chain === SOLANA ? 'solana' : 'evm');
    let read;
    if (chain === SOLANA) {
      const conn = this.solanaConnection(); if (!conn) return null;
      const mint = new PublicKey(token);
      read = async w => (await conn.getParsedTokenAccountsByOwner(new PublicKey(w.address), { mint })).value.reduce((a, x) => a + BigInt(x.account.data.parsed.info.tokenAmount.amount), 0n);
    } else { const provider = this.providerFor(this.netByKey(chain)); read = async w => BigInt(await this.tools().tokenBalance(provider, token, w.address)); }
    const all = await Promise.all(wallets.map(w => Promise.race([read(w).catch(() => null), new Promise(r => { const t = setTimeout(() => r(null), READ_MS); t.unref?.(); })])));
    return all.some(b => b == null) ? null : all.reduce((a, b) => a + b, 0n);
  };
  /** A token's ticker and decimals, read from its network once and kept. */
  P.watchMeta = async function (chain, token, budget) {
    const s = this.store.tokenWatch(chain, token); if (s.decimals != null) return s;
    if (budget.meta-- <= 0) return null;
    const info = chain === SOLANA ? await this.tokenInfo(chain, token).catch(() => null) : await this.anyTools().evmToken(this.providerFor(this.netByKey(chain)), token).catch(() => null);
    if (info?.decimals == null) return null;
    this.store.setTokenWatch(chain, token, { symbol: info.symbol ?? null, decimals: Number(info.decimals) });
    return this.store.tokenWatch(chain, token);
  };

  /* ---------- sending ---------- */
  /** Sends an alert as its kind is set in /alerts, waiting out Telegram's rate limit. A failed one is not sent again. */
  P.sendAlert = async function (userId, kind, m) {
    if (!this.deliver || this.store.banned(userId)) return;
    for (let attempt = 0; attempt < 3; attempt++) {
      try { if (await this.deliverAs(userId, kind, m) !== 'off') await sleep(SEND_GAP_MS); return; }
      catch (e) {
        if (Number(e.code) === 429 && attempt < 2) { await sleep(Math.min(60, Number(e.retryAfter) || 5) * 1000); continue; }
        this.log({ event: 'bot_alert_not_sent', kind, code: String(e.code ?? e.name ?? 'Error').slice(0, 40) }); return;
      }
    }
  };
  P.alertButtons = function (chain, token) { return [[{ label: 'Token', data: `xt:${chain}:${token}`, icon: 'refresh' }, { label: 'My alerts', data: 'alerts', icon: 'bell' }], [{ label: 'Home', data: 'menu', icon: 'home' }]]; };

  /* ---------- the pass ---------- */
  P.watchTick = async function () {
    if (this.watchTicking || !this.deliver) return;
    this.watchTicking = true;
    try {
      const modes = new Map(), wants = (userId, kind) => { const k = `${userId}|${kind}`; if (!modes.has(k)) modes.set(k, this.messageMode(userId, kind) !== 'off'); return modes.get(k); };
      const alerts = this.store.tokenAlerts(), positions = this.openPositions().filter(p => p.userId.startsWith('tg:') && (p.chain === SOLANA || this.netByKey(p.chain)));
      const tokens = new Map();
      for (const x of alerts) { const token = tokenKey(x.chain, x.token); tokens.set(`${x.chain}|${token}`, { chain: x.chain, token }); }
      for (const p of positions) if (['milestones', 'dexpaid', 'migration'].some(k => wants(p.userId, k))) tokens.set(`${p.chain}|${p.token}`, { chain: p.chain, token: p.token });
      const since = Number(this.store.metaOnce('milestones_since', this.now()));
      if (!tokens.size) return;
      const levels = new Set(alerts.filter(a => a.kind === 'mc' || a.kind === 'move').map(a => `${a.chain}|${tokenKey(a.chain, a.token)}`));
      await this.checkSupply([...tokens].filter(([k]) => levels.has(k)));
      const rows = await this.watchRows([...tokens.values()]), budget = { meta: META_PER_PASS, codex: CODEX_PER_PASS };
      const step = async (name, run) => { try { await run(); } catch (e) { this.log({ event: 'bot_watch_failed', step: name, code: String(e.code ?? e.name ?? 'Error').slice(0, 40) }); } };
      for (const a of alerts) if (a.kind === 'mc' || a.kind === 'move') await step('price', () => this.priceAlert(a, rows.get(`${a.chain}|${tokenKey(a.chain, a.token)}`)));
      for (const p of positions) await step('milestone', () => this.positionMilestone(p, rows.get(`${p.chain}|${p.token}`), { since, on: wants(p.userId, 'milestones'), budget }));
      // DEX paid and migration, for the tokens someone holds or watches.
      const wanted = (kind, key) => new Set([...alerts.filter(a => a.kind === key).map(a => `${a.chain}|${tokenKey(a.chain, a.token)}`), ...positions.filter(p => wants(p.userId, kind)).map(p => `${p.chain}|${p.token}`)]);
      const paid = wanted('dexpaid', 'paid'), mig = wanted('migration', 'mig');
      for (const k of mig) await step('migration', async () => { const x = tokens.get(k); if (x && await this.checkMigration(x.chain, x.token, rows.get(k), budget)) await this.tellNews('migration', 'mig', x, rows.get(k)); });
      const due = [...paid].map(k => ({ k, x: tokens.get(k) })).filter(({ x }) => x && DEX_CHAINS[x.chain]).map(e => ({ ...e, s: this.store.tokenWatch(e.x.chain, e.x.token) }))
        .filter(e => e.s.paid !== 1 && (e.s.paid_at ?? 0) + PAID_EVERY_MS <= this.now()).sort((a, b) => (a.s.paid_at ?? 0) - (b.s.paid_at ?? 0)).slice(0, PAID_PER_PASS);
      for (const { k, x } of due) await step('paid', async () => { if (await this.checkPaid(x.chain, x.token)) await this.tellNews('dexpaid', 'paid', x, rows.get(k)); });
    } finally { this.watchTicking = false; }
  };

  /** A market cap or price alert: fires once, when the token is at or past the level. */
  P.priceAlert = async function (a, row, checked = false) {
    if (!row) return;
    // Set before 30 Dec 2026, at DexScreener's market cap: the level stays as chosen, what it was set at is counted again.
    if (row.counted && !a.counted && Number(a.ref_price) > 0) { a = { ...a, counted: 1, ref_value: String(Number(a.ref_price) * row.mcap / row.priceUsd) }; this.store.recountAlert(a.id, a.ref_value); }
    const ref = Number(a.kind === 'mc' ? a.ref_value : a.ref_price), value = a.kind === 'mc' ? row.mcap : row.priceUsd; if (!(value > 0) || !(ref > 0)) return;
    const level = a.kind === 'mc' ? Number(a.target) : ref * (1 + a.bps / 10000), up = level > ref;
    if (up ? value < level : value > level) return;
    if (!checked) return this.priceAlert(a, await this.sureRow(a.chain, tokenKey(a.chain, a.token), row), true);
    if (!this.store.setAlertState(a.id, 'active', 'done')) return;
    const move = (value / ref - 1) * 100, was = Number(a.ref_value) > 0 ? `It was **${shortUsd(a.ref_value)}** when you set this.` : null;
    await this.sendAlert(a.user_id, 'price', { text: [`{e:${up ? 'up' : 'down'}} **${this.tickerLink(a.user_id, a.chain, a.token, a.card.symbol)} ${a.kind === 'mc' ? `${up ? 'reached' : 'fell to'} your ${shortUsd(level)} market cap alert` : `is ${up ? 'up' : 'down'} ${+Math.abs(move).toFixed(1)}% since you set your alert`}** (${this.chainName(a.chain)})`,
      ...(row.mcap > 0 ? [`{e:mcap} MC now: **${shortUsd(row.mcap)}**`] : []), ...(was ? [was] : [])].join('\n'), buttons: this.alertButtons(a.chain, a.token) });
    this.store.audit(a.user_id, 'alert_fired', { id: a.id });
  };

  /** A position's milestone: the price over the average entry. Only the highest new one is told. */
  P.positionMilestone = async function (p, row, { since, on, budget, checked = false }) {
    if (!(row?.priceUsd > 0)) return;
    const opened = Number(p.trades[0].id), kept = this.store.milestone(p.userId, p.chain, p.token), told = kept?.opened === opened ? kept.level : 0;
    const meta = await this.watchMeta(p.chain, p.token, budget); if (!meta) return;
    const nat = this.nativeOf(p.chain), nativeUsd = await this.nativeUsd(p.chain).catch(() => null);
    const at = held => positionOf(p.trades, { held, decimals: meta.decimals, nativeDecimals: nat.decimals, priceUsd: row.priceUsd, nativeUsd, mcap: row.mcap ?? null });
    const entry = at(1n)?.usd?.entry; if (!(entry > 0)) return;
    const level = milestoneAt(row.priceUsd / entry), keep = v => this.store.setMilestone(p.userId, p.chain, p.token, opened, v);
    if (level > told && !checked) return this.positionMilestone(p, await this.sureRow(p.chain, p.token, row), { since, on, budget, checked: true });
    // Positions from before this feature start at the level they are on: a first pass must not message everyone at once.
    if (!kept && Number(p.trades[0].at) < since) return keep(level);
    if (level <= told) return undefined;
    if (!on) return keep(level);
    const held = await this.heldAll(p.userId, p.chain, p.token);
    if (held == null) return undefined;             // a wallet did not answer: the next pass tries again
    keep(level);
    if (held <= 0n) return undefined;               // bought here and moved out
    await this.sendAlert(p.userId, 'milestones', { text: [`{e:trophy} **Your ${this.tickerLink(p.userId, p.chain, p.token, row.symbol || meta.symbol)} position is at ${milestoneText(level)}** (${this.chainName(p.chain)})`, ...holdingLines(at(held), nat.symbol).map(l => l.trim())].join('\n'), buttons: this.alertButtons(p.chain, p.token) });
    return undefined;
  };

  /** Asks whether a token's DEX profile is paid and keeps the answer; true when that is new. */
  P.checkPaid = async function (chain, token) {
    const was = this.store.tokenWatch(chain, token); if (was.paid === 1) return false;
    const now = this.now(), paid = await Promise.resolve(this.anyTools().dexPaid?.(token, { chain, fetchImpl: this.fetchImpl })).catch(() => null);
    // Two checks can overlap (a pass and an alert screen): only the first to see it is told as new.
    if (this.store.tokenWatch(chain, token).paid === 1) return false;
    this.store.setTokenWatch(chain, token, { paid_at: now, ...(paid === true ? { paid: 1 } : paid === false ? { paid: 0, paid_no_at: now } : {}) });
    return paid === true;
  };
  /** Keeps whether a token is still on its launchpad's curve, from its market row; true when it has just migrated. */
  P.checkMigration = async function (chain, token, row, budget) {
    const s = this.store.tokenWatch(chain, token), now = this.now(); if (s.mig === 1) return false;
    const set = x => this.store.setTokenWatch(chain, token, x);
    const notYet = x => { if (s.mig !== 0 || (s.mig_no_at ?? 0) + 5 * MIN <= now || x) set({ mig: 0, mig_no_at: now, ...x }); return false; };
    const done = () => { if (this.store.tokenWatch(chain, token).mig === 1) return false; set({ mig: 1, mig_at: now }); return s.mig === 0; };
    // Elpida's own tokens: the launch's own state, from Elpida's index.
    const own = (await this.market?.rows().catch(() => []) ?? []).find(r => r.chain === chain && tokenKey(chain, r.address) === token);
    if (own && typeof own.graduated === 'boolean') return own.graduated ? done() : notYet(s.launchpad === 'Elpida' ? null : { launchpad: 'Elpida' });
    const curve = curveOf(row?.dexId);
    if (curve) return notYet(s.curve === curve ? null : { curve, launchpad: venueOf(curve)?.name ?? null });
    if (!row) return false;
    const moved = s.mig === 0 && !!s.curve && !!row.dexId;
    const every = moved ? 2 * MIN : s.mig === 0 ? CODEX_EVERY_MS : CODEX_UNKNOWN_MS;
    if ((s.mig_at ?? 0) + every > now) return false;
    if (this.codexKey && budget.codex-- <= 0) return false;
    const lp = this.codexKey ? await Promise.resolve(this.anyTools().launchpad?.(token, { chain, apiKey: this.codexKey, fetchImpl: this.fetchImpl })).catch(() => null) : null;
    if (lp?.migrated) return done();
    if (lp) { set({ mig_at: now }); return notYet({ launchpad: venueOf(lp.name)?.name ?? lp.name }); }
    if (moved && CURVES[s.curve].some(d => plain(row.dexId).startsWith(d))) return done();
    set({ mig_at: now });
    return false;
  };
  /** Tells everyone who set this alert or holds the token, once each. */
  P.tellNews = async function (kind, key, { chain, token }, row) {
    if (row) row = await this.sureRow(chain, token, row);
    const s = this.store.tokenWatch(chain, token), seen = key === 'paid' ? s.paid_no_at : s.mig_no_at, users = new Map();
    for (const a of this.store.tokenAlerts()) if (a.kind === key && a.chain === chain && tokenKey(chain, a.token) === token && this.store.setAlertState(a.id, 'active', 'done')) users.set(a.user_id, a.card.symbol);
    const asked = new Set(users.keys());
    // Holders: only when it was seen as not yet while they held it, so an old payment is never told as new.
    if (seen != null) for (const p of this.openPositions()) if (p.chain === chain && p.token === token && p.userId.startsWith('tg:') && Number(p.trades[0].at) <= Number(seen) + NEWS_MS && !users.has(p.userId)) users.set(p.userId, null);
    // Every reader is on Telegram (alertRoom, and the holders above).
    const ticker = this.tickerLink('tg:', chain, token, row?.symbol || s.symbol || [...users.values()].find(Boolean) || 'token'), to = venueOf(row?.dexId)?.name, from = s.launchpad;
    const head = key === 'paid' ? `{e:yes} **${ticker}: DEX paid** (${this.chainName(chain)})` : from === 'Elpida' ? `{e:graduated} **${ticker} graduated** on Elpida (${this.chainName(chain)})` : `{e:graduated} **${ticker} migrated**${from && to && from !== to ? ` from ${esc(from)} to ${esc(to)}` : from ? ` from ${esc(from)}` : ''} (${this.chainName(chain)})`;
    const m = { text: [head, ...(row?.mcap > 0 ? [`{e:mcap} MC now: **${shortUsd(row.mcap)}**`] : [])].join('\n'), buttons: this.alertButtons(chain, token) };
    for (const userId of users.keys()) {
      if (this.messageMode(userId, kind) === 'off') continue;
      if (!asked.has(userId)) { const held = await this.heldAll(userId, chain, token).catch(() => null); if (held === 0n) continue; }
      await this.sendAlert(userId, kind, m);
    }
    this.log({ event: 'bot_token_news', kind, chain, token, told: users.size });
  };
}
