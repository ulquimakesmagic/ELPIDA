// The bots' own database (one SQLite file, copied to the standby server with the other state databases). Users are
// "tg:<id>" or "dc:<id>". Wallet keys are stored sealed (keystore.mjs); this module never sees a plaintext key.
import { DatabaseSync } from 'node:sqlite';

const SCHEMA = `
CREATE TABLE IF NOT EXISTS bot_users (
  id TEXT PRIMARY KEY, platform TEXT NOT NULL, created_at INTEGER NOT NULL,
  totp_sealed TEXT, totp_enabled INTEGER NOT NULL DEFAULT 0, totp_last_step INTEGER NOT NULL DEFAULT -1,
  totp_failures INTEGER NOT NULL DEFAULT 0, totp_locked_until INTEGER NOT NULL DEFAULT 0,
  default_evm INTEGER, default_sol INTEGER, terms_at INTEGER
);
CREATE TABLE IF NOT EXISTS bot_wallets (
  id INTEGER PRIMARY KEY AUTOINCREMENT, user_id TEXT NOT NULL, kind TEXT NOT NULL CHECK (kind IN ('evm','solana')),
  address TEXT NOT NULL, label TEXT NOT NULL, sealed TEXT NOT NULL, origin TEXT NOT NULL CHECK (origin IN ('generated','imported')),
  created_at INTEGER NOT NULL, archived INTEGER NOT NULL DEFAULT 0, UNIQUE (user_id, kind, address)
);
CREATE INDEX IF NOT EXISTS bot_wallets_user ON bot_wallets (user_id, kind);
CREATE TABLE IF NOT EXISTS bot_launches (
  id INTEGER PRIMARY KEY AUTOINCREMENT, user_id TEXT NOT NULL, network TEXT NOT NULL, tier TEXT NOT NULL,
  token TEXT, tx TEXT NOT NULL, name TEXT NOT NULL, symbol TEXT NOT NULL, created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS bot_launches_user ON bot_launches (user_id, created_at);
CREATE TABLE IF NOT EXISTS bot_trades (
  id INTEGER PRIMARY KEY AUTOINCREMENT, user_id TEXT NOT NULL, network TEXT NOT NULL, token TEXT NOT NULL, wallet TEXT NOT NULL,
  side TEXT NOT NULL CHECK (side IN ('buy','sell')), native TEXT NOT NULL, tokens TEXT NOT NULL, tx TEXT NOT NULL, at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS bot_trades_user ON bot_trades (user_id, network, token);
CREATE TABLE IF NOT EXISTS bot_audit (
  id INTEGER PRIMARY KEY AUTOINCREMENT, user_id TEXT NOT NULL, action TEXT NOT NULL, detail TEXT NOT NULL, at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS bot_audit_user ON bot_audit (user_id, at);
CREATE TABLE IF NOT EXISTS bot_settings (user_id TEXT PRIMARY KEY, data TEXT NOT NULL DEFAULT '{}');
CREATE TABLE IF NOT EXISTS bot_cards (id INTEGER PRIMARY KEY AUTOINCREMENT, user_id TEXT NOT NULL, data TEXT NOT NULL, at INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS bot_cards_user ON bot_cards (user_id, id);
CREATE TABLE IF NOT EXISTS bot_bans (user_id TEXT PRIMARY KEY, by TEXT NOT NULL, at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS bot_orders (
  id INTEGER PRIMARY KEY AUTOINCREMENT, user_id TEXT NOT NULL, chain TEXT NOT NULL, token TEXT NOT NULL, wallet INTEGER NOT NULL,
  card TEXT NOT NULL, kind TEXT NOT NULL CHECK (kind IN ('tp','sl','trail')), bps INTEGER NOT NULL, sell_pct INTEGER NOT NULL,
  ref_price TEXT NOT NULL, high_price TEXT NOT NULL, state TEXT NOT NULL DEFAULT 'active', note TEXT,
  created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS bot_orders_state ON bot_orders (state, id);
CREATE INDEX IF NOT EXISTS bot_orders_user ON bot_orders (user_id, state);
-- Position alerts (22 Dec 2026): bps is the move to alert at, positive up and negative down.
CREATE TABLE IF NOT EXISTS bot_alerts (
  id INTEGER PRIMARY KEY AUTOINCREMENT, user_id TEXT NOT NULL, chain TEXT NOT NULL, token TEXT NOT NULL, wallet INTEGER NOT NULL,
  card TEXT NOT NULL, bps INTEGER NOT NULL, ref_price TEXT NOT NULL, ref_value TEXT NOT NULL, state TEXT NOT NULL DEFAULT 'active',
  created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS bot_alerts_state ON bot_alerts (state, id);
CREATE INDEX IF NOT EXISTS bot_alerts_user ON bot_alerts (user_id, state);
-- Referral and cashback (22 Dec 2026). Amounts are base units of the network's coin, as text.
CREATE TABLE IF NOT EXISTS bot_ref_codes (user_id TEXT PRIMARY KEY, code TEXT NOT NULL UNIQUE);
-- Referral links by username (22 Dec 2026): ref_<username> as well as the user's random code.
CREATE TABLE IF NOT EXISTS bot_ref_aliases (code TEXT PRIMARY KEY, user_id TEXT NOT NULL, at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS bot_referrals (user_id TEXT PRIMARY KEY, referrer TEXT NOT NULL, at INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS bot_referrals_referrer ON bot_referrals (referrer);
CREATE TABLE IF NOT EXISTS bot_tiers (user_id TEXT PRIMARY KEY, ref_bps INTEGER NOT NULL, cash_bps INTEGER NOT NULL, by TEXT NOT NULL, at INTEGER NOT NULL);
-- Reward tiers (22 Dec 2026): Standard, Gold and Platinum by trading volume; an admin can start a partner at a higher one.
-- bot_tiers above held the earlier per-partner rates and is no longer read.
CREATE TABLE IF NOT EXISTS bot_levels (user_id TEXT PRIMARY KEY, level TEXT NOT NULL, by TEXT NOT NULL, at INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS bot_trades_user_at ON bot_trades (user_id, at);
CREATE TABLE IF NOT EXISTS bot_rewards (
  id INTEGER PRIMARY KEY AUTOINCREMENT, user_id TEXT NOT NULL, chain TEXT NOT NULL, kind TEXT NOT NULL CHECK (kind IN ('cash','ref')),
  amount TEXT NOT NULL, source TEXT NOT NULL, tx TEXT NOT NULL, at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS bot_rewards_user ON bot_rewards (user_id, chain);
CREATE TABLE IF NOT EXISTS bot_claims (
  id INTEGER PRIMARY KEY AUTOINCREMENT, user_id TEXT NOT NULL, chain TEXT NOT NULL, amount TEXT NOT NULL, to_address TEXT NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('sending','sent','failed')), tx TEXT, at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS bot_claims_user ON bot_claims (user_id, chain);
-- Sends between bot users (26 Dec 2026). kind: 'token' is one Elpida knows, which the receiver's positions list.
CREATE TABLE IF NOT EXISTS bot_transfers (
  id INTEGER PRIMARY KEY AUTOINCREMENT, from_user TEXT NOT NULL, to_user TEXT NOT NULL, network TEXT NOT NULL, token TEXT,
  kind TEXT NOT NULL CHECK (kind IN ('native','token','other')), amount TEXT NOT NULL, tx TEXT NOT NULL, at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS bot_transfers_from ON bot_transfers (from_user, id);
CREATE INDEX IF NOT EXISTS bot_transfers_to ON bot_transfers (to_user, network);
`;

