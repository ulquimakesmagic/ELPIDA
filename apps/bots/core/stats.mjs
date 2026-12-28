// Trading stats and the people you referred (Malik, 22 Dec 2026: "you should be able to see list of people you referred
// with their volume stats ... paginated and each user should also be able to see stats like total volume and 24hr, 7d,
// 30d or lifetime pnl/volume with amount of buys and sells txn ... like the pnl card but as a stats card").
// - Volume is the dollar value of each trade when it ran (bot_trades.usd); trades with no known dollar value still
//   count as buys and sells, and the screen says how many had no price.
// - PnL is realized: each sale against the average cost of what was bought before it, per token. What is still held
//   is not counted, so a window with only buys shows no PnL rather than a loss.
import { formatUsd, statsOps } from '../../web/pnl-scene.mjs';

export const STATS_WINDOWS = Object.freeze([
  { key: '24h', label: '24H', ms: 86_400_000 }, { key: '7d', label: '7D', ms: 7 * 86_400_000 },
  { key: '30d', label: '30D', ms: 30 * 86_400_000 }, { key: 'all', label: 'LIFETIME', ms: null }]);
export const REFERRALS_PER_PAGE = 10;
const esc = s => String(s ?? '').replace(/[*`{}_]/g, '');

/**
 * Stats from a user's trades (oldest first) for the window starting at `since`: buys, sells, volume and realized PnL in
 * dollars. Cost basis runs over the whole history, so a sale in the window is set against buys made before it.
 */
export function tradeStats(trades, since = 0) {
  const book = new Map(), out = { buys: 0, sells: 0, volumeUsd: 0, pnlUsd: 0, priced: 0, unpriced: 0, realized: 0 };
  for (const t of trades) {
    const key = `${t.network}:${t.token}`, pos = book.get(key) ?? { held: 0n, cost: 0, known: true };
    const tokens = BigInt(t.tokens ?? 0), usd = t.usd == null ? null : Number(t.usd), inWindow = Number(t.at) >= since;
    if (t.side === 'buy') {
      pos.held += tokens;
      if (usd == null) pos.known = false; else pos.cost += usd;
      if (inWindow) { out.buys++; if (usd == null) out.unpriced++; else { out.volumeUsd += usd; out.priced++; } }
    } else {
      // The share of the position sold, at its average cost.
      const share = pos.held > 0n ? Number(tokens * 1_000_000n / pos.held) / 1_000_000 : 0, basis = pos.cost * Math.min(1, share);
      if (inWindow) {
        out.sells++;
        if (usd == null) out.unpriced++; else { out.volumeUsd += usd; out.priced++; if (pos.known && pos.held > 0n) { out.pnlUsd += usd - basis; out.realized++; } }
      }
      pos.held = pos.held > tokens ? pos.held - tokens : 0n; pos.cost -= basis; if (pos.held === 0n) { pos.cost = 0; pos.known = true; }
    }
    book.set(key, pos);
  }
  out.pnlUsd = out.realized ? Math.round(out.pnlUsd * 100) / 100 : null;
  out.volumeUsd = Math.round(out.volumeUsd * 100) / 100;
  return out;
}

export function installStats(Engine) {
  const P = Engine.prototype;
  const windowOf = key => STATS_WINDOWS.find(w => w.key === key) ?? STATS_WINDOWS[3];
  P.statsFor = function (userId, key) {
    const w = windowOf(key);
    return { window: w, ...tradeStats(this.store.allTrades(userId), w.ms == null ? 0 : this.now() - w.ms) };
  };
  const windowRow = (pick, prefix) => STATS_WINDOWS.map(w => ({ label: w.key === 'all' ? 'All' : w.label, data: `${prefix}:${w.key}`, ...(w.key === pick.key ? { style: 'primary' } : {}) }));
  const longName = w => (w.ms == null ? 'all time' : `the last ${w.key === '24h' ? '24 hours' : w.key === '7d' ? '7 days' : '30 days'}`);
  /**
   * /stats: one window at a time, one figure to a line, and a button for each window (Malik, 26 Dec 2026: "fix stats
   * menu with proper formatting ... it should show either 24h, 7d, 30d, all").
   */
  /** The payouts part of /stats for one window: how many, their dollar value, by kind, and the last one. */
  P.payoutStatLines = function (userId, pick) {
    const p = this.store.payoutStats(userId, pick.ms == null ? 0 : this.now() - pick.ms);
    if (!p.count && !p.last) return [];
    const names = { airdrop: 'trader airdrop', holder: 'holder rewards', token: 'token rewards', creator: 'creator fees', rewards: 'rewards' };
    const lines = [`{e:gift} Payouts received: **${p.count}** worth **${formatUsd(p.usd)}**${p.unpriced ? ` (${p.unpriced} with no dollar price)` : ''}`];
    if (p.byKind.length > 1) lines.push(p.byKind.map(k => `${names[k.kind] ?? k.kind} ${k.n}`).join(' · '));
    if (p.last) lines.push(`Last: ${names[p.last.kind] ?? p.last.kind}, ${this.chainName(p.last.chain)}, ${new Date(p.last.at).toISOString().slice(0, 10)}`);
    return [...lines, ''];
  };
  P.showStats = async function (userId, io, key = 'all') {
    const pick = windowOf(key), s = this.statsFor(userId, pick.key);
    const n = (v, one) => `**${v}** ${one}${v === 1 ? '' : 's'}`;
    const text = [`{e:chart} **Your trading stats: ${longName(pick)}**`, '',
      `{e:volume} Volume: **${formatUsd(s.volumeUsd)}**`,
      `{e:buy} Buys: ${n(s.buys, 'trade')}`,
      `{e:sell} Sells: ${n(s.sells, 'trade')}`,
      `{e:pnl} Realized PnL: **${s.pnlUsd == null ? 'none yet' : formatUsd(s.pnlUsd, true)}**`, '',
      // Payouts (Malik, 28 Dec 2026: "payout stats should also show in stats"): airdrops, holder rewards, creator fees.
      ...this.payoutStatLines(userId, pick),
      ...(s.unpriced ? [`{e:info} ${s.unpriced} trade${s.unpriced === 1 ? '' : 's'} had no dollar price and ${s.unpriced === 1 ? 'is' : 'are'} left out of volume and PnL.`] : []),
      '{e:info} PnL counts what you sold against what you paid. Tokens you still hold are not counted.'].join('\n');
    return io.send({ text, buttons: [windowRow(pick, 'stt'),
      [{ label: 'Stats card', data: `stc:${pick.key}`, icon: 'pnl', style: 'success' }, { label: 'Rewards', data: 'rw', icon: 'gem' }]] });
  };
  /**
   * The stats card as a 4K picture in the user's PnL card look, with their profile photo beside their @username, and a
   * button for each window that redraws the same picture (Malik, 26 Dec 2026: "users pfp should show by their username").
   * A window with no trades still draws, with its zeros.
   */
  P.sendStatsCard = async function (userId, io, key, event = {}, { replace = false } = {}) {
    const st = this.statsFor(userId, key), look = this.pnlLook(userId);
    const user = event.account && String(event.account).startsWith('@') ? event.account : this.store.username(userId) ? `@${this.store.username(userId)}` : null;
    const card = { window: st.window.ms == null ? 'ALL TIME' : st.window.label, pnlUsd: st.pnlUsd, volumeUsd: st.volumeUsd, buys: st.buys, sells: st.sells, user, date: new Date(this.now()).toISOString().slice(0, 10) };
    const [avatar, backdrop] = await Promise.all([user && look.name !== false ? this.avatarOf?.(userId).catch(() => null) : null, this.pnlBackdrop?.(userId).catch(() => null)]);
    const options = { scene: statsOps, format: 'jpeg', images: avatar ? { user: avatar } : {}, ...(backdrop ? { backdrop } : {}) };
    const bytes = this.drawCard ? await this.drawCard(card, look, options) : await this.pnl().renderCard(card, look, options);
    return io.sendMedia({ kind: 'photo', bytes, filename: 'elpida-stats.jpg', type: 'image/jpeg', replace,
      caption: `{e:chart} Trading stats, ${longName(st.window)}: ${formatUsd(st.volumeUsd)} volume, ${st.buys} buy${st.buys === 1 ? '' : 's'}, ${st.sells} sell${st.sells === 1 ? '' : 's'}`,
      buttons: [windowRow(st.window, 'stc').map(b => ({ ...b, data: `${b.data}:c` })), [{ label: 'Stats', data: `stt:${st.window.key}`, icon: 'chart' }, { label: 'Home', data: 'menu', icon: 'home' }]] });
  };
  P.statsButton = async function (key, arg, event, io) {
    if (key === 'stt') return this.showStats(event.userId, io, arg);
    // A window button on the card itself (…:c) swaps the picture in place.
    if (key === 'stc') { const [w, on] = String(arg ?? '').split(':'); return this.sendStatsCard(event.userId, io, w, event, { replace: on === 'c' }); }
    if (key === 'rwl') return this.showReferrals(event.userId, io, Number(arg) || 0);
    return undefined;
  };

  /** The people a user referred, ten to a page, with their volume. */
  P.showReferrals = async function (userId, io, page = 0) {
    const total = this.store.referralCount(userId), pages = Math.max(1, Math.ceil(total / REFERRALS_PER_PAGE)), p = Math.min(Math.max(0, page), pages - 1);
    const rows = this.store.referrals(userId, { limit: REFERRALS_PER_PAGE, offset: p * REFERRALS_PER_PAGE });
    const month = this.now() - 30 * 86_400_000;
    const name = r => (r.username ? `@${esc(r.username)}` : `user …${String(r.userId).slice(-4)}`);
    const lines = rows.map((r, i) => `${p * REFERRALS_PER_PAGE + i + 1}. ${name(r)}: ${formatUsd(this.store.volumeUsd(r.userId))} volume (${formatUsd(this.store.volumeUsd(r.userId, month))} in 30 days) · joined ${new Date(r.at).toISOString().slice(0, 10)}`);
    const nav = [];
    if (p > 0) nav.push({ label: 'Previous', data: `rwl:${p - 1}`, icon: 'back' });
    if (p < pages - 1) nav.push({ label: 'Next', data: `rwl:${p + 1}`, icon: 'next' });
    return io.send({ text: [`{e:user} **People you referred** (${total})`, '', ...(lines.length ? lines : ['Nobody yet. Share your link from /rewards.']), ...(pages > 1 ? ['', `Page ${p + 1} of ${pages}`] : [])].join('\n'),
      buttons: [...(nav.length ? [nav] : []), [{ label: 'Rewards', data: 'rw', icon: 'gem' }, { label: 'Home', data: 'menu', icon: 'home' }]] });
  };
}
