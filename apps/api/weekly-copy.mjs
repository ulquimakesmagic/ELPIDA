// A weekly copy of the server's data for a manual download (Malik, 26 December 2026): Altare's own backup needs the
// server stopped for more than ten minutes, so the active server makes the copy itself while the site stays up.
//
// Each copy is a dated folder beside the data directory. Databases are copied with SQLite's online backup (committed
// WAL state included) and checked; a folder gets its final name only when it is complete. The copies stay on the same
// disk until someone downloads them: they protect against a mistake or a bad update, not against losing the server.
// Bot wallet keys in the copy stay sealed; restoring them also needs the settings file, which is never copied here.
import { DatabaseSync, backup } from 'node:sqlite';
import { cpSync, existsSync, lstatSync, mkdirSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileHash } from './backup-encryption.mjs';

const HOUR = 3_600_000, WEEK = 7 * 24 * HOUR;
const COPY = /^elpida-copy-(\d{4}-\d{2}-\d{2})T(\d{2})(\d{2})Z$/;
// Rebuilt from the chain or the site, or (the Circle test wallets and the pool of unused mint keys) plain keys that
// must not be duplicated.
const LEFT_OUT = [/^public-[0-9]+-0x[a-fA-F0-9]{40}\.sqlite$/, /^public-solana-.+\.sqlite$/, /^thumbnails$/, /^circle-test-wallets\.json/, /^solana-vanity-mints\.json/, /-(wal|shm|journal)$/, /\.tmp$/];

/** The latest Monday 04:00 UTC (05:00 in Lagos) at or before `now`. */
export function weeklySlot(now) {
  const d = new Date(now), slot = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() - (d.getUTCDay() + 6) % 7, 4);
  return slot > now ? slot - WEEK : slot;
}
const madeAt = name => { const m = COPY.exec(name); return m ? Date.parse(`${m[1]}T${m[2]}:${m[3]}:00Z`) : null; };

export class WeeklyCopy {
  constructor({ dataDir, outDir, canRun = () => true, keep = 3, now = () => Date.now(), log = () => {} }) {
    Object.assign(this, { dataDir: resolve(dataDir), outDir: resolve(outDir), canRun, keep, now, log });
    if (this.outDir === this.dataDir || this.outDir.startsWith(this.dataDir + '/')) throw new Error('Copies must be outside the live data directory');
    this.failedAt = null;
  }
  /** Finished copies, oldest first. */
  copies() { return existsSync(this.outDir) ? readdirSync(this.outDir).filter(n => madeAt(n) !== null).sort() : []; }

  /** Makes this week's copy when it is missing, also when the server was down at the hour. A failure waits an hour. */
  async tick() {
    const now = this.now();
    if (this.running || !this.canRun() || (this.failedAt !== null && now - this.failedAt < HOUR)) return;
    this.running = true;
    try {
      const last = this.copies().at(-1);
      if (last && madeAt(last) >= weeklySlot(now)) return;
      await this.make(now);
      this.failedAt = null;
    } catch (error) {
      this.failedAt = now;
      this.log({ event: 'weekly_copy_failed', code: String(error.code ?? error.name ?? 'COPY_FAILED').slice(0, 40) });
    } finally { this.running = false; }
  }

  async make(now) {
    const name = 'elpida-copy-' + new Date(now).toISOString().slice(0, 16).replace(/:/g, '') + 'Z';
    const partial = join(this.outDir, 'in-progress'), files = [];
    mkdirSync(this.outDir, { recursive: true, mode: 0o700 });
    rmSync(partial, { recursive: true, force: true }); // only ever our own unfinished copy
    mkdirSync(partial, { mode: 0o700 });
    try {
      for (const entry of readdirSync(this.dataDir)) {
        const source = join(this.dataDir, entry), target = join(partial, entry);
        if (LEFT_OUT.some(p => p.test(entry)) || lstatSync(source).isSymbolicLink()) continue;
        if (!entry.endsWith('.sqlite')) { cpSync(source, target, { recursive: true }); if (statSync(target).isFile()) files.push(entry); continue; }
        const db = new DatabaseSync(source, { readOnly: true });
        try { await backup(db, target); } finally { db.close(); }
        const copy = new DatabaseSync(target);
        // One self-contained file: without this, checking a WAL database leaves -wal and -shm files beside it.
        try { copy.exec('PRAGMA journal_mode = DELETE'); if (Object.values(copy.prepare('PRAGMA quick_check(1)').get())[0] !== 'ok') throw Object.assign(new Error('Damaged copy'), { code: 'COPY_DAMAGED' }); } finally { copy.close(); }
        files.push(entry);
      }
      if (!files.some(f => f.endsWith('.sqlite'))) throw Object.assign(new Error('No databases found'), { code: 'COPY_EMPTY' });
      const manifest = { version: 1, at: new Date(now).toISOString(), files: {} };
      for (const file of files) manifest.files[file] = { bytes: statSync(join(partial, file)).size, sha256: await fileHash(join(partial, file)) };
      writeFileSync(join(partial, 'MANIFEST.json'), JSON.stringify(manifest, null, 2));
      renameSync(partial, join(this.outDir, name));
    } catch (error) { rmSync(partial, { recursive: true, force: true }); throw error; }
    // Older copies go only after the new one is complete, and only folders this class named.
    const old = this.copies().slice(0, -this.keep);
    for (const n of old) rmSync(join(this.outDir, n), { recursive: true, force: true });
    this.log({ event: 'weekly_copy_made', name, files: files.length, bytes: files.reduce((n, f) => n + statSync(join(this.outDir, name, f)).size, 0), removed: old.length });
    return name;
  }
  // The first look waits five minutes, so a start is never slowed down by a copy.
  start() { this.first = setTimeout(() => this.tick(), 300_000); this.timer = setInterval(() => this.tick(), 600_000); this.first.unref?.(); this.timer.unref?.(); }
  stop() { clearTimeout(this.first); clearInterval(this.timer); }
}

/** On the mainnet site at Altare only: its data folder has a lasting folder beside it. Elsewhere null. */
export function configuredWeeklyCopy({ env, dataDir, lease, log }) {
  if (!env.ELPIDA_DATA_DIR || !lease.required || lease.host !== 'altare') return null;
  return new WeeklyCopy({ dataDir, outDir: join(dirname(resolve(dataDir)), 'elpida-weekly-copies'), canRun: () => lease.isActive(), log });
}
