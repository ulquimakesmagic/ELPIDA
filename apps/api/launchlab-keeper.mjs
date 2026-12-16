// Keeper for Elpida's Raydium LaunchLab platform on Solana (Malik, 15 December 2026). Off unless configured.
//
// Elpida's 1% of every curve trade splits 50% trader airdrop, 30% to the token's creator, 20% treasury. All of it is
// LaunchLab's platform fee (creator fee 0%): LaunchLab's own creator fee pools a wallet's fees from every token it made
// on any LaunchLab platform, and Malik wants creators to claim per token. The fee collects in the platform fee vault,
// and this keeper, holding the platform's claim wallet:
//   1. claims it (claimPlatformFeeFromVault) and unwraps it to SOL in the claim wallet; some bots send the platform
//      fee to a WSOL account of their own owned by LaunchLab's fee authority, which LaunchLab accepts: those "stray"
//      vaults are swept too, but only when everything in one came from Elpida's trades (the index records each trade's
//      fee vault), so another platform's fees are never taken;
//   2. sends 20% to the treasury at once, reserves 30% for creators and keeps 50% for the trader airdrop;
//   3. pays a token's creator, when asked (payCreator), 30% of the fees of that token's trades that a claim has
//      already swept, minus what that creator was paid for it before, always to the pool's creator on chain;
//   4. once a calendar month (UTC) has ended, pays the month's trader airdrop from what it kept, with the same
//      allocation as the EVM airdrop (packages/core/v2-keeper-plan.mjs airdropRound: qualification, small traders
//      first, a per-trader cap, creators excluded, dust carried to the next month), pushed in batches and journaled
//      so a restart resumes without paying anyone twice.
// Every amount is in a SQLite ledger; nothing depends on the wallet's balance except a gas reserve it never spends.
//
// Environment: ELPIDA_LAUNCHLAB_KEEPER_KEY (the claim wallet's keypair JSON), ELPIDA_LAUNCHLAB_TREASURY (address;
// defaults to the record's launchFee.treasury).
import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { createLaunchLab, WSOL_MINT } from '../../packages/solana/launchlab.mjs';
import { airdropRound } from '../../packages/core/v2-keeper-plan.mjs';
import { schedule, countdown, roundStats } from '../../packages/core/v2-rounds.mjs';

export const SPLIT = Object.freeze({ airdrop: 50n, creators: 30n, treasury: 20n, of: 100n });
/** The platform fee rates (millionths) the split assumes: 1% platform, 0% LaunchLab creator fee. */
export const EXPECTED_FEES = Object.freeze({ feeRate: '10000', creatorFeeRate: '0' });
const B58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
function base58(bytes) {
  let n = 0n; for (const b of bytes) n = n * 256n + BigInt(b);
  let out = ''; while (n > 0n) { out = B58[Number(n % 58n)] + out; n /= 58n; }
  for (const b of bytes) { if (b !== 0) break; out = '1' + out; }
  return out;
}
const SOL = 1_000_000_000n;
const monthStart = (y, m) => Date.UTC(y, m, 1) / 1000;
/** The calendar month (UTC) before the one containing `now` (seconds): { id: 'YYYY-MM', start, end }. */
export function previousMonth(now) {
  const d = new Date(now * 1000), y = d.getUTCFullYear(), m = d.getUTCMonth();
  const start = monthStart(m === 0 ? y - 1 : y, m === 0 ? 11 : m - 1), end = monthStart(y, m);
  const s = new Date(start * 1000);
  return { id: `${s.getUTCFullYear()}-${String(s.getUTCMonth() + 1).padStart(2, '0')}`, start, end };
}
/** Treasury, creator and airdrop shares of a claimed amount; the airdrop takes the rounding remainder. */
export const splitClaim = lamports => {
  const l = BigInt(lamports), treasury = l * SPLIT.treasury / SPLIT.of, creators = l * SPLIT.creators / SPLIT.of;
  return { treasury, creators, airdrop: l - treasury - creators };
};
/** A creator's share of a token's fees (30% of Elpida's 1%). */
export const creatorShare = feeLamports => BigInt(feeLamports) * SPLIT.creators / SPLIT.of;
// Trades this close before a claim may not have reached the vault the claim swept; they count after the next claim.
const CLAIM_MARGIN_SECONDS = 60;

