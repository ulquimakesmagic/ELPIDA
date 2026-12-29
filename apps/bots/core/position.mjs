// The position on a token card and its live figures, and the market details beside them (Malik, 26 Dec 2026: "the
// position shows in the token card as well showing avg entry marketcap and current marketcap as well as a live pnl figure
// ... in sol/native chain value and in usd value and as long as the position is maintained those values should be on the
// token card"; "dex status if paid or not paid, top 10 holders, pool tax, 24hr volume, and fees paid").
// - A position runs from the first buy here after the token was last sold out, to now. Its average entry is what those
//   buys cost over the tokens they bought. Entry market cap is that price times today's supply.
// - Tokens that came in or went out by transfer have no cost here, so they are left out of the profit.
// - Live: every card is edited every LIVE_EVERY_MS for LIVE_FOR_MS after it was opened (Malik, 26 Dec 2026: "the
//   trade/token card should auto refresh every 15 seconds (in the first 2 hours of it being pasted)"), each card on its
//   own message, a user's last MAX_LIVE_PER_USER at most. A pass reads the market (shared per token) and the wallets only
//   when a trade was made since the last pass.
import { SolanaTokenMover, TOKEN_PROGRAM } from './token-movers.mjs';
import { pricesApart } from './any-token.mjs';
import { marketCap } from './market.mjs';
import { carryUnit } from './numbers.mjs';

