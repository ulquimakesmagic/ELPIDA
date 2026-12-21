import { DatabaseSync } from 'node:sqlite';

/** Cloudflare D1's statement API over node:sqlite (D1 is SQLite). */
export function fakeD1() {
  const db = new DatabaseSync(':memory:');
  const stmt = (sql, args = []) => ({ bind: (...a) => stmt(sql, a), first: async () => db.prepare(sql).get(...args) ?? null, run: async () => db.prepare(sql).run(...args), all: async () => ({ results: db.prepare(sql).all(...args) }) });
  return { prepare: sql => stmt(sql), raw: db };
}
