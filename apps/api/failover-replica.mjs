// Data copies for failover (Malik, 21 December 2026): the active server (apps/api/active-lease.mjs) uploads its state
// databases every minute to the backup bucket (encrypted, under elpida-replica/); a standby loads the latest copy into
// its own databases before it takes the lock. At most about a minute of saved data (a chat message, a terms
// acceptance) can be missing after a takeover; payouts are protected by the on-chain check that follows.
//
// Only state that cannot be rebuilt is copied: profiles and terms, chat, theses, analytics, upload admission and the
// keeper ledgers. Chain indexes rebuild themselves on each server. Each copy is a consistent snapshot (VACUUM INTO),
// encrypted with the backup key, stored under its own hash, and verified after download against the manifest.
import { DatabaseSync } from 'node:sqlite';
import { existsSync, mkdtempSync, rmSync, copyFileSync, writeFileSync, readFileSync } from 'node:fs';
import { join, basename } from 'node:path';
import { tmpdir } from 'node:os';
import { DeleteObjectCommand } from '@aws-sdk/client-s3';
import { encryptBackupFile, decryptBackupFile, fileHash, backupKey } from './backup-encryption.mjs';
import { storeFrom } from './backup-runner.mjs';

export const PREFIX = 'elpida-replica/';
export const REPLICA_FILES = Object.freeze(['wallet-profiles.sqlite', 'public-holder-chat.sqlite', 'public-theses.sqlite', 'site-analytics.sqlite', 'metadata-admission.sqlite',
  'v2-keeper.sqlite', 'v2-keeper-solana.sqlite', 'v2-rewards-solana.sqlite', 'elysium-price-relay.sqlite', 'launchlab-keeper-mainnet.sqlite',
  // The chat bots' users and sealed wallet keys (apps/bots): the standby must know every user's wallets.
  'chat-bots.sqlite']);
const NAME = /^[a-z0-9-]+\.sqlite$/;
const quote = s => `"${String(s).replaceAll('"', '""')}"`;

/** A consistent copy of a live SQLite database (other connections keep working). */
export function snapshot(path, target) { const db = new DatabaseSync(path); try { db.prepare('VACUUM INTO ?').run(target); } finally { db.close(); } }

/**
 * Loads `replica` into the live database at `path` in one transaction, through the server's own file (other open
 * connections see the new rows once it commits): every table of the copy replaces the same table here, by the columns
 * both have; tables only the copy has are created. A missing database is just copied in.
 */
export function merge(path, replica) {
  if (!existsSync(path)) { copyFileSync(replica, path); return; }
  const db = new DatabaseSync(path);
  try {
    db.exec('PRAGMA busy_timeout = 10000');
    db.prepare('ATTACH DATABASE ? AS r').run(replica);
    db.exec('BEGIN IMMEDIATE');
    try {
      for (const { name, sql } of db.prepare("SELECT name, sql FROM r.sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'").all()) {
        if (!db.prepare("SELECT 1 FROM main.sqlite_master WHERE type = 'table' AND name = ?").get(name)) db.exec(sql);
        const mine = new Set(db.prepare(`PRAGMA main.table_info(${quote(name)})`).all().map(c => c.name));
        const cols = db.prepare(`PRAGMA r.table_info(${quote(name)})`).all().map(c => c.name).filter(c => mine.has(c)).map(quote).join(', ');
        db.exec(`DELETE FROM main.${quote(name)}`);
        if (cols) db.exec(`INSERT INTO main.${quote(name)} (${cols}) SELECT ${cols} FROM r.${quote(name)}`);
      }
      db.exec('COMMIT');
    } catch (error) { db.exec('ROLLBACK'); throw error; }
    db.exec('DETACH DATABASE r');
  } finally { db.close(); }
}

