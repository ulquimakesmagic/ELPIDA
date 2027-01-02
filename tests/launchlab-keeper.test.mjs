// The LaunchLab keeper (apps/api/launchlab-keeper.mjs): Elpida's 1% platform fee is claimed, 20% goes to the treasury
// at once, 30% is paid per token to that token's creator when asked, and 50% waits for the monthly trader airdrop,
// which is planned with the EVM rules and pushed in journaled batches that a restart resumes without paying anyone twice.
import test from 'node:test';
import assert from 'node:assert/strict';
import * as web3 from '@solana/web3.js';
import { DatabaseSync } from 'node:sqlite';
import { LaunchLabKeeper, splitClaim, creatorShare, previousMonth, configuredLaunchLabKeeper } from '../apps/api/launchlab-keeper.mjs';
import { launchlabTables } from '../packages/indexer/launchlab-sync.mjs';
import { createLaunchLab, IX, LAUNCHLAB_PROGRAM, WSOL_MINT, USDC_MINT, LEGACY_FEE_VAULT_CUTOFF } from '../packages/solana/launchlab.mjs';

const payer = web3.Keypair.generate(), treasury = web3.Keypair.generate().publicKey, platformId = web3.Keypair.generate().publicKey;
const launchlab = { programId: LAUNCHLAB_PROGRAM.devnet, platformId: platformId.toBase58(), claimFeeWallet: payer.publicKey.toBase58(), globalConfigs: { SOL: web3.Keypair.generate().publicKey.toBase58() }, feeRate: '10000', creatorFeeRate: '0', feesChangedAt: null };
const ll = createLaunchLab(web3, { cluster: 'devnet' });
const DAY = 86_400, DEC = Date.UTC(2026, 11, 1) / 1000, JAN = Date.UTC(2027, 0, 1) / 1000;

