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
  }
  close() { try { this.db.close(); } catch {} }

  user(id) { return this.db.prepare('SELECT * FROM bot_users WHERE id = ?').get(id) ?? null; }
  ensureUser(id, platform) {
    this.db.prepare('INSERT OR IGNORE INTO bot_users (id, platform, created_at) VALUES (?, ?, ?)').run(id, platform, this.now());
    return this.user(id);
  }
  updateUser(id, fields) {
    const keys = Object.keys(fields).filter(k => ['totp_sealed', 'totp_enabled', 'totp_last_step', 'totp_failures', 'totp_locked_until', 'default_evm', 'default_sol', 'terms_at'].includes(k));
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
    this.db.prepare('INSERT INTO bot_trades (user_id, network, token, wallet, side, native, tokens, tx, at, usd) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run(userId, network, network === 'solana' ? token : token.toLowerCase(), wallet, side, String(native), String(tokens), tx, this.now(), dollars);
  }
  // Solana mints are case-sensitive and stored as given; EVM addresses are stored lower-case.
  trades(userId, network, token) { return this.db.prepare('SELECT * FROM bot_trades WHERE user_id = ? AND network = ? AND token = ? ORDER BY id').all(userId, network, network === 'solana' ? token : token.toLowerCase()); }
  /** Every token this user launched or traded here, as { network, token }. */
  knownTokens(userId) {
    return this.db.prepare("SELECT DISTINCT network, CASE WHEN network = 'solana' THEN token ELSE lower(token) END AS token FROM (SELECT network, token FROM bot_trades WHERE user_id = ? UNION SELECT network, token FROM bot_launches WHERE user_id = ? AND token IS NOT NULL)").all(userId, userId);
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
    this.db.prepare('DELETE FROM bot_cards WHERE user_id = ? AND id <= ?').run(userId, id - MAX_CARDS_KEPT);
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

  /** What happened, never a key or code: callers pass addresses, amounts, networks and transaction hashes only. */
  audit(userId, action, detail = {}) { this.db.prepare('INSERT INTO bot_audit (user_id, action, detail, at) VALUES (?, ?, ?, ?)').run(userId, action, JSON.stringify(detail), this.now()); }
  auditLog(userId, limit = 20) { return this.db.prepare('SELECT action, detail, at FROM bot_audit WHERE user_id = ? ORDER BY id DESC LIMIT ?').all(userId, limit).map(r => ({ ...r, detail: JSON.parse(r.detail) })); }
}