export class FailoverReplica {
  constructor({ dataDir, store, key, files = REPLICA_FILES, host, canRun = () => true, intervalMs = 60_000, now = () => Date.now(), log = () => {} }) {
    Object.assign(this, { dataDir, store, key, files, host, canRun, intervalMs, now, log });
    this.sent = new Map(); this.state = { lastPush: null, lastPull: null, error: null };
  }
  async #putJson(name, value, dir) {
    const plain = join(dir, name), enc = plain + '.enc';
    writeFileSync(plain, JSON.stringify(value));
    await encryptBackupFile(plain, enc, this.key, PREFIX + name);
    await this.store.uploadVerified(PREFIX + name + '.enc', enc, await fileHash(enc));
  }
  async #getJson(name, dir) {
    const enc = join(dir, name + '.enc'), plain = join(dir, name);
    await this.store.download(PREFIX + name + '.enc', enc, 1_000_000);
    await decryptBackupFile(enc, plain, this.key, PREFIX + name);
    return JSON.parse(readFileSync(plain, 'utf8'));
  }

  /** The active server: uploads each changed database, then a manifest naming exactly those copies. */
  async push() {
    if (!this.canRun() || this.pushing) return;
    this.pushing = true;
    const dir = mkdtempSync(join(tmpdir(), 'elpida-replica-'));
    try {
      const files = {}, old = [];
      for (const name of this.files) {
        const path = join(this.dataDir, name);
        if (!NAME.test(name) || !existsSync(path)) continue;
        const copy = join(dir, name);
        snapshot(path, copy);
        const sha = await fileHash(copy), prev = this.sent.get(name);
        const object = `${PREFIX}${name.replace(/\.sqlite$/, '')}-${sha.slice(0, 16)}.enc`;
        if (prev?.sha !== sha) {
          const enc = copy + '.enc';
          await encryptBackupFile(copy, enc, this.key, name);
          await this.store.uploadVerified(object, enc, await fileHash(enc));
          if (prev) old.push(prev.object);
          this.sent.set(name, { sha, object });
        }
        files[name] = { sha, object };
      }
      if (!this.canRun()) return; // lost the lock meanwhile: never publish a manifest as a standby
      await this.#putJson('manifest.json', { version: 1, at: this.now(), host: this.host, files }, dir);
      for (const key of old) await this.store.client.send(new DeleteObjectCommand({ Bucket: this.store.bucket, Key: key })).catch(() => {});
      this.state.lastPush = new Date(this.now()).toISOString(); this.state.error = null;
    } catch (error) {
      this.state.error = String(error.code ?? error.name ?? 'REPLICA_FAILED').slice(0, 40);
      this.log({ event: 'failover_replica_push_failed', code: this.state.error });
    } finally { this.pushing = false; rmSync(dir, { recursive: true, force: true }); }
  }

  /** A standby, before taking over: loads every database in the latest manifest. Throws (the takeover waits) on any doubt. */
  async pull() {
    const dir = mkdtempSync(join(tmpdir(), 'elpida-replica-'));
    try {
      let manifest;
      try { manifest = await this.#getJson('manifest.json', dir); }
      catch (error) { if (/NoSuchKey|NotFound|404/.test(String(error.name ?? error.Code ?? error.message))) { this.log({ event: 'failover_replica_none' }); return null; } throw error; }
      if (manifest?.version !== 1 || typeof manifest.files !== 'object') throw new Error('Invalid replica manifest');
      // This server's own last copy (a restart of the active server): its databases are at least as new, and loading the
      // copy would undo whatever changed since that push (Altare, 21 Dec 2026: the keeper ledger repair, written just
      // before the server started, was replaced by the copy pushed a minute earlier). Only a missing file is loaded.
      const own = Boolean(this.host) && manifest.host === this.host;
      for (const [name, { sha, object }] of Object.entries(manifest.files)) {
        if (!NAME.test(name) || !this.files.includes(name) || !object?.startsWith(PREFIX)) continue;
        if (own && existsSync(join(this.dataDir, name))) continue;
        const enc = join(dir, basename(object)), copy = join(dir, name);
        await this.store.download(object, enc);
        await decryptBackupFile(enc, copy, this.key, name);
        if (await fileHash(copy) !== sha) throw new Error(`Replica ${name} does not match its manifest`);
        merge(join(this.dataDir, name), copy);
      }
      this.state.lastPull = new Date(this.now()).toISOString();
      this.log({ event: own ? 'failover_replica_own' : 'failover_replica_loaded', from: manifest.host, at: new Date(manifest.at).toISOString(), files: Object.keys(manifest.files).length });
      return manifest;
    } finally { rmSync(dir, { recursive: true, force: true }); }
  }
  /**
   * Before taking the lock. When this server was the last to hold it, its own databases are the newest there are, so an
   * unreachable bucket must not keep the site down; after another server was active, the copy is required.
   */
  async prepare({ lastHolder = false } = {}) {
    try { return await this.pull(); }
    catch (error) {
      if (!lastHolder) throw error;
      this.log({ event: 'failover_replica_skipped', code: String(error.code ?? error.name ?? 'REPLICA_FAILED').slice(0, 40) });
      return null;
    }
  }
  start() { this.timer = setInterval(() => this.push(), this.intervalMs); this.timer.unref?.(); }
  stop() { clearInterval(this.timer); }
  status() { return { ...this.state }; }
}

/** From the backup bucket settings (ELPIDA_BACKUP_S3_*, ELPIDA_BACKUP_ENCRYPTION_KEY) with the failover secret set; else null. */
export function configuredReplica({ env, dataDir, host, canRun, log }) {
  if (!env.ELPIDA_FAILOVER_SECRET) return null;
  try {
    for (const n of ['ELPIDA_BACKUP_S3_ENDPOINT', 'ELPIDA_BACKUP_S3_BUCKET', 'ELPIDA_BACKUP_S3_ACCESS_KEY_ID', 'ELPIDA_BACKUP_S3_SECRET_ACCESS_KEY']) if (!env[n]) return null;
    return new FailoverReplica({ dataDir, host, canRun, log, store: storeFrom(env, 'ELPIDA_BACKUP_S3_'), key: backupKey(env.ELPIDA_BACKUP_ENCRYPTION_KEY) });
  } catch { return null; }
}