function index() {
  const db = new DatabaseSync(':memory:');
  db.exec('CREATE TABLE trades (signature TEXT, idx INTEGER, mint TEXT, slot INTEGER, timestamp INTEGER, data TEXT)'); launchlabTables(db);
  const firstSeen = new Map();
  return { db, firstSeen: w => firstSeen.get(w) ?? null, addTrade(account, timestamp, quoteSol, launchlabTrade = true, mint = 'MINT', feeVault = undefined) {
    db.prepare('INSERT INTO trades VALUES(?,?,?,?,?,?)').run(`s${timestamp}${account}${mint}${feeVault ?? ''}`, 0, mint, 1, timestamp, JSON.stringify({ account, quoteRaw: String(BigInt(Math.round(quoteSol * 1e9))), feeRaw: String(BigInt(Math.round(quoteSol * 1e7))), launchlab: launchlabTrade || undefined, feeVault }));
    if (!firstSeen.has(account)) firstSeen.set(account, timestamp - 30 * DAY);
  } };
}
function chain({ vault = 0n, lamports = 10n * 1_000_000_000n } = {}) {
  const sent = [], landed = new Map();
  const connection = {
    vault, lamports, height: 100, timeoutAfterLanding: 0, pools: new Map(), balances: new Map(),
    getAccountInfo: async address => (connection.pools.has(address.toBase58()) ? { data: connection.pools.get(address.toBase58()) } : null),
    getMultipleAccountsInfo: async addresses => Promise.all(addresses.map(a => connection.getAccountInfo(a))),
    getTokenAccountBalance: async address => ({ value: { amount: String(connection.balances.get(address.toBase58()) ?? connection.vault) } }), getBalance: async () => Number(connection.lamports),
    getLatestBlockhash: async () => ({ blockhash: web3.Keypair.generate().publicKey.toBase58(), lastValidBlockHeight: connection.height + 150 }),
    getBlockHeight: async () => connection.height,
    refuse: new Set(), // fee vaults whose claim LaunchLab refuses at preflight (legacy vaults after 21 Dec 2026)
    sendRawTransaction: async raw => {
      const tx = web3.Transaction.from(raw), signature = bs58(tx.signature);
      const refused = tx.instructions.find(ix => ix.data.length >= 8 && ix.data[0] === 117 && ix.data[1] === 241 && connection.refuse.has(ix.keys[3].pubkey.toBase58()));
      if (refused) throw Object.assign(new Error('Simulation failed: ConstraintSeeds'), { code: 'SIMULATION_FAILED' });
      sent.push(tx.instructions); landed.set(signature, true);
      const claimIx = tx.instructions.find(ix => ix.data.length >= 8 && ix.data[0] === 117 && ix.data[1] === 241); // the claim empties the vault it names
      if (claimIx) { const v = claimIx.keys[3].pubkey.toBase58(); if (connection.balances.has(v)) connection.balances.set(v, 0n); else connection.vault = 0n; }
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
/** A LaunchLab PoolState account (429 bytes) with the fields the keeper reads. */
function poolAccount({ mint, creator, platform = platformId, quote = WSOL_MINT }) {
  const data = Buffer.alloc(429);
  platform.toBuffer().copy(data, 173); mint.toBuffer().copy(data, 205); new web3.PublicKey(quote).toBuffer().copy(data, 237); creator.toBuffer().copy(data, 333);
  return data;
}
function addPool(c, { mint, creator, platform, quote = WSOL_MINT }) { c.connection.pools.set(ll.pool(mint, quote).toBase58(), poolAccount({ mint, creator, platform, quote })); }
/** Calls `put` for 8 December trades on 4 days over 2 weeks: enough to qualify for the airdrop, given the volume. */
const active = put => [2, 3, 8, 9].forEach(d => { put(DEC + d * DAY); put(DEC + d * DAY + 60); });
const transfers = instructions => instructions.filter(ix => ix.programId.equals(web3.SystemProgram.programId)).map(ix => [ix.keys[1].pubkey.toBase58(), ix.data.readBigUInt64LE(4)]);

test('the 1% platform fee splits 20% treasury, 30% creators, 50% airdrop', () => {
  assert.deepEqual(splitClaim(10_000_000n), { treasury: 2_000_000n, creators: 3_000_000n, airdrop: 5_000_000n });
  assert.deepEqual(splitClaim(1n), { treasury: 0n, creators: 0n, airdrop: 1n });
  assert.equal(creatorShare(10_000_000n), 3_000_000n);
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
  assert.deepEqual(transfers(treasuryTx), [[treasury.toBase58(), 14_000_000n]]);
  assert.equal(k.status().airdropAvailable, '35000000');
  assert.equal(k.status().creatorReserve, '21000000');
  assert.equal(k.status().toTreasury, '14000000');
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
  assert.deepEqual(toTreasury, [[treasury.toBase58(), 14_000_000n]], 'sent once, found on chain after the restart');
  assert.equal(second.status().toTreasury, '14000000');
  assert.equal(second.status().claimed, '70000000', 'the landed claim is recorded once');
});

test('the month\'s airdrop goes to qualifying traders by the published rules, creators excluded, and a timeout never pays twice', async () => {
  const idx = index(), traders = Array.from({ length: 4 }, () => web3.Keypair.generate().publicKey.toBase58()), creator = web3.Keypair.generate().publicKey.toBase58();
  // Each trader: 8 trades on 4 days over 2 weeks, $160+ of volume in December; the creator traded too but is excluded.
  traders.forEach((t, i) => active(at => idx.addTrade(t, at, 0.2 * (i + 1))));
  const casual = web3.Keypair.generate().publicKey.toBase58(); // qualified under the old rules (2 days, $20), not these
  idx.addTrade(casual, DEC + 2 * DAY, 1); idx.addTrade(casual, DEC + 5 * DAY, 1);
  idx.addTrade(creator, DEC + 2 * DAY, 5); idx.addTrade(creator, DEC + 6 * DAY, 5);
  idx.db.prepare('INSERT INTO ll_launches(mint, pool, creator, signature, timestamp) VALUES(?,?,?,?,?)').run('MINT', 'POOL', creator, 'L', DEC);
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
  assert.ok(paid.reduce((a, [, v]) => a + v, 0n) <= 350_000_000n, 'never more than the 50% kept for the airdrop');
  assert.equal(k.db.prepare("SELECT COUNT(*) AS n FROM sends WHERE month='2026-12' AND signature IS NULL").get().n, 0);
  // The payouts page gets every payment with the signature that paid it, and nothing waiting.
  const page = k.airdropPayouts();
  assert.deepEqual(page.payouts.map(p => [p.wallet, BigInt(p.amount)]).sort(), paid.map(([to, v]) => [to, v]).sort());
  assert.ok(page.payouts.every(p => p.tx && p.month === '2026-12' && p.symbol === 'SOL' && p.decimals === 9));
  assert.ok(page.unsent.every(u => u.count === 0));
  k.db.prepare("UPDATE sends SET signature=NULL WHERE wallet=?").run(paid[0][0]);
  assert.equal(k.airdropPayouts().unsent.reduce((n, u) => n + u.count, 0), 1, 'a send without a signature is not a payment');
});

test('creators claim per token: each token pays only its own fees, only to its pool creator, never twice', async () => {
  const idx = index(), c = chain(), creatorA = web3.Keypair.generate().publicKey, creatorB = web3.Keypair.generate().publicKey;
  const mintA = web3.Keypair.generate().publicKey, mintA2 = web3.Keypair.generate().publicKey, mintB = web3.Keypair.generate().publicKey;
  addPool(c, { mint: mintA, creator: creatorA }); addPool(c, { mint: mintA2, creator: creatorA }); addPool(c, { mint: mintB, creator: creatorB });
  const trader = web3.Keypair.generate().publicKey.toBase58();
  // fee = 1% of the quote: token A 2 SOL of trades (0.02 SOL fee), A2 1 SOL, B 4 SOL.
  idx.addTrade(trader, DEC + 100, 2, true, mintA.toBase58()); idx.addTrade(trader, DEC + 100, 1, true, mintA2.toBase58()); idx.addTrade(trader, DEC + 100, 4, true, mintB.toBase58());
  const path = `/tmp/launchlab-keeper-cr-${process.pid}-${Date.now()}.sqlite`;
  const { k } = keeper({ now: DEC + DAY, idx, c, path });
  await assert.rejects(k.payCreator(mintA.toBase58()), e => e.code === 'LAUNCHLAB_NOTHING_TO_CLAIM', 'not swept by a claim yet');
  assert.equal(k.creatorFees(mintA.toBase58()).pending, '6000000');
  c.connection.vault = 70_000_000n; await k.tick(); // sweeps the 0.07 SOL of fees
  idx.addTrade(trader, DEC + DAY + 10, 10, true, mintA.toBase58()); // after the claim: pending, not claimable yet
  const { rows, split, ...fees } = k.creatorFees(mintA.toBase58());
  assert.deepEqual(fees, { mint: mintA.toBase58(), earned: '6000000', pending: '30000000', paid: '0', claimable: '6000000', minimum: '1000000', unfinished: false, asset: 'SOL', decimals: 9 });
  assert.equal(rows.length, 1); assert.equal(rows[0].bps, 10_000); assert.equal(rows[0].claimable, '6000000');
  c.connection.timeoutAfterLanding = 1; // lands, but the confirmation times out
  await assert.rejects(k.payCreator(mintA.toBase58()));
  const paidA = await k.payCreator(mintA.toBase58()); // resumes the journaled payout instead of paying again
  assert.equal(paidA.wallet, creatorA.toBase58()); assert.equal(paidA.lamports, '6000000');
  await assert.rejects(k.payCreator(mintA.toBase58()), e => e.code === 'LAUNCHLAB_NOTHING_TO_CLAIM');
  await k.payCreator(mintB.toBase58());
  const toCreators = c.sent.flatMap(transfers).filter(([to]) => to !== treasury.toBase58());
  assert.deepEqual(toCreators, [[creatorA.toBase58(), 6_000_000n], [creatorB.toBase58(), 12_000_000n]], 'A2 is not paid with A; each token on its own');
  assert.equal(k.creatorFees(mintA2.toBase58()).claimable, '3000000');
  assert.equal(k.status().creatorReserve, '3000000');
  const stranger = web3.Keypair.generate().publicKey; addPool(c, { mint: stranger, creator: creatorA, platform: web3.Keypair.generate().publicKey });
  await assert.rejects(k.payCreator(stranger.toBase58()), e => e.code === 'LAUNCHLAB_NOT_ELPIDA', 'another platform\'s pool');
  // Never more than the creators' reserve, even if the index shows more fees than were claimed.
  idx.addTrade(trader, DEC + 200, 100, true, mintA2.toBase58());
  const paidA2 = await k.payCreator(mintA2.toBase58());
  assert.equal(paidA2.lamports, '3000000', 'capped at what the claims reserved');
});

test('configuration: off without a key, refuses a key that is not the claim wallet, needs a treasury and the 1% / 0% fees', () => {
  const idx = index();
  assert.equal(configuredLaunchLabKeeper({ env: {}, web3, connection: {}, solanaNet: { launchlab }, index: idx }), null);
  assert.throws(() => configuredLaunchLabKeeper({ env: { ELPIDA_LAUNCHLAB_KEEPER_KEY: JSON.stringify([...payer.secretKey]) }, web3, connection: {}, solanaNet: { launchlab }, index: idx }), /TREASURY/);
  const other = web3.Keypair.generate();
  assert.throws(() => configuredLaunchLabKeeper({ env: { ELPIDA_LAUNCHLAB_KEEPER_KEY: JSON.stringify([...other.secretKey]), ELPIDA_LAUNCHLAB_TREASURY: treasury.toBase58() }, web3, connection: {}, solanaNet: { launchlab }, index: idx }), /fee-claim wallet/);
  const env = { ELPIDA_LAUNCHLAB_KEEPER_KEY: JSON.stringify([...payer.secretKey]), ELPIDA_LAUNCHLAB_TREASURY: treasury.toBase58() };
  assert.ok(configuredLaunchLabKeeper({ env, web3, connection: {}, solanaNet: { launchlab }, index: idx }));
  assert.throws(() => configuredLaunchLabKeeper({ env, web3, connection: {}, solanaNet: { launchlab: { ...launchlab, feeRate: '7500', creatorFeeRate: '2500' } }, index: idx }), /set-fees/);
  assert.equal(configuredLaunchLabKeeper({ env: { ...env, ELPIDA_LAUNCHLAB_TREASURY: ` "${treasury.toBase58()}"\r` }, web3, connection: {}, solanaNet: { launchlab }, index: idx }).treasury.toBase58(), treasury.toBase58(), 'spaces, quotes and a line ending are ignored');
  const vault = web3.Keypair.generate().publicKey.toBase58();
  assert.equal(configuredLaunchLabKeeper({ env: { ELPIDA_LAUNCHLAB_KEEPER_KEY: env.ELPIDA_LAUNCHLAB_KEEPER_KEY }, web3, connection: {}, solanaNet: { launchlab: { ...launchlab, launchFee: { treasury: vault } } }, index: idx }).treasury.toBase58(), vault, 'the treasury defaults to the record\'s launch-fee treasury');
  assert.throws(() => configuredLaunchLabKeeper({ env: { ...env, ELPIDA_LAUNCHLAB_TREASURY: '<your Phantom address>' }, web3, connection: {}, solanaNet: { launchlab }, index: idx }), /not a Solana address/);
});

// 16 Dec 2026, PEPE on mainnet: a bot made its own WSOL account owned by LaunchLab's fee authority and passed it as the
// platform fee vault on 11 trades (0.0457 SOL of Elpida's 1%). LaunchLab let it, and lets the platform's claim wallet
// sweep it. The keeper sweeps such a vault only when all it holds came from Elpida's indexed trades.
test('stray fee vaults: swept when they hold only Elpida\'s fees, skipped when they hold more, never swept twice', async () => {
  const idx = index(), c = chain();
  const stray = web3.Keypair.generate().publicKey.toBase58(), mixed = web3.Keypair.generate().publicKey.toBase58();
  idx.addTrade('BOT', DEC + 10, 2.5, true, 'MINT', stray);   // fee 0.025 SOL
  idx.addTrade('BOT', DEC + 20, 2.0, true, 'MINT', stray);   // fee 0.02 SOL
  idx.addTrade('BOT', DEC + 30, 3.0, true, 'MINT', mixed);   // fee 0.03 SOL
  idx.addTrade('A', DEC + 40, 1.0, true, 'MINT', ll.platformFeeVault(platformId, WSOL_MINT).toBase58()); // the platform's own vault
  c.connection.balances.set(stray, 45_000_000n);
  c.connection.balances.set(mixed, 90_000_000n);             // more than Elpida's trades put there
  const logs = [];
  const { k } = keeper({ now: DEC + DAY, idx, c, log: e => logs.push(e) });
  c.connection.timeoutAfterLanding = 1;                       // the stray claim lands but its confirmation times out
  await k.tick(); await k.tick(); await k.tick();
  const claims = c.sent.map(ixs => ixs.find(ix => ix.data[0] === 117 && ix.data[1] === 241)).filter(Boolean);
  assert.deepEqual(claims.map(ix => ix.keys[3].pubkey.toBase58()), [stray], 'only the stray vault Elpida owns all of, once');
  assert.equal(c.connection.balances.get(mixed), 90_000_000n, 'the mixed vault is left alone');
  assert.ok(logs.some(e => e.event === 'launchlab_stray_vault_skipped' && e.vault === mixed));
  assert.equal(k.status().claimed, '45000000');
  assert.equal(k.status().creatorReserve, '13500000');
  assert.deepEqual(c.sent.flatMap(transfers).filter(([to]) => to === treasury.toBase58()), [[treasury.toBase58(), 9_000_000n]]);
  assert.deepEqual(k.strayVaults().find(v => v.vault === stray), { vault: stray, attributed: 45_000_000n, swept: 45_000_000n });
});

// 16 Dec 2026: Solana was missing from the analytics reward pool ("Not live yet") although the keeper holds its airdrop.
test('the keeper\'s summary puts Solana\'s trader airdrop in the analytics pool: size, daily sizes and the monthly countdown', async () => {
  const { k, c } = keeper({ now: DEC + 2 * DAY + 5 });
  c.connection.vault = 70_000_000n; await k.claim();
  const s = k.summary({ 'solana-devnet': { status: 'fresh', usd: 100 } });
  assert.equal(s.key, 'solana-devnet');
  assert.deepEqual(s.assets[WSOL_MINT], { symbol: 'SOL', decimals: 9, usd: 100 });
  assert.equal(s.airdrop.assets[0].size, 35_000_000n, 'the 50% the keeper keeps for traders');
  assert.deepEqual(s.airdrop.assets[0].series.at(-1), { day: DEC + 2 * DAY, size: 35_000_000n });
  assert.equal(s.airdrop.countdown.started, true);
  assert.equal(s.airdrop.countdown.endsAt, JAN, 'the round ends with the month');
  assert.deepEqual(s.airdrop.rounds, []);
  assert.equal(k.summary({}).assets[WSOL_MINT].usd, null, 'no price: no dollars');
});

// 16 Dec 2026, USDC pairs: a USDC token's fees are swept from the USDC fee vault and split in USDC: the treasury gets
// 20% in USDC, the token's creator is paid in USDC, and the month's USDC airdrop goes to USDC traders, in USDC.
test('USDC pairs: fees swept, split and paid in USDC, each asset on its own ledger', async () => {
  const usdcRec = { ...launchlab, globalConfigs: { ...launchlab.globalConfigs, USDC: web3.Keypair.generate().publicKey.toBase58() } };
  const USDC = USDC_MINT.devnet, idx = index(), c = chain();
  const me = payer.publicKey, creator = web3.Keypair.generate().publicKey, mint = web3.Keypair.generate().publicKey;
  addPool(c, { mint, creator, quote: USDC });
  const usdcVault = ll.platformFeeVault(platformId, USDC).toBase58(), myUsdc = ll.ata(me, USDC).toBase58();
  c.connection.balances.set(usdcVault, 50_000_000n);           // $50 of Elpida's 1% in the USDC vault
  c.connection.balances.set(myUsdc, 1_000_000_000n);          // the claim wallet's USDC (the mock does not move tokens)
  const traders = Array.from({ length: 3 }, () => web3.Keypair.generate().publicKey.toBase58());
  const put = idx.db.prepare('INSERT INTO trades VALUES(?,?,?,?,?,?)');
  // $5,000 of USDC trades (fee $50), 8 trades on 4 days over 2 weeks per trader.
  let j = 0; traders.forEach((t, i) => active(at => put.run(`u${i}-${j++}`, 0, mint.toBase58(), 1, at,
    JSON.stringify({ account: t, quoteRaw: String(208_333_333n), feeRaw: String(2_083_333n), launchlab: true, quoteMint: USDC, feeVault: usdcVault }))));
  const { k } = keeper({ now: DEC + 20 * DAY, idx, c, launchlab: usdcRec });
  await k.tick();
  assert.equal(k.status().lastError, null);
  const tokenTransfers = c.sent.flat().filter(ix => ix.programId.toBase58() === 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA' && ix.data[0] === 3)
    .map(ix => [ix.keys[1].pubkey.toBase58(), ix.data.readBigUInt64LE(1)]);
  assert.deepEqual(tokenTransfers, [[ll.ata(treasury, USDC).toBase58(), 10_000_000n]], 'the treasury gets 20% in USDC');
  assert.ok(c.sent.flat().some(ix => ix.data[0] === 117 && ix.keys[3].pubkey.toBase58() === usdcVault && ix.keys[5].pubkey.toBase58() === USDC), 'swept the USDC fee vault');
  assert.equal(k.status().assets.USDC.claimed, '50000000');
  assert.equal(k.status().assets.USDC.airdropAvailable, '25000000');
  assert.equal(k.status().claimed, '0', 'SOL untouched');
  const fees = k.creatorFees(mint.toBase58());
  assert.equal(fees.asset, 'USDC'); assert.equal(fees.decimals, 6); assert.equal(fees.claimable, '14999997');
  const paid = await k.payCreator(mint.toBase58());
  assert.equal(paid.asset, 'USDC'); assert.equal(paid.wallet, creator.toBase58());
  const last = c.sent.at(-1);
  assert.ok(last.some(ix => ix.programId.toBase58() === 'ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL'), 'opens the creator\'s USDC account if missing');
  assert.equal(last.find(ix => ix.data[0] === 3).keys[1].pubkey.toBase58(), ll.ata(creator, USDC).toBase58());
  assert.equal(transfers(last).length, 0, 'no SOL sent to the creator');
  // January: December's rounds. SOL had no fees (empty round); USDC pays its traders in USDC.
  const jan = keeper({ now: JAN + 2 * 3_600, idx, c, launchlab: usdcRec }).k;
  jan.db.close?.();
  const k2 = new LaunchLabKeeper({ web3, connection: c.connection, launchlab: usdcRec, network: { key: 'solana-devnet' }, payer, treasury, index: idx, now: () => JAN + 2 * 3_600, priceUsd: async () => 100, settleSeconds: 3_600 });
  // Same ledger as k (in memory): carry k's rows over.
  for (const t of ['claims', 'creator_payouts']) for (const r of k.db.prepare(`SELECT * FROM ${t}`).all()) k2.db.prepare(`INSERT INTO ${t}(${Object.keys(r).join(',')}) VALUES(${Object.keys(r).map(() => '?').join(',')})`).run(...Object.values(r));
  await k2.tick();
  const rounds = k2.status().rounds;
  assert.deepEqual(rounds.map(r => [r.month, r.asset, r.status]), [['2026-12', 'SOL', 'empty'], ['2026-12:USDC', 'USDC', 'paid']]);
  const drops = c.sent.at(-1).filter(ix => ix.data[0] === 3 && ix.programId.toBase58().startsWith('Tokenkeg')).map(ix => ix.keys[1].pubkey.toBase58());
  assert.equal(drops.length, 3);
  assert.ok(drops.every(a => traders.some(t => ll.ata(new web3.PublicKey(t), USDC).toBase58() === a)), 'USDC traders, paid in USDC');
  const s = k2.summary({ 'solana-devnet': { status: 'fresh', usd: 100 } });
  assert.deepEqual(s.assets[USDC], { symbol: 'USDC', decimals: 6, usd: 1 });
  assert.ok(s.airdrop.rounds.some(r => r.asset === USDC));
});

// 16 Dec 2026, creator splits on Solana: the split saved in the token's metadata (whose IPFS address is on chain) decides
// who is paid. Wallet rows claim their part; X, website and GitHub rows are held until bound to a verified wallet.
test('a token\'s creator split from its metadata: each row earns its share, identity rows wait for a verified wallet', async () => {
  const idx = index(), c = chain(), creator = web3.Keypair.generate().publicKey, friend = web3.Keypair.generate().publicKey, owner = web3.Keypair.generate().publicKey;
  const mint = web3.Keypair.generate().publicKey, plain = web3.Keypair.generate().publicKey, broken = web3.Keypair.generate().publicKey, other = web3.Keypair.generate().publicKey;
  for (const m of [mint, plain, broken, other]) addPool(c, { mint: m, creator });
  idx.db.exec('CREATE TABLE tokens (mint TEXT PRIMARY KEY, created INTEGER NOT NULL, data TEXT NOT NULL)');
  const URI = 'ipfs://bafkreisplit', PLAIN = 'ipfs://bafkreiplain', BAD = 'ipfs://bafkreibroken';
  const token = (m, uri) => idx.db.prepare('INSERT INTO tokens VALUES(?,?,?)').run(m.toBase58(), 1, JSON.stringify({ launchlab: true, creator: creator.toBase58(), metadataURI: uri }));
  token(mint, URI); token(plain, PLAIN); token(broken, BAD); token(other, 'ipfs://QmNotRawSoNotTrusted');
  const split = { version: 1, rows: [{ kind: 'wallet', target: creator.toBase58(), bps: 6_000 }, { kind: 'wallet', target: friend.toBase58(), bps: 3_000 }, { kind: 'x', target: 'elpidadotfun', bps: 1_000 }] };
  let down = true;
  const docs = { [URI]: { schema: 'elpida-token-v1', creatorSplit: split }, [PLAIN]: { schema: 'elpida-token-v1' }, [BAD]: { schema: 'elpida-token-v1', creatorSplit: { version: 1, rows: [{ kind: 'wallet', target: friend.toBase58(), bps: 5_000 }] } } };
  const logs = [];
  const trader = web3.Keypair.generate().publicKey.toBase58();
  idx.addTrade(trader, DEC + 100, 10, true, mint.toBase58()); // 0.1 SOL fee: the creators' 30% is 0.03 SOL
  const { k } = keeper({ now: DEC + DAY, idx, c, log: e => logs.push(e), metadataDocument: async uri => { if (uri === URI && down) throw new Error('gateway timeout'); return docs[uri]; } });
  c.connection.vault = 100_000_000n; await k.tick();
  // While the metadata cannot be read nobody is paid by a guess, and nothing is kept.
  await assert.rejects(k.payCreator(mint.toBase58()), e => e.code === 'LAUNCHLAB_SPLIT_UNAVAILABLE');
  assert.equal(k.cachedSplit(mint.toBase58()), null);
  down = false;
  assert.equal((await k.splitOf(mint.toBase58())).source, 'metadata');
  const fees = k.creatorFees(mint.toBase58());
  assert.deepEqual(fees.rows.map(r => [r.kind, r.bps, r.claimable, r.wallet]), [['wallet', 6_000, '18000000', creator.toBase58()], ['wallet', 3_000, '9000000', friend.toBase58()], ['x', 1_000, '3000000', null]]);
  assert.equal(fees.claimable, '30000000');
  const paid = await k.payCreator(mint.toBase58(), 1);
  assert.equal(paid.wallet, friend.toBase58()); assert.equal(paid.lamports, '9000000'); assert.equal(paid.row, 1);
  assert.deepEqual(c.sent.at(-1).filter(ix => ix.programId.equals(web3.SystemProgram.programId)).map(ix => ix.keys[1].pubkey.toBase58()), [friend.toBase58()]);
  await assert.rejects(k.payCreator(mint.toBase58(), 1), e => e.code === 'LAUNCHLAB_NOTHING_TO_CLAIM', 'each row is paid once');
  assert.equal(k.creatorFees(mint.toBase58()).rows[0].claimable, '18000000', 'the creator\'s row is untouched');
  await assert.rejects(k.payCreator(mint.toBase58(), 2), e => e.code === 'LAUNCHLAB_NOT_VERIFIED');
  await assert.rejects(k.payCreator(mint.toBase58(), 5), e => e.code === 'LAUNCHLAB_NO_ROW');
  // The X owner verified (v2-identities) and chose a wallet: bound once, then paid there.
  assert.deepEqual(await k.splitRow(mint.toBase58(), 2), { kind: 'x', target: 'elpidadotfun', bps: 1_000, index: 2, wallet: null });
  await assert.rejects(k.bindRow(mint.toBase58(), 0, owner.toBase58()), /need no verification/);
  await k.bindRow(mint.toBase58(), 2, owner.toBase58());
  await assert.rejects(k.bindRow(mint.toBase58(), 2, friend.toBase58()), /already pays/);
  assert.equal((await k.payCreator(mint.toBase58(), 2)).wallet, owner.toBase58());
  // No split in the metadata, or a metadata address whose bytes cannot be checked: the creator alone, 100%.
  assert.deepEqual((await k.splitOf(plain.toBase58())).split.rows, [{ kind: 'wallet', target: creator.toBase58(), bps: 10_000 }]);
  assert.equal((await k.splitOf(other.toBase58())).source, 'creator');
  // A split that does not add up to 100% is not used (logged), and the creator is paid.
  assert.equal((await k.splitOf(broken.toBase58())).source, 'creator');
  assert.ok(logs.some(e => e.event === 'launchlab_split_invalid'));
});

// 17 Dec 2026, LP fees of graduated pools: a Squads proposal collects them into the claim wallet's WSOL account; the
// keeper credits each transfer from a graduated pool's quote vault to that token, splits it like trading fees, unwraps,
// and reads each transaction once.
test('LP fees collected by Squads are credited to their token and split like trading fees, once', async () => {
  const { createCpmm, POOL_LEN } = await import('../packages/solana/cpmm.mjs');
  const idx = index(), c = chain(), cp = createCpmm(web3, { cluster: 'devnet' });
  const mint = web3.Keypair.generate().publicKey, creator = web3.Keypair.generate().publicKey, poolId = web3.Keypair.generate().publicKey;
  const solVault = web3.Keypair.generate().publicKey, tokenVault = web3.Keypair.generate().publicKey, strangerVault = web3.Keypair.generate().publicKey;
  idx.db.exec('CREATE TABLE tokens (mint TEXT PRIMARY KEY, created INTEGER NOT NULL, data TEXT NOT NULL)');
  idx.db.prepare('INSERT INTO tokens VALUES(?,?,?)').run(mint.toBase58(), 1, JSON.stringify({ launchlab: true, graduated: true, creator: creator.toBase58(), dexPool: poolId.toBase58() }));
  const wsol = new web3.PublicKey(WSOL_MINT), [m0, m1] = Buffer.compare(mint.toBuffer(), wsol.toBuffer()) < 0 ? [mint, wsol] : [wsol, mint];
  const pool = Buffer.alloc(POOL_LEN); Buffer.from([247, 237, 227, 245, 215, 195, 222, 70]).copy(pool);
  [[m0, 168], [m1, 200], [m0.equals(wsol) ? solVault : tokenVault, 72], [m0.equals(wsol) ? tokenVault : solVault, 104]].forEach(([key, o]) => key.toBuffer().copy(pool, o));
  const ata = ll.ata(payer.publicKey, WSOL_MINT).toBase58();
  let wrapped = true;
  const txs = new Map([
    ['SIGLP', { meta: { innerInstructions: [{ index: 2, instructions: [
      { parsed: { type: 'transferChecked', info: { source: solVault.toBase58(), destination: ata, tokenAmount: { amount: '200000000' } } } },
      { parsed: { type: 'transferChecked', info: { source: tokenVault.toBase58(), destination: 'VaultTokenAccount', tokenAmount: { amount: '5' } } } },
      { parsed: { type: 'transfer', info: { source: strangerVault.toBase58(), destination: ata, amount: '7' } } }] }] } }],
    ['SIGOTHER', { meta: { innerInstructions: [] } }]]);
  let asked = [];
  Object.assign(c.connection, {
    getMultipleAccountsInfo: async keys => keys.map(k => (k.equals(poolId) ? { data: pool, owner: cp.programId } : null)),
    getSignaturesForAddress: async (address, opts) => { asked.push([address.toBase58(), opts.until ?? null]); return opts.until === 'SIGLP' ? [] : [{ signature: 'SIGLP', err: null }, { signature: 'SIGOTHER', err: null }, { signature: 'SIGFAILED', err: { x: 1 } }]; },
    getParsedTransaction: async sig => txs.get(sig) ?? null,
    getAccountInfo: async a => (a.toBase58() === ata && wrapped ? { data: Buffer.alloc(165), owner: new web3.PublicKey('TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA') } : null),
  });
  const { k } = keeper({ now: DEC + DAY, idx, c });
  assert.equal(await k.syncLpFees(), 1, 'only the graduated pool\'s quote vault counts');
  assert.deepEqual(asked[0], [ata, null]);
  const rows = k.db.prepare('SELECT signature, mint, asset, amount FROM lp_income').all().map(r => ({ ...r }));
  assert.deepEqual(rows, [{ signature: 'SIGLP', mint: mint.toBase58(), asset: 'SOL', amount: '200000000' }]);
  const claim = k.db.prepare("SELECT treasury, creators, airdrop FROM claims WHERE signature=?").get(`lp:SIGLP:${mint.toBase58()}`);
  assert.deepEqual({ ...claim }, { treasury: '40000000', creators: '60000000', airdrop: '100000000' });
  const fees = k.creatorFees(mint.toBase58());
  assert.equal(fees.earned, '60000000', 'the token\'s creators earn 30% of its LP fees');
  assert.ok(c.sent.some(ixs => ixs.some(ix => ix.data?.[0] === 9)), 'the wrapped SOL is unwrapped');
  assert.equal(k.db.prepare('SELECT signature FROM lp_cursor').get().signature, 'SIGLP', 'the newest transaction read (they come newest first)');
  // Run again: from the cursor on, nothing new, nothing credited twice.
  asked = [];
  const before = c.sent.length;
  txs.set('SIGLP', txs.get('SIGLP'));
  c.connection.getSignaturesForAddress = async (address, opts) => { asked.push(opts.until); return opts.until === 'SIGLP' ? [] : [{ signature: 'SIGLP', err: null }]; };
  assert.equal(await k.syncLpFees(), 0);
  assert.deepEqual(asked, ['SIGLP']);
  assert.equal(c.sent.length, before);
  // Without graduated pools nothing is read.
  const { k: idle } = keeper({ now: DEC + DAY });
  assert.equal(await idle.syncLpFees(), 0);
  wrapped = false;
});

test('the keeper\'s fee ledger for the analytics page: payouts sent, what it holds, LP fees (21 Dec 2026)', async () => {
  const { k } = keeper({ now: 10 });
  k.recordClaim('claimA', 1_000_000_000n);
  k.db.prepare('UPDATE claims SET treasury_sig=? WHERE signature=?').run('tsig', 'claimA');
  k.db.prepare("INSERT INTO creator_payouts(mint, wallet, lamports, at, signature, asset) VALUES('MintX','W1','100000000',5,'csig','SOL')").run();
  k.db.prepare("INSERT INTO creator_payouts(mint, wallet, lamports, at, signature, asset) VALUES('MintX','W2','50000000',6,NULL,'SOL')").run();
  k.db.prepare("INSERT INTO lp_income(signature, mint, asset, amount, at) VALUES('lp1','MintX','SOL','7000',9)").run();
  const l = k.feeLedger();
  assert.deepEqual(l.payouts.map(p => [p.share, p.amountRaw, p.asset]).sort(), [['creator', '100000000', 'native'], ['treasury', '200000000', 'native']], 'only payouts that were sent');
  assert.deepEqual(l.held.map(h => [h.share, h.amountRaw]), [['traderAirdrop', '500000000'], ['creator', '150000000']], 'airdrop kept; creator share less the payouts committed');
  assert.deepEqual(l.lpIncome.map(r => [r.token, r.amountRaw, r.decimals]), [['MintX', '7000', 9]]);
  k.db.close?.();
});

// Raydium's fee vault migration (changelog 2026-12-07): bots on an older SDK paid Elpida's fee into the platform's
// legacy vault until 21 Dec 2026 13:00 UTC; after that LaunchLab refuses claims from it and Raydium moves the balance.
test('legacy fee vault: swept before the 21 Dec cutoff, skipped after it, and never resent', async () => {
  const legacy = ll.platformFeeVaultLegacy(platformId, WSOL_MINT).toBase58();
  assert.notEqual(legacy, ll.platformFeeVault(platformId, WSOL_MINT).toBase58());
  const before = (() => { const idx = index(), c = chain(); idx.addTrade('BOT', DEC + 10, 2.5, true, 'MINT', legacy); c.connection.balances.set(legacy, 25_000_000n); return { idx, c }; })();
  const early = keeper({ now: LEGACY_FEE_VAULT_CUTOFF - 60, idx: before.idx, c: before.c }).k;
  await early.claim();
  assert.equal(early.status().claimed, '25000000', 'before the cutoff the legacy vault is swept like any stray vault');

  const idx = index(), c = chain(), logs = [];
  idx.addTrade('BOT', DEC + 10, 2.5, true, 'MINT', legacy);
  c.connection.balances.set(legacy, 25_000_000n); c.connection.refuse.add(legacy);
  const { k } = keeper({ now: LEGACY_FEE_VAULT_CUTOFF + 60, idx, c, log: e => logs.push(e) });
  // A legacy claim journaled before the cutoff that never landed: dropped once it expires, not sent again.
  k.db.prepare('INSERT INTO pending(key, signature, last_valid) VALUES(?,?,?)').run(`stray:${legacy}:25000000`, 'NEVERLANDED', 50);
  c.connection.vault = 70_000_000n;
  await k.claim();
  const claimVaults = c.sent.flatMap(ixs => ixs.filter(ix => ix.data[0] === 117 && ix.data[1] === 241)).map(ix => ix.keys[3].pubkey.toBase58());
  assert.deepEqual(claimVaults, [ll.platformFeeVault(platformId, WSOL_MINT).toBase58()], 'only the current vault is claimed');
  assert.equal(k.db.prepare("SELECT COUNT(*) AS n FROM pending WHERE key LIKE 'stray:%'").get().n, 0, 'the expired legacy claim is dropped');
  assert.deepEqual(c.sent.flatMap(transfers).filter(([to]) => to === treasury.toBase58()), [[treasury.toBase58(), 14_000_000n]], 'the treasury is still paid');
});

test('a stray sweep LaunchLab refuses is logged and never blocks the treasury share', async () => {
  const idx = index(), c = chain(), logs = [];
  const stray = web3.Keypair.generate().publicKey.toBase58();
  idx.addTrade('BOT', DEC + 10, 2.5, true, 'MINT', stray);
  c.connection.balances.set(stray, 25_000_000n); c.connection.refuse.add(stray);
  c.connection.vault = 70_000_000n;
  const { k } = keeper({ now: DEC + DAY, idx, c, log: e => logs.push(e) });
  await k.claim(); // does not throw
  assert.ok(logs.some(e => e.event === 'launchlab_stray_claim_failed' && e.vault === stray), 'the refusal is logged');
  assert.deepEqual(c.sent.flatMap(transfers).filter(([to]) => to === treasury.toBase58()), [[treasury.toBase58(), 14_000_000n]]);
  assert.equal(k.status().claimed, '70000000', 'only the platform vault was claimed');
});

// 1 January 2027: December paid four Solana wallets by older, looser rules than the site publishes. Ulquiorra: use the
// published ones. They count all of a trader's Solana trades; each asset's pool goes to those who traded in it.
const STOCK = { mint: 'XsbEhLAtcf6HdfpFZ5xEMdqW8nfAvcsP5bdudRLJzJp', configId: web3.Keypair.generate().publicKey.toBase58(), symbol: 'AAPLx', name: 'Apple xStock', provider: 'xStocks', decimals: 8 };
function planner({ now = JAN + 2 * 3_600, sol = 100, stock = 300 } = {}) {
  const at = { now }, usd = { sol, stock }, idx = index();
  const k = new LaunchLabKeeper({ web3, connection: chain().connection, launchlab, network: { key: 'solana-devnet' }, payer, treasury, index: idx, now: () => at.now, priceUsd: async () => usd.sol, stockUsd: mint => (mint === STOCK.mint ? usd.stock : null) });
  const q = { ...k.sol, symbol: 'AAPLx', mint: STOCK.mint, decimals: 8, wsol: false, stock: true };
  k.quotes = [k.sol, q]; k.quoteOfMint = mint => (mint === STOCK.mint ? q : k.sol);
  const fund = (asset, amount) => k.db.prepare("INSERT INTO claims(signature, at, lamports, treasury, creators, airdrop, asset) VALUES(?,?,'0','0','0',?,?)").run(asset, DEC, String(amount), asset);
  const stockTrade = (account, t, shares) => idx.db.prepare('INSERT INTO trades VALUES(?,?,?,?,?,?)').run(`a${t}${account}`, 0, 'S', 1, t, JSON.stringify({ account, quoteRaw: String(Math.round(shares * 1e8)), feeRaw: String(Math.round(shares * 1e6)), launchlab: true, quoteMint: STOCK.mint }));
  const sends = id => k.db.prepare('SELECT wallet, lamports FROM sends WHERE month=?').all(id), round = id => k.db.prepare('SELECT status, traders FROM rounds WHERE month=?').get(id);
  return { k, q, at, usd, idx, fund, stockTrade, sends, round, month: previousMonth(now) };
}

test('nobody meets the published rules: nothing is paid and the whole pool stays for the next month', async () => {
  const p = planner(); p.fund('SOL', 183_546_507n);
  for (const w of ['A', 'B']) for (const d of [7, 8]) p.idx.addTrade(w, DEC + d * DAY, 1); // December's real pattern: 2 days
  await p.k.planRound(p.month);
  assert.deepEqual({ ...p.round('2026-12') }, { status: 'empty', traders: 0 });
  assert.equal(p.k.airdropAvailable('SOL'), 183_546_507n);
});

test('a trader qualifies on SOL and stock trades together, at the stock\'s real price, and is paid in each asset traded', async () => {
  const p = planner(); p.fund('SOL', 1_000_000_000n); p.fund('AAPLx', 50_000_000n);
  for (const d of [2, 3]) { p.idx.addTrade('A', DEC + d * DAY, 1); p.idx.addTrade('A', DEC + d * DAY + 60, 1); } // $400, one week
  for (const d of [8, 9]) { p.stockTrade('A', DEC + d * DAY, 0.5); p.stockTrade('A', DEC + d * DAY + 60, 0.5); } // $600, the next
  await p.k.planRound(p.month); await p.k.planRound(p.month, p.q);
  assert.deepEqual(p.sends('2026-12').map(s => ({ ...s })), [{ wallet: 'A', lamports: '40000000' }], 'the 0.04 SOL of fees');
  assert.deepEqual(p.sends('2026-12:AAPLx').map(s => ({ ...s })), [{ wallet: 'A', lamports: '2000000' }], 'the 0.02 shares of fees');
});

test('alone in qualifying: the fees back and no more, and the rest of the pool stays for the next month', async () => {
  const p = planner(); p.fund('SOL', 1_000_000_000n);
  active(t => p.idx.addTrade('A', t, 1)); // 8 SOL, 0.08 SOL of fees
  // After graduation a trade is on an open pool, where a trader could earn the fee back: it counts for nothing.
  active(t => p.idx.addTrade('A', t + 1, 50, false));
  await p.k.planRound(p.month);
  assert.deepEqual(p.sends('2026-12').map(s => ({ ...s })), [{ wallet: 'A', lamports: '80000000' }]);
  assert.equal(p.k.airdropAvailable('SOL'), 920_000_000n);
});

test('a missing price makes the round wait, and after three days it goes on without it', async () => {
  const p = planner({ sol: null }); p.fund('SOL', 1_000_000_000n);
  active(t => p.idx.addTrade('A', t, 1));
  await p.k.planRound(p.month); assert.equal(p.round('2026-12'), undefined, 'not written off');
  p.usd.sol = 100; await p.k.planRound(p.month); assert.equal(p.round('2026-12').status, 'sending');
  const late = planner({ sol: null, now: JAN + 4 * DAY }); late.fund('SOL', 1n); active(t => late.idx.addTrade('A', t, 1));
  await late.k.planRound(late.month); assert.equal(late.round('2026-12').status, 'empty');
});