export class LaunchLabKeeper {
  constructor({ web3, connection, launchlab, network, payer, treasury, index, path = ':memory:', log = () => {}, now = () => Date.now() / 1000, priceUsd,
    minClaimLamports = 10_000_000n, minCreatorPayLamports = 1_000_000n, gasReserveLamports = 50_000_000n, batchSize = 10, settleSeconds = 3_600 }) {
    if (!launchlab || !payer || !treasury || !index) throw new Error('LaunchLab keeper needs the platform record, its claim wallet, a treasury and the index.');
    if (payer.publicKey.toBase58() !== launchlab.claimFeeWallet) throw new Error('ELPIDA_LAUNCHLAB_KEEPER_KEY is not the platform\'s fee-claim wallet.');
    if (String(launchlab.feeRate) !== EXPECTED_FEES.feeRate || String(launchlab.creatorFeeRate) !== EXPECTED_FEES.creatorFeeRate)
      throw new Error('The LaunchLab platform must charge a 1% platform fee and a 0% creator fee: run scripts/launchlab-platform.mjs set-fees --fee-bps 100 --creator-fee-bps 0 first.');
    if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
    Object.assign(this, { web3, connection, launchlab, network, payer, index, log, now, priceUsd, minClaimLamports: BigInt(minClaimLamports), minCreatorPayLamports: BigInt(minCreatorPayLamports), gasReserveLamports: BigInt(gasReserveLamports), batchSize, settleSeconds });
    // Creators earn from trades made once the platform charged 1% / 0% (before that LaunchLab paid them its creator fee).
    this.creatorsSince = launchlab.feesChangedAt ? Math.floor(Date.parse(launchlab.feesChangedAt) / 1000) : 0;
    this.queue = Promise.resolve();
    this.treasury = new web3.PublicKey(treasury);
    this.ll = createLaunchLab(web3, { cluster: network?.mainnet ? 'mainnet' : 'devnet', programId: launchlab.programId });
    this.platformId = new web3.PublicKey(launchlab.platformId);
    this.db = new DatabaseSync(path);
    this.db.exec(`PRAGMA journal_mode=WAL;
      CREATE TABLE IF NOT EXISTS claims (signature TEXT PRIMARY KEY, at INTEGER NOT NULL, lamports TEXT NOT NULL, treasury TEXT NOT NULL, creators TEXT NOT NULL, airdrop TEXT NOT NULL, treasury_sig TEXT);
      CREATE TABLE IF NOT EXISTS creator_payouts (id INTEGER PRIMARY KEY, mint TEXT NOT NULL, wallet TEXT NOT NULL, lamports TEXT NOT NULL, at INTEGER NOT NULL, signature TEXT);
      CREATE TABLE IF NOT EXISTS rounds (month TEXT PRIMARY KEY, at INTEGER NOT NULL, pool TEXT NOT NULL, traders INTEGER NOT NULL, status TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS sends (month TEXT NOT NULL, wallet TEXT NOT NULL, lamports TEXT NOT NULL, batch INTEGER NOT NULL DEFAULT 0, signature TEXT, PRIMARY KEY(month, wallet));
      CREATE TABLE IF NOT EXISTS pending (key TEXT PRIMARY KEY, signature TEXT NOT NULL, last_valid INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS carried (wallet TEXT PRIMARY KEY, lamports TEXT NOT NULL);`);
    // The vault a claim swept (NULL: the platform's own fee vault).
    if (!this.db.prepare('PRAGMA table_info(claims)').all().some(c => c.name === 'vault')) this.db.exec('ALTER TABLE claims ADD COLUMN vault TEXT');
  }
  sum(sql) { return this.db.prepare(sql).all().reduce((a, r) => a + BigInt(r.v), 0n); }
  /** Lamports kept for the airdrop and not yet sent or committed to a round. */
  airdropAvailable() {
    return this.sum('SELECT airdrop AS v FROM claims') - this.sum('SELECT lamports AS v FROM sends') - this.sum('SELECT lamports AS v FROM carried');
  }
  /** Lamports reserved for creators and not paid or committed to a payout yet. */
  creatorReserve() { return this.sum('SELECT creators AS v FROM claims') - this.sum('SELECT lamports AS v FROM creator_payouts'); }
  /** Runs keeper work one piece at a time (the hourly tick and creator claims share one wallet and one ledger). */
  serial(fn) { const run = this.queue.then(fn, fn); this.queue = run.catch(() => {}); return run; }

