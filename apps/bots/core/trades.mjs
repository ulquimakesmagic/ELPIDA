// Past trades and positions (Malik, 26 Dec 2026: "make a /trades menu command which shows all past trades/ positions
// previously taken by user and menu should be Able to show pnl of past positions aswell"), and the PnL card shown by
// itself once a position is fully sold ("when a position is fully closed/sold out then the pnl menu automatically comes
// ... not for a small or little sell but only when position is fully closed").
// - A position runs from a buy made when nothing was held here to the sell that takes it to 1% or less of what it bought
//   (rounded quotes leave dust), as on the token card. Tokens received or sent by transfer are not in it.
// - Its figures are what went in and came back, in the network's coin and in dollars where every trade has them.
import { chainIcon } from './icons.mjs';
import { openTrades } from './position.mjs';
import { solanaTokenInfo } from './token-movers.mjs';
import { carryUnit } from './numbers.mjs';

export const TRADES_PER_PAGE = 6;
const esc = s => String(s ?? '').replace(/[*`{}]/g, '');
const units = (v, d) => Number(BigInt(v ?? 0)) / 10 ** Number(d);

/** A token's trades split into positions, oldest first: [{ trades, closed, from, to }]. */
export function positionsOf(trades) {
  const out = []; let cur = null, bought = 0n, held = 0n;
  for (const t of trades) {
    if (t.side === 'buy') {
      if (!cur) { cur = { trades: [] }; bought = 0n; held = 0n; }
      held += BigInt(t.tokens); bought += BigInt(t.tokens); cur.trades.push(t);
    } else if (cur) {
      held -= BigInt(t.tokens); cur.trades.push(t);
      if (held * 100n <= bought) { out.push({ ...cur, closed: true }); cur = null; }
    }
  }
  if (cur) out.push({ ...cur, closed: false });
  return out.map(p => ({ ...p, from: p.trades[0].at, to: p.trades.at(-1).at }));
}
/** In and out, in the coin (null with a cash trade) and in dollars (null when a trade has no dollar value). */
export function figuresOf(pos, nativeDecimals) {
  const sum = (side, f) => pos.trades.filter(t => t.side === side).reduce((a, t) => (a == null || f(t) == null ? null : a + f(t)), 0);
  const coin = t => (BigInt(t.native ?? 0) > 0n ? units(t.native, nativeDecimals) : null), usd = t => (t.usd == null ? null : Number(t.usd));
  const side = f => { const i = sum('buy', f), o = sum('sell', f); return i == null || o == null || !(i > 0) ? null : { in: i, out: o, pnl: o - i, pct: (o - i) / i * 100 }; };
  return { native: side(coin), usd: side(usd) };
}
/** True when the user's latest trade in this token closed a position. */
export function justClosed(trades) {
  return trades.length > 0 && trades.at(-1).side === 'sell' && !openTrades(trades).some(t => t.side === 'buy') && positionsOf(trades).at(-1)?.closed === true;
}

const money = n => { const v = Math.abs(n); return carryUnit(v >= 1e6 ? `$${(v / 1e6).toFixed(2)}M` : v >= 1e4 ? `$${(v / 1e3).toFixed(1)}K` : v >= 1e3 ? `$${(v / 1e3).toFixed(2)}K` : `$${v.toFixed(v > 0 && v < 0.1 ? 4 : 2)}`); };
const coins = n => { const v = Math.abs(n), s = v >= 1 ? v.toFixed(4) : v.toFixed(Math.min(9, v > 0 ? 2 - Math.floor(Math.log10(v)) : 2)); return s.includes('.') ? s.replace(/\.?0+$/, '') : s; };
const signed = (n, t) => `${n < 0 ? '-' : '+'}${t}`;
const day = ms => new Date(ms).toUTCString().slice(5, 11).replace(/^0/, '');

export function installTrades(Engine) {
  const P = Engine.prototype;

  /** A card for a token the user traded, without reading balances: its ticker from the market, else from the chain. */
  P.tradeCard = async function (network, token) {
    let card;
    if (network === 'solana') {
      const info = await solanaTokenInfo(this.solanaConnection(), token, await this.tokenNames('solana').catch(() => ({})));
      card = { chain: 'solana', address: info.address, symbol: info.symbol, name: '', decimals: info.decimals, program: info.program, taxBps: info.taxBps ?? null, elpida: null, dex: null };
    } else {
      const net = this.netByKey(network); if (!net) return null;
      const provider = this.providerFor(net), elpida = this.canTrade(net.key) ? await this.tools().findToken(net, provider, token).catch(() => null) : null;
      const info = elpida ? { address: elpida.address, symbol: elpida.symbol, name: elpida.name, decimals: 18 } : await this.anyTools().evmToken(provider, token).catch(() => null);
      if (!info) return null;
      card = { chain: net.key, address: info.address, symbol: info.symbol, name: info.name ?? '', decimals: info.decimals, program: null, taxBps: null, elpida: elpida ? { feeBps: elpida.feeBps, native: elpida.native } : null, dex: null };
    }
    const dex = await this.marketOf(card);
    return { ...card, symbol: dex?.symbol || card.symbol, name: dex?.name || card.name, dex };
  };

  /** /trades: every position taken here, newest first, with what it made or lost; a button opens its PnL card. */
  P.showTrades = async function (userId, io, page = 0) {
    const all = [];
    for (const k of this.store.tradedTokens(userId)) {
      const trades = this.profileTrades(userId, k.network, k.token);
      for (const p of positionsOf(trades)) all.push({ ...p, network: k.network, token: k.token });
    }
    if (!all.length) return io.send({ text: 'You have no trades here yet. Paste a token address to open its card and buy.', buttons: [[{ label: 'Buy', data: 'go:buy', icon: 'buy', style: 'success' }, { label: 'Home', data: 'menu', icon: 'home' }]] });
    all.sort((a, b) => b.to - a.to);
    const pages = Math.ceil(all.length / TRADES_PER_PAGE), n = Math.min(Math.max(0, Number(page) || 0), pages - 1), shown = all.slice(n * TRADES_PER_PAGE, (n + 1) * TRADES_PER_PAGE);
    await io.send({ text: '{e:pending} Reading your trades…', deleteAfterMs: 10_000 });
    const lines = [], open = [];
    for (const p of shown) {
      const card = await this.tradeCard(p.network, p.token).catch(() => null), nat = this.nativeOf(p.network);
      const sym = card ? this.tickerText(card.symbol) : `${p.token.slice(0, 4)}…${p.token.slice(-4)}`, f = figuresOf(p, nat.decimals), main = f.usd ?? f.native;
      const pnl = main && [f.native && signed(f.native.pnl, `${coins(f.native.pnl)} ${nat.symbol}`), f.usd && signed(f.usd.pnl, money(f.usd.pnl))].filter(Boolean);
      const amount = x => (f.usd ? money(f.usd[x]) : f.native ? `${coins(f.native[x])} ${nat.symbol}` : '?');
      lines.push(`{e:${chainIcon(p.network)}} **${esc(sym)}** · ${this.chainName(p.network)} · ${p.closed ? `closed ${day(p.to)}` : 'open'}`,
        `  Bought ${amount('in')} · ${p.closed ? 'Sold' : 'Sold so far'} ${amount('out')}`,
        ...(p.closed && pnl?.length ? [`  {e:${main.pnl >= 0 ? 'up' : 'down'}} PnL: **${pnl[0]}${pnl[1] ? ` (${pnl[1]})` : ''} · ${signed(main.pct, `${Math.abs(main.pct).toFixed(1)}%`)}**`] : p.closed ? ['  {e:info} PnL: no price for these trades'] : ['  {e:info} Still held: its live PnL is on the token card']), '');
      if (card) open.push({ label: `${p.closed ? '' : '● '}$${esc(card.symbol)}`.slice(0, 14), data: `${p.closed ? 'xp' : 'xr'}:${this.keepCard(userId, card)}`, icon: p.closed ? 'pnl' : chainIcon(p.network) });
    }
    const rows = []; for (let i = 0; i < open.length; i += 2) rows.push(open.slice(i, i + 2));
    if (pages > 1) rows.push([...(n > 0 ? [{ label: 'Newer', data: `trd:${n - 1}`, icon: 'back' }] : []), ...(n < pages - 1 ? [{ label: 'Older', data: `trd:${n + 1}`, icon: 'next' }] : [])]);
    return io.send({ text: [`{e:history} **Your trades**${pages > 1 ? ` · page ${n + 1} of ${pages}` : ''}`, '', ...lines,
      'Tap a closed trade for its PnL card, or an open one for its token card. Profit counts trades made here.'].join('\n'), buttons: rows });
  };
  P.tradesButton = async function (key, arg, event, io) { if (key === 'trd') return this.showTrades(event.userId, io, Number(arg) || 0); return undefined; };

  /**
   * After a sale: when it closed the position, the PnL card follows by itself, once. A partial sale shows nothing more.
   * Never fails the sale it follows.
   */
  P.afterSale = async function (userId, io, card) {
    try {
      if (!card || !io.sendMedia || !justClosed(this.profileTrades(userId, card.chain, card.address))) return;
      const id = this.keepCard(userId, card);
      await io.send({ text: `{e:pnl} Your ${esc(this.tickerText(card.symbol))} position is closed. Here is its PnL card.`, deleteAfterMs: 60_000 });
      await this.showPnl(userId, io, id, { platform: String(userId).startsWith('tg:') ? 'telegram' : 'discord' });
    } catch (e) { this.log?.({ event: 'bot_closed_pnl_failed', code: String(e.code ?? e.name ?? 'Error').slice(0, 40) }); }
  };
}
