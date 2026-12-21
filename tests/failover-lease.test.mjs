// The active-server lock (Malik, 21 December 2026): one server at a time runs keepers and takes writes; the Worker sends
// everyone to it; the other takes over only after the holder has been silent for LEASE_TTL.
import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import worker, { leaseRequest, leaseSignature, LEASE_TTL } from '../ops/cloudflare/partial-service.js';

/** Cloudflare D1's statement API over node:sqlite (D1 is SQLite). */
export function fakeD1() {
  const db = new DatabaseSync(':memory:');
  const stmt = (sql, args = []) => ({ bind: (...a) => stmt(sql, a), first: async () => db.prepare(sql).get(...args) ?? null, run: async () => db.prepare(sql).run(...args), all: async () => ({ results: db.prepare(sql).all(...args) }) });
  return { prepare: sql => stmt(sql), raw: db };
}

test('the lock: one holder; renewing keeps it; the other gets it only once it has expired, with a new token', async () => {
  const db = fakeD1(); let now = 1_000;
  const a = await leaseRequest(db, { host: 'oracle', action: 'acquire' }, now);
  assert.deepEqual([a.granted, a.holder, a.token, a.expires], [true, 'oracle', 1, now + LEASE_TTL]);
  const b = await leaseRequest(db, { host: 'altare', action: 'acquire' }, now + 10);
  assert.deepEqual([b.granted, b.holder], [false, 'oracle'], 'held: refused');
  assert.equal((await leaseRequest(db, { host: 'altare', action: 'renew' }, now + 10)).granted, false, 'only the holder renews');
  now += 100; const r = await leaseRequest(db, { host: 'oracle', action: 'renew' }, now);
  assert.deepEqual([r.granted, r.token, r.expires], [true, 1, now + LEASE_TTL], 'renewing keeps the token');
  assert.equal((await leaseRequest(db, { host: 'altare', action: 'acquire' }, now + LEASE_TTL - 1)).granted, false, 'not before it expires');
  const t = await leaseRequest(db, { host: 'altare', action: 'acquire' }, now + LEASE_TTL);
  assert.deepEqual([t.granted, t.holder, t.token], [true, 'altare', 2], 'expired: taken, new token');
  assert.equal((await leaseRequest(db, { host: 'oracle', action: 'renew' }, now + LEASE_TTL + 5)).granted, false, 'the old holder cannot renew it back');
  await leaseRequest(db, { host: 'oracle', action: 'release' }, now + LEASE_TTL + 6);
  assert.equal((await leaseRequest(db, { host: 'altare', action: 'status' }, now + LEASE_TTL + 6)).holder, 'altare', 'only the holder can release');
  await leaseRequest(db, { host: 'altare', action: 'release' }, now + LEASE_TTL + 7);
  const free = await leaseRequest(db, { host: 'oracle', action: 'acquire' }, now + LEASE_TTL + 8);
  assert.deepEqual([free.granted, free.token], [true, 3], 'released: free at once');
});

test('the Worker: signed lock requests only; visitors go to the holder', async t => {
  const site = 'https://elpida.fun', secret = 'x'.repeat(40), env = { LEASE_DB: fakeD1(), LEASE_SECRET: secret }, old = globalThis.fetch;
  t.after(() => { globalThis.fetch = old; });
  const seen = [];
  globalThis.fetch = async (url, opts) => {
    if (url instanceof Request) { seen.push(['oracle', new URL(url.url).pathname]); return new Response('oracle'); }
    const u = new URL(url);
    if (u.hostname === 'elpida-staging.go.altare.global') { seen.push(['altare', u.pathname, opts?.method, opts?.headers?.get?.('cookie')]); return new Response('altare', { headers: { 'Set-Cookie': 'elpida_session=abc; Path=/' } }); }
    return new Response('{}', { status: 503 });
  };
  const call = async (host, action, { ts = Math.floor(Date.now() / 1000), sig } = {}) => {
    const body = JSON.stringify({ host, action, ts });
    return worker.fetch(new Request(site + '/__elpida/lease', { method: 'POST', body, headers: { 'X-Elpida-Lease': sig ?? await leaseSignature(secret, ts, body) } }), env);
  };
  assert.equal((await call('altare', 'acquire', { sig: 'a'.repeat(64) })).status, 401, 'bad signature');
  assert.equal((await call('altare', 'acquire', { ts: Math.floor(Date.now() / 1000) - 120 })).status, 401, 'old timestamp');
  assert.equal((await call('mars', 'acquire')).status, 400);
  const got = await (await call('altare', 'acquire')).json();
  assert.equal(got.granted, true);
  // Altare holds it: everything goes there, cookies and POSTs included, and its Set-Cookie comes back.
  const r = await worker.fetch(new Request(site + '/api/identity/save', { method: 'POST', body: '{}', headers: { cookie: 'elpida_session=abc', 'content-type': 'application/json' } }), env);
  assert.equal(await r.text(), 'altare'); assert.equal(r.headers.get('X-Elpida-Origin'), 'standby-active'); assert.equal(r.headers.get('Set-Cookie'), 'elpida_session=abc; Path=/');
  assert.deepEqual(seen.at(-1), ['altare', '/api/identity/save', 'POST', 'elpida_session=abc']);
  // Without the lock set up, the Worker answers the lock endpoint 503 and routes as before.
  assert.equal((await worker.fetch(new Request(site + '/__elpida/lease', { method: 'POST', body: '{}' }), {})).status, 503);
});