  /**
   * A token's creator fees: `earned` is 30% of the fees of its curve trades that a claim has swept (trades up to a
   * minute before the last claim), `pending` the same for its later trades, `paid` what its creator has been sent.
   */
  creatorFees(mint) {
    const last = this.db.prepare('SELECT MAX(at) AS at FROM claims').get()?.at ?? null;
    const bound = last === null ? -Infinity : last - CLAIM_MARGIN_SECONDS;
    let swept = 0n, later = 0n;
    for (const r of this.index.db.prepare("SELECT timestamp, json_extract(data,'$.feeRaw') AS fee FROM trades WHERE mint=? AND json_extract(data,'$.launchlab')=1 AND timestamp >= ?").all(mint, this.creatorsSince)) {
      const fee = BigInt(r.fee ?? 0);
      if (r.timestamp <= bound) swept += fee; else later += fee;
    }
    const paid = this.db.prepare('SELECT lamports AS v FROM creator_payouts WHERE mint=?').all(mint).reduce((a, r) => a + BigInt(r.v), 0n);
    const earned = creatorShare(swept), claimable = earned > paid ? earned - paid : 0n;
    return { mint, earned: String(earned), pending: String(creatorShare(later)), paid: String(paid), claimable: String(claimable),
      minimum: String(this.minCreatorPayLamports), unfinished: Boolean(this.db.prepare('SELECT 1 FROM creator_payouts WHERE mint=? AND signature IS NULL').get(mint)) };
  }

