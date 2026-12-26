// Data copies for failover (21 December 2026): the active server uploads consistent, encrypted copies of its state
// databases; a standby loads them into its own live databases before taking over.
import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync, writeFileSync, readFileSync, existsSync, copyFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { randomBytes } from 'node:crypto';
import { FailoverReplica, PREFIX } from '../apps/api/failover-replica.mjs';

function memoryStore() {
  const objects = new Map();
  return { objects, bucket: 'b',
    async uploadVerified(key, file) { objects.set(key, readFileSync(file)); },
    async download(key, file) { if (!objects.has(key)) throw Object.assign(new Error('NoSuchKey'), { name: 'NoSuchKey' }); writeFileSync(file, objects.get(key), { flag: 'wx' }); },
    client: { send: async cmd => { objects.delete(cmd.input.Key); } } };
}

test('a restarted active server keeps its own newer data instead of loading its own older copy', async () => {
  const store = memoryStore(), key = randomBytes(32), altare = mkdtempSync(join(tmpdir(), 'a-'));
  const keeper = new DatabaseSync(join(altare, 'launchlab-keeper-mainnet.sqlite'));
  keeper.exec("CREATE TABLE claims (signature TEXT PRIMARY KEY); INSERT INTO claims VALUES ('OLD')");
  const self = new FailoverReplica({ dataDir: altare, store, key, host: 'altare', canRun: () => true });
  await self.push();
  keeper.exec("INSERT INTO claims VALUES ('REPAIRED')"); // written after the push, before the restart
  const logs = [];
  const restarted = new FailoverReplica({ dataDir: altare, store, key, host: 'altare', log: e => logs.push(e) });
  assert.equal((await restarted.pull()).host, 'altare');
  assert.deepEqual(keeper.prepare('SELECT signature FROM claims ORDER BY signature').all().map(r => r.signature), ['OLD', 'REPAIRED'], 'the newer local rows stay');
  assert.equal(logs.at(-1).event, 'failover_replica_own');
  // Its own copy still restores a database the server no longer has.
  const fresh = mkdtempSync(join(tmpdir(), 'a2-'));
  await new FailoverReplica({ dataDir: fresh, store, key, host: 'altare' }).pull();
  assert.deepEqual(new DatabaseSync(join(fresh, 'launchlab-keeper-mainnet.sqlite')).prepare('SELECT signature FROM claims').all().map(r => r.signature), ['OLD']);
  // Another server's copy is still loaded over the live data.
  const other = new FailoverReplica({ dataDir: altare, store, key, host: 'oracle' });
  await other.pull();
  assert.deepEqual(keeper.prepare('SELECT signature FROM claims').all().map(r => r.signature), ['OLD']);
});

