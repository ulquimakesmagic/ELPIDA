// The weekly data copy for a manual download (26 December 2026).
import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { WeeklyCopy, configuredWeeklyCopy, weeklySlot } from '../apps/api/weekly-copy.mjs';

const WEEK = 7 * 86_400_000, monday = Date.parse('2026-12-28T04:00:00Z');
function setup(options = {}) {
  const root = mkdtempSync(join(tmpdir(), 'weekly-')), dataDir = join(root, 'data'), outDir = join(root, 'copies'), logs = [];
  mkdirSync(join(dataDir, 'ipfs-content'), { recursive: true });
  const db = new DatabaseSync(join(dataDir, 'chat-bots.sqlite'));
  db.exec("PRAGMA journal_mode = WAL; CREATE TABLE users (id TEXT); INSERT INTO users VALUES ('a')");
  for (const f of ['token-metadata.json', 'ipfs-content/x.json', 'circle-test-wallets.json', 'solana-vanity-mints.json']) writeFileSync(join(dataDir, f), '{}');
  writeFileSync(join(dataDir, `public-8453-0x${'a'.repeat(40)}.sqlite`), 'index');
  const clock = { now: monday };
  return { root, dataDir, outDir, db, logs, clock, copy: new WeeklyCopy({ dataDir, outDir, now: () => clock.now, log: e => logs.push(e), ...options }) };
}

test('the slot is Monday 04:00 UTC, before and after the hour and on Sunday', () => {
  assert.equal(weeklySlot(monday), monday);
  assert.equal(weeklySlot(monday - 1), monday - WEEK);
  assert.equal(weeklySlot(Date.parse('2027-01-03T23:59:00Z')), monday);
});

test('a copy made while the database is open holds the latest rows, and leaves out indexes and plain keys', async () => {
  const { copy, outDir, db, logs } = setup();
  db.exec("INSERT INTO users VALUES ('still in the WAL')");
  await copy.tick();
  const [name] = copy.copies(), dir = join(outDir, name);
  assert.equal(name, 'elpida-copy-2026-12-28T0400Z');
  assert.deepEqual(readdirSync(dir).sort(), ['MANIFEST.json', 'chat-bots.sqlite', 'ipfs-content', 'token-metadata.json']);
  assert.ok(existsSync(join(dir, 'ipfs-content/x.json')));
  assert.equal(new DatabaseSync(join(dir, 'chat-bots.sqlite'), { readOnly: true }).prepare('SELECT count(*) n FROM users').get().n, 2);
  assert.match(JSON.parse(readFileSync(join(dir, 'MANIFEST.json'))).files['chat-bots.sqlite'].sha256, /^[a-f0-9]{64}$/);
  assert.equal(logs.at(-1).event, 'weekly_copy_made');
  db.close();
});

test('one copy a week, caught up after downtime, three kept, other files untouched', async () => {
  const { copy, outDir, clock } = setup();
  await copy.tick(); clock.now += 86_400_000; await copy.tick();
  assert.equal(copy.copies().length, 1);
  writeFileSync(join(outDir, 'mine.txt'), 'x');
  for (let i = 1; i <= 4; i++) { clock.now = monday + i * WEEK + 7_200_000; await copy.tick(); }
  assert.deepEqual(copy.copies(), ['elpida-copy-2027-01-11T0600Z', 'elpida-copy-2027-01-18T0600Z', 'elpida-copy-2027-01-25T0600Z']);
  assert.ok(existsSync(join(outDir, 'mine.txt')));
});

test('a failed copy leaves nothing behind, keeps the older one and waits an hour', async () => {
  const { copy, dataDir, outDir, clock, logs } = setup();
  await copy.tick();
  writeFileSync(join(dataDir, 'broken.sqlite'), 'not a database, only text that is long enough to be read as a header'.repeat(20));
  clock.now += WEEK; await copy.tick(); await copy.tick();
  assert.equal(logs.filter(l => l.event === 'weekly_copy_failed').length, 1);
  assert.deepEqual(readdirSync(outDir), ['elpida-copy-2026-12-28T0400Z']);
  clock.now += 3_600_000; await copy.tick();
  assert.equal(logs.filter(l => l.event === 'weekly_copy_failed').length, 2);
});

test('only the active mainnet server at Altare makes copies, beside its data folder', async () => {
  const { copy, dataDir } = setup({ canRun: () => false });
  await copy.tick(); assert.equal(copy.copies().length, 0);
  const lease = { required: true, host: 'altare', isActive: () => true }, env = { ELPIDA_DATA_DIR: dataDir };
  assert.equal(configuredWeeklyCopy({ env, dataDir, lease }).outDir, join(dataDir, '..', 'elpida-weekly-copies'));
  assert.equal(configuredWeeklyCopy({ env, dataDir, lease: { ...lease, host: 'oracle' } }), null);
  assert.equal(configuredWeeklyCopy({ env, dataDir, lease: { ...lease, required: false } }), null);
  assert.equal(configuredWeeklyCopy({ env: {}, dataDir, lease }), null);
});