const SOLANA = 'solana';
export const LIVE_EVERY_MS = 15_000, LIVE_FOR_MS = 2 * 60 * 60_000, MAX_LIVE = 300, MAX_LIVE_PER_USER = 5, DETAILS_WAIT_MS = 2_500, IMPACT_LIVE_MS = 5 * 60_000;
const DETAILS_MS = 2 * 60_000, READ_MS = 4_000;
const units = (v, d) => Number(BigInt(v)) / 10 ** Number(d);
const esc = s => String(s ?? '').replace(/[*`{}]/g, '');
const within = (p, ms, late = null) => Promise.race([Promise.resolve(p).catch(() => late), new Promise(r => { const t = setTimeout(() => r(late), ms); t.unref?.(); })]);

/** The trades since the token was last sold out (a remainder of 1% or less, from rounded quotes, counts as sold out). */
export function openTrades(trades) {
  let from = 0, bought = 0n, held = 0n;
  trades.forEach((t, i) => {
    if (t.side === 'buy') { held += BigInt(t.tokens); bought += BigInt(t.tokens); }
    else { held -= BigInt(t.tokens); if (held * 100n <= bought) { from = i + 1; held = 0n; bought = 0n; } }
  });
  return trades.slice(from);
}
/**
 * The open position in `held` base units, or null when there is none bought here. priceUsd and priceNative: one token now.
 * Cash trades have no amount in the network's coin, so with one of those the coin figure is the dollar one converted.
 */
export function positionOf(trades, { held, decimals, nativeDecimals, priceUsd = null, priceNative = null, nativeUsd = null, mcap = null }) {
  const open = openTrades(trades), buys = open.filter(t => t.side === 'buy');
  if (!buys.length || BigInt(held) <= 0n) return null;
  priceNative ??= priceUsd != null && nativeUsd ? priceUsd / nativeUsd : null;
  priceUsd ??= priceNative != null && nativeUsd ? priceNative * nativeUsd : null;
  const usdOf = t => (t.usd != null ? Number(t.usd) : BigInt(t.native) > 0n && nativeUsd ? units(t.native, nativeDecimals) * nativeUsd : null);
  const nativeOf = t => (BigInt(t.native) > 0n ? units(t.native, nativeDecimals) : null);
  const bought = buys.reduce((a, t) => a + units(t.tokens, decimals), 0), sells = open.filter(t => t.side === 'sell'), sold = sells.reduce((a, t) => a + units(t.tokens, decimals), 0);
  const have = units(held, decimals), counted = Math.min(have, Math.max(0, bought - sold));
  const side = (of, price) => {
    if (price == null || !(bought > 0) || !open.every(t => of(t) != null)) return null;
    const entry = buys.reduce((a, t) => a + of(t), 0) / bought, cost = entry * (counted + sold);
    const pnl = sells.reduce((a, t) => a + of(t), 0) + counted * price - cost;
    return { entry, pnl, pct: cost > 0 ? pnl / cost * 100 : null };
  };
  const usd = side(usdOf, priceUsd); let native = side(nativeOf, priceNative);
  if (!native && usd && nativeUsd) native = { entry: usd.entry / nativeUsd, pnl: usd.pnl / nativeUsd, pct: usd.pct };
  return { held: have, valueUsd: priceUsd == null ? null : have * priceUsd, valueNative: priceNative == null ? null : have * priceNative,
    entryMcap: usd && mcap && priceUsd ? usd.entry / priceUsd * mcap : null, mcap, usd, native };
}

const money = n => { const v = Math.abs(n); return carryUnit(v >= 1e9 ? `$${(v / 1e9).toFixed(2)}B` : v >= 1e6 ? `$${(v / 1e6).toFixed(2)}M` : v >= 1e4 ? `$${(v / 1e3).toFixed(1)}K` : v >= 1e3 ? `$${(v / 1e3).toFixed(2)}K` : `$${v.toFixed(v > 0 && v < 0.1 ? 4 : 2)}`); };
const coins = n => { const v = Math.abs(n), s = v >= 1 ? v.toFixed(4) : v.toFixed(Math.min(9, v > 0 ? 2 - Math.floor(Math.log10(v)) : 2)); return s.includes('.') ? s.replace(/\.?0+$/, '') : s; };
const signed = (n, text) => `${n < 0 ? '-' : '+'}${text}`;
/** Profit as "+0.0012 SOL (+$0.25) · +12.4%", from whichever figures are known; null with none. */
export function pnlText(p, symbol) {
  const pct = p.usd?.pct ?? p.native?.pct, main = [p.native && signed(p.native.pnl, `${coins(p.native.pnl)} ${symbol}`), p.usd && signed(p.usd.pnl, money(p.usd.pnl))].filter(Boolean);
  if (!main.length) return null;
  return `${main[0]}${main[1] ? ` (${main[1]})` : ''}${pct == null ? '' : ` · ${signed(pct, `${Math.abs(pct).toFixed(1)}%`)}`}`;
}
export const isUp = p => (p.usd ?? p.native)?.pnl >= 0;
export function positionLines(p, { symbol, native }) {
  const size = p.held >= 1000 ? Math.round(p.held).toLocaleString('en-US') : coins(p.held), pnl = pnlText(p, native);
  const worth = [p.valueNative != null && `${coins(p.valueNative)} ${native}`, p.valueUsd != null && money(p.valueUsd)].filter(Boolean);
  return ['{e:positions} **Your position**', `${size} $${esc(symbol)}${worth.length ? ` · worth ${worth[0]}${worth[1] ? ` (${worth[1]})` : ''}` : ''}`,
    // Entry and now on lines of their own (Malik, 26 Dec 2026: "the card should show average entry and current MC on
    // different lines").
    ...(p.entryMcap ? [`{e:pin} Avg entry MC: **${money(p.entryMcap)}**`] : []), ...(p.mcap ? [`{e:mcap} Current MC: **${money(p.mcap)}**`] : []),
    pnl ? `{e:${isUp(p) ? 'up' : 'down'}} PnL: **${pnl}**` : '{e:info} PnL: no price for this token right now'];
}

/** A position on /positions, under its holding line: average entry, market cap now and profit, each on its own line. */
export function holdingLines(p, native) {
  const pnl = pnlText(p, native);
  return [...(p.entryMcap ? [`  {e:pin} Avg entry MC: **${money(p.entryMcap)}**`] : []), ...(p.mcap ? [`  {e:mcap} Current MC: **${money(p.mcap)}**`] : []),
    ...(pnl ? [`  {e:${isUp(p) ? 'up' : 'down'}} PnL: **${pnl}**`] : [])];
}

const pctText = n => { const v = Number(n); return `${+v.toFixed(v >= 10 ? 1 : 2)}%`; };
/**
 * The pool tax a trade pays: the pool's fee as measured on the last day's trades plus the token's own tax, or the token's
 * tax alone, labelled as such, when the pool's fee could not be measured (a 0% token tax is not a 0% pool tax).
 */
export function taxText(x) {
  const pool = x.poolFeePct, own = side => x[`${side}Tax`] ?? x.tokenTaxPct ?? null;
  const pair = (b, s) => (b == null && s == null ? null : b === s ? pctText(b) : s == null ? `${pctText(b)} buy` : b == null ? `${pctText(s)} sell` : `${pctText(b)} buy / ${pctText(s)} sell`);
  if (pool != null) return { label: 'Pool tax', text: pair(pool + (own('buy') ?? 0), pool + (own('sell') ?? 0)) };
  const t = pair(x.buyTax ?? null, x.sellTax ?? null);
  return t && { label: 'Token tax', text: t };
}
/** 500, 1,234 (whole coins from one up); 0.42, 0.0031 below one; 0 for nothing. */
export function wholeCoins(v) {
  const n = Number(v);
  if (!Number.isFinite(n) || n <= 0) return '0';
  return n >= 1 ? Math.round(n).toLocaleString('en-US') : String(+n.toPrecision(2));
}
/** The market details a card shows, one to a line. What the data sources do not know is left out, never shown as zero. */
export function detailLines(x) {
  const tax = taxText(x);
  // Fees paid since launch (Malik, 26 Dec 2026: "in the DEX part aswell add a field fee paid"), in dollars and then the
  // network's coin in brackets (Malik: "eg $50(0.5 sol)"). The last 24 hours only when the whole history is not known.
  // The coin as a whole number (Malik, 28 Dec 2026: "500 sol instead of 500.234"); under one coin, two digits that count.
  const paid = (usd, coin) => `**${money(usd)}**${coin != null && x.nativeSymbol ? ` (${wholeCoins(coin)} ${x.nativeSymbol})` : ''}`;
  const fees = x.feesTotal != null ? `{e:fee} Fees paid: ${paid(x.feesTotal, x.feesTotalNative)}` : x.fees24 != null ? `{e:fee} Fees paid 24h: ${paid(x.fees24, x.fees24Native)}` : null;
  // Each field on a line of its own (Malik, 26 Dec 2026: "Every other field after the quote should be on a straight line").
  return [
    x.dexPaid != null && `{e:${x.dexPaid ? 'yes' : 'no'}} DEX: **${x.dexPaid ? 'PAID' : 'NOT PAID'}**`,
    fees,
    x.volume24 != null && `{e:volume} 24h vol: **${money(x.volume24)}**`,
    tax && `{e:shield} ${tax.label}: **${tax.text}**`,
    x.top10 != null && `{e:holders} Top 10: **${pctText(x.top10)}**`,
  ].filter(Boolean);
}

export function installPosition(Engine) {
  const P = Engine.prototype;
  /** What the user's wallets hold of a card's token, or null when one did not answer. `known`: balances already read, by wallet id. */
  P.heldNow = async function (userId, card, known = {}) {
    const read = this.balanceReader(card, 'sell');
    const all = await Promise.all(this.profileWallets(userId, card.chain === SOLANA ? 'solana' : 'evm').map(w => (known[w.id] != null ? BigInt(known[w.id]) : read(w))));
    return all.some(b => b == null) ? null : all.reduce((a, b) => a + b, 0n);
  };
  /**
   * A zero from a Solana read can also be a node that did not answer. Before a position bought here is dropped from the
   * card, the token account itself is read: gone or empty is zero, an error is unknown (null).
   */
  P.reallyZero = async function (userId, card) {
    const conn = this.solanaConnection?.();
    if (card.chain !== SOLANA || !conn?.getAccountInfo) return true;
    const m = new SolanaTokenMover(conn, { address: card.address, program: card.program ?? TOKEN_PROGRAM, decimals: card.decimals, symbol: card.symbol });
    const rows = await within(Promise.all(this.profileWallets(userId, 'solana').map(async w => { const a = await conn.getAccountInfo(m.ata(w.address), 'confirmed'); return a ? Buffer.from(a.data).readBigUInt64LE(64) : 0n; })), READ_MS);
    return !!rows && rows.every(v => v === 0n);
  };
  /** The user's open position in a card's token: null without one, { unknown: true } when the wallets could not be read. */
  P.positionFor = async function (userId, card, { known = {}, held = undefined } = {}) {
    const trades = this.profileTrades(userId, card.chain, card.address);
    if (!openTrades(trades).some(t => t.side === 'buy')) return null;
    if (held === undefined) held = await this.heldNow(userId, card, known);
    if (held == null) return { unknown: true };
    if (held === 0n) return (await this.reallyZero(userId, card)) ? null : { unknown: true };
    const nat = this.nativeOf(card.chain), nativeUsd = await within(this.nativeUsd(card.chain), READ_MS), d = card.dex;
    let priceNative = null;
    // No market price: what selling the holding would return now.
    if (d?.priceUsd == null) {
      const { w } = await this.holdingWallet(userId, card), q = await within(this.positionQuote(userId, card, w.id), READ_MS);
      if (q?.price) priceNative = units(q.price, nat.decimals);
    }
    const p = positionOf(trades, { held, decimals: card.decimals, nativeDecimals: nat.decimals, priceUsd: d?.priceUsd ?? null, priceNative, nativeUsd, mcap: d?.mcap ?? null });
    return p && { ...p, heldUnits: held };
  };

  /** The market row of an Elpida token from Elpida's own index, for one no data source lists yet; null otherwise. */
  P.elpidaMarket = async function (chain, address) {
    const same = a => (chain === SOLANA ? a === address : String(a).toLowerCase() === String(address).toLowerCase());
    const r = (await this.market?.rows().catch(() => []) ?? []).find(x => x.chain === chain && same(x.address)), nat = this.nativeOf(chain).symbol;
    if (!r || !(Number(r.spotPrice) > 0) || ![nat, `W${nat}`].includes(r.quoteSymbol)) return null;
    const usd = await this.nativeUsd(chain).catch(() => null); if (!usd) return null;
    const w = r.market?.['24h'], vol = (Number(w?.buyVolume) || 0) + (Number(w?.sellVolume) || 0);
    return { chain, symbol: r.symbol, name: r.name ?? '', priceUsd: Number(r.spotPrice) * usd, mcap: marketCap(r) * usd, liquidityUsd: null, volume24Usd: w ? vol * usd : null, url: null, icon: null, source: 'elpida' };
  };
  /** DEX paid, top 10 holders, taxes, volume and fees for a card, shared per token for two minutes. */
  P.detailsOf = function (card) {
    this.detailsCache ??= new Map();
    const key = `${card.chain}:${card.address}`, hit = this.detailsCache.get(key);
    if (hit && this.now() - hit.at < DETAILS_MS) return hit.wait;
    const entry = { at: this.now(), value: hit?.value ?? {}, wait: null };
    entry.wait = Promise.resolve(this.anyTools().details?.(card.address, { chain: card.chain, fetchImpl: this.fetchImpl, codexKey: this.codexKey, log: this.log })).then(v => {
      // A field the sources did not answer this time keeps its last known value.
      entry.value = { ...entry.value, ...Object.fromEntries(Object.entries(v ?? {}).filter(([, x]) => x != null)) }; return entry.value;
    }, () => entry.value);
    if (this.detailsCache.size > 500) this.detailsCache.clear();
    this.detailsCache.set(key, entry);
    return entry.wait;
  };
  /** The details known now, with what the card itself says: an Elpida token's own fee, a Solana mint's transfer fee. */
  P.detailsNow = function (card) {
    const x = this.detailsCache?.get(`${card.chain}:${card.address}`)?.value ?? {}, own = card.elpida?.feeBps != null ? card.elpida.feeBps / 100 : null;
    const mint = card.chain !== SOLANA ? null : card.taxBps != null ? card.taxBps / 100 : card.program === TOKEN_PROGRAM ? 0 : null;
    // An Elpida curve's fee is the pool's own fee, known exactly; a Solana mint's transfer fee is the token's own tax.
    return { ...x, nativeSymbol: this.nativeOf(card.chain)?.symbol ?? null, volume24: x.volume24 ?? card.dex?.volume24Usd ?? null, ...(own != null ? { poolFeePct: own, buyTax: 0, sellTax: 0 } : mint != null ? { buyTax: mint, sellTax: mint } : {}) };
  };

  /**
   * Keeps a card up to date: edits its message on a timer until LIVE_FOR_MS after the card was opened. Telegram only.
   * At most MAX_LIVE_PER_USER cards per user and MAX_LIVE in all (about 20 edits a second, under Telegram's limit); the
   * oldest stops first.
   */
  P.goLive = function (userId, io, state) {
    this.liveCards ??= new Map();
    const at = io.screenId?.(), card = this.cardOf(userId, state.id);
    if (!io.live || at == null || !(card.openedAt + LIVE_FOR_MS > this.now())) return;
    const key = `${userId}:${at}`, old = this.liveCards.get(key); if (old) this.dropLive(old);
    const mine = [...this.liveCards.values()].filter(j => j.userId === userId);
    while (mine.length >= MAX_LIVE_PER_USER) this.dropLive(mine.shift());
    while (this.liveCards.size >= MAX_LIVE) this.dropLive(this.liveCards.values().next().value);
    const job = { ...state, key, at, userId, io, until: card.openedAt + LIVE_FOR_MS, trades: this.profileTrades(userId, card.chain, card.address).length, stopped: false, paused: false, editing: null, timer: null };
    this.liveCards.set(key, job);
    const next = () => { job.timer = setTimeout(() => this.liveTick(job).catch(() => true).then(on => { if (on && !job.stopped) next(); else this.dropLive(job); }), LIVE_EVERY_MS); job.timer.unref?.(); };
    next();
  };
  P.dropLive = function (job) { if (!job) return; job.stopped = true; clearTimeout(job.timer); if (this.liveCards?.get(job.key) === job) this.liveCards.delete(job.key); };
  /** The live jobs of a user, or of one of their messages. */
  P.liveJobs = function (userId, at = null) { return [...(this.liveCards?.values() ?? [])].filter(j => j.userId === userId && (at == null || j.at === at)); };
  /** Stops a user's live cards (all, or one message's), after an edit on its way lands. */
  P.stopLive = async function (userId, at = null) {
    const jobs = this.liveJobs(userId, at); jobs.forEach(j => this.dropLive(j));
    await Promise.all(jobs.map(j => j.editing && within(j.editing, 2_000)));
  };
  /**
   * Holds the live updates of the message a button was pressed on while that button runs, so an update cannot land over
   * its result (a Refresh's own edit); the returned function lets them go on. A Refresh starts a new job of its own.
   */
  P.holdLive = async function (userId, at) {
    const jobs = at == null ? [] : this.liveJobs(userId, at); jobs.forEach(j => { j.paused = true; });
    await Promise.all(jobs.map(j => j.editing && within(j.editing, 2_000)));
    return () => jobs.forEach(j => { j.paused = false; });
  };
  /** One update of a live card; false when it should stop. */
  P.liveTick = async function (job) {
    if (!job || job.stopped) return false;
    if (job.paused) return true;
    const card = this.cardOf(job.userId, job.id), row = await within(this.livePrice(card), READ_MS), last = this.now() + LIVE_EVERY_MS > job.until;
    const now = row ? { ...card, dex: { ...card.dex, ...row } } : card;
    if (row) this.saveCardAs(job.userId, job.id, now);
    this.impactOf?.(card, IMPACT_LIVE_MS).catch(() => {});   // the next update shows it
    // The wallets are read again only after a trade in this token (a buy from the card shows its position on it).
    const trades = this.profileTrades(job.userId, card.chain, card.address).length;
    if (trades !== job.trades) { job.trades = trades; job.held = undefined; job.balances = await within(this.cardBalances(job.userId, now), READ_MS, job.balances); }
    const position = await this.positionFor(job.userId, now, { held: job.held }).catch(() => ({ unknown: true }));
    if (position && !position.unknown) job.held = position.heldUnits;
    if (job.stopped || job.paused) return !job.stopped;
    job.editing = job.io.live(this.cardMessage(job.userId, job.id, now, { ...job.balances, position }), job.at);
    const ok = await job.editing; job.editing = null;
    return ok !== false && !last && !job.stopped;
  };
  /** A cheap price for live updates: DexScreener alone (Codex is counted per request), the market cap moved with it. */
  P.livePrice = async function (card) {
    this.liveCache ??= new Map();
    const key = `${card.chain}:${card.address}`, hit = this.liveCache.get(key);
    if (hit && this.now() - hit.at < LIVE_EVERY_MS / 2) return hit.row;
    const row = (async () => {
      const quick = this.anyTools().price, r = quick ? (await quick(card.address, { fetchImpl: this.fetchImpl })).find(d => d.chain === card.chain) : null, was = card.dex?.priceUsd;
      // A sudden jump is checked against every source before it is shown.
      const all = !r?.priceUsd || pricesApart(r.priceUsd, was) ? await this.marketOf(card) : null, full = all?.priceUsd ? all : r; if (!full?.priceUsd) return null;
      const mcap = full === r && was && card.dex?.mcap ? card.dex.mcap * r.priceUsd / was : full.mcap;
      return { priceUsd: full.priceUsd, mcap };
    })().catch(() => null);
    if (this.liveCache.size > 500) this.liveCache.clear();
    this.liveCache.set(key, { at: this.now(), row });
    return row;
  };
}
