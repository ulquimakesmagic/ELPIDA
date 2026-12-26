// Two servers, one lock (Malik, 21 December 2026): Oracle and Altare each run ActiveLease against the Cloudflare lock.
// Exactly one is active at any moment; the other takes over only after the active one has been silent for the lock's
// lifetime, and a server that cannot reach the lock stops signing a minute before it could be taken.
import test from 'node:test';
import assert from 'node:assert/strict';
import { ActiveLease, configuredLease, SAFETY_SECONDS } from '../apps/api/active-lease.mjs';
import { leaseRequest, LEASE_TTL } from '../ops/cloudflare/partial-service.js';
import { KeeperLease } from '../packages/core/keeper-lease.mjs';
import { DatabaseSync } from 'node:sqlite';
import { fakeD1 } from './helpers/fake-d1.mjs';

function cluster() {
  const db = fakeD1(); let clock = 1_800_000_000_000;
  const down = new Set(), log = [];
  const fetchFor = host => async (url, { body }) => {
    if (down.has(host)) throw Object.assign(new Error('network'), { code: 'ECONNRESET' });
    const { action } = JSON.parse(body);
    return { ok: true, status: 200, json: async () => leaseRequest(db, { host, action }, Math.floor(clock / 1000)) };
  };
  const prepared = [];
  const make = host => new ActiveLease({ host, secret: 's'.repeat(40), fetchImpl: fetchFor(host), now: () => clock, log: e => log.push(e), prepare: async () => { prepared.push(host); } });
  return { db, oracle: make('oracle'), altare: make('altare'), down, log, prepared, advance: s => { clock += s * 1000; } };
}

test('one active server at a time: Altare takes over only after Oracle is silent for the lock lifetime, and back', async () => {
  const c = cluster();
  await c.altare.tick();
  assert.equal(c.altare.isActive(), true, 'free lock: taken');
  assert.deepEqual(c.prepared, ['altare'], 'after loading the latest data and checking the wallets');
  await c.oracle.tick();
  assert.equal(c.oracle.isActive(), false, 'held: Oracle stays on standby');
  // Altare renews every 30 s; Oracle keeps checking and stays standby.
  for (let i = 0; i < 10; i++) { c.advance(30); await c.altare.tick(); await c.oracle.tick(); assert.equal(c.altare.isActive() && !c.oracle.isActive(), true); }
  // Altare goes dark (cannot reach the lock). It stops counting itself active SAFETY_SECONDS before the lock expires.
  c.down.add('altare');
  let both = false, lastActive = null;
  for (let t = 0; t <= LEASE_TTL + 60; t += 10) {
    c.advance(10); await c.altare.tick(); await c.oracle.tick();
    if (c.altare.isActive() && c.oracle.isActive()) both = true;
    if (c.altare.isActive()) lastActive = t;
  }
  assert.equal(both, false, 'never both active');
  assert.ok(lastActive <= LEASE_TTL - SAFETY_SECONDS, `Altare stopped by ${lastActive}s, a minute before the lock expired`);
  assert.equal(c.oracle.isActive(), true, 'Oracle took over once it expired');
  assert.deepEqual(c.prepared, ['altare', 'oracle']);
  // Altare comes back: it sees Oracle's lock and stays on standby.
  c.down.delete('altare'); c.advance(30); await c.altare.tick(); await c.oracle.tick();
  assert.deepEqual([c.oracle.isActive(), c.altare.isActive()], [true, false]);
  // A restart of the active server keeps the lock (it reads itself as the holder).
  const again = new ActiveLease({ host: 'oracle', secret: 's'.repeat(40), fetchImpl: c.oracle.fetchImpl, now: c.oracle.now });
  await again.tick(); assert.equal(again.isActive(), true);
});

test('a server whose takeover preparation fails stays on standby and tries again', async () => {
  const c = cluster();
  let fail = true;
  const s = new ActiveLease({ host: 'altare', secret: 's'.repeat(40), fetchImpl: c.altare.fetchImpl, now: c.altare.now, prepare: async () => { if (fail) throw new Error('replica unreachable'); } });
  await s.tick(); assert.equal(s.isActive(), false); assert.equal(s.status().error, 'lease_error');
  fail = false; await s.tick(); assert.equal(s.isActive(), true);
});

test('on the mainnet site the lock is required: no secret, never active; off it, everything runs as before', async () => {
  const noSecret = configuredLease({ env: { ELPIDA_MODE: 'mainnet' } });
  await noSecret.tick();
  assert.deepEqual([noSecret.required, noSecret.host, noSecret.isActive()], [true, 'oracle', false], 'Oracle with an old configuration stays on standby');
  assert.equal(configuredLease({ env: { ELPIDA_MODE: 'mainnet', ELPIDA_STAGING: '1' } }).host, 'altare');
  const testnet = configuredLease({ env: { ELPIDA_MODE: 'testnet' } });
  assert.deepEqual([testnet.required, testnet.isActive()], [false, true]);
  assert.throws(() => noSecret.assertActive(), e => e.code === 'lease_lost');
});

test('keepers obey it: on standby no local keeper lease is taken, so nothing signs', () => {
  const lease = new KeeperLease(new DatabaseSync(':memory:'), 'k_lock');
  let active = false;
  KeeperLease.external = () => active;
  try {
    assert.equal(lease.acquire(), false);
    assert.throws(() => lease.renew(), e => e.code === 'lease_lost');
    active = true;
    assert.equal(lease.acquire(), true);
  } finally { KeeperLease.external = null; }
});