export const MAX_CARDS_KEPT = 2000;
export class BotStore {
  constructor(path = ':memory:', { now = () => Date.now() } = {}) {
    this.db = new DatabaseSync(path);
    this.now = now;
    this.db.exec('PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000;');
    this.db.exec(SCHEMA);
    // PnL cards in dollars (21 Dec 2026): what each trade was worth in USD when it ran, where known.
    if (!this.db.prepare('PRAGMA table_info(bot_trades)').all().some(c => c.name === 'usd')) this.db.exec('ALTER TABLE bot_trades ADD COLUMN usd REAL');
    // The user's @username, kept as they last used the bot (referral links and the people you referred, 22 Dec 2026).
    if (!this.db.prepare('PRAGMA table_info(bot_users)').all().some(c => c.name === 'username')) this.db.exec('ALTER TABLE bot_users ADD COLUMN username TEXT');
    this.db.exec('CREATE INDEX IF NOT EXISTS bot_users_username ON bot_users (lower(username))');
    // When the authenticator code was last turned on (26 Dec 2026). Empty for those who had it on before this: no wait.
    if (!this.db.prepare('PRAGMA table_info(bot_users)').all().some(c => c.name === 'totp_since')) this.db.exec('ALTER TABLE bot_users ADD COLUMN totp_since INTEGER');
    // Where a user first came from (26 Dec 2026, for the Telegram Ads campaign): ref:<code>, share, start:<parameter>
    // or direct. And one row per user per UTC day they used the bot, for daily, weekly and monthly active users.
    if (!this.db.prepare('PRAGMA table_info(bot_users)').all().some(c => c.name === 'source')) this.db.exec('ALTER TABLE bot_users ADD COLUMN source TEXT');
    this.db.exec('CREATE TABLE IF NOT EXISTS bot_activity (user_id TEXT NOT NULL, day TEXT NOT NULL, n INTEGER NOT NULL DEFAULT 0, last_at INTEGER NOT NULL, PRIMARY KEY (user_id, day))');
    this.db.exec('CREATE INDEX IF NOT EXISTS bot_activity_day ON bot_activity (day)');
    // Payouts already told to their users (28 Dec 2026, core/payouts.mjs), and wallets found by address for them.
    this.db.exec('CREATE TABLE IF NOT EXISTS bot_payouts_told (key TEXT PRIMARY KEY, at INTEGER NOT NULL)');
    this.db.exec('CREATE INDEX IF NOT EXISTS bot_wallets_address ON bot_wallets (kind, lower(address))');
    // Each payout a user received, with its dollar value when known, for /stats and the admin's stats.
    this.db.exec('CREATE TABLE IF NOT EXISTS bot_payouts (id INTEGER PRIMARY KEY AUTOINCREMENT, user_id TEXT NOT NULL, chain TEXT NOT NULL, kind TEXT NOT NULL, symbol TEXT, amount TEXT NOT NULL, usd REAL, tx TEXT, at INTEGER NOT NULL)');
    this.db.exec('CREATE INDEX IF NOT EXISTS bot_payouts_user ON bot_payouts (user_id, at)');
    if (!this.db.prepare('PRAGMA table_info(bot_payouts)').all().some(c => c.name === 'asset')) this.db.exec('ALTER TABLE bot_payouts ADD COLUMN asset TEXT');
    this.db.exec('CREATE INDEX IF NOT EXISTS bot_users_created ON bot_users (created_at)');
    // Alerts on any token (29 Dec 2026, core/alerts.mjs). kind: 'hold' is the older alert on what a holding sells for,
    // 'move' a move in the token's price, 'mc' a market cap (`target`, dollars), 'paid' DEX paid, 'mig' migration.
    const alertCols = this.db.prepare('PRAGMA table_info(bot_alerts)').all().map(c => c.name);
    if (!alertCols.includes('kind')) this.db.exec("ALTER TABLE bot_alerts ADD COLUMN kind TEXT NOT NULL DEFAULT 'hold'");
    if (!alertCols.includes('target')) this.db.exec('ALTER TABLE bot_alerts ADD COLUMN target REAL');
    // 1 once ref_value is counted with the card's supply (30 Dec 2026).
    if (!alertCols.includes('counted')) this.db.exec('ALTER TABLE bot_alerts ADD COLUMN counted INTEGER NOT NULL DEFAULT 0');
    // What the token watch last saw (core/token-watch.mjs). paid and mig: 1 yes, 0 not yet, null unknown. *_no_at: the
    // last time it was seen as not yet; *_at: the last check. curve: the launchpad's DexScreener id while on its curve.
    this.db.exec('CREATE TABLE IF NOT EXISTS bot_token_watch (chain TEXT NOT NULL, token TEXT NOT NULL, symbol TEXT, decimals INTEGER, paid INTEGER, paid_at INTEGER, paid_no_at INTEGER, mig INTEGER, mig_at INTEGER, mig_no_at INTEGER, launchpad TEXT, curve TEXT, PRIMARY KEY (chain, token))');
    // The highest milestone (as a multiple of the entry) told for a user's open position; `opened` is its first trade.
    this.db.exec('CREATE TABLE IF NOT EXISTS bot_milestones (user_id TEXT NOT NULL, chain TEXT NOT NULL, token TEXT NOT NULL, opened INTEGER NOT NULL, level REAL NOT NULL, at INTEGER NOT NULL, PRIMARY KEY (user_id, chain, token))');
    this.db.exec('CREATE TABLE IF NOT EXISTS bot_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)');
  }
  /** Counts one use of the bot by a user on today's UTC date. */
  touch(userId) {
    const at = this.now(), day = new Date(at).toISOString().slice(0, 10);
    this.db.prepare('INSERT INTO bot_activity (user_id, day, n, last_at) VALUES (?, ?, 1, ?) ON CONFLICT(user_id, day) DO UPDATE SET n = n + 1, last_at = excluded.last_at').run(userId, day, at);
  }
  setSource(userId, source) { this.db.prepare('UPDATE bot_users SET source = ? WHERE id = ? AND source IS NULL').run(String(source).slice(0, 40), userId); }
  /**
   * The admin's numbers: users, new and active users over 24 hours, 7 and 30 days, trades, traders, volume, launches,
   * new users per UTC day for the last `days` days, and where the last week's new users came from.
   */
  adminStats({ days = 7 } = {}) {
    const now = this.now(), h24 = now - 86_400_000, d7 = now - 7 * 86_400_000, d30 = now - 30 * 86_400_000, dayOf = t => new Date(t).toISOString().slice(0, 10);
    const one = (sql, ...a) => Number(Object.values(this.db.prepare(sql).get(...a) ?? { n: 0 })[0] ?? 0);
    const span = sql => [h24, d7, d30, 0].map(t => one(sql, t));
    const activeSince = t => one('SELECT COUNT(DISTINCT user_id) FROM bot_activity WHERE last_at >= ?', t);
    const perDay = [];
    for (let i = days - 1; i >= 0; i--) {
      const day = dayOf(now - i * 86_400_000), from = Date.parse(`${day}T00:00:00Z`);
      perDay.push({ day, newUsers: one('SELECT COUNT(*) FROM bot_users WHERE created_at >= ? AND created_at < ?', from, from + 86_400_000), active: one('SELECT COUNT(*) FROM bot_activity WHERE day = ?', day) });
    }
    return {
      users: one('SELECT COUNT(*) FROM bot_users'), telegram: one("SELECT COUNT(*) FROM bot_users WHERE platform = 'telegram'"), discord: one("SELECT COUNT(*) FROM bot_users WHERE platform = 'discord'"),
      newUsers: span('SELECT COUNT(*) FROM bot_users WHERE created_at >= ?'),
      active: [h24, d7, d30].map(activeSince),
      referred: one('SELECT COUNT(*) FROM bot_referrals'), banned: one('SELECT COUNT(*) FROM bot_bans'), wallets: one('SELECT COUNT(*) FROM bot_wallets WHERE archived = 0'),
      withTrade: one('SELECT COUNT(DISTINCT user_id) FROM bot_trades'),
      trades: span('SELECT COUNT(*) FROM bot_trades WHERE at >= ?'), traders: span('SELECT COUNT(DISTINCT user_id) FROM bot_trades WHERE at >= ?'),
      volumeUsd: span('SELECT COALESCE(SUM(usd), 0) FROM bot_trades WHERE at >= ? AND usd IS NOT NULL'),
      launches: span('SELECT COUNT(*) FROM bot_launches WHERE created_at >= ?'),
      payouts: span('SELECT COUNT(*) FROM bot_payouts WHERE at >= ?'), paidUsers: span('SELECT COUNT(DISTINCT user_id) FROM bot_payouts WHERE at >= ?'),
      payoutUsd: span('SELECT COALESCE(SUM(usd), 0) FROM bot_payouts WHERE at >= ? AND usd IS NOT NULL'),
      launchesByNetwork: this.db.prepare('SELECT network, COUNT(*) AS n FROM bot_launches GROUP BY network ORDER BY n DESC').all(),
      sources: this.db.prepare("SELECT COALESCE(source, 'unknown') AS source, COUNT(*) AS n FROM bot_users WHERE created_at >= ? GROUP BY 1 ORDER BY n DESC LIMIT 6").all(d7),
      perDay,
    };
  }
  /** The newest users with their source, referrer and trade count. */
  newestUsers(limit = 15) {
    return this.db.prepare(`SELECT u.id, u.username, u.platform, u.created_at AS at, u.source, r.referrer, (SELECT COUNT(*) FROM bot_trades t WHERE t.user_id = u.id) AS trades
      FROM bot_users u LEFT JOIN bot_referrals r ON r.user_id = u.id ORDER BY u.created_at DESC, u.rowid DESC LIMIT ?`).all(limit);
  }
  close() { try { this.db.close(); } catch {} }

