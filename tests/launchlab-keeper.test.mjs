// The LaunchLab keeper (apps/api/launchlab-keeper.mjs): Elpida's platform fees are claimed, 2/7 go to the treasury at
// once and 5/7 wait for the monthly trader airdrop, which is planned with the EVM rules and pushed in journaled
// batches that a restart resumes without paying anyone twice.
import test from 'node:test';
import assert from 'node:assert/strict';
import * as web3 from '@solana/web3.js';
import { DatabaseSync } from 'node:sqlite';
import { LaunchLabKeeper, splitClaim, previousMonth, configuredLaunchLabKeeper } from '../apps/api/launchlab-keeper.mjs';
import { launchlabTables } from '../packages/indexer/launchlab-sync.mjs';
import { createLaunchLab, IX, LAUNCHLAB_PROGRAM, WSOL_MINT } from '../packages/solana/launchlab.mjs';

const payer = web3.Keypair.generate(), treasury = web3.Keypair.generate().publicKey, platformId = web3.Keypair.generate().publicKey;
const launchlab = { programId: LAUNCHLAB_PROGRAM.devnet, platformId: platformId.toBase58(), claimFeeWallet: payer.publicKey.toBase58(), globalConfigs: { SOL: web3.Keypair.generate().publicKey.toBase58() } };
const ll = createLaunchLab(web3, { cluster: 'devnet' });
const DAY = 86_400, DEC = Date.UTC(2026, 11, 1) / 1000, JAN = Date.UTC(2027, 0, 1) / 1000;

function index() {
  const db = new DatabaseSync(':memory:');
  db.exec('CREATE TABLE trades (signature TEXT, idx INTEGER, mint TEXT, slot INTEGER, timestamp INTEGER, data TEXT)'); launchlabTables(db);
  const firstSeen = new Map();
  return { db, firstSeen: w => firstSeen.get(w) ?? null, addTrade(account, timestamp, quoteSol, launchlabTrade = true) {
    db.prepare('INSERT INTO trades VALUES(?,?,?,?,?,?)').run(`s${timestamp}${account}`, 0, 'MINT', 1, timestamp, JSON.stringify({ account, quoteRaw: String(BigInt(Math.round(quoteSol * 1e9))), feeRaw: String(BigInt(Math.round(quoteSol * 1e7))), launchlab: launchlabTrade || undefined }));
    if (!firstSeen.has(account)) firstSeen.set(account, timestamp - 30 * DAY);
  } };
}
function chain({ vault = 0n, lamports = 10n * 1_000_000_000n } = {}) {
  const sent = [], landed = new Map();
  const connection = {
    vault, lamports, height: 100, timeoutAfterLanding: 0,
    getTokenAccountBalance: async () => ({ value: { amount: String(connection.vault) } }), getBalance: async () => Number(connection.lamports),
    getLatestBlockhash: async () => ({ blockhash: web3.Keypair.generate().publicKey.toBase58(), lastValidBlockHeight: connection.height + 150 }),
    getBlockHeight: async () => connection.height,
    sendRawTransaction: async raw => {
      const tx = web3.Transaction.from(raw), signature = bs58(tx.signature);
      sent.push(tx.instructions); landed.set(signature, true);
      if (tx.instructions.some(ix => ix.data.length >= 8 && ix.data[0] === 117 && ix.data[1] === 241)) connection.vault = 0n; // the claim empties the vault
      connection.lamports -= transfers(tx.instructions).reduce((a, [, v]) => a + v, 0n);
      return signature;
    },
    confirmTransaction: async () => { if (connection.timeoutAfterLanding) { connection.timeoutAfterLanding--; throw new Error('confirmation timed out'); } return { value: { err: null } }; },
    getSignatureStatuses: async signatures => ({ value: signatures.map(x => (landed.has(x) ? { err: null, confirmationStatus: 'confirmed' } : null)) }),
  };
  return { connection, sent };
}
const B58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
function bs58(bytes) { let n = 0n; for (const b of bytes) n = n * 256n + BigInt(b); let out = ''; while (n > 0n) { out = B58[Number(n % 58n)] + out; n /= 58n; } for (const b of bytes) { if (b !== 0) break; out = '1' + out; } return out; }
function keeper({ now, idx = index(), c = chain(), ...rest } = {}) {
  const k = new LaunchLabKeeper({ web3, connection: c.connection, launchlab, network: { key: 'solana-devnet' }, payer, treasury, index: idx, now: () => now, priceUsd: async () => 100, settleSeconds: 3_600, ...rest });
  return { k, c, idx };
}
const transfers = instructions => instructions.filter(ix => ix.programId.equals(web3.SystemProgram.programId)).map(ix => [ix.keys[1].pubkey.toBase58(), ix.data.readBigUInt64LE(4)]);

test('fees split 2/7 treasury and 5/7 airdrop: 0.20% and 0.50% of the 0.70% platform fee', () => {
  assert.deepEqual(splitClaim(7_000_000n), { treasury: 2_000_000n, airdrop: 5_000_000n });
  assert.deepEqual(splitClaim(1n), { treasury: 0n, airdrop: 1n });
  assert.deepEqual(previousMonth(JAN + 5), { id: '2026-12', start: DEC, end: JAN });
  assert.deepEqual(previousMonth(DEC + 5).id, '2026-11');
});