  /**
   * Pays a token's creator what that token has earned and not been paid, to the creator recorded in its pool on chain
   * (never to whoever asked). The payout is journaled before it is sent, so a timeout or restart resumes it instead of
   * paying again. Codes: LAUNCHLAB_NOT_ELPIDA, LAUNCHLAB_NOTHING_TO_CLAIM, LAUNCHLAB_KEEPER_LOW_BALANCE.
   */
  payCreator(mint) { return this.serial(() => this.#payCreator(mint)); }
  async #payCreator(mint) {
    const mintKey = new this.web3.PublicKey(mint), poolId = this.ll.pool(mintKey, WSOL_MINT);
    const info = await this.connection.getAccountInfo(poolId, 'confirmed');
    const pool = info && this.ll.decodePool(info.data);
    if (!pool || !pool.platformId.equals(this.platformId) || !pool.mintA.equals(mintKey)) throw Object.assign(new Error('Not an Elpida LaunchLab token.'), { code: 'LAUNCHLAB_NOT_ELPIDA' });
    const creator = pool.creator.toBase58();
    let row = this.db.prepare('SELECT id, wallet, lamports FROM creator_payouts WHERE mint=? AND signature IS NULL').get(mint);
    if (!row) {
      const fees = this.creatorFees(mint), reserve = this.creatorReserve();
      const lamports = BigInt(fees.claimable) < reserve ? BigInt(fees.claimable) : reserve;
      if (lamports < this.minCreatorPayLamports) throw Object.assign(new Error('Nothing to claim yet.'), { code: 'LAUNCHLAB_NOTHING_TO_CLAIM', fees });
      if (await this.balance() < lamports + this.gasReserveLamports) throw Object.assign(new Error('Claim wallet balance is below the payout plus the gas reserve.'), { code: 'LAUNCHLAB_KEEPER_LOW_BALANCE' });
      const id = this.db.prepare('INSERT INTO creator_payouts(mint, wallet, lamports, at) VALUES(?,?,?,?)').run(mint, creator, String(lamports), Math.floor(this.now())).lastInsertRowid;
      row = { id, wallet: creator, lamports: String(lamports) };
    }
    const signature = await this.sendOnce(`creator:${row.id}`, [this.web3.SystemProgram.transfer({ fromPubkey: this.payer.publicKey, toPubkey: new this.web3.PublicKey(row.wallet), lamports: BigInt(row.lamports) })]);
    this.db.prepare('UPDATE creator_payouts SET signature=? WHERE id=?').run(signature, row.id);
    this.log({ event: 'launchlab_creator_paid', network: this.network?.key, mint, lamports: row.lamports, signature });
    return { mint, wallet: row.wallet, lamports: row.lamports, signature };
  }

  /**
   * This network in /api/public/v2-rewards (the analytics reward pool), in the EVM rewards index's shape: the SOL the
   * keeper holds for the trader airdrop, its size at the end of each day, and the monthly round's countdown.
   */
  summary(prices = {}, days = 400) {
    const p = prices[this.network?.key], usd = p?.status === 'fresh' && p.usd > 0 ? p.usd : null;
    const DAY = 86_400, now = Math.floor(this.now()), today = now - now % DAY;
    const claims = this.db.prepare('SELECT at, airdrop FROM claims').all().map(r => ({ at: r.at, v: BigInt(r.airdrop) }));
    const paid = this.db.prepare("SELECT at, pool FROM rounds WHERE status='paid'").all().map(r => ({ at: r.at, v: BigInt(r.pool) }));
    const sent = this.sum("SELECT lamports AS v FROM sends WHERE signature IS NOT NULL");
    const held = claims.reduce((a, c) => a + c.v, 0n) - sent;
    const first = claims.length ? Math.min(...claims.map(c => c.at)) : null;
    const series = [];
    if (first !== null) for (let d = Math.max(first - first % DAY, today - (days - 1) * DAY); d <= today; d += DAY) {
      const end = d + DAY, size = claims.filter(c => c.at < end).reduce((a, c) => a + c.v, 0n) - paid.filter(r => r.at < end).reduce((a, r) => a + r.v, 0n);
      series.push({ day: d, size: size > 0n ? size : 0n });
    }
    const since = Date.parse(this.launchlab.feesChangedAt ?? this.launchlab.createdAt ?? '') / 1000 || now, g = new Date(since * 1000);
    const s = { period: 0, genesis: Date.UTC(g.getUTCFullYear(), g.getUTCMonth(), 1) / 1000, claimWindowRounds: 0 };
    const sched = schedule(s);
    const rounds = this.db.prepare('SELECT month, at, pool, traders, status FROM rounds ORDER BY month DESC').all().map(r => {
      const [y, m] = r.month.split('-').map(Number), start = Date.UTC(y, m - 1, 1) / 1000, round = sched.roundAt(start) ?? 0, total = BigInt(r.pool), done = r.status === 'paid';
      return { round, asset: WSOL_MINT, total, recipients: r.traders, paidRecipients: done ? r.traders : 0, claimed: done ? total : 0n, unclaimed: 0n, failed: 0, expired: false,
        postedAt: r.at, postTx: null, manifestURI: null, start, end: sched.end(round), pushed: true,
        stats: roundStats(this.db.prepare('SELECT lamports FROM sends WHERE month=?').all(r.month).map(x => BigInt(x.lamports)), SOL) };
    });
    return {
      key: this.network?.key, name: this.network?.name ?? 'Solana', explorer: null, testnet: !this.network?.mainnet, launchlab: true,
      assets: { [WSOL_MINT]: { symbol: 'SOL', decimals: 9, usd } },
      fees: [],
      airdrop: { schedule: s, countdown: countdown(sched, now), assets: [{ asset: WSOL_MINT, size: held > 0n ? held : 0n, series }], rounds },
      status: { lastSync: null, error: this.lastError ?? null },
    };
  }

  status() {
    return { enabled: true, claimWallet: this.payer.publicKey.toBase58(), treasury: this.treasury.toBase58(), claimed: String(this.sum('SELECT lamports AS v FROM claims')),
      toTreasury: String(this.sum('SELECT treasury AS v FROM claims WHERE treasury_sig IS NOT NULL')), airdropAvailable: String(this.airdropAvailable()),
      creatorReserve: String(this.creatorReserve()), toCreators: String(this.sum('SELECT lamports AS v FROM creator_payouts WHERE signature IS NOT NULL')),
      rounds: this.db.prepare('SELECT month, pool, traders, status FROM rounds ORDER BY month').all(), lastError: this.lastError ?? null };
  }

  /**
   * Sends a transaction at most once per `key`: it is signed first and its signature journaled before sending, so after
   * a timeout or a restart the keeper asks the chain whether it landed instead of paying again. An expired, unlanded
   * transaction is cleared and sent anew; one still in flight makes this tick stop (code LAUNCHLAB_TX_PENDING).
   */
  async sendOnce(key, instructions) {
    const c = this.connection, row = this.db.prepare('SELECT signature, last_valid FROM pending WHERE key=?').get(key);
    if (row) {
      const { value: [status] } = await c.getSignatureStatuses([row.signature], { searchTransactionHistory: true });
      if (status && !status.err && ['confirmed', 'finalized'].includes(status.confirmationStatus)) { this.db.prepare('DELETE FROM pending WHERE key=?').run(key); return row.signature; }
      if (status?.err) { this.db.prepare('DELETE FROM pending WHERE key=?').run(key); throw Object.assign(new Error('Transaction failed on chain.'), { code: 'LAUNCHLAB_TX_FAILED' }); }
      if (await c.getBlockHeight('confirmed') <= row.last_valid) throw Object.assign(new Error('A keeper transaction is still in flight.'), { code: 'LAUNCHLAB_TX_PENDING' });
      this.db.prepare('DELETE FROM pending WHERE key=?').run(key);
    }
    const { blockhash, lastValidBlockHeight } = await c.getLatestBlockhash('confirmed');
    const tx = new this.web3.Transaction({ feePayer: this.payer.publicKey, blockhash, lastValidBlockHeight }).add(...instructions);
    tx.sign(this.payer);
    const signature = base58(tx.signature);
    this.db.prepare('INSERT INTO pending(key, signature, last_valid) VALUES(?,?,?)').run(key, signature, lastValidBlockHeight);
    await c.sendRawTransaction(tx.serialize(), { preflightCommitment: 'confirmed' });
    const confirmed = await c.confirmTransaction({ signature, blockhash, lastValidBlockHeight }, 'confirmed');
    if (confirmed?.value?.err) { this.db.prepare('DELETE FROM pending WHERE key=?').run(key); throw Object.assign(new Error('Transaction failed on chain.'), { code: 'LAUNCHLAB_TX_FAILED' }); }
    this.db.prepare('DELETE FROM pending WHERE key=?').run(key);
    return signature;
  }
  async balance() { return BigInt(await this.connection.getBalance(this.payer.publicKey, 'confirmed')); }

  /**
   * Fee vaults other than the platform's own that Elpida's trades paid into, with what those trades put there and what
   * the keeper has swept from each: [{ vault, attributed, swept }].
   */
  strayVaults() {
    const own = this.ll.platformFeeVault(this.platformId, WSOL_MINT).toBase58(), byVault = new Map();
    for (const r of this.index.db.prepare("SELECT json_extract(data,'$.feeVault') AS vault, json_extract(data,'$.feeRaw') AS fee FROM trades WHERE json_extract(data,'$.launchlab')=1 AND json_extract(data,'$.feeVault') IS NOT NULL").all()) {
      if (r.vault === own) continue;
      byVault.set(r.vault, (byVault.get(r.vault) ?? 0n) + BigInt(r.fee ?? 0));
    }
    return [...byVault].map(([vault, attributed]) => ({ vault, attributed, swept: this.db.prepare('SELECT lamports AS v FROM claims WHERE vault=?').all(vault).reduce((a, r) => a + BigInt(r.v), 0n) }));
  }

  /** Records a landed claim and its split (idempotent by signature). */
  recordClaim(signature, amount, vault = null) {
    const { treasury, creators, airdrop } = splitClaim(amount);
    this.db.prepare('INSERT OR IGNORE INTO claims(signature, at, lamports, treasury, creators, airdrop, vault) VALUES(?,?,?,?,?,?,?)').run(signature, Math.floor(this.now()), String(amount), String(treasury), String(creators), String(airdrop), vault);
    this.log({ event: 'launchlab_fees_claimed', network: this.network?.key, lamports: String(amount), signature, ...(vault ? { vault } : {}) });
  }

  /**
   * Sweeps stray fee vaults: a vault holding no more than Elpida's trades put there and the keeper has not swept yet.
   * A vault holding more (another platform's fees too, or trades not indexed yet) is left alone and logged.
   */
  async claimStray() {
    // A stray claim sent before a timeout or restart: settle it first (vault and amount are in its journal key).
    for (const { key } of this.db.prepare("SELECT key FROM pending WHERE key LIKE 'stray:%'").all()) {
      const [, vault, amount] = key.split(':');
      const signature = await this.sendOnce(key, this.strayInstructions(vault));
      this.recordClaim(signature, BigInt(amount), vault);
    }
    for (const { vault, attributed, swept } of this.strayVaults()) {
      const owed = attributed - swept;
      if (owed < this.minClaimLamports) continue;
      const held = BigInt((await this.connection.getTokenAccountBalance(new this.web3.PublicKey(vault), 'confirmed').catch(() => null))?.value?.amount ?? 0);
      if (held < this.minClaimLamports) continue;
      if (held > owed) { this.log({ event: 'launchlab_stray_vault_skipped', network: this.network?.key, vault, held: String(held), owed: String(owed) }); continue; }
      const signature = await this.sendOnce(`stray:${vault}:${held}`, this.strayInstructions(vault));
      this.recordClaim(signature, held, vault);
    }
  }
  strayInstructions(vault) {
    const me = this.payer.publicKey, claim = this.ll.claimPlatformFeeFromVault({ platformId: this.platformId, claimFeeWallet: me });
    claim.keys[3] = { pubkey: new this.web3.PublicKey(vault), isWritable: true, isSigner: false };
    return [this.ll.createAtaIdempotent(me, me, WSOL_MINT), claim, this.ll.unwrapSol(me)];
  }

  /** Claims the platform fee vault when it holds at least `minClaimLamports`, then pays the treasury what it is owed. */
  async claim() {
    const vault = this.ll.platformFeeVault(this.platformId, WSOL_MINT);
    const held = BigInt((await this.connection.getTokenAccountBalance(vault, 'confirmed').catch(() => null))?.value?.amount ?? 0);
    // A claim sent before a timeout or restart is settled first (its amount is in its journal key); the vault is then
    // empty if it landed, so the amount cannot be read again. An unlanded, expired one is sent again for that amount
    // (anything that arrived since stays in the vault, or in the wallet unsplit, never paid out twice).
    const pendingClaim = this.db.prepare("SELECT key FROM pending WHERE key LIKE 'claim:%'").get()?.key;
    const amount = pendingClaim ? BigInt(pendingClaim.slice(6)) : held;
    if (pendingClaim || held >= this.minClaimLamports) {
      const me = this.payer.publicKey;
      const signature = await this.sendOnce(pendingClaim ?? `claim:${held}`, [this.ll.createAtaIdempotent(me, me, WSOL_MINT), this.ll.claimPlatformFeeFromVault({ platformId: this.platformId, claimFeeWallet: me }), this.ll.unwrapSol(me)]);
      this.recordClaim(signature, amount);
    }
    await this.claimStray();
    // Treasury shares not sent yet (also after a restart between the claim and the transfer).
    for (const row of this.db.prepare('SELECT signature, treasury FROM claims WHERE treasury_sig IS NULL').all()) {
      const lamports = BigInt(row.treasury);
      if (lamports > 0n) {
        const sig = await this.sendOnce(`treasury:${row.signature}`, [this.web3.SystemProgram.transfer({ fromPubkey: this.payer.publicKey, toPubkey: this.treasury, lamports })]);
        this.db.prepare('UPDATE claims SET treasury_sig=? WHERE signature=?').run(sig, row.signature);
        this.log({ event: 'launchlab_treasury_paid', network: this.network?.key, lamports: String(lamports), signature: sig });
      } else this.db.prepare("UPDATE claims SET treasury_sig='none' WHERE signature=?").run(row.signature);
    }
  }

  /** The previous month's trader airdrop: planned once (after the month settles), then sent in journaled batches. */
  async airdrop() {
    const month = previousMonth(this.now());
    if (this.now() < month.end + this.settleSeconds) return;
    if (!this.db.prepare('SELECT 1 FROM rounds WHERE month=?').get(month.id)) await this.planRound(month);
    const round = this.db.prepare('SELECT status FROM rounds WHERE month=?').get(month.id);
    if (round?.status !== 'sending') return;
    // Batches are fixed when the round is planned, so a resumed batch is the same transaction's recipients.
    const batches = this.db.prepare('SELECT DISTINCT batch FROM sends WHERE month=? AND signature IS NULL ORDER BY batch').all(month.id).map(r => r.batch);
    let recipients = 0;
    for (const b of batches) {
      const batch = this.db.prepare('SELECT wallet, lamports FROM sends WHERE month=? AND batch=? ORDER BY wallet').all(month.id, b), total = batch.reduce((a, r) => a + BigInt(r.lamports), 0n);
      const key = `airdrop:${month.id}:${b}`;
      if (!this.db.prepare('SELECT 1 FROM pending WHERE key=?').get(key) && await this.balance() < total + this.gasReserveLamports) throw Object.assign(new Error('Claim wallet balance is below the airdrop batch plus the gas reserve.'), { code: 'LAUNCHLAB_KEEPER_LOW_BALANCE' });
      const sig = await this.sendOnce(key, batch.map(r => this.web3.SystemProgram.transfer({ fromPubkey: this.payer.publicKey, toPubkey: new this.web3.PublicKey(r.wallet), lamports: BigInt(r.lamports) })));
      this.db.prepare('UPDATE sends SET signature=? WHERE month=? AND batch=?').run(sig, month.id, b);
      recipients += batch.length;
    }
    this.db.prepare("UPDATE rounds SET status='paid' WHERE month=?").run(month.id);
    this.log({ event: 'launchlab_airdrop_paid', network: this.network?.key, month: month.id, recipients });
  }

  async planRound(month) {
    const pool = this.airdropAvailable() + this.sum('SELECT lamports AS v FROM carried');
    const carried = new Map(this.db.prepare('SELECT wallet, lamports FROM carried').all().map(r => [r.wallet, BigInt(r.lamports)]));
    const usd = await this.priceUsd?.();
    const trades = this.index.db.prepare("SELECT data, timestamp FROM trades WHERE timestamp >= ? AND timestamp < ? AND json_extract(data,'$.launchlab')=1").all(month.start, month.end)
      .map(r => { const t = JSON.parse(r.data); return { account: t.account, timestamp: r.timestamp, feeRaw: t.feeRaw ?? 0, quoteDecimals: 9, asset: 'SOL', quoteUsd: usd ? Number(t.quoteRaw) / 1e9 * usd : 0 }; });
    const creators = this.index.db.prepare('SELECT creator FROM ll_launches').all().map(r => r.creator);
    const insert = this.db.prepare('INSERT INTO sends(month, wallet, lamports, batch) VALUES(?,?,?,?)'), keep = this.db.prepare('INSERT INTO carried(wallet, lamports) VALUES(?,?) ON CONFLICT(wallet) DO UPDATE SET lamports=excluded.lamports');
    if (!usd || pool <= 0n || !trades.length) {
      this.db.prepare("INSERT INTO rounds(month, at, pool, traders, status) VALUES(?,?,?,?,'empty')").run(month.id, Math.floor(this.now()), String(pool), 0);
      this.log({ event: 'launchlab_airdrop_empty', network: this.network?.key, month: month.id, reason: !usd ? 'no_price' : pool <= 0n ? 'no_funds' : 'no_trades' });
      return;
    }
    // Funds already carried for small wallets are part of the pool; the round re-allocates the rest.
    const result = airdropRound({ trades, start: month.start, end: month.end, usdPerUnit: () => usd, firstSeen: w => this.index.firstSeen?.(w) ?? null,
      pools: { SOL: pool - this.sum('SELECT lamports AS v FROM carried') }, carried: { SOL: carried }, decimals: { SOL: 9 }, creatorLinked: creators });
    const { payouts, carried: next } = result.byAsset.SOL;
    this.db.exec('BEGIN');
    try {
      this.db.exec('DELETE FROM carried');
      for (const [wallet, lamports] of next) keep.run(wallet, String(lamports));
      [...payouts].sort(([a], [b]) => (a < b ? -1 : 1)).forEach(([wallet, lamports], i) => insert.run(month.id, wallet, String(lamports), Math.floor(i / this.batchSize)));
      this.db.prepare("INSERT INTO rounds(month, at, pool, traders, status) VALUES(?,?,?,?,'sending')").run(month.id, Math.floor(this.now()), String(pool), result.traders);
      this.db.exec('COMMIT');
    } catch (error) { this.db.exec('ROLLBACK'); throw error; }
    this.log({ event: 'launchlab_airdrop_planned', network: this.network?.key, month: month.id, pool: String(pool), recipients: payouts.size, traders: result.traders });
  }

  tick() { return this.serial(() => this.#tick()); }
  async #tick() {
    try { await this.claim(); await this.airdrop(); this.lastError = null; }
    catch (error) { this.lastError = String(error.code ?? error.name ?? 'KEEPER_ERROR').replace(/[^a-zA-Z0-9_]/g, '').slice(0, 64); this.log({ event: 'launchlab_keeper_error', network: this.network?.key, code: this.lastError }); }
  }
}

/** The keeper from the environment, or null when it is not configured. */
export function configuredLaunchLabKeeper({ env, web3, connection, solanaNet, index, path, log, priceUsd }) {
  if (!env.ELPIDA_LAUNCHLAB_KEEPER_KEY || !solanaNet?.launchlab) return null;
  // Spaces, quotes or a line ending around the value (easy to add in a .env file) are not part of the address.
  // The treasury defaults to the platform record's launch-fee treasury (the Squads vault on mainnet).
  const treasury = String(env.ELPIDA_LAUNCHLAB_TREASURY || solanaNet.launchlab.launchFee?.treasury || '').trim().replace(/^["']|["']$/g, '');
  if (!treasury) throw new Error('ELPIDA_LAUNCHLAB_TREASURY is required with ELPIDA_LAUNCHLAB_KEEPER_KEY (or a launchFee.treasury in the platform record)');
  if (!/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(treasury)) throw new Error('ELPIDA_LAUNCHLAB_TREASURY is not a Solana address (check the .env line for extra characters).');
  let payer;
  try { payer = web3.Keypair.fromSecretKey(Uint8Array.from(JSON.parse(env.ELPIDA_LAUNCHLAB_KEEPER_KEY))); } catch { throw new Error('ELPIDA_LAUNCHLAB_KEEPER_KEY must be a keypair JSON byte array'); }
  return new LaunchLabKeeper({ web3, connection, launchlab: solanaNet.launchlab, network: solanaNet, payer, treasury, index, path, log, priceUsd });
}
export { SOL };