  user(id) { return this.db.prepare('SELECT * FROM bot_users WHERE id = ?').get(id) ?? null; }
  ensureUser(id, platform) {
    this.db.prepare('INSERT OR IGNORE INTO bot_users (id, platform, created_at) VALUES (?, ?, ?)').run(id, platform, this.now());
    return this.user(id);
  }
  updateUser(id, fields) {
    const keys = Object.keys(fields).filter(k => ['totp_sealed', 'totp_enabled', 'totp_last_step', 'totp_failures', 'totp_locked_until', 'totp_since', 'default_evm', 'default_sol', 'terms_at'].includes(k));
    if (!keys.length) return;
    this.db.prepare(`UPDATE bot_users SET ${keys.map(k => `${k} = ?`).join(', ')} WHERE id = ?`).run(...keys.map(k => fields[k] ?? null), id);
  }

  addWallet({ userId, kind, address, label, sealed, origin }) {
    const existing = this.db.prepare('SELECT * FROM bot_wallets WHERE user_id = ? AND kind = ? AND address = ?').get(userId, kind, address);
    if (existing) {
      if (!existing.archived) throw Object.assign(new Error('That wallet is already in your list.'), { status: 409 });
      this.db.prepare('UPDATE bot_wallets SET archived = 0, sealed = ?, label = ? WHERE id = ?').run(sealed, label, existing.id);
      return this.wallet(userId, existing.id);
    }
    const r = this.db.prepare('INSERT INTO bot_wallets (user_id, kind, address, label, sealed, origin, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(userId, kind, address, label, sealed, origin, this.now());
    return this.wallet(userId, Number(r.lastInsertRowid));
  }
  wallet(userId, id) { return this.db.prepare('SELECT * FROM bot_wallets WHERE user_id = ? AND id = ? AND archived = 0').get(userId, Number(id)) ?? null; }
  wallets(userId, kind = null) {
    return kind ? this.db.prepare('SELECT * FROM bot_wallets WHERE user_id = ? AND kind = ? AND archived = 0 ORDER BY id').all(userId, kind)
      : this.db.prepare('SELECT * FROM bot_wallets WHERE user_id = ? AND archived = 0 ORDER BY kind, id').all(userId);
  }
  renameWallet(userId, id, label) { this.db.prepare('UPDATE bot_wallets SET label = ? WHERE user_id = ? AND id = ?').run(label, userId, Number(id)); }
  /** Hides a wallet from the list. The sealed key stays, so an accidental removal can be undone by importing again. */
  archiveWallet(userId, id) { this.db.prepare('UPDATE bot_wallets SET archived = 1 WHERE user_id = ? AND id = ?').run(userId, Number(id)); }

  recordLaunch(row) {
    this.db.prepare('INSERT INTO bot_launches (user_id, network, tier, token, tx, name, symbol, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
      .run(row.userId, row.network, row.tier, row.token ?? null, row.tx, row.name, row.symbol, this.now());
  }
  launchesSince(userId, since) { return Number(this.db.prepare('SELECT COUNT(*) AS n FROM bot_launches WHERE user_id = ? AND created_at >= ?').get(userId, since).n); }
  /** Bot trades, for cost and profit: amounts as decimal strings in base units. */
  recordTrade({ userId, network, token, wallet, side, native, tokens, tx, usd = null }) {
    const dollars = usd == null || !Number.isFinite(Number(usd)) || Number(usd) < 0 ? null : Number(usd);
    // onVolume (rewards.mjs) looks at the user's tier before the trade and returns what to run once it is counted.
    const counted = dollars ? this.onVolume?.(userId) : null;
    this.db.prepare('INSERT INTO bot_trades (user_id, network, token, wallet, side, native, tokens, tx, at, usd) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run(userId, network, network === 'solana' ? token : token.toLowerCase(), wallet, side, String(native), String(tokens), tx, this.now(), dollars);
    counted?.();
  }
  // Solana mints are case-sensitive and stored as given; EVM addresses are stored lower-case.
  trades(userId, network, token) { return this.db.prepare('SELECT * FROM bot_trades WHERE user_id = ? AND network = ? AND token = ? ORDER BY id').all(userId, network, network === 'solana' ? token : token.toLowerCase()); }
  /** Every token this user traded here, most recently traded first, as { network, token }. */
  tradedTokens(userId) { return this.db.prepare('SELECT network, token, MAX(id) AS last FROM bot_trades WHERE user_id = ? GROUP BY network, token ORDER BY last DESC').all(userId).map(r => ({ network: r.network, token: r.token })); }
  /** Every token this user launched, traded or was sent here (tokens Elpida knows), as { network, token }. */
  knownTokens(userId) {
    return this.db.prepare("SELECT DISTINCT network, CASE WHEN network = 'solana' THEN token ELSE lower(token) END AS token FROM (SELECT network, token FROM bot_trades WHERE user_id = ? UNION SELECT network, token FROM bot_launches WHERE user_id = ? AND token IS NOT NULL UNION SELECT network, token FROM bot_transfers WHERE to_user = ? AND kind = 'token')").all(userId, userId, userId);
  }
  launches(userId, limit = 10) { return this.db.prepare('SELECT * FROM bot_launches WHERE user_id = ? ORDER BY id DESC LIMIT ?').all(userId, limit); }

  /* Take profit, stop loss and trailing stop orders (Malik, 21 Dec 2026: "for trades add trailing stop loss/take profits"). */
  addOrder({ userId, chain, token, wallet, card, kind, bps, sellPct, refPrice }) {
    const t = this.now();
    return Number(this.db.prepare('INSERT INTO bot_orders (user_id, chain, token, wallet, card, kind, bps, sell_pct, ref_price, high_price, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run(userId, chain, token, wallet, JSON.stringify(card), kind, bps, sellPct, String(refPrice), String(refPrice), t, t).lastInsertRowid);
  }
  order(id) { const r = this.db.prepare('SELECT * FROM bot_orders WHERE id = ?').get(id); return r ? { ...r, card: JSON.parse(r.card) } : null; }
  orders(userId, state = 'active') { return this.db.prepare('SELECT * FROM bot_orders WHERE user_id = ? AND state = ? ORDER BY id').all(userId, state).map(r => ({ ...r, card: JSON.parse(r.card) })); }
  activeOrders(limit = 200) { return this.db.prepare("SELECT * FROM bot_orders WHERE state = 'active' ORDER BY id LIMIT ?").all(limit).map(r => ({ ...r, card: JSON.parse(r.card) })); }
  /** Moves an order on only from the state given, so two ticks can never both fire it. True when it moved. */
  setOrderState(id, from, to, note = null) { return this.db.prepare('UPDATE bot_orders SET state = ?, note = ?, updated_at = ? WHERE id = ? AND state = ?').run(to, note, this.now(), id, from).changes === 1; }
  setOrderHigh(id, price) { this.db.prepare('UPDATE bot_orders SET high_price = ?, updated_at = ? WHERE id = ?').run(String(price), this.now(), id); }
  addAlert({ userId, chain, token, wallet, card, bps, refPrice, refValue }) {
    const t = this.now();
    return Number(this.db.prepare('INSERT INTO bot_alerts (user_id, chain, token, wallet, card, bps, ref_price, ref_value, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run(userId, chain, token, wallet, JSON.stringify(card), bps, String(refPrice), String(refValue), t, t).lastInsertRowid);
  }
  alert(id) { const r = this.db.prepare('SELECT * FROM bot_alerts WHERE id = ?').get(id); return r ? { ...r, card: JSON.parse(r.card) } : null; }
  alerts(userId, state = 'active') { return this.db.prepare('SELECT * FROM bot_alerts WHERE user_id = ? AND state = ? ORDER BY id').all(userId, state).map(r => ({ ...r, card: JSON.parse(r.card) })); }
  /** Active alerts on a holding's sale value, `limit` of them after id `after` (each one costs a quote). */
  activeAlerts(limit = 200, after = 0) { return this.db.prepare("SELECT * FROM bot_alerts WHERE state = 'active' AND kind = 'hold' AND id > ? ORDER BY id LIMIT ?").all(after, limit).map(r => ({ ...r, card: JSON.parse(r.card) })); }
  /** Every active alert on a token itself: market cap, price move, DEX paid, migration. */
  tokenAlerts() { return this.db.prepare("SELECT * FROM bot_alerts WHERE state = 'active' AND kind != 'hold' ORDER BY id").all().map(r => ({ ...r, card: JSON.parse(r.card) })); }
  addTokenAlert({ userId, chain, token, card, kind, bps = 0, target = null, refPrice = '', refValue = '', counted = false }) {
    const t = this.now();
    return Number(this.db.prepare('INSERT INTO bot_alerts (user_id, chain, token, wallet, card, bps, ref_price, ref_value, created_at, updated_at, kind, target, counted) VALUES (?, ?, ?, 0, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run(userId, chain, token, JSON.stringify(card), bps, String(refPrice ?? ''), String(refValue ?? ''), t, t, kind, target, counted ? 1 : 0).lastInsertRowid);
  }
  /** The market cap an alert was set at, counted again with the card's supply. */
  recountAlert(id, refValue) { this.db.prepare('UPDATE bot_alerts SET ref_value = ?, counted = 1 WHERE id = ?').run(String(refValue), id); }
  /* The token watch (core/token-watch.mjs). Tokens are keyed as trades are: Solana mints as given, EVM lower-case. */
  tokenWatch(chain, token) { return this.db.prepare('SELECT * FROM bot_token_watch WHERE chain = ? AND token = ?').get(chain, token) ?? { chain, token, symbol: null, decimals: null, paid: null, paid_at: null, paid_no_at: null, mig: null, mig_at: null, mig_no_at: null, launchpad: null, curve: null }; }
  setTokenWatch(chain, token, set) {
    const cols = Object.keys(set).filter(k => ['symbol', 'decimals', 'paid', 'paid_at', 'paid_no_at', 'mig', 'mig_at', 'mig_no_at', 'launchpad', 'curve'].includes(k));
    if (!cols.length) return;
    this.db.prepare(`INSERT INTO bot_token_watch (chain, token, ${cols.join(', ')}) VALUES (?, ?, ${cols.map(() => '?').join(', ')}) ON CONFLICT(chain, token) DO UPDATE SET ${cols.map(c => `${c} = excluded.${c}`).join(', ')}`).run(chain, token, ...cols.map(c => set[c] ?? null));
  }
  milestone(userId, chain, token) { return this.db.prepare('SELECT opened, level FROM bot_milestones WHERE user_id = ? AND chain = ? AND token = ?').get(userId, chain, token) ?? null; }
  setMilestone(userId, chain, token, opened, level) { this.db.prepare('INSERT INTO bot_milestones (user_id, chain, token, opened, level, at) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(user_id, chain, token) DO UPDATE SET opened = excluded.opened, level = excluded.level, at = excluded.at').run(userId, chain, token, opened, level, this.now()); }
  /** Every trade after id `after`, oldest first: the token watch keeps open positions from them. */
  tradesAfter(after) { return this.db.prepare('SELECT id, user_id, network, token, side, native, tokens, usd, at FROM bot_trades WHERE id > ? ORDER BY id').all(after); }
  /** The value kept under `key`, set to `value` the first time it is asked for. */
  metaOnce(key, value) { this.db.prepare('INSERT OR IGNORE INTO bot_meta (key, value) VALUES (?, ?)').run(key, String(value)); return this.db.prepare('SELECT value FROM bot_meta WHERE key = ?').get(key).value; }
  /** Moves an alert on only from the state given, so it fires once. */
  setAlertState(id, from, to) { return this.db.prepare('UPDATE bot_alerts SET state = ?, updated_at = ? WHERE id = ? AND state = ?').run(to, this.now(), id, from).changes === 1; }

  /* Admin (Malik, 21 Dec 2026): bans, every user for a broadcast, and counts. */
  ban(userId, by) { this.db.prepare('INSERT OR REPLACE INTO bot_bans (user_id, by, at) VALUES (?, ?, ?)').run(userId, by, this.now()); }
  unban(userId) { return this.db.prepare('DELETE FROM bot_bans WHERE user_id = ?').run(userId).changes > 0; }
  banned(userId) { return !!this.db.prepare('SELECT 1 FROM bot_bans WHERE user_id = ?').get(userId); }
  userIds(platform) { return this.db.prepare('SELECT u.id FROM bot_users u LEFT JOIN bot_bans b ON b.user_id = u.id WHERE u.platform = ? AND b.user_id IS NULL ORDER BY u.created_at').all(platform).map(r => r.id); }
  stats(since) {
    const one = (sql, ...a) => Number(Object.values(this.db.prepare(sql).get(...a) ?? { n: 0 })[0] ?? 0);
    return {
      users: one('SELECT COUNT(*) FROM bot_users'), newUsers: one('SELECT COUNT(*) FROM bot_users WHERE created_at >= ?', since),
      telegram: one("SELECT COUNT(*) FROM bot_users WHERE platform = 'telegram'"), discord: one("SELECT COUNT(*) FROM bot_users WHERE platform = 'discord'"),
      active: one('SELECT COUNT(DISTINCT user_id) FROM bot_audit WHERE at >= ?', since), banned: one('SELECT COUNT(*) FROM bot_bans'),
      wallets: one('SELECT COUNT(*) FROM bot_wallets WHERE archived = 0'),
      launches: one('SELECT COUNT(*) FROM bot_launches'), newLaunches: one('SELECT COUNT(*) FROM bot_launches WHERE created_at >= ?', since),
      trades: one('SELECT COUNT(*) FROM bot_trades'), newTrades: one('SELECT COUNT(*) FROM bot_trades WHERE at >= ?', since),
      launchesByNetwork: this.db.prepare('SELECT network, COUNT(*) AS n FROM bot_launches GROUP BY network ORDER BY n DESC').all(),
    };
  }

  /*
   * Token cards outlive the chat session and restarts (Malik, 22 Dec 2026: "token cards shouldn't easily expire and
   * should be able to refresh even after months"). Each user keeps their last MAX_CARDS_KEPT cards.
   */
  saveCard(userId, card) {
    const id = Number(this.db.prepare('INSERT INTO bot_cards (user_id, data, at) VALUES (?, ?, ?)').run(userId, JSON.stringify(card), this.now()).lastInsertRowid);
    // Ids are shared by every user, so the oldest are counted per user (26 Dec 2026: comparing ids dropped a user's
    // cards once 2,000 cards had been opened by anyone, so cards a few days old stopped working).
    this.db.prepare('DELETE FROM bot_cards WHERE user_id = ? AND id < (SELECT id FROM bot_cards WHERE user_id = ? ORDER BY id DESC LIMIT 1 OFFSET ?)').run(userId, userId, MAX_CARDS_KEPT - 1);
    return id;
  }
  card(userId, id) { try { const r = this.db.prepare('SELECT data FROM bot_cards WHERE user_id = ? AND id = ?').get(userId, id); return r ? JSON.parse(r.data) : null; } catch { return null; } }
  updateCard(userId, id, card) { this.db.prepare('UPDATE bot_cards SET data = ?, at = ? WHERE user_id = ? AND id = ?').run(JSON.stringify(card), this.now(), userId, id); }
  /** A user's choices from /settings, as an object (empty until they change something). */
  settings(userId) { try { return JSON.parse(this.db.prepare('SELECT data FROM bot_settings WHERE user_id = ?').get(userId)?.data ?? '{}'); } catch { return {}; } }
  setSetting(userId, key, value) {
    const next = { ...this.settings(userId), [key]: value };
    this.db.prepare('INSERT INTO bot_settings (user_id, data) VALUES (?, ?) ON CONFLICT(user_id) DO UPDATE SET data = excluded.data').run(userId, JSON.stringify(next));
    return next;
  }

  /* ---------- referral and cashback (22 Dec 2026) ---------- */
  refCode(userId) { return this.db.prepare('SELECT code FROM bot_ref_codes WHERE user_id = ?').get(userId)?.code ?? null; }
  setRefCode(userId, code) { this.db.prepare('INSERT OR IGNORE INTO bot_ref_codes (user_id, code) VALUES (?, ?)').run(userId, code); return this.refCode(userId); }
  userByRefCode(code) {
    const c = String(code).toLowerCase();
    return this.db.prepare('SELECT user_id FROM bot_ref_aliases WHERE code = ?').get(c)?.user_id ?? this.db.prepare('SELECT user_id FROM bot_ref_codes WHERE code = ?').get(c)?.user_id ?? null;
  }
  /** Claims `code` (a username) for the user's referral link; false when someone else already holds it. */
  addRefAlias(userId, code) {
    this.db.prepare('INSERT OR IGNORE INTO bot_ref_aliases (code, user_id, at) VALUES (?, ?, ?)').run(String(code).toLowerCase(), userId, this.now());
    return this.db.prepare('SELECT user_id FROM bot_ref_aliases WHERE code = ?').get(String(code).toLowerCase())?.user_id === userId;
  }
  setUsername(userId, name) {
    const u = /^@?([A-Za-z0-9_]{3,32})$/.exec(String(name ?? ''))?.[1] ?? null;
    if ((this.username(userId) ?? null) === u) return;
    // A username belongs to one person at a time: whoever had it before no longer does.
    if (u) this.db.prepare('UPDATE bot_users SET username = NULL WHERE lower(username) = lower(?) AND id != ?').run(u, userId);
    this.db.prepare('UPDATE bot_users SET username = ? WHERE id = ?').run(u, userId);
  }
  /** Telegram users last seen with this username, newest first. Only a candidate: names change hands (send-user.mjs). */
  usersByUsername(name) { return this.db.prepare("SELECT id FROM bot_users WHERE lower(username) = lower(?) AND platform = 'telegram' ORDER BY created_at DESC LIMIT 5").all(String(name)).map(r => r.id); }
  recordTransfer({ from, to, network, token = null, kind, amount, tx }) {
    this.db.prepare('INSERT INTO bot_transfers (from_user, to_user, network, token, kind, amount, tx, at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)').run(from, to, network, token, kind, String(amount), tx, this.now());
  }
  /** Tokens other users sent this user on a network, newest first: contract addresses. */
  receivedTokens(userId, network, limit = 40) { return this.db.prepare('SELECT token FROM bot_transfers WHERE to_user = ? AND network = ? AND token IS NOT NULL GROUP BY token ORDER BY MAX(id) DESC LIMIT ?').all(userId, network, limit).map(r => r.token); }
  /** The people this user sent to last: [{ id, username }]. */
  recentRecipients(userId, limit = 4) { return this.db.prepare('SELECT t.to_user AS id, u.username FROM bot_transfers t JOIN bot_users u ON u.id = t.to_user WHERE t.from_user = ? GROUP BY t.to_user ORDER BY MAX(t.id) DESC LIMIT ?').all(userId, limit).map(r => ({ id: r.id, username: r.username ?? null })); }
  userByUsername(name) { return this.db.prepare('SELECT id FROM bot_users WHERE lower(username) = lower(?) ORDER BY created_at LIMIT 1').get(String(name))?.id ?? null; }
  /** Every user's wallet at `address` (EVM addresses in any case; Solana addresses exactly). */
  walletsAt(kind, address) {
    return kind === 'evm' ? this.db.prepare('SELECT * FROM bot_wallets WHERE kind = ? AND lower(address) = lower(?)').all(kind, String(address))
      : this.db.prepare('SELECT * FROM bot_wallets WHERE kind = ? AND address = ?').all(kind, String(address));
  }
  recordPayout({ userId, chain, kind, symbol, asset = null, amount, usd = null, tx = null }) {
    return Number(this.db.prepare('INSERT INTO bot_payouts (user_id, chain, kind, symbol, asset, amount, usd, tx, at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)').run(userId, chain, kind, symbol ?? null, asset, String(amount), usd == null || !Number.isFinite(usd) ? null : usd, tx ?? null, this.now()).lastInsertRowid);
  }
  /** One of a user's payouts, by id (a payout message's Swap button). */
  payoutRow(userId, id) { return this.db.prepare('SELECT * FROM bot_payouts WHERE id = ? AND user_id = ?').get(Number(id), userId) ?? null; }
  /** A user's payouts since `since`: { count, usd, unpriced, byKind: [{ kind, n, usd }], last: row | null }. */
  payoutStats(userId, since = 0) {
    const t = this.db.prepare('SELECT COUNT(*) AS n, COALESCE(SUM(usd), 0) AS usd, SUM(usd IS NULL) AS unpriced FROM bot_payouts WHERE user_id = ? AND at >= ?').get(userId, since);
    return { count: Number(t.n), usd: Math.round(Number(t.usd) * 100) / 100, unpriced: Number(t.unpriced ?? 0),
      byKind: this.db.prepare('SELECT kind, COUNT(*) AS n, COALESCE(SUM(usd), 0) AS usd FROM bot_payouts WHERE user_id = ? AND at >= ? GROUP BY kind ORDER BY n DESC, kind').all(userId, since).map(r => ({ kind: r.kind, n: Number(r.n), usd: Number(r.usd) })),
      last: this.db.prepare('SELECT * FROM bot_payouts WHERE user_id = ? ORDER BY at DESC, id DESC LIMIT 1').get(userId) ?? null };
  }
  /** True the first time a payout key is seen, false after: each payment is told once. */
  firstPayout(key) { return this.db.prepare('INSERT OR IGNORE INTO bot_payouts_told (key, at) VALUES (?, ?)').run(String(key).slice(0, 400), this.now()).changes > 0; }
  username(userId) { return this.db.prepare('SELECT username FROM bot_users WHERE id = ?').get(userId)?.username ?? null; }
  /** The people a user referred, newest first: [{ userId, at, username }], `limit` from `offset`. */
  referrals(referrer, { limit = 10, offset = 0 } = {}) {
    return this.db.prepare('SELECT r.user_id, r.at, u.username FROM bot_referrals r LEFT JOIN bot_users u ON u.id = r.user_id WHERE r.referrer = ? ORDER BY r.at DESC, r.user_id LIMIT ? OFFSET ?')
      .all(referrer, limit, offset).map(r => ({ userId: r.user_id, at: Number(r.at), username: r.username ?? null }));
  }
  /** Every trade of a user, oldest first (stats). */
  allTrades(userId) { return this.db.prepare('SELECT network, token, side, native, tokens, usd, at FROM bot_trades WHERE user_id = ? ORDER BY at, id').all(userId); }
  /** A user's trading volume in dollars since `since` (trades with a known dollar value). */
  volumeUsd(userId, since = 0) { return Number(this.db.prepare('SELECT COALESCE(SUM(usd), 0) AS v FROM bot_trades WHERE user_id = ? AND at >= ? AND usd IS NOT NULL').get(userId, since).v); }
  referrer(userId) { return this.db.prepare('SELECT referrer FROM bot_referrals WHERE user_id = ?').get(userId)?.referrer ?? null; }
  setReferrer(userId, referrer) { return this.db.prepare('INSERT OR IGNORE INTO bot_referrals (user_id, referrer, at) VALUES (?, ?, ?)').run(userId, referrer, this.now()).changes > 0; }
  referralCount(referrer) { return Number(this.db.prepare('SELECT COUNT(*) AS n FROM bot_referrals WHERE referrer = ?').get(referrer).n); }
  tradeCount(userId) { return Number(this.db.prepare('SELECT COUNT(*) AS n FROM bot_trades WHERE user_id = ?').get(userId).n); }
  /** The tier an admin started this user at (a partner), or null. */
  level(userId) { return this.db.prepare('SELECT level FROM bot_levels WHERE user_id = ?').get(userId)?.level ?? null; }
  /** The level an admin started this user at and when, or null: { level, at }. */
  levelStart(userId) { const r = this.db.prepare('SELECT level, at FROM bot_levels WHERE user_id = ?').get(userId); return r ? { level: r.level, at: Number(r.at) } : null; }
  /** Setting the level a user already has keeps its date, so the volume counted since then stays. */
  setLevel(userId, level, by) {
    this.db.prepare('INSERT INTO bot_levels (user_id, level, by, at) VALUES (?, ?, ?, ?) ON CONFLICT(user_id) DO UPDATE SET at = CASE WHEN level = excluded.level THEN at ELSE excluded.at END, level = excluded.level, by = excluded.by').run(userId, level, by, this.now());
  }
  clearLevel(userId) { return this.db.prepare('DELETE FROM bot_levels WHERE user_id = ?').run(userId).changes > 0; }
  partners() { return this.db.prepare('SELECT user_id, level FROM bot_levels ORDER BY at DESC LIMIT 50').all().map(r => ({ userId: r.user_id, level: r.level })); }
  credit({ userId, chain, kind, amount, source, tx }) {
    if (!(BigInt(amount) > 0n)) return;
    this.db.prepare('INSERT INTO bot_rewards (user_id, chain, kind, amount, source, tx, at) VALUES (?, ?, ?, ?, ?, ?, ?)').run(userId, chain, kind, String(amount), source, tx, this.now());
  }
  /** Per network: cashback and referral earned, claimed (sent or still sending) and what is left to claim. */
  rewardBalances(userId) {
    const out = new Map(), row = chain => { if (!out.has(chain)) out.set(chain, { chain, cash: 0n, ref: 0n, claimed: 0n }); return out.get(chain); };
    for (const r of this.db.prepare('SELECT chain, kind, amount FROM bot_rewards WHERE user_id = ?').all(userId)) row(r.chain)[r.kind] += BigInt(r.amount);
    for (const c of this.db.prepare("SELECT chain, amount FROM bot_claims WHERE user_id = ? AND state != 'failed'").all(userId)) row(c.chain).claimed += BigInt(c.amount);
    return [...out.values()].map(r => ({ ...r, available: r.cash + r.ref - r.claimed }));
  }
  /** Everything earned and not yet claimed, per network, across all users: what the rewards wallet owes. */
  rewardsOwed() {
    const out = new Map(), add = (chain, v) => out.set(chain, (out.get(chain) ?? 0n) + v);
    for (const r of this.db.prepare('SELECT chain, amount FROM bot_rewards').all()) add(r.chain, BigInt(r.amount));
    for (const c of this.db.prepare("SELECT chain, amount FROM bot_claims WHERE state != 'failed'").all()) add(c.chain, -BigInt(c.amount));
    return out;
  }
  addClaim({ userId, chain, amount, to }) { return Number(this.db.prepare("INSERT INTO bot_claims (user_id, chain, amount, to_address, state, at) VALUES (?, ?, ?, ?, 'sending', ?)").run(userId, chain, String(amount), to, this.now()).lastInsertRowid); }
  finishClaim(id, { state, tx = null }) { this.db.prepare('UPDATE bot_claims SET state = ?, tx = ? WHERE id = ?').run(state, tx, id); }

  /** What happened, never a key or code: callers pass addresses, amounts, networks and transaction hashes only. */
  audit(userId, action, detail = {}) { this.db.prepare('INSERT INTO bot_audit (user_id, action, detail, at) VALUES (?, ?, ?, ?)').run(userId, action, JSON.stringify(detail), this.now()); }
  auditLog(userId, limit = 20) { return this.db.prepare('SELECT action, detail, at FROM bot_audit WHERE user_id = ? ORDER BY id DESC LIMIT ?').all(userId, limit).map(r => ({ ...r, detail: JSON.parse(r.detail) })); }
}