test('a claim sweeps the platform vault to SOL and pays the treasury its share in the same tick; below the minimum it waits', async () => {
  const { k, c } = keeper({ now: DEC + DAY });
  c.connection.vault = 5_000_000n; await k.claim();
  assert.equal(c.sent.length, 0, 'under 0.01 SOL: no claim');
  c.connection.vault = 70_000_000n; await k.claim();
  const [claimTx, treasuryTx] = c.sent;
  const claimIx = claimTx.find(ix => Buffer.from(ix.data.subarray(0, 8)).equals(Buffer.from(IX.claimPlatformFeeFromVault)));
  assert.equal(claimIx.keys[0].pubkey.toBase58(), payer.publicKey.toBase58());
  assert.equal(claimIx.keys[3].pubkey.toBase58(), ll.platformFeeVault(platformId, WSOL_MINT).toBase58());
  assert.equal(claimTx.at(-1).data[0], 9, 'unwraps to SOL');
  assert.deepEqual(transfers(treasuryTx), [[treasury.toBase58(), 20_000_000n]]);
  assert.equal(k.status().airdropAvailable, '50000000');
  assert.equal(k.status().toTreasury, '20000000');
});

test('a treasury payment that times out after landing, or a restart, never pays twice', async () => {
  const idx = index(), c = chain({ vault: 70_000_000n });
  const path = `/tmp/launchlab-keeper-${process.pid}-${Date.now()}.sqlite`;
  const first = keeper({ now: DEC + DAY, idx, c, path }).k;
  c.connection.timeoutAfterLanding = 2; // the claim and the treasury transfer land, but their confirmations time out
  await first.tick(); await first.tick();
  first.db.close();
  const second = keeper({ now: DEC + DAY, idx, c, path }).k;
  await second.tick(); await second.tick();
  const toTreasury = c.sent.flatMap(transfers).filter(([to]) => to === treasury.toBase58());
  assert.deepEqual(toTreasury, [[treasury.toBase58(), 20_000_000n]], 'sent once, found on chain after the restart');
  assert.equal(second.status().toTreasury, '20000000');
  assert.equal(second.status().claimed, '70000000', 'the landed claim is recorded once');
});

test('the month\'s airdrop goes to qualifying traders by the EVM rules, creators excluded, and a timeout never pays twice', async () => {
  const idx = index(), traders = Array.from({ length: 4 }, () => web3.Keypair.generate().publicKey.toBase58()), creator = web3.Keypair.generate().publicKey.toBase58();
  // Each trader: two active days and $40+ of volume in December; the creator traded too but is excluded.
  traders.forEach((t, i) => { idx.addTrade(t, DEC + 2 * DAY, 0.2 * (i + 1)); idx.addTrade(t, DEC + 5 * DAY, 0.2 * (i + 1)); });
  idx.addTrade(creator, DEC + 2 * DAY, 5); idx.addTrade(creator, DEC + 6 * DAY, 5);
  idx.db.prepare('INSERT INTO ll_launches VALUES(?,?,?,?,?)').run('MINT', 'POOL', creator, 'L', DEC);
  idx.addTrade(traders[0], JAN + DAY, 50); // January: not in December's round
  const c = chain({ vault: 700_000_000n });
  const path = `/tmp/launchlab-keeper-air-${process.pid}-${Date.now()}.sqlite`;
  const early = keeper({ now: JAN + 60, idx, c, batchSize: 3, path }).k;
  await early.tick();
  assert.equal(early.status().rounds.length, 0, 'waits an hour for the month to settle'); early.db.close();
  const k = keeper({ now: JAN + 2 * 3_600, idx, c, batchSize: 3, path }).k;
  c.connection.timeoutAfterLanding = 1; // the first airdrop batch lands but its confirmation times out
  await k.tick(); await k.tick(); await k.tick();
  const round = k.status().rounds[0];
  assert.equal(round.month, '2026-12'); assert.equal(round.status, 'paid');
  const paid = c.sent.flatMap(transfers).filter(([to]) => to !== treasury.toBase58());
  assert.ok(paid.length > 0 && paid.every(([to]) => traders.includes(to)), 'only December\'s qualifying traders');
  assert.equal(new Set(paid.map(([to]) => to)).size, paid.length, 'nobody paid twice');
  assert.ok(paid.reduce((a, [, v]) => a + v, 0n) <= 500_000_000n, 'never more than the 5/7 kept for the airdrop');
  assert.equal(k.db.prepare("SELECT COUNT(*) AS n FROM sends WHERE month='2026-12' AND signature IS NULL").get().n, 0);
});

test('configuration: off without a key, refuses a key that is not the claim wallet, needs a treasury', () => {
  const idx = index();
  assert.equal(configuredLaunchLabKeeper({ env: {}, web3, connection: {}, solanaNet: { launchlab }, index: idx }), null);
  assert.throws(() => configuredLaunchLabKeeper({ env: { ELPIDA_LAUNCHLAB_KEEPER_KEY: JSON.stringify([...payer.secretKey]) }, web3, connection: {}, solanaNet: { launchlab }, index: idx }), /TREASURY/);
  const other = web3.Keypair.generate();
  assert.throws(() => configuredLaunchLabKeeper({ env: { ELPIDA_LAUNCHLAB_KEEPER_KEY: JSON.stringify([...other.secretKey]), ELPIDA_LAUNCHLAB_TREASURY: treasury.toBase58() }, web3, connection: {}, solanaNet: { launchlab }, index: idx }), /fee-claim wallet/);
  assert.ok(configuredLaunchLabKeeper({ env: { ELPIDA_LAUNCHLAB_KEEPER_KEY: JSON.stringify([...payer.secretKey]), ELPIDA_LAUNCHLAB_TREASURY: treasury.toBase58() }, web3, connection: {}, solanaNet: { launchlab }, index: idx }));
});
