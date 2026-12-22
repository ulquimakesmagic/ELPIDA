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
  /** /stats: one window on screen, buttons for the others and for the stats card. */
  P.showStats = async function (userId, io, key = 'all') {
    const all = STATS_WINDOWS.map(w => ({ w, s: tradeStats(this.store.allTrades(userId), w.ms == null ? 0 : this.now() - w.ms) }));
    const pick = windowOf(key);
    const n = (v, one) => `${v} ${one}${v === 1 ? '' : 's'}`;
    const line = ({ w, s }) => `${w.key === pick.key ? '▸ ' : ''}**${w.label}:** ${formatUsd(s.volumeUsd)} volume · ${n(s.buys, 'buy')} · ${n(s.sells, 'sell')} · PnL ${s.pnlUsd == null ? '-' : formatUsd(s.pnlUsd, true)}`;
    const s = all.find(x => x.w.key === pick.key).s;
    const text = ['{e:chart} **Your trading stats**', '', ...all.map(line), '',
      s.unpriced ? `${s.unpriced} trade${s.unpriced === 1 ? '' : 's'} in ${pick.label.toLowerCase()} had no dollar price and are left out of volume and PnL.` : null,
      'PnL counts what you sold against what you paid. Tokens you still hold are not counted.'].filter(v => v !== null).join('\n');
    return io.send({ text, buttons: [
      STATS_WINDOWS.map(w => ({ label: w.label === 'LIFETIME' ? 'All' : w.label, data: `stt:${w.key}`, ...(w.key === pick.key ? { style: 'primary' } : {}) })),
      [{ label: 'Stats card', data: `stc:${pick.key}`, icon: 'pnl', style: 'success' }, { label: 'Rewards', data: 'rw', icon: 'gem' }]] });
  };
  /** The stats card as a 4K picture, in the user's PnL card look. */
  P.sendStatsCard = async function (userId, io, key, event = {}) {
    const st = this.statsFor(userId, key);
    if (!st.buys && !st.sells) throw new Error(`No trades in ${st.window.label === 'LIFETIME' ? 'your history' : `the last ${st.window.label.toLowerCase()}`} yet.`);
    const user = event.account && String(event.account).startsWith('@') ? event.account : this.store.username(userId) ? `@${this.store.username(userId)}` : null;
    const card = { window: st.window.label, pnlUsd: st.pnlUsd, volumeUsd: st.volumeUsd, buys: st.buys, sells: st.sells, user, date: new Date(this.now()).toISOString().slice(0, 10) };
    const look = this.pnlLook(userId), bytes = await this.pnl().renderCard(card, look, { scene: statsOps, format: 'jpeg' });
    return io.sendMedia({ kind: 'photo', bytes, filename: 'elpida-stats.jpg', type: 'image/jpeg',
      caption: `{e:chart} Trading stats · ${st.window.label}: ${formatUsd(st.volumeUsd)} volume, ${st.buys} buys, ${st.sells} sells`,
      buttons: [[{ label: 'Stats', data: `stt:${st.window.key}`, icon: 'chart' }, { label: 'Home', data: 'menu', icon: 'home' }]] });
  };
  P.statsButton = async function (key, arg, event, io) {
    if (key === 'stt') return this.showStats(event.userId, io, arg);
    if (key === 'stc') return this.sendStatsCard(event.userId, io, arg, event);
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