test('the active server\'s data reaches the standby\'s live databases; only changed files upload; old copies go', async () => {
  const store = memoryStore(), key = randomBytes(32), oracle = mkdtempSync(join(tmpdir(), 'o-')), altare = mkdtempSync(join(tmpdir(), 'a-'));
  const profiles = new DatabaseSync(join(oracle, 'wallet-profiles.sqlite'));
  profiles.exec("PRAGMA journal_mode=WAL; CREATE TABLE accepted (wallet TEXT PRIMARY KEY, at INTEGER); INSERT INTO accepted VALUES ('0xabc', 1)");
  const keeper = new DatabaseSync(join(oracle, 'launchlab-keeper-mainnet.sqlite'));
  keeper.exec("CREATE TABLE creator_payouts (id INTEGER PRIMARY KEY, mint TEXT, lamports TEXT, signature TEXT); INSERT INTO creator_payouts VALUES (1, 'M', '5', 'SIG1')");
  let active = true;
  const writer = new FailoverReplica({ dataDir: oracle, store, key, host: 'oracle', canRun: () => active });
  await writer.push();
  const first = [...store.objects.keys()];
  assert.ok(first.includes(PREFIX + 'manifest.json.enc') && first.length === 3, first.join());
  // Altare's live database is open (an older copy with one more column) while it loads the copy.
  const live = new DatabaseSync(join(altare, 'wallet-profiles.sqlite'));
  live.exec("PRAGMA journal_mode=WAL; CREATE TABLE accepted (wallet TEXT PRIMARY KEY, at INTEGER, note TEXT); INSERT INTO accepted VALUES ('0xold', 0, 'stale')");
  const reader = new FailoverReplica({ dataDir: altare, store, key, host: 'altare' });
  const manifest = await reader.pull();
  assert.equal(manifest.host, 'oracle');
  assert.deepEqual(live.prepare('SELECT wallet, at FROM accepted').all().map(r => ({ ...r })), [{ wallet: '0xabc', at: 1 }], 'replaced, seen by the open connection');
  assert.equal(new DatabaseSync(join(altare, 'launchlab-keeper-mainnet.sqlite')).prepare('SELECT signature FROM creator_payouts').get().signature, 'SIG1', 'a missing database is copied in');
  // A second push with one change uploads one database and drops its old copy.
  profiles.exec("INSERT INTO accepted VALUES ('0xdef', 2)");
  await writer.push();
  const second = [...store.objects.keys()];
  assert.equal(second.length, 3); assert.notDeepEqual(second.sort(), first.sort());
  assert.ok(second.some(k => k.startsWith(PREFIX + 'launchlab-keeper-mainnet-')) && first.filter(k => k.startsWith(PREFIX + 'launchlab-keeper-mainnet-'))[0] === second.filter(k => k.startsWith(PREFIX + 'launchlab-keeper-mainnet-'))[0], 'unchanged: not uploaded again');
  // A standby never publishes a manifest.
  active = false; profiles.exec("INSERT INTO accepted VALUES ('0x999', 3)");
  const before = new Map(store.objects); await writer.push();
  assert.deepEqual([...store.objects.keys()].sort(), [...before.keys()].sort());
});

test('a standby refuses a copy that does not match its manifest, and takes over with its own data when there is none', async () => {
  const store = memoryStore(), key = randomBytes(32), a = mkdtempSync(join(tmpdir(), 'a-')), b = mkdtempSync(join(tmpdir(), 'b-'));
  assert.equal(await new FailoverReplica({ dataDir: b, store, key }).pull(), null, 'no copy yet');
  new DatabaseSync(join(a, 'public-holder-chat.sqlite')).exec("CREATE TABLE m (id INTEGER); INSERT INTO m VALUES (1)");
  await new FailoverReplica({ dataDir: a, store, key, host: 'altare' }).push();
  const obj = [...store.objects.keys()].find(k => k.includes('public-holder-chat'));
  const bytes = Buffer.from(store.objects.get(obj)); bytes[bytes.length - 20] ^= 1; store.objects.set(obj, bytes);
  await assert.rejects(new FailoverReplica({ dataDir: b, store, key }).pull(), 'tampered: refused (decryption or hash fails)');
  assert.equal(existsSync(join(b, 'public-holder-chat.sqlite')), false);
  await assert.rejects(new FailoverReplica({ dataDir: b, store, key: randomBytes(32) }).pull(), 'wrong key: refused');
});

test('an unreachable bucket blocks a takeover from another server, but not the last holder coming back', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'p-')), logs = [];
  const store = { download: async () => { throw Object.assign(new Error('down'), { code: 'ECONNREFUSED' }); } };
  const r = new FailoverReplica({ dataDir: dir, store, key: randomBytes(32), host: 'altare', log: e => logs.push(e) });
  await assert.rejects(r.prepare(), /down/);
  await assert.rejects(r.prepare({ lastHolder: false }), /down/);
  assert.equal(await r.prepare({ lastHolder: true }), null);
  assert.deepEqual(logs, [{ event: 'failover_replica_skipped', code: 'ECONNREFUSED' }]);
});