test('the Solana keeper on standby signs nothing, and halts after a takeover if the wallet sent something its ledger lacks', async () => {
  const web3 = await import('@solana/web3.js');
  const { LaunchLabKeeper } = await import('../apps/api/launchlab-keeper.mjs');
  const { LAUNCHLAB_PROGRAM } = await import('../packages/solana/launchlab.mjs');
  const payer = web3.Keypair.generate(), other = web3.Keypair.generate().publicKey;
  const launchlab = { programId: LAUNCHLAB_PROGRAM.devnet, platformId: web3.Keypair.generate().publicKey.toBase58(), claimFeeWallet: payer.publicKey.toBase58(), globalConfigs: { SOL: web3.Keypair.generate().publicKey.toBase58() }, feeRate: '10000', creatorFeeRate: '0' };
  const idb = new DatabaseSync(':memory:'); idb.exec('CREATE TABLE trades (signature TEXT, idx INTEGER, mint TEXT, slot INTEGER, timestamp INTEGER, data TEXT)');
  const txs = { KNOWN: payer.publicKey, OURS: payer.publicKey, INCOMING: other };
  const connection = { getSignaturesForAddress: async () => Object.keys(txs).map(signature => ({ signature, err: null })),
    getTransaction: async s => ({ transaction: { message: { staticAccountKeys: [txs[s]] } } }) };
  let active = false;
  const k = new LaunchLabKeeper({ web3, connection, launchlab, network: { key: 'solana-devnet' }, payer, treasury: other.toBase58(), index: { db: idb }, canSign: () => active });
  await assert.rejects(k.sendOnce('x', []), e => e.code === 'lease_lost', 'standby: no signature');
  k.db.prepare("INSERT INTO claims(signature, at, lamports, treasury, creators, airdrop) VALUES('KNOWN', 1, '1', '0', '0', '1')").run();
  assert.deepEqual(await k.reconcile(), ['OURS'], 'a transaction the wallet signed and the ledger lacks; incoming transfers do not count');
  active = true;
  await assert.rejects(k.sendOnce('x', []), e => e.code === 'LAUNCHLAB_RECONCILE', 'halted until checked');
});

// 21 Dec 2026: a web merge of #594 dropped the Worker's lock routing and the Solana keeper's lock check without any test
// failing to parse. These guard the wiring itself.
test('the failover wiring is in place: Worker routing, every signer gated', async () => {
  const { readFileSync } = await import('node:fs');
  const read = p => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');
  const w = read('ops/cloudflare/partial-service.js'), server = read('apps/api/server.mjs'), keeper = read('apps/api/launchlab-keeper.mjs');
  assert.match(w, /if\(lease\?\.active&&lease\.holder==='oracle'\)return await fetch\(request\);/);
  assert.match(w, /if\(lease\?\.active&&lease\.holder==='altare'\)return await fromStandby\(request,url\);/);
  assert.match(server, /configuredLaunchLabKeeper\(\{env:process\.env,canSign,/);
  assert.match(server, /KeeperLease\.external = \(\) => activeLease\.isActive\(\);/);
  assert.match(server, /createElysiumRelay\(\{[^)]*canSign,/);
  assert.match(server, /backupRunner\.canRun=canSign;/);
  assert.match(keeper, /metadataDocument = null, swapper = null, holderAccounts = null, canSign = null,/);
  assert.match(keeper, /new LaunchLabKeeper\(\{[^)]*metadataDocument, canSign \}\)/);
  assert.match(read('apps/api/launchlab-holder-swap.mjs'), /if \(keeper\.canSign && !keeper\.canSign\(\)\) throw/);
});

test('a takeover that cannot finish says why once per reason, and names the step', async () => {
  const c = cluster();
  let code = 'ECONNREFUSED';
  const s = new ActiveLease({ host: 'altare', secret: 's'.repeat(40), fetchImpl: c.altare.fetchImpl, now: c.altare.now, log: e => c.log.push(e), prepare: async () => { if (code) throw Object.assign(new Error('secret detail'), { code }); } });
  await s.tick(); await s.tick();
  const blocked = () => c.log.filter(e => e.event === 'failover_blocked');
  assert.deepEqual(blocked().map(e => [e.step, e.code]), [['prepare', 'ECONNREFUSED']]);
  assert.equal(JSON.stringify(blocked()).includes('secret detail'), false);
  code = null; c.down.add('altare'); await s.tick();
  assert.deepEqual(blocked().map(e => e.step), ['prepare', 'lock']);
  c.down.clear(); await s.tick(); assert.equal(s.isActive(), true);
});

test('preparation is told whether this server was the last to hold the lock, also after it expired', async () => {
  const c = cluster(), seen = [];
  const make = host => new ActiveLease({ host, secret: 's'.repeat(40), fetchImpl: c[host].fetchImpl, now: c.altare.now, prepare: async o => { seen.push([host, o.lastHolder]); } });
  await make('altare').tick(); c.advance(LEASE_TTL + 1);
  await make('altare').tick(); c.advance(LEASE_TTL + 1);
  await make('oracle').tick();
  assert.deepEqual(seen, [['altare', false], ['altare', true], ['oracle', false]]);
});
