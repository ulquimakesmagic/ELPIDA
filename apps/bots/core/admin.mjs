// Admin tools in the chat bots (Malik, 21 Dec 2026: "me being admin should have extra privileges like a mass
// broadcast/mass dm and other necessary admin features"). Admins come from ELPIDA_BOT_ADMINS (user ids like
// tg:6744346194; a bare number is a Telegram id), never from the database, so nobody can make themselves one.
// /admin opens the panel: stats, broadcast to every user, a message to one user, ban and unban. Every send and every
// ban shows a preview and needs Confirm. Broadcasts go out in the background at 20 messages a second (under
// Telegram's limit of about 30), wait when Telegram asks them to, skip users who blocked the bot, and report the counts.
// New users and the numbers behind them (Malik, 26 Dec 2026, as the Telegram ad goes live: "i want admin users to be
// notified of every sign up ... and also admin user shouls be able to see stats of daily active users, total users and
// many more related data"): each admin gets a message for every first visit, with where it came from, unless they turn
// the alerts off in /admin; Stats shows users, new and active users, trades, volume, launches and new users per day.
import { codexInfoProbe } from './token-info.mjs';
import { codexProbe } from './any-token.mjs';
import { formatUsd } from '../../web/pnl-scene.mjs';
export const BROADCAST_PER_SECOND = 20, MAX_BROADCAST_CHARS = 3500;
const esc = s => String(s ?? '').replace(/[*`{}]/g, '');
const sleep = ms => new Promise(r => setTimeout(r, ms));

/** The admin user ids from the environment value: "tg:1,tg:2", "1,2" (Telegram) or "dc:3" (Discord). */
export function parseAdmins(value) {
  return [...new Set(String(value ?? '').split(/[\s,]+/).filter(Boolean).map(v => /^\d{3,20}$/.test(v) ? `tg:${v}` : v).filter(v => /^(tg|dc):\d{3,25}$/.test(v)))];
}
/** A user id an admin typed: tg:123, dc:123 or a bare Telegram id. */
export function parseUserId(text) {
  const v = String(text ?? '').trim();
  if (/^\d{1,20}$/.test(v)) return `tg:${v}`;
  if (/^(tg|dc):\d{1,25}$/.test(v)) return v;
  throw new Error('Send a user id like 6744346194 (Telegram) or dc:123456789012345678 (Discord).');
}

export function installAdmin(Engine) {
  const P = Engine.prototype;
  P.isAdmin = function (userId) { return this.admins?.has(userId) ?? false; };

  P.showAdmin = async function (userId, io) {
    if (!this.isAdmin(userId)) return io.send({ text: 'Tap a button or send /menu to see what this bot can do.' });
    return io.send({ text: '{e:shield} **Admin**\nOnly the admins set on the server see this.', buttons: [
      [{ label: 'Stats', data: 'ad:stats', icon: 'chart' }, { label: 'New users', data: 'ad:users', icon: 'user' }],
      [{ label: `New user alerts: ${this.newUserAlertsOn(userId) ? 'on' : 'off'}`, data: 'ad:alerts', icon: 'bell' }, { label: 'Broadcast', data: 'ad:bc', icon: 'bell' }],
      [{ label: 'Message user', data: 'ad:dm', icon: 'send' }, { label: 'Ban', data: 'ad:ban', icon: 'no' }],
      [{ label: 'Unban', data: 'ad:unban', icon: 'yes' }, { label: 'Rewards', data: 'ad:rw', icon: 'gem' }],
      [{ label: 'Data sources', data: 'ad:data', icon: 'info' }, { label: 'Cash routes', data: 'ad:cash', icon: 'usdc' }],
      [{ label: 'Home', data: 'menu', icon: 'home' }]] });
  };

  P.adminButton = async function (arg, event, io) {
    const { userId } = event, s = this.session(userId);
    if (!this.isAdmin(userId)) return undefined;
    // What Codex answers with this server's key, part by part: fees paid, pool tax and top 10 need it (26 Dec 2026).
    if (arg === 'data') {
      await io.send({ text: '{e:pending} Asking Codex…', deleteAfterMs: 10_000 });
      // The (i) card's parts too (28 Dec 2026), named "Info: …".
      const [card, info] = await Promise.all([codexProbe({ apiKey: this.codexKey, fetchImpl: this.fetchImpl, now: this.now() }), codexInfoProbe({ apiKey: this.codexKey, fetchImpl: this.fetchImpl, now: this.now() })]);
      const rows = [...card, ...info.map(r => ({ ...r, part: `info:${r.part}` }))];
      const what = { lookup: 'Market cap, price, liquidity', stats: '24h volume', holders: 'Top 10 holders', risk: 'Token tax', life: 'Fees paid since launch', recent: 'Pool tax', bars: 'Price history for replays',
        'info:about': 'Info: dev, age, description, image, links', 'info:launch': 'Info: launchpad and migration', 'info:stats': 'Info: holders, 24h change, buyers/sellers 1h',
        'info:flow5m': 'Info: buyers/sellers 5m', 'info:traders': 'Info: bundles, snipers, dev hold (percentages)', 'info:wallets': 'Info: bundles, snipers, dev hold (amounts)', 'info:top': 'Info: top 10 wallets', 'info:risk': 'Info: honeypot check', 'info:ath': 'Info: all-time high' };
      const all = rows.every(r => r.ok), none = rows.every(r => !r.ok);
      return io.send({ text: ['{e:info} **Data sources: Codex**', this.codexKey ? 'A key is set on this server.' : '**No CODEX_API_KEY on this server.** Without it the card shows no fees paid, pool tax or top 10, and replays use GeckoTerminal.', '',
        ...rows.map(r => `{e:${r.ok ? 'yes' : 'no'}} ${what[r.part] ?? r.part}${r.ok ? '' : `: ${r.why}`}`), '',
        // Wrapped SOL, as for Codex. Off, GMGN is not asked and not listed.
        ...(this.gmgn ? [`{e:${(await this.gmgn.security('So11111111111111111111111111111111111111112', 'solana')) ? 'yes' : 'no'}} GMGN: token data${this.gmgn.why ? `: ${this.gmgn.why}` : ''}`, ''] : []),
        all ? 'Everything answers.' : none && this.codexKey ? 'Nothing answers: the key may be wrong or expired. Check it at codex.io.' : 'A part that does not answer is left off the card; the others still show.'].join('\n'),
        buttons: [[{ label: 'Check again', data: 'ad:data', icon: 'refresh' }, { label: 'Admin', data: 'ad:menu', icon: 'shield' }]] });
    }
    // Cash on each network (28 Dec 2026): a Relay quote each way per network with the admin's wallets; nothing is sent.
    if (arg === 'cash') {
      if (!this.cashOn?.()) return io.send({ text: 'Cash needs Solana, which is not connected on this server.', buttons: [[{ label: 'Admin', data: 'ad:menu', icon: 'shield' }]] });
      await io.send({ text: '{e:pending} Asking Relay about each network…', deleteAfterMs: 15_000 });
      const rows = await this.cashCheck(userId), bad = rows.filter(r => !r.buy.ok || !r.sell.ok);
      return io.send({ text: ['{e:usdc} **Cash routes through Relay**', `A $5 quote from cash into each network's coin and back, with your wallets. Nothing was sent.${this.relayKey ? '' : ' **No RELAY_API_KEY on this server:** Relay may limit it.'}`, '',
        ...rows.map(r => `{e:${r.buy.ok && r.sell.ok ? 'yes' : 'no'}} ${r.name}${r.buy.ok && r.sell.ok ? '' : `: ${!r.buy.ok ? `buy: ${r.buy.why}` : `sell: ${r.sell.why}`}`}`), '',
        bad.length ? `Cash buttons are hidden on ${bad.map(r => r.name).join(', ')} for 6 hours, then checked again by Relay's own list. Solana cash always works.` : 'Cash works on every network.'].join('\n'),
        buttons: [[{ label: 'Check again', data: 'ad:cash', icon: 'refresh' }, { label: 'Admin', data: 'ad:menu', icon: 'shield' }]] });
    }
    if (arg === 'stats') return this.adminStatsScreen(userId, io);
    if (arg === 'users') return this.adminNewestUsers(userId, io);
    if (arg === 'alerts') {
      const on = !this.newUserAlertsOn(userId); this.store.setSetting(userId, 'newUserAlerts', on);
      await io.send({ text: on ? '{e:bell} You get a message for every new user again.' : '{e:bell} New user messages are off for you. Stats still counts them.', deleteAfterMs: 8_000 });
      return this.showAdmin(userId, io);
    }
    if (arg === 'menu') return this.showAdmin(userId, io);
    if (arg === 'rw') return this.adminRewards(userId, io);
    if (arg === 'partner') { s.flow = 'admin'; s.draft = {}; s.step = 'partnerUser'; return io.send({ text: 'Which user should start at a higher tier? Send their id (the number /myid shows them).', input: { label: 'User id', max: 30 } }); }
    if (arg === 'rates') {
      s.flow = 'admin'; s.draft = {}; s.step = 'rates';
      const now = this.tierLevels().map(l => `${l.key} ${l.cashBps / 100} ${l.refBps / 100}`).join(', ');
      return io.send({ text: `Send a tier, its cashback percent and its referral percent, for example **gold 35 45**. Now: ${now}. Each tier's two together can be at most 100%.`, input: { label: 'Tier, cashback, referral', max: 20 } });
    }
    if (arg === 'cap') { s.flow = 'admin'; s.draft = {}; s.step = 'cap'; return io.send({ text: `Rewards on a trade (cashback plus referral) stop at **${this.rewardCap() / 100}%** of the bot fee now. Send the new cap as a whole percent, for example 70.`, input: { label: 'Percent', max: 3 } }); }
    s.flow = 'admin'; s.draft = {};
    if (arg === 'bc') { s.step = 'bcText'; return io.send({ text: `Send the message to broadcast to every user, as your next message (up to ${MAX_BROADCAST_CHARS} characters). **Bold** works. You will see a preview first.`, input: { label: 'Broadcast message', max: MAX_BROADCAST_CHARS, long: true } }); }
    if (arg === 'dm') { s.step = 'dmUser'; return io.send({ text: 'Which user? Send their id (the number /myid shows them).', input: { label: 'User id', max: 30 } }); }
    if (arg === 'ban' || arg === 'unban') { s.step = arg; return io.send({ text: `Which user to ${arg}? Send their id.`, input: { label: 'User id', max: 30 } }); }
    return undefined;
  };

  P.newUserAlertsOn = function (userId) { return this.store.settings(userId).newUserAlerts !== false; };
  /** Where a user came from, in words, from bot_users.source. */
  P.sourceText = function (source, referrer = null) {
    const s = String(source ?? '');
    if (s.startsWith('share:')) return `a token share link from ${referrer ? this.whoIs(referrer) : `@${esc(s.slice(6))}`}`;
    if (s.startsWith('ref:')) return `a referral link from ${referrer ? this.whoIs(referrer) : `@${esc(s.slice(4))}`}`;
    if (s.startsWith('start:')) return `a link with start=${esc(s.slice(6))}`;
    if (s === 'direct') return 'opening the bot directly (no link code)';
    return 'unknown (joined before sources were kept)';
  };
  P.whoIs = function (userId) { const u = this.store.username(userId); return u ? `@${esc(u)}` : String(userId); };
  /** Tells each admin about a first visit (fire and forget: a slow or blocked admin chat never holds up the user). */
  P.notifyNewUser = function (userId, event = {}) {
    if (!this.deliver || this.isAdmin(userId)) return;
    const u = this.store.user(userId), st = this.store.adminStats?.({ days: 1 });
    const text = [`{e:user} **New user:** ${this.whoIs(userId)} (${userId})`,
      `Came from: ${this.sourceText(u?.source, this.store.referrer(userId))}`,
      ...(st ? [`Users now: **${st.users.toLocaleString('en-US')}** · ${st.newUsers[0]} new in 24 h`] : [])].join('\n');
    for (const id of this.admins ?? []) {
      if (!String(id).startsWith('tg:') || !this.newUserAlertsOn(id)) continue;
      Promise.resolve().then(() => this.deliverAs(id, 'admin', { text })).catch(() => {});
    }
  };
  /** /admin → Stats: one figure to a line, over 24 hours, 7 days, 30 days and all time. */
  P.adminStatsScreen = async function (userId, io) {
    const st = this.store.adminStats({ days: 7 }), n = v => Number(v).toLocaleString('en-US');
    const nets = st.launchesByNetwork.map(r => `${this.chainName(r.network)} ${r.n}`).join(', ') || 'none yet';
    const day = d => new Date(`${d}T00:00:00Z`).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });
    const pct = (a, b) => (b ? ` (${Math.round(a / b * 100)}%)` : '');
    const text = [`{e:chart} **Bot stats** · ${new Date(this.now()).toISOString().slice(0, 16).replace('T', ' ')} UTC`, '',
      `{e:user} Total users: **${n(st.users)}** (${n(st.telegram)} Telegram, ${n(st.discord)} Discord)`,
      `{e:plus} New users: **${n(st.newUsers[0])}** in 24 h · ${n(st.newUsers[1])} in 7 days · ${n(st.newUsers[2])} in 30 days`,
      `{e:live} Active users: **${n(st.active[0])}** in 24 h · ${n(st.active[1])} in 7 days · ${n(st.active[2])} in 30 days`,
      `{e:swap} Have traded: **${n(st.withTrade)}**${pct(st.withTrade, st.users)}`,
      `{e:gift} Joined through a referral: **${n(st.referred)}**${pct(st.referred, st.users)}`,
      `{e:wallets} Wallets: **${n(st.wallets)}**`,
      `{e:no} Banned: **${n(st.banned)}**`, '',
      `{e:swap} Trades: **${n(st.trades[0])}** in 24 h · ${n(st.trades[1])} in 7 days · ${n(st.trades[3])} in all`,
      `{e:user} Traders: **${n(st.traders[0])}** in 24 h · ${n(st.traders[1])} in 7 days · ${n(st.traders[2])} in 30 days`,
      `{e:volume} Volume: **${formatUsd(st.volumeUsd[0])}** in 24 h · ${formatUsd(st.volumeUsd[1])} in 7 days · ${formatUsd(st.volumeUsd[3])} in all`,
      `{e:launch} Launches: **${n(st.launches[0])}** in 24 h · ${n(st.launches[3])} in all (${nets})`,
      `{e:gift} Payouts to bot users: **${n(st.payouts[1])}** in 7 days (${n(st.paidUsers[1])} users, ${formatUsd(st.payoutUsd[1])}) · ${n(st.payouts[3])} in all (${n(st.paidUsers[3])} users, ${formatUsd(st.payoutUsd[3])})`, '',
      '**Last 7 days (UTC): new users, active users**',
      ...st.perDay.slice().reverse().map(r => `${day(r.day)}: ${n(r.newUsers)} new · ${n(r.active)} active`), '',
      '**Where the last 7 days\' new users came from**',
      ...(st.sources.length ? st.sources.map(r => `${this.sourceText(r.source)}: ${n(r.n)}`) : ['Nobody new yet.']), '',
      'Active means the user did anything in the bot. It is counted from 26 Dec 2026 on. Volume counts trades with a dollar price.'].join('\n');
    return io.send({ text, buttons: [[{ label: 'Refresh', data: 'ad:stats', icon: 'refresh' }, { label: 'New users', data: 'ad:users', icon: 'user' }], [{ label: 'Admin', data: 'ad:menu', icon: 'shield' }]] });
  };
  /** /admin → New users: the latest 15, with when, where from and how many trades. */
  P.adminNewestUsers = async function (userId, io) {
    const rows = this.store.newestUsers(15);
    const when = t => new Date(t).toISOString().slice(5, 16).replace('T', ' ');
    const lines = rows.map((r, i) => `${i + 1}. ${r.username ? `@${esc(r.username)}` : r.id} · ${when(r.at)} UTC · ${this.sourceText(r.source, r.referrer)} · ${r.trades} trade${r.trades === 1 ? '' : 's'}`);
    return io.send({ text: ['{e:user} **Newest users**', '', ...(lines.length ? lines : ['Nobody yet.'])].join('\n'),
      buttons: [[{ label: 'Refresh', data: 'ad:users', icon: 'refresh' }, { label: 'Stats', data: 'ad:stats', icon: 'chart' }], [{ label: 'Admin', data: 'ad:menu', icon: 'shield' }]] });
  };
  P.adminInput = async function (userId, io, text) {
    const s = this.session(userId), d = s.draft;
    if (!this.isAdmin(userId)) { this.reset(userId); return undefined; }
    if (s.step === 'bcText') {
      if (!text || text.length > MAX_BROADCAST_CHARS) throw new Error(`Keep it to ${MAX_BROADCAST_CHARS} characters.`);
      const n = this.store.userIds('telegram').length;
      s.flow = null; s.step = null;
      return this.ask(io, userId, { action: 'broadcast', payload: { text }, text: [`{e:bell} **Broadcast to ${n} Telegram user${n === 1 ? '' : 's'}?** Preview:`, '', '———', text, '———', '', 'Users who blocked the bot are skipped. The counts are shown when it is done.'].join('\n') });
    }
    if (s.step === 'dmUser') { d.to = parseUserId(text); if (!this.store.user(d.to)) throw new Error('No user with that id has used the bot.'); s.step = 'dmText'; return io.send({ text: `What should be sent to ${d.to}?`, input: { label: 'Message', max: MAX_BROADCAST_CHARS, long: true } }); }
    if (s.step === 'dmText') {
      if (!text || text.length > MAX_BROADCAST_CHARS) throw new Error(`Keep it to ${MAX_BROADCAST_CHARS} characters.`);
      const to = d.to; s.flow = null; s.step = null;
      return this.ask(io, userId, { action: 'admindm', payload: { to, text }, text: [`{e:send} **Send this to ${to}?**`, '', '———', text, '———'].join('\n') });
    }
    if (s.step === 'partnerUser') {
      d.to = parseUserId(text); if (!this.store.user(d.to)) throw new Error('No user with that id has used the bot.');
      s.step = 'partnerTier';
      return io.send({ text: `Which tier should ${d.to} start at? Send **gold** or **platinum**. They get a message, and move up from there as they trade. Send **off** to go back to tiers by volume.`, input: { label: 'Tier', max: 10 } });
    }
    if (s.step === 'partnerTier') {
      const level = this.parsePartnerLevel(text), to = d.to; s.flow = null; s.step = null;
      const before = this.tierOf(to);
      if (level) this.store.setLevel(to, level, userId); else this.store.clearLevel(to);
      this.store.audit(userId, 'admin_partner', { target: to, level: level ?? 'by volume' });
      this.tellTier(to, before, { byAdmin: true }).catch(() => {});
      return this.adminRewards(userId, io);
    }
    if (s.step === 'rates') {
      const r = this.parseTierRates(text); s.flow = null; s.step = null;
      const all = { ...(this.store.settings('sys:global').tierRates ?? {}), [r.key]: { cashBps: r.cashBps, refBps: r.refBps } };
      this.store.setSetting('sys:global', 'tierRates', all);
      this.store.audit(userId, 'admin_tier_rates', r);
      return this.adminRewards(userId, io);
    }
    if (s.step === 'cap') {
      const bps = this.parseRewardCap(text); s.flow = null; s.step = null;
      this.store.setSetting('sys:global', 'rewardCapBps', bps);
      this.store.audit(userId, 'admin_reward_cap', { bps });
      return this.adminRewards(userId, io);
    }
    if (s.step === 'ban' || s.step === 'unban') {
      const target = parseUserId(text), action = s.step; s.flow = null; s.step = null;
      if (this.isAdmin(target)) throw new Error('Admins cannot be banned.');
      if (action === 'ban' && !this.store.user(target)) throw new Error('No user with that id has used the bot.');
      return this.ask(io, userId, { action: `admin${action}`, payload: { target }, text: action === 'ban' ? `{e:no} **Ban ${target}?** They can no longer use the bot. Their wallets stay as they are; unban gives access back.` : `{e:yes} **Unban ${target}?**` });
    }
    return undefined;
  };

  /** Runs a confirmed admin action. Broadcasts continue in the background; the report arrives when they finish. */
  P.runAdmin = async function (userId, io, action, p) {
    if (!this.isAdmin(userId)) throw new Error('Only admins can do that.');
    if (!this.deliver) throw new Error('Sending to other users is not available on this server.');
    if (action === 'admindm') {
      await this.deliver(p.to, { text: p.text });
      this.store.audit(userId, 'admin_dm', { to: p.to });
      return io.send({ text: `{e:check} Sent to ${p.to}.`, buttons: [[{ label: 'Admin', data: 'ad:menu', icon: 'shield' }]] });
    }
    if (action === 'adminban') { this.store.ban(p.target, userId); this.store.audit(userId, 'admin_ban', { target: p.target }); return io.send({ text: `{e:check} ${p.target} is banned.`, buttons: [[{ label: 'Admin', data: 'ad:menu', icon: 'shield' }]] }); }
    if (action === 'adminunban') { const was = this.store.unban(p.target); this.store.audit(userId, 'admin_unban', { target: p.target }); return io.send({ text: was ? `{e:check} ${p.target} can use the bot again.` : `${p.target} was not banned.`, buttons: [[{ label: 'Admin', data: 'ad:menu', icon: 'shield' }]] }); }
    if (action === 'broadcast') {
      const ids = this.store.userIds('telegram');
      this.store.audit(userId, 'admin_broadcast', { recipients: ids.length });
      await io.send({ text: `{e:pending} Sending to ${ids.length} users. The counts are shown when it's done.` });
      this.broadcasting = this.broadcast(ids, p.text).then(r => this.deliver(userId, { text: `{e:check} **Broadcast done:** ${r.sent} sent, ${r.blocked} skipped (blocked the bot or deleted their account), ${r.failed} failed.` }).catch(() => {}));
      return undefined;
    }
    return undefined;
  };
  P.broadcast = async function (ids, text) {
    const r = { sent: 0, blocked: 0, failed: 0 }, gap = Math.ceil(1000 / BROADCAST_PER_SECOND);
    for (const id of ids) {
      for (let attempt = 0; attempt < 3; attempt++) {
        try { await this.deliverAs(id, 'notices', { text }); r.sent++; break; }
        catch (e) {
          if (Number(e.code) === 429 && attempt < 2) { await sleep(Math.min(60, Number(e.retryAfter) || 5) * 1000); continue; }
          if (Number(e.code) === 403 || /blocked|deactivated|chat not found/i.test(String(e.message))) r.blocked++; else r.failed++;
          break;
        }
      }
      await sleep(gap);
    }
    this.log({ event: 'bot_broadcast_done', ...r });
    return r;
  };
}
