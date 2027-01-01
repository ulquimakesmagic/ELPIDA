// Keeper for Elpida's Raydium LaunchLab platform on Solana (Malik, 15 December 2026). Off unless configured.
//
// Elpida's 1% of every curve trade splits 50% trader airdrop, 30% to the token's creator, 20% treasury. All of it is
// LaunchLab's platform fee (creator fee 0%): LaunchLab's own creator fee pools a wallet's fees from every token it made
// on any LaunchLab platform, and Malik wants creators to claim per token. The fee collects in the platform fee vault,
// and this keeper, holding the platform's claim wallet:
//   1. claims it (claimPlatformFeeFromVault) and unwraps it to SOL in the claim wallet. Between 7 and 21 Dec 2026
//      LaunchLab also accepted the platform's legacy fee vault (Raydium's fee vault migration), and bots on an older
//      SDK paid into it: those "stray" vaults are swept too, only when everything in one came from Elpida's trades (the
//      index records each trade's fee vault). After the cutoff LaunchLab refuses legacy vaults, so they are skipped and
//      Raydium moves their balance into the platform's own vault; a stray sweep that fails is logged and never holds up
//      the payments below;
//   2. sends 20% to the treasury at once, reserves 30% for creators and keeps 50% for the trader airdrop;
//   3. pays a token's creator, when asked (payCreator), 30% of the fees of that token's trades that a claim has
//      already swept, minus what that creator was paid for it before, always to the pool's creator on chain;
//   4. once a calendar month (UTC) has ended, pays the month's trader airdrop from what it kept, by the same
//      published rules as the EVM airdrop (EWPR: packages/core/v2-keeper-plan.mjs ewprAssetRound; since January 2027's
//      round), creators excluded, shares under $1 carried to the next month, pushed in batches and journaled
//      so a restart resumes without paying anyone twice.
// Every amount is in a SQLite ledger; nothing depends on the wallet's balance except a gas reserve it never spends.
// Quote assets (16 Dec 2026): tokens pair with SOL or USDC. Each asset has its own fee vault, and its own ledger here
// (an `asset` column; SOL for rows from before): a USDC token's creator is paid in USDC, the treasury gets 20% of each
// asset in that asset, and each asset's airdrop round is paid in it, weighted by that asset's trading. Amounts are in
// the asset's smallest unit (lamports, or USDC's millionths) though older column names say lamports.
//
// Environment: ELPIDA_LAUNCHLAB_KEEPER_KEY (the claim wallet's keypair JSON), ELPIDA_LAUNCHLAB_TREASURY (address;
// defaults to the record's launchFee.treasury).
import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { createLaunchLab, launchlabQuotes, WSOL_MINT, TOKEN_PROGRAM, TOKEN_DECIMALS, LEGACY_FEE_VAULT_CUTOFF } from '../../packages/solana/launchlab.mjs';
import { checkedSplit, creatorOnly, checkedHolderRewards } from '../../packages/core/creator-split-doc.mjs';
import { holderPayouts, eligibleHolders, minimumFromUsd, HOLDER_ROUND_RULES } from '../../packages/core/launchlab-holders.mjs';
import { createCpmm, decodeCpmmPool } from '../../packages/solana/cpmm.mjs';
import { lpFeesIn } from '../../packages/solana/launchlab-lp-fees.mjs';
import { jupiterSwapper } from './launchlab-holder-swap.mjs';
import { ewprAssetRound } from '../../packages/core/v2-keeper-plan.mjs';
import { schedule, countdown, roundStats } from '../../packages/core/v2-rounds.mjs';

/** Seconds after a month ends that its airdrop waits for a missing price before going on without it. */
const PRICE_WAIT = 3 * 86_400;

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
export const CLAIM_MARGIN_SECONDS = 60;
/** Per-asset minimums (smallest units): a vault sweep, and a creator payout. SOL's come from the constructor. */
const USDC_MINIMUMS = Object.freeze({ claim: 1_000_000n, creator: 100_000n });
/** Stocks (Ondo's 9 decimals, xStocks' own; a few hundred dollars a share): 0.005 of a share per sweep, 0.001 per creator payout. */
const stockMinimum = (decimals, thousandths) => BigInt(thousandths) * 10n ** BigInt(Math.max(0, Number(decimals ?? 9) - 3));
const STOCK_MINIMUMS = Object.freeze({ claim: 5, creator: 1 });
/** A round's id: the month for SOL (as before USDC pairs), `YYYY-MM:USDC` for another asset. */
export const roundId = (month, symbol) => (symbol === 'SOL' ? month : `${month}:${symbol}`);

export class LaunchLabKeeper {
  constructor({ web3, connection, launchlab, network, payer, treasury, index, path = ':memory:', log = () => {}, now = () => Date.now() / 1000, priceUsd, stockUsd = null, metadataDocument = null, swapper = null, holderAccounts = null, canSign = null,
    minClaimLamports = 10_000_000n, minCreatorPayLamports = 1_000_000n, gasReserveLamports = 50_000_000n, batchSize = 10, settleSeconds = 3_600 }) {
    if (!launchlab || !payer || !treasury || !index) throw new Error('LaunchLab keeper needs the platform record, its claim wallet, a treasury and the index.');
    if (payer.publicKey.toBase58() !== launchlab.claimFeeWallet) throw new Error('ELPIDA_LAUNCHLAB_KEEPER_KEY is not the platform\'s fee-claim wallet.');
    if (String(launchlab.feeRate) !== EXPECTED_FEES.feeRate || String(launchlab.creatorFeeRate) !== EXPECTED_FEES.creatorFeeRate)
      throw new Error('The LaunchLab platform must charge a 1% platform fee and a 0% creator fee: run scripts/launchlab-platform.mjs set-fees --fee-bps 100 --creator-fee-bps 0 first.');
    if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
    Object.assign(this, { web3, connection, launchlab, network, payer, index, log, now, priceUsd, stockUsd, metadataDocument, swapper, canSign, minClaimLamports: BigInt(minClaimLamports), minCreatorPayLamports: BigInt(minCreatorPayLamports), gasReserveLamports: BigInt(gasReserveLamports), batchSize, settleSeconds });
    // Creators earn from trades made once the platform charged 1% / 0% (before that LaunchLab paid them its creator fee).
    this.creatorsSince = launchlab.feesChangedAt ? Math.floor(Date.parse(launchlab.feesChangedAt) / 1000) : 0;
    this.queue = Promise.resolve();
    this.treasury = new web3.PublicKey(treasury);
    this.ll = createLaunchLab(web3, { cluster: network?.mainnet ? 'mainnet' : 'devnet', programId: launchlab.programId });
    this.platformId = new web3.PublicKey(launchlab.platformId);
    this.quotes = launchlabQuotes(launchlab, network?.mainnet ? 'mainnet' : 'devnet').map(q => ({ ...q,
      minClaim: q.wsol ? this.minClaimLamports : q.stock ? stockMinimum(q.decimals, STOCK_MINIMUMS.claim) : USDC_MINIMUMS.claim,
      minCreator: q.wsol ? this.minCreatorPayLamports : q.stock ? stockMinimum(q.decimals, STOCK_MINIMUMS.creator) : USDC_MINIMUMS.creator }));
    this.sol = this.quotes.find(q => q.wsol);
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
    // The asset of each row (16 Dec 2026, USDC pairs); rows from before are SOL.
    for (const table of ['claims', 'creator_payouts', 'rounds'])
      if (!this.db.prepare(`PRAGMA table_info(${table})`).all().some(c => c.name === 'asset')) this.db.exec(`ALTER TABLE ${table} ADD COLUMN asset TEXT NOT NULL DEFAULT 'SOL'`);
    // Creator splits (16 Dec 2026): each token's split as read from its metadata (fixed at launch), the wallets its X,
    // website and GitHub recipients verified, and the recipient row of each creator payout (0: the creator, as before).
    this.db.exec(`CREATE TABLE IF NOT EXISTS splits (mint TEXT PRIMARY KEY, json TEXT NOT NULL, source TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS split_bindings (mint TEXT NOT NULL, idx INTEGER NOT NULL, wallet TEXT NOT NULL, at INTEGER NOT NULL, PRIMARY KEY(mint, idx));`);
    // LP fees of graduated pools (17 Dec 2026): collected by a Squads proposal straight into the claim wallet's quote
    // account, credited here per token, and split like trading fees (a `claims` row keyed lp:<signature>:<mint>).
    this.db.exec(`CREATE TABLE IF NOT EXISTS lp_income (signature TEXT NOT NULL, mint TEXT NOT NULL, asset TEXT NOT NULL, amount TEXT NOT NULL, at INTEGER NOT NULL, PRIMARY KEY(signature, mint));
      CREATE TABLE IF NOT EXISTS lp_cursor (account TEXT PRIMARY KEY, signature TEXT NOT NULL);`);
    if (!this.db.prepare('PRAGMA table_info(creator_payouts)').all().some(c => c.name === 'idx')) this.db.exec('ALTER TABLE creator_payouts ADD COLUMN idx INTEGER NOT NULL DEFAULT 0');
    // Dust carried to the next round, per asset (the first table was keyed by wallet alone, all SOL).
    this.db.exec('CREATE TABLE IF NOT EXISTS carried_assets (asset TEXT NOT NULL, wallet TEXT NOT NULL, amount TEXT NOT NULL, PRIMARY KEY(asset, wallet))');
    const old = this.db.prepare('SELECT wallet, lamports FROM carried').all();
    if (old.length) { const put = this.db.prepare("INSERT OR IGNORE INTO carried_assets(asset, wallet, amount) VALUES('SOL',?,?)"); for (const r of old) put.run(r.wallet, r.lamports); this.db.exec('DELETE FROM carried'); }
    // Share fees with holders (21 Dec 2026): daily balance snapshots of each such token, its rounds (the creator share
    // they used, in the pool's asset, and what was paid in the payout asset), each round's payouts, and what a round
    // could not pay yet (shares below an account's rent) carried to the token's next round.
    this.db.exec(`CREATE TABLE IF NOT EXISTS holder_snapshots (mint TEXT NOT NULL, day INTEGER NOT NULL, owner TEXT NOT NULL, amount TEXT NOT NULL, PRIMARY KEY(mint, day, owner));
      CREATE TABLE IF NOT EXISTS holder_rounds (id TEXT PRIMARY KEY, mint TEXT NOT NULL, n INTEGER NOT NULL, at INTEGER NOT NULL, quote TEXT NOT NULL, amount_in TEXT NOT NULL, asset TEXT NOT NULL,
        pool TEXT, rent TEXT NOT NULL DEFAULT '0', recipients INTEGER NOT NULL DEFAULT 0, status TEXT NOT NULL, swap_sig TEXT, snapshot_day INTEGER);
      CREATE TABLE IF NOT EXISTS holder_sends (round TEXT NOT NULL, wallet TEXT NOT NULL, amount TEXT NOT NULL, batch INTEGER NOT NULL, signature TEXT, PRIMARY KEY(round, wallet));
      CREATE TABLE IF NOT EXISTS holder_carry (mint TEXT NOT NULL, asset TEXT NOT NULL, amount TEXT NOT NULL, PRIMARY KEY(mint, asset));`);
    // Wallet transactions recorded for the wallet check only (21 Dec 2026): LP unwraps, and what a recovery found on chain
    // that is neither a claim nor a payout. reconcile() knows every table's `signature` column, so these count as known.
    this.db.exec('CREATE TABLE IF NOT EXISTS reconciled (signature TEXT PRIMARY KEY, kind TEXT NOT NULL, at INTEGER NOT NULL, note TEXT)');
    this.holderAccounts = holderAccounts ?? (mint => this.#holderAccounts(mint));
  }
  sum(sql, ...args) { return this.db.prepare(sql).all(...args).reduce((a, r) => a + BigInt(r.v), 0n); }
  /** The quote asset by symbol (SOL by default). */
  quote(symbol = 'SOL') { return this.quotes.find(q => q.symbol === symbol) ?? this.sol; }
  /** The quote asset of a quote mint (trade rows from before USDC pairs have none: SOL). */
  quoteOfMint(mint) { return mint ? this.quotes.find(q => q.mint === mint) ?? null : this.sol; }
  /** Rounds (ids) of an asset. */
  roundsOf(symbol) { return this.db.prepare('SELECT month FROM rounds WHERE asset=?').all(symbol).map(r => r.month); }
  /** What sends of an asset add up to (sends are keyed by round id). */
  sentOf(symbol, onlySigned = false) {
    const ids = new Set(this.roundsOf(symbol));
    return this.db.prepare(`SELECT month, lamports FROM sends${onlySigned ? ' WHERE signature IS NOT NULL' : ''}`).all().filter(r => ids.has(r.month)).reduce((a, r) => a + BigInt(r.lamports), 0n);
  }
  carriedOf(symbol) { return this.sum('SELECT amount AS v FROM carried_assets WHERE asset=?', symbol); }
  /** An asset's airdrop share kept and not yet sent or committed to a round. */
  airdropAvailable(symbol = 'SOL') {
    return this.sum('SELECT airdrop AS v FROM claims WHERE asset=?', symbol) - this.sentOf(symbol) - this.carriedOf(symbol);
  }
  /** An asset's creator share not paid or committed to a payout yet. */
  creatorReserve(symbol = 'SOL') {
    return this.sum('SELECT creators AS v FROM claims WHERE asset=?', symbol) - this.sum('SELECT lamports AS v FROM creator_payouts WHERE asset=?', symbol)
      - this.sum('SELECT amount_in AS v FROM holder_rounds WHERE quote=?', symbol);
  }
  /** The claim wallet's holding of an asset (SOL: its lamports). */
  async held(q) {
    if (q.wsol) return this.balance();
    const ata = this.ll.ata(this.payer.publicKey, q.mint, this.program(q));
    return BigInt((await this.connection.getTokenAccountBalance(ata, 'confirmed').catch(() => null))?.value?.amount ?? 0);
  }
  /** Instructions sending `amount` of an asset from the claim wallet to `owner` (USDC: to its token account, created if missing). */
  pay(q, owner, amount) {
    const me = this.payer.publicKey, to = new this.web3.PublicKey(owner);
    if (q.wsol) return [this.web3.SystemProgram.transfer({ fromPubkey: me, toPubkey: to, lamports: BigInt(amount) })];
    if (q.stock) {
      // Token-2022 (Ondo stocks): TransferChecked, with the mint and its decimals, between Token-2022 accounts.
      const program = this.program(q);
      return [this.ll.createAtaIdempotent(me, to, q.mint, program), this.ll.tokenTransferChecked({ source: this.ll.ata(me, q.mint, program), mint: new this.web3.PublicKey(q.mint),
        destination: this.ll.ata(to, q.mint, program), owner: me, amount: BigInt(amount), decimals: q.decimals, program })];
    }
    return [this.ll.createAtaIdempotent(me, to, q.mint), this.ll.tokenTransfer({ source: this.ll.ata(me, q.mint), destination: this.ll.ata(to, q.mint), owner: me, amount: BigInt(amount) })];
  }
  /** The token program of an asset's accounts (Token-2022 for Ondo stocks). */
  program(q) { return new this.web3.PublicKey(q.tokenProgram ?? TOKEN_PROGRAM); }
  /** The asset a token's trades are in (its pool's quote), from the index. */
  tokenQuote(mint) {
    const r = this.index.db.prepare("SELECT json_extract(data,'$.quoteMint') AS q FROM trades WHERE mint=? AND json_extract(data,'$.launchlab')=1 LIMIT 1").get(mint);
    let t = null;
    if (!r?.q) try { t = this.index.db.prepare("SELECT json_extract(data,'$.quoteAddress') AS q FROM tokens WHERE mint=?").get(mint); } catch { /* no token rows: SOL */ }
    return this.quoteOfMint(r?.q ?? t?.q ?? null) ?? this.sol;
  }
  /** Runs keeper work one piece at a time (the hourly tick and creator claims share one wallet and one ledger). */
  serial(fn) { const run = this.queue.then(fn, fn); this.queue = run.catch(() => {}); return run; }

  /**
   * A token's creator fees: `earned` is 30% of the fees of its curve trades that a claim has swept (trades up to a
   * minute before the last claim), `pending` the same for its later trades, `paid` what its creator has been sent.
   */
  creatorFees(mint) {
    const q = this.tokenQuote(mint);
    const last = this.db.prepare('SELECT MAX(at) AS at FROM claims WHERE asset=?').get(q.symbol)?.at ?? null;
    const bound = last === null ? -Infinity : last - CLAIM_MARGIN_SECONDS;
    let swept = 0n, later = 0n;
    for (const r of this.index.db.prepare("SELECT timestamp, json_extract(data,'$.feeRaw') AS fee FROM trades WHERE mint=? AND json_extract(data,'$.launchlab')=1 AND timestamp >= ?").all(mint, this.creatorsSince)) {
      const fee = BigInt(r.fee ?? 0);
      if (r.timestamp <= bound) swept += fee; else later += fee;
    }
    const lp = this.sum('SELECT amount AS v FROM lp_income WHERE mint=? AND asset=?', mint, q.symbol);
    const earned = creatorShare(swept) + creatorShare(lp), pending = creatorShare(later);
    // Each recipient's part of the creator's 30%, by its share of the split (the creator alone: one row at 100%).
    const cached = this.cachedSplit(mint), split = cached?.split ?? creatorOnly(this.tokenCreator(mint) ?? '');
    const paidBy = new Map(this.db.prepare('SELECT idx, lamports FROM creator_payouts WHERE mint=?').all(mint).map(r => [r.idx, 0n]));
    for (const r of this.db.prepare('SELECT idx, lamports FROM creator_payouts WHERE mint=?').all(mint)) paidBy.set(r.idx, (paidBy.get(r.idx) ?? 0n) + BigInt(r.lamports));
    const bindings = new Map(this.db.prepare('SELECT idx, wallet FROM split_bindings WHERE mint=?').all(mint).map(r => [r.idx, r.wallet]));
    const rows = split.rows.map((r, idx) => {
      const rowEarned = earned * BigInt(r.bps) / 10_000n, paid = paidBy.get(idx) ?? 0n;
      return { index: idx, kind: r.kind, target: r.target, bps: r.bps, wallet: r.kind === 'wallet' ? r.target : bindings.get(idx) ?? null,
        earned: String(rowEarned), pending: String(pending * BigInt(r.bps) / 10_000n), paid: String(paid), claimable: String(rowEarned > paid ? rowEarned - paid : 0n) };
    });
    const paid = [...paidBy.values()].reduce((a, v) => a + v, 0n);
    const claimable = rows.reduce((a, r) => a + BigInt(r.claimable), 0n);
    return { mint, earned: String(earned), pending: String(pending), paid: String(paid), claimable: String(claimable),
      minimum: String(q.minCreator), unfinished: Boolean(this.db.prepare('SELECT 1 FROM creator_payouts WHERE mint=? AND signature IS NULL').get(mint)),
      asset: q.symbol, decimals: q.decimals, rows, split: cached ? cached.source : 'loading', ...(split.holders ? { holders: this.holderState(mint, earned) } : {}) };
  }

  /** The token's creator as indexed (the pool's creator). */
  tokenCreator(mint) {
    try { return this.index.db.prepare("SELECT json_extract(data,'$.creator') AS c FROM tokens WHERE mint=?").get(mint)?.c ?? null; } catch { return null; }
  }
  cachedSplit(mint) {
    const r = this.db.prepare('SELECT json, source FROM splits WHERE mint=?').get(mint);
    return r ? { split: JSON.parse(r.json), source: r.source } : null;
  }
  /**
   * A token's creator split, read once from its metadata and kept: the metadata's IPFS address (a hash of its bytes)
   * is in the token's on-chain metadata, so the split cannot change after launch. Only a raw-hash address (bafkre…)
   * is trusted, since its bytes are checked against it; a token whose metadata has no split pays its creator 100%.
   * Throws (and keeps nothing) while the metadata cannot be read, so nobody is paid by a guess.
   */
  async splitOf(mint, poolCreator = null) {
    const cached = this.cachedSplit(mint);
    if (cached) return cached;
    let uri = null;
    try { uri = this.index.db.prepare("SELECT json_extract(data,'$.metadataURI') AS u FROM tokens WHERE mint=?").get(mint)?.u ?? null; } catch { uri = null; }
    const creator = this.tokenCreator(mint) ?? poolCreator;
    if (!creator) throw Object.assign(new Error('Not an Elpida LaunchLab token.'), { code: 'LAUNCHLAB_NOT_ELPIDA' });
    let split = creatorOnly(creator), source = 'creator';
    if (/^ipfs:\/\/bafkre[a-z2-7]+$/.test(String(uri ?? '')) && this.metadataDocument) {
      let doc;
      try { doc = await this.metadataDocument(uri); } catch (error) { throw Object.assign(new Error(`The token's metadata cannot be read right now: ${error.message}`), { code: 'LAUNCHLAB_SPLIT_UNAVAILABLE' }); }
      if (doc?.holderRewards != null && doc?.creatorSplit == null) {
        // Share fees with holders: no recipient rows, so nobody can claim the creator share; holder rounds pay it.
        try { split = { version: 1, rows: [], holders: checkedHolderRewards(doc.holderRewards) }; source = 'metadata'; }
        catch (error) { this.log({ event: 'launchlab_holders_invalid', network: this.network?.key, mint, error: error.message }); }
      } else if (doc?.creatorSplit != null) {
        try { split = checkedSplit(doc.creatorSplit); source = 'metadata'; }
        catch (error) { this.log({ event: 'launchlab_split_invalid', network: this.network?.key, mint, error: error.message }); }
      }
    }
    this.db.prepare('INSERT OR IGNORE INTO splits(mint, json, source) VALUES(?,?,?)').run(mint, JSON.stringify(split), source);
    return this.cachedSplit(mint);
  }
  /**
   * LP fees of Elpida's graduated pools, collected by Squads (scripts/launchlab-lp-fees.mjs) into this wallet's quote
   * accounts: reads the new transactions of each account and credits every transfer whose source is a graduated pool's
   * quote vault to that pool's token. Each credit becomes a claim (treasury 20% paid at once, 30% to the token's
   * creators, 50% to the airdrop); wrapped SOL is unwrapped. Each transaction is read once (a cursor per account).
   */
  async syncLpFees() {
    const vaults = await this.graduatedVaults();
    if (!vaults.size) return 0;
    let credited = 0;
    for (const q of this.quotes) {
      const account = this.ll.ata(this.payer.publicKey, q.mint, this.program(q)).toBase58();
      const until = this.db.prepare('SELECT signature FROM lp_cursor WHERE account=?').get(account)?.signature;
      const sigs = await this.connection.getSignaturesForAddress(new this.web3.PublicKey(account), { limit: 100, ...(until ? { until } : {}) }, 'confirmed');
      for (const { signature, err } of [...sigs].reverse()) {
        if (!err) {
          const tx = await this.connection.getParsedTransaction(signature, { maxSupportedTransactionVersion: 0, commitment: 'confirmed' });
          const fees = lpFeesIn(tx, { keeperAccounts: [account], vaults }).filter(f => f.asset === q.symbol);
          for (const f of fees) {
            const added = this.db.prepare('INSERT OR IGNORE INTO lp_income(signature, mint, asset, amount, at) VALUES(?,?,?,?,?)').run(signature, f.mint, f.asset, String(f.amount), Math.floor(this.now())).changes;
            if (added && f.amount > 0n) { this.recordClaim(`lp:${signature}:${f.mint}`, f.amount, null, q.symbol); credited++; this.log({ event: 'launchlab_lp_fees', network: this.network?.key, mint: f.mint, asset: q.symbol, amount: String(f.amount), signature }); }
          }
          // Unwrap (a claim may already have closed the account, unwrapping these with it).
          if (fees.length && q.wsol && await this.connection.getAccountInfo(new this.web3.PublicKey(account), 'confirmed')) {
            const unwrap = await this.sendOnce(`lp-unwrap:${signature}`, [this.ll.unwrapSol(this.payer.publicKey)]);
            this.db.prepare('INSERT OR IGNORE INTO reconciled(signature, kind, at, note) VALUES(?,?,?,?)').run(unwrap, 'lp-unwrap', Math.floor(this.now()), signature);
          }
        }
        this.db.prepare('INSERT INTO lp_cursor(account, signature) VALUES(?,?) ON CONFLICT(account) DO UPDATE SET signature=excluded.signature').run(account, signature);
      }
    }
    return credited;
  }
  /** Quote vaults of Elpida's graduated pools (from the index's `dexPool`), by vault address: { mint, asset }. */
  async graduatedVaults() {
    let rows = [];
    try { rows = this.index.db.prepare("SELECT mint, json_extract(data,'$.dexPool') AS pool FROM tokens WHERE json_extract(data,'$.launchlab')=1 AND json_extract(data,'$.dexPool') IS NOT NULL").all(); } catch { rows = []; }
    if (!rows.length) return new Map();
    const cp = this.cpmm ??= createCpmm(this.web3, { cluster: this.network?.mainnet ? 'mainnet' : 'devnet' });
    this.cpmmVaults ??= new Map();
    const unknown = rows.filter(r => !this.cpmmVaults.has(r.pool));
    for (let i = 0; i < unknown.length; i += 100) {
      const slice = unknown.slice(i, i + 100), infos = await this.connection.getMultipleAccountsInfo(slice.map(r => new this.web3.PublicKey(r.pool)), 'confirmed');
      slice.forEach((r, j) => {
        const p = infos[j]?.owner.equals(cp.programId) ? decodeCpmmPool(infos[j].data, b => new this.web3.PublicKey(b)) : null;
        const q = p && this.quotes.find(x => x.mint === p.mint0.toBase58() || x.mint === p.mint1.toBase58());
        if (q) this.cpmmVaults.set(r.pool, { vault: (q.mint === p.mint0.toBase58() ? p.vault0 : p.vault1).toBase58(), mint: r.mint, asset: q.symbol });
      });
    }
    return new Map(rows.map(r => this.cpmmVaults.get(r.pool)).filter(Boolean).map(v => [v.vault, { mint: v.mint, asset: v.asset }]));
  }

  /** Reads the split of every indexed token that has none yet (each hourly tick). */
  async loadSplits() {
    let mints = [];
    try { mints = this.index.db.prepare("SELECT mint FROM tokens WHERE json_extract(data,'$.launchlab')=1").all().map(r => r.mint); } catch { mints = []; }
    for (const mint of mints) if (!this.cachedSplit(mint)) await this.splitOf(mint).catch(() => {});
  }
  /** An X, website or GitHub recipient of a token's split, with the wallet it verified (or null). */
  async splitRow(mint, idx) {
    const { split } = await this.splitOf(mint);
    const r = split.rows[idx];
    if (!r) return null;
    return { ...r, index: idx, wallet: r.kind === 'wallet' ? r.target : this.db.prepare('SELECT wallet FROM split_bindings WHERE mint=? AND idx=?').get(mint, idx)?.wallet ?? null };
  }
  /** Binds the payout wallet an X, website or GitHub recipient verified, once. */
  async bindRow(mint, idx, wallet) {
    const r = await this.splitRow(mint, idx);
    if (!r || r.kind === 'wallet') throw new Error('Wallet allocations need no verification.');
    if (r.wallet) throw new Error('This allocation already pays a verified wallet.');
    if (!/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(String(wallet))) throw new Error('Invalid payout wallet.');
    this.db.prepare('INSERT INTO split_bindings(mint, idx, wallet, at) VALUES(?,?,?,?)').run(mint, idx, String(wallet), Math.floor(this.now()));
    this.log({ event: 'launchlab_split_bound', network: this.network?.key, mint, row: idx, kind: r.kind, target: r.target, wallet });
  }

  /**
   * Pays a token's creator what that token has earned and not been paid, to the creator recorded in its pool on chain
   * (never to whoever asked). The payout is journaled before it is sent, so a timeout or restart resumes it instead of
   * paying again. Codes: LAUNCHLAB_NOT_ELPIDA, LAUNCHLAB_NOTHING_TO_CLAIM, LAUNCHLAB_KEEPER_LOW_BALANCE.
   */
  payCreator(mint, idx = 0) { return this.serial(() => this.#payCreator(mint, Number(idx))); }
  async #payCreator(mint, idx) {
    const mintKey = new this.web3.PublicKey(mint);
    // The token's pool: its quote is SOL or USDC, so look for both pools (only one exists).
    const ids = this.quotes.map(q => ({ q, id: this.ll.pool(mintKey, q.mint) }));
    const infos = await this.connection.getMultipleAccountsInfo(ids.map(x => x.id), 'confirmed');
    const at = infos.findIndex(i => !!i);
    const pool = at >= 0 && this.ll.decodePool(infos[at].data), q = at >= 0 ? ids[at].q : this.sol;
    if (!pool || !pool.platformId.equals(this.platformId) || !pool.mintA.equals(mintKey)) throw Object.assign(new Error('Not an Elpida LaunchLab token.'), { code: 'LAUNCHLAB_NOT_ELPIDA' });
    const { split, source } = await this.splitOf(mint, pool.creator.toBase58());
    const recipient = split.rows[idx];
    if (!Number.isInteger(idx) || !recipient) throw Object.assign(new Error('No such allocation.'), { code: 'LAUNCHLAB_NO_ROW' });
    // A token without a split pays the creator recorded in its pool on chain; a split row pays its wallet or the wallet
    // its X, website or GitHub owner verified.
    const payee = source === 'creator' ? pool.creator.toBase58() : (await this.splitRow(mint, idx)).wallet;
    if (!payee) throw Object.assign(new Error('This allocation is held until its owner verifies.'), { code: 'LAUNCHLAB_NOT_VERIFIED' });
    let row = this.db.prepare('SELECT id, wallet, lamports, asset FROM creator_payouts WHERE mint=? AND idx=? AND signature IS NULL').get(mint, idx);
    if (!row) {
      const fees = this.creatorFees(mint), reserve = this.creatorReserve(q.symbol);
      const due = BigInt(fees.rows[idx]?.claimable ?? 0);
      const amount = due < reserve ? due : reserve;
      if (amount < q.minCreator) throw Object.assign(new Error('Nothing to claim yet.'), { code: 'LAUNCHLAB_NOTHING_TO_CLAIM', fees });
      const lowGas = await this.balance() < (q.wsol ? amount : 0n) + this.gasReserveLamports;
      if (lowGas || (!q.wsol && await this.held(q) < amount)) throw Object.assign(new Error('Claim wallet balance is below the payout plus the gas reserve.'), { code: 'LAUNCHLAB_KEEPER_LOW_BALANCE' });
      const id = this.db.prepare('INSERT INTO creator_payouts(mint, wallet, lamports, at, asset, idx) VALUES(?,?,?,?,?,?)').run(mint, payee, String(amount), Math.floor(this.now()), q.symbol, idx).lastInsertRowid;
      row = { id, wallet: payee, lamports: String(amount), asset: q.symbol };
    }
    const signature = await this.sendOnce(`creator:${row.id}`, this.pay(this.quote(row.asset), row.wallet, row.lamports));
    this.db.prepare('UPDATE creator_payouts SET signature=? WHERE id=?').run(signature, row.id);
    this.tellPaid({ kind: 'creator', token: mint, round: `creator:${row.id}`, quote: this.quote(row.asset), tx: signature, payments: [{ account: row.wallet, amount: String(row.lamports) }] });
    this.log({ event: 'launchlab_creator_paid', network: this.network?.key, mint, row: idx, asset: row.asset, amount: row.lamports, signature });
    return { mint, row: idx, wallet: row.wallet, lamports: row.lamports, amount: row.lamports, asset: row.asset, decimals: this.quote(row.asset).decimals, signature };
  }

  // ——— Share fees with holders (21 December 2026) ———

  /** A holder token's settings, what it has gathered for holders and its latest rounds (for the token page). */
  holderState(mint, earned = null) {
    const split = this.cachedSplit(mint)?.split, cfg = split?.holders;
    if (!cfg) return null;
    const q = this.tokenQuote(mint), used = this.sum('SELECT amount_in AS v FROM holder_rounds WHERE mint=?', mint);
    const gathered = (earned === null ? BigInt(this.creatorFees(mint).earned) : BigInt(earned)) - used;
    const days = this.db.prepare('SELECT COUNT(DISTINCT day) AS n FROM holder_snapshots WHERE mint=?').get(mint).n;
    const rounds = this.db.prepare('SELECT n, at, asset, pool, rent, recipients, status, swap_sig FROM holder_rounds WHERE mint=? ORDER BY n DESC LIMIT 5').all(mint)
      .map(r => ({ round: r.n, at: r.at, asset: r.asset, decimals: this.quote(r.asset).decimals, paid: r.pool ?? '0', rent: r.rent, recipients: r.recipients, status: r.status, swap: r.swap_sig ?? null,
        signatures: this.db.prepare('SELECT DISTINCT signature FROM holder_sends WHERE round=? AND signature IS NOT NULL').all(`${mint}:${r.n}`).map(x => x.signature) }));
    return { asset: cfg.asset, thresholdUsd: cfg.thresholdUsd, minimumHoldingUsd: cfg.minimumHoldingUsd, minimumHolding: cfg.minimumHolding, quote: q.symbol, quoteDecimals: q.decimals,
      gathered: String(gathered > 0n ? gathered : 0n), carried: String(this.db.prepare('SELECT amount FROM holder_carry WHERE mint=? AND asset=?').get(mint, cfg.asset)?.amount ?? '0'),
      snapshots: days, roundsPaid: this.db.prepare("SELECT COUNT(*) AS n FROM holder_rounds WHERE mint=? AND status='paid'").get(mint).n, rounds };
  }

  /** Each holder token: today's snapshot, then a round once its creator share reaches the threshold. Hourly, in the tick. */
  async holders() {
    const day = Math.floor(this.now()) - Math.floor(this.now()) % 86_400;
    for (const { mint, json } of this.db.prepare('SELECT mint, json FROM splits').all()) {
      const cfg = JSON.parse(json).holders;
      if (!cfg) continue;
      try { await this.#holderToken(mint, cfg, day); }
      catch (error) {
        this.log({ event: 'launchlab_holders_error', network: this.network?.key, mint, code: String(error.code ?? 'ERROR'), error: String(error.message).slice(0, 160) });
        // The wallet or a transaction in flight affects every token: stop here and resume next tick.
        if (['LAUNCHLAB_KEEPER_LOW_BALANCE', 'LAUNCHLAB_TX_PENDING'].includes(error.code)) throw error;
      }
    }
  }

  /** The token's balances by owner: its token accounts (owner at byte 32, amount at 64). */
  async #holderAccounts(mint) {
    const accounts = await this.connection.getProgramAccounts(new this.web3.PublicKey(TOKEN_PROGRAM), { commitment: 'confirmed', dataSlice: { offset: 32, length: 40 },
      filters: [{ dataSize: 165 }, { memcmp: { offset: 0, bytes: mint } }] });
    return accounts.map(a => ({ owner: new this.web3.PublicKey(a.account.data.subarray(0, 32)).toBase58(), amount: a.account.data.readBigUInt64LE(32) }));
  }

  async #holderToken(mint, cfg, day) {
    // A round already started (planned, swapping or sending) is finished first.
    const open = this.db.prepare("SELECT * FROM holder_rounds WHERE mint=? AND status != 'paid' ORDER BY n LIMIT 1").get(mint);
    if (open) return this.#holderRound(open, cfg);
    if (!this.db.prepare('SELECT 1 FROM holder_snapshots WHERE mint=? AND day=?').get(mint, day)) {
      const byOwner = new Map();
      for (const { owner, amount } of await this.holderAccounts(mint)) if (BigInt(amount) > 0n) byOwner.set(owner, (byOwner.get(owner) ?? 0n) + BigInt(amount));
      const put = this.db.prepare('INSERT OR IGNORE INTO holder_snapshots(mint, day, owner, amount) VALUES(?,?,?,?)');
      this.db.exec('BEGIN');
      try { for (const [owner, amount] of byOwner) put.run(mint, day, owner, String(amount)); this.db.prepare('DELETE FROM holder_snapshots WHERE mint=? AND day < ?').run(mint, day - HOLDER_ROUND_RULES.keepDays * 86_400); this.db.exec('COMMIT'); }
      catch (error) { this.db.exec('ROLLBACK'); throw error; }
    }
    const q = this.tokenQuote(mint), pay = this.quotes.find(x => x.symbol === cfg.asset);
    if (q.stock || !pay) return; // part 1: SOL and USDC pairs, paid in SOL or USDC
    const available = BigInt(this.creatorFees(mint).earned) - this.sum('SELECT amount_in AS v FROM holder_rounds WHERE mint=?', mint);
    const reserve = this.creatorReserve(q.symbol), amount = available < reserve ? available : reserve;
    const solUsd = await this.priceUsd?.(), quoteUsd = q.wsol ? solUsd : 1;
    if (!(quoteUsd > 0) || amount <= 0n || Number(amount) / 10 ** q.decimals * quoteUsd < cfg.thresholdUsd) return;
    const days = this.db.prepare('SELECT DISTINCT day FROM holder_snapshots WHERE mint=? ORDER BY day DESC LIMIT 2').all(mint).map(r => r.day);
    if (days.length < HOLDER_ROUND_RULES.snapshotsNeeded) return;
    const n = (this.db.prepare('SELECT MAX(n) AS n FROM holder_rounds WHERE mint=?').get(mint)?.n ?? -1) + 1;
    this.db.prepare('INSERT INTO holder_rounds(id, mint, n, at, quote, amount_in, asset, status, snapshot_day) VALUES(?,?,?,?,?,?,?,?,?)')
      .run(`${mint}:${n}`, mint, n, Math.floor(this.now()), q.symbol, String(amount), cfg.asset, pay.symbol === q.symbol ? 'planning' : 'swapping', days[0]);
    this.log({ event: 'launchlab_holders_round', network: this.network?.key, mint, round: n, asset: cfg.asset, from: q.symbol, amount: String(amount) });
    return this.#holderRound(this.db.prepare('SELECT * FROM holder_rounds WHERE id=?').get(`${mint}:${n}`), cfg);
  }

  /** Moves a round on: swap into the payout asset if needed, plan the payouts, send them. Each step resumes after a restart. */
  async #holderRound(round, cfg) {
    const mint = round.mint, q = this.quote(round.quote), pay = this.quote(round.asset);
    if (round.status === 'swapping') {
      if (!this.swapper) throw Object.assign(new Error('No swap route is set up for holder payouts.'), { code: 'LAUNCHLAB_NO_SWAPPER' });
      const { signature, outAmount } = await this.swapper({ inputMint: q.mint, outputMint: pay.mint, amount: BigInt(round.amount_in), key: `holders-swap:${round.id}` });
      this.db.prepare("UPDATE holder_rounds SET status='planning', swap_sig=?, pool=? WHERE id=?").run(signature, String(outAmount), round.id);
      round = this.db.prepare('SELECT * FROM holder_rounds WHERE id=?').get(round.id);
    }
    if (round.status === 'planning') {
      const received = round.swap_sig ? BigInt(round.pool) : BigInt(round.amount_in);
      const carry = BigInt(this.db.prepare('SELECT amount FROM holder_carry WHERE mint=? AND asset=?').get(mint, pay.symbol)?.amount ?? 0);
      const pool = received + carry;
      const snap = day => new Map(this.db.prepare('SELECT owner, amount FROM holder_snapshots WHERE mint=? AND day=?').all(mint, day).map(r => [r.owner, BigInt(r.amount)]));
      const previousDay = this.db.prepare('SELECT MAX(day) AS d FROM holder_snapshots WHERE mint=? AND day < ?').get(mint, round.snapshot_day)?.d;
      // The minimum holding: whole tokens, and the USD value at the token's price now (the larger applies).
      const solUsd = await this.priceUsd?.();
      let spot = null; try { spot = Number(this.index.db.prepare("SELECT json_extract(data,'$.spotPrice') AS p FROM tokens WHERE mint=?").get(mint)?.p); } catch { spot = null; }
      const tokenUsd = spot > 0 ? spot * (q.wsol ? solUsd : 1) : null;
      const usdMinimum = minimumFromUsd(cfg.minimumHoldingUsd, tokenUsd, TOKEN_DECIMALS);
      if (usdMinimum === null) return; // no fresh price: the round waits
      const whole = BigInt(Math.ceil(Number(cfg.minimumHolding ?? 0) * 10 ** TOKEN_DECIMALS)), minimum = usdMinimum > whole ? usdMinimum : whole;
      const excluded = new Set([this.tokenCreator(mint), this.payer.publicKey.toBase58(), this.treasury.toBase58()].filter(Boolean));
      const isWallet = owner => { try { return this.web3.PublicKey.isOnCurve(new this.web3.PublicKey(owner).toBytes()); } catch { return false; } };
      const holders = eligibleHolders({ latest: snap(round.snapshot_day), previous: previousDay == null ? new Map() : snap(previousDay), minimum, excluded, isWallet });
      // Opening a USDC account (rent in SOL) comes out of that holder's share, at the SOL price now. SOL to an empty
      // wallet must reach the rent-exempt minimum.
      const owners = [...holders.keys()], exists = new Map();
      const addresses = pay.wsol ? owners.map(o => new this.web3.PublicKey(o)) : owners.map(o => this.ll.ata(new this.web3.PublicKey(o), pay.mint, this.program(pay)));
      for (let i = 0; i < addresses.length; i += 100) {
        const infos = await this.connection.getMultipleAccountsInfo(addresses.slice(i, i + 100), 'confirmed');
        infos.forEach((info, j) => exists.set(owners[i + j], !!info && (!pay.wsol || BigInt(info.lamports ?? 0) > 0n)));
      }
      let rentInPay = 0n;
      if (!pay.wsol) { if (!(solUsd > 0)) return; rentInPay = BigInt(Math.ceil(Number(HOLDER_ROUND_RULES.tokenAccountRent) / 1e9 * solUsd * 10 ** pay.decimals)); }
      const { payouts, charged, carried } = holderPayouts({ holders, pool,
        costOf: o => (!pay.wsol && !exists.get(o) ? rentInPay : 0n), floorOf: o => (pay.wsol && !exists.get(o) ? HOLDER_ROUND_RULES.rentExemptMinimum : 1n) });
      const size = pay.wsol ? this.batchSize : Math.max(1, Math.floor(this.batchSize / 2));
      const insert = this.db.prepare('INSERT INTO holder_sends(round, wallet, amount, batch) VALUES(?,?,?,?)');
      this.db.exec('BEGIN');
      try {
        [...payouts].forEach(([wallet, amount], i) => insert.run(round.id, wallet, String(amount), Math.floor(i / size)));
        this.db.prepare('INSERT INTO holder_carry(mint, asset, amount) VALUES(?,?,?) ON CONFLICT(mint, asset) DO UPDATE SET amount=excluded.amount').run(mint, pay.symbol, String(carried));
        this.db.prepare("UPDATE holder_rounds SET status='sending', pool=?, rent=?, recipients=? WHERE id=?").run(String(pool - carried - charged), String(charged), payouts.size, round.id);
        this.db.exec('COMMIT');
      } catch (error) { this.db.exec('ROLLBACK'); throw error; }
      round = this.db.prepare('SELECT * FROM holder_rounds WHERE id=?').get(round.id);
      this.log({ event: 'launchlab_holders_planned', network: this.network?.key, mint, round: round.n, asset: pay.symbol, recipients: payouts.size, paid: round.pool, rent: String(charged), carried: String(carried) });
    }
    if (round.status === 'sending') {
      const batches = this.db.prepare('SELECT DISTINCT batch FROM holder_sends WHERE round=? AND signature IS NULL ORDER BY batch').all(round.id).map(r => r.batch);
      for (const b of batches) {
        const batch = this.db.prepare('SELECT wallet, amount FROM holder_sends WHERE round=? AND batch=? ORDER BY wallet').all(round.id, b), total = batch.reduce((a, r) => a + BigInt(r.amount), 0n);
        const key = `holders:${round.id}:${b}`;
        if (!this.db.prepare('SELECT 1 FROM pending WHERE key=?').get(key)) {
          const short = pay.wsol ? await this.balance() < total + this.gasReserveLamports : await this.held(pay) < total || await this.balance() < this.gasReserveLamports;
          if (short) throw Object.assign(new Error('Claim wallet balance is below the holder batch plus the gas reserve.'), { code: 'LAUNCHLAB_KEEPER_LOW_BALANCE' });
        }
        const sig = await this.sendOnce(key, batch.flatMap(r => this.pay(pay, r.wallet, r.amount)));
        this.db.prepare('UPDATE holder_sends SET signature=? WHERE round=? AND batch=?').run(sig, round.id, b);
        this.tellPaid({ kind: 'token', token: mint, round: round.id, quote: pay, tx: sig, payments: batch.map(r => ({ account: r.wallet, amount: String(r.amount) })) });
      }
      this.db.prepare("UPDATE holder_rounds SET status='paid' WHERE id=?").run(round.id);
      this.log({ event: 'launchlab_holders_paid', network: this.network?.key, mint, round: round.n, asset: pay.symbol, recipients: round.recipients });
    }
  }

  /**
   * This network in /api/public/v2-rewards (the analytics reward pool), in the EVM rewards index's shape: the SOL the
   * keeper holds for the trader airdrop, its size at the end of each day, and the monthly round's countdown.
   */
  summary(prices = {}, days = 400) {
    const p = prices[this.network?.key], solUsd = p?.status === 'fresh' && p.usd > 0 ? p.usd : null;
    const DAY = 86_400, now = Math.floor(this.now()), today = now - now % DAY;
    const since = Date.parse(this.launchlab.feesChangedAt ?? this.launchlab.createdAt ?? '') / 1000 || now, g = new Date(since * 1000);
    const s = { period: 0, genesis: Date.UTC(g.getUTCFullYear(), g.getUTCMonth(), 1) / 1000, claimWindowRounds: 0 };
    const sched = schedule(s);
    const assets = {}, sizes = [], rounds = [];
    for (const q of this.quotes) {
      // Stocks are valued by their Ondo feed (prices.solanaStocks, from /api/solana-stock-prices), or not at all.
      const stockUsd = prices.solanaStocks?.[q.mint]?.status === 'fresh' ? prices.solanaStocks[q.mint].usd : null;
      assets[q.mint] = { symbol: q.symbol, decimals: q.decimals, usd: q.wsol ? solUsd : q.stock ? stockUsd : 1 };
      const claims = this.db.prepare('SELECT at, airdrop FROM claims WHERE asset=?').all(q.symbol).map(r => ({ at: r.at, v: BigInt(r.airdrop) }));
      const paid = this.db.prepare("SELECT at, pool FROM rounds WHERE status='paid' AND asset=?").all(q.symbol).map(r => ({ at: r.at, v: BigInt(r.pool) }));
      const held = claims.reduce((a, c) => a + c.v, 0n) - this.sentOf(q.symbol, true);
      const first = claims.length ? Math.min(...claims.map(c => c.at)) : null;
      const series = [];
      if (first !== null) for (let d = Math.max(first - first % DAY, today - (days - 1) * DAY); d <= today; d += DAY) {
        const end = d + DAY, size = claims.filter(c => c.at < end).reduce((a, c) => a + c.v, 0n) - paid.filter(r => r.at < end).reduce((a, r) => a + r.v, 0n);
        series.push({ day: d, size: size > 0n ? size : 0n });
      }
      // SOL always shows (the pool's main asset); another asset once it has fees.
      if (q.wsol || claims.length) sizes.push({ asset: q.mint, size: held > 0n ? held : 0n, series });
      for (const r of this.db.prepare('SELECT month, at, pool, traders, status FROM rounds WHERE asset=? ORDER BY month DESC').all(q.symbol)) {
        const [y, m] = r.month.slice(0, 7).split('-').map(Number), start = Date.UTC(y, m - 1, 1) / 1000, round = sched.roundAt(start) ?? 0, total = BigInt(r.pool), done = r.status === 'paid';
        rounds.push({ round, asset: q.mint, total, recipients: r.traders, paidRecipients: done ? r.traders : 0, claimed: done ? total : 0n, unclaimed: 0n, failed: 0, expired: false,
          postedAt: r.at, postTx: null, manifestURI: null, start, end: sched.end(round), pushed: true,
          stats: roundStats(this.db.prepare('SELECT lamports FROM sends WHERE month=?').all(r.month).map(x => BigInt(x.lamports)), 10n ** BigInt(q.decimals)) });
      }
    }
    rounds.sort((a, b) => b.start - a.start);
    return {
      key: this.network?.key, name: this.network?.name ?? 'Solana', explorer: null, testnet: !this.network?.mainnet, launchlab: true,
      assets, fees: [],
      airdrop: { schedule: s, countdown: countdown(sched, now), assets: sizes, rounds },
      status: { lastSync: null, error: this.lastError ?? null },
    };
  }

  /**
   * The keeper's side of the fee report (analytics page, 21 Dec 2026), each row in its asset with the asset's pricing key
   * ('native' for SOL, else the mint in lower case) and decimals:
   *  - payouts: treasury transfers (sent), creator payouts (sent), holder rounds paid (the creator's 30% they used) and
   *    trader airdrop sends (sent), each with when it happened;
   *  - held: what the claim wallet still keeps for the trader airdrop and for creators;
   *  - lpIncome: LP fees from graduated pools, split like a fee claim.
   */
  feeLedger() {
    const asset = symbol => { const q = this.quote(symbol); return { asset: q.wsol ? 'native' : String(q.mint).toLowerCase(), decimals: q.decimals ?? 9, pair: q.wsol ? 'native' : q.stock ? 'xstock' : 'usdc' }; };
    const payouts = [];
    for (const r of this.db.prepare('SELECT at, treasury, asset FROM claims WHERE treasury_sig IS NOT NULL').all()) payouts.push({ share: 'treasury', ...asset(r.asset), amountRaw: r.treasury, timestamp: r.at });
    for (const r of this.db.prepare('SELECT mint, at, lamports, asset FROM creator_payouts WHERE signature IS NOT NULL').all()) payouts.push({ share: 'creator', token: r.mint, ...asset(r.asset), amountRaw: r.lamports, timestamp: r.at });
    for (const r of this.db.prepare("SELECT mint, at, amount_in, quote FROM holder_rounds WHERE status='paid'").all()) payouts.push({ share: 'creator', token: r.mint, ...asset(r.quote), amountRaw: r.amount_in, timestamp: r.at });
    for (const q of this.quotes) {
      const rounds = new Map(this.db.prepare('SELECT month, at FROM rounds WHERE asset=?').all(q.symbol).map(r => [r.month, r.at]));
      for (const s of this.db.prepare('SELECT month, lamports FROM sends WHERE signature IS NOT NULL').all()) if (rounds.has(s.month)) payouts.push({ share: 'traderAirdrop', ...asset(q.symbol), amountRaw: s.lamports, timestamp: rounds.get(s.month) });
    }
    const held = [];
    for (const q of this.quotes) {
      const airdrop = this.sum('SELECT airdrop AS v FROM claims WHERE asset=?', q.symbol) - this.sentOf(q.symbol, true), creators = this.creatorReserve(q.symbol);
      if (airdrop > 0n) held.push({ share: 'traderAirdrop', ...asset(q.symbol), amountRaw: String(airdrop) });
      if (creators > 0n) held.push({ share: 'creator', ...asset(q.symbol), amountRaw: String(creators) });
    }
    const lpIncome = this.db.prepare('SELECT mint, asset, amount, at FROM lp_income').all().map(r => ({ token: r.mint, ...asset(r.asset), amountRaw: r.amount, timestamp: r.at }));
    return { payouts, held, lpIncome };
  }

  /** The trader airdrop's payments (each with its signature) and the sends still waiting, for the payouts page. */
  airdropPayouts() {
    const payouts = [], unsent = [];
    for (const r of this.db.prepare('SELECT month, at, asset FROM rounds').all()) {
      const q = this.quote(r.asset), month = r.month.slice(0, 7), sends = this.db.prepare('SELECT wallet, lamports, signature FROM sends WHERE month=?').all(r.month);
      for (const s of sends) if (s.signature) payouts.push({ month, wallet: s.wallet, asset: q.wsol ? 'native' : String(q.mint).toLowerCase(), symbol: q.symbol, decimals: q.decimals, dollar: !q.wsol && !q.stock, amount: s.lamports, time: r.at, tx: s.signature });
      unsent.push({ month, count: sends.filter(s => !s.signature).length });
    }
    return { network: this.network?.key, name: this.network?.name ?? 'Solana', explorer: null, mainnet: !!this.network?.mainnet, error: false, payouts, unsent };
  }

  status() {
    const per = Object.fromEntries(this.quotes.map(q => [q.symbol, { claimed: String(this.sum('SELECT lamports AS v FROM claims WHERE asset=?', q.symbol)),
      toTreasury: String(this.sum('SELECT treasury AS v FROM claims WHERE treasury_sig IS NOT NULL AND asset=?', q.symbol)), airdropAvailable: String(this.airdropAvailable(q.symbol)),
      creatorReserve: String(this.creatorReserve(q.symbol)), toCreators: String(this.sum('SELECT lamports AS v FROM creator_payouts WHERE signature IS NOT NULL AND asset=?', q.symbol)) }]));
    // The top-level amounts stay SOL's (as before USDC pairs); `assets` has every asset.
    return { enabled: true, claimWallet: this.payer.publicKey.toBase58(), treasury: this.treasury.toBase58(), ...per.SOL, assets: per,
      rounds: this.db.prepare('SELECT month, pool, traders, status, asset FROM rounds ORDER BY month').all(), lastError: this.lastError ?? null };
  }

  /**
   * Sends a transaction at most once per `key`: it is signed first and its signature journaled before sending, so after
   * a timeout or a restart the keeper asks the chain whether it landed instead of paying again. An expired, unlanded
   * transaction is cleared and sent anew; one still in flight makes this tick stop (code LAUNCHLAB_TX_PENDING).
   */
  async sendOnce(key, instructions) {
    // The failover lock (21 Dec 2026): a server on standby never signs.
    if (this.canSign && !this.canSign()) throw Object.assign(new Error('lease_lost: this server is on standby'), { code: 'lease_lost' });
    if (this.halted) throw Object.assign(new Error('The claim wallet sent transactions this ledger does not know; check them before paying again.'), { code: 'LAUNCHLAB_RECONCILE' });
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
  /**
   * Before this server becomes active (failover, 21 Dec 2026): the claim wallet's recent transactions it signed that this
   * ledger does not know. Any found means the other server paid something after the data copy this server loaded, so
   * the keeper halts (sendOnce refuses, code LAUNCHLAB_RECONCILE) until someone records them; nothing is paid twice.
   */
  async reconcile({ limit = 200 } = {}) {
    const known = new Set();
    for (const { name } of this.db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all())
      for (const { name: col } of this.db.prepare(`PRAGMA table_info(${name})`).all())
        if (/^(signature|treasury_sig|swap_sig)$/.test(col)) for (const r of this.db.prepare(`SELECT ${col} AS s FROM ${name} WHERE ${col} IS NOT NULL`).all()) known.add(r.s);
    const me = this.payer.publicKey.toBase58(), unknown = [];
    const sigs = await this.connection.getSignaturesForAddress(this.payer.publicKey, { limit }, 'confirmed');
    for (const s of sigs) {
      if (s.err || known.has(s.signature)) continue;
      const tx = await this.connection.getTransaction(s.signature, { commitment: 'confirmed', maxSupportedTransactionVersion: 0 }).catch(() => null);
      const keys = tx?.transaction?.message?.staticAccountKeys ?? tx?.transaction?.message?.accountKeys ?? [];
      if (String(keys[0]?.toBase58?.() ?? keys[0] ?? '') === me) unknown.push(s.signature);
    }
    this.halted = unknown.length ? unknown : null;
    if (unknown.length) this.log({ event: 'launchlab_reconcile_unknown', network: this.network?.key, signatures: unknown.slice(0, 20), count: unknown.length });
    return unknown;
  }
  async balance() { return BigInt(await this.connection.getBalance(this.payer.publicKey, 'confirmed')); }

  /**
   * Fee vaults other than the platform's own that Elpida's trades paid into, with what those trades put there and what
   * the keeper has swept from each: [{ vault, attributed, swept }].
   */
  strayVaults(symbol = null) {
    const own = new Set(this.quotes.map(q => this.ll.platformFeeVault(this.platformId, q.mint).toBase58())), byVault = new Map();
    for (const r of this.index.db.prepare("SELECT json_extract(data,'$.feeVault') AS vault, json_extract(data,'$.feeRaw') AS fee, json_extract(data,'$.quoteMint') AS quote FROM trades WHERE json_extract(data,'$.launchlab')=1 AND json_extract(data,'$.feeVault') IS NOT NULL").all()) {
      const q = this.quoteOfMint(r.quote);
      if (own.has(r.vault) || !q || (symbol && q.symbol !== symbol)) continue;
      const v = byVault.get(r.vault) ?? { asset: q.symbol, attributed: 0n };
      v.attributed += BigInt(r.fee ?? 0); byVault.set(r.vault, v);
    }
    return [...byVault].map(([vault, { asset, attributed }]) => ({ vault, attributed, swept: this.db.prepare('SELECT lamports AS v FROM claims WHERE vault=?').all(vault).reduce((a, r) => a + BigInt(r.v), 0n), ...(asset !== 'SOL' ? { asset } : {}) }));
  }

  /** Records a landed claim and its split (idempotent by signature). */
  recordClaim(signature, amount, vault = null, symbol = 'SOL') {
    const { treasury, creators, airdrop } = splitClaim(amount);
    this.db.prepare('INSERT OR IGNORE INTO claims(signature, at, lamports, treasury, creators, airdrop, vault, asset) VALUES(?,?,?,?,?,?,?,?)').run(signature, Math.floor(this.now()), String(amount), String(treasury), String(creators), String(airdrop), vault, symbol);
    this.log({ event: 'launchlab_fees_claimed', network: this.network?.key, ...(symbol === 'SOL' ? { lamports: String(amount) } : { asset: symbol, amount: String(amount) }), signature, ...(vault ? { vault } : {}) });
  }

  /**
   * Sweeps stray fee vaults: a vault holding no more than Elpida's trades put there and the keeper has not swept yet.
   * A vault holding more (another platform's fees too, or trades not indexed yet) is left alone and logged.
   */
  async claimStray() {
    // A stray claim sent before a timeout or restart: settle it first (vault, amount and, for USDC, the asset are in its key).
    for (const { key } of this.db.prepare("SELECT key FROM pending WHERE key LIKE 'stray:%'").all()) {
      const [, vault, amount, symbol = 'SOL'] = key.split(':');
      await this.strayStep(vault, symbol, async () => {
        // A legacy vault is refused after the cutoff: only record the claim if it landed before, never send it again.
        const signature = this.legacyRefused(vault, symbol) ? await this.landedOnly(key) : await this.sendOnce(key, this.claimInstructions(this.quote(symbol), vault));
        if (signature) this.recordClaim(signature, BigInt(amount), vault, symbol);
      });
    }
    for (const { vault, attributed, swept, asset = 'SOL' } of this.strayVaults()) {
      const q = this.quote(asset), owed = attributed - swept;
      if (owed < q.minClaim) continue;
      // Raydium moves a legacy vault's balance into the platform's own vault, where claim() sweeps it.
      if (this.legacyRefused(vault, asset)) continue;
      await this.strayStep(vault, asset, async () => {
        const held = BigInt((await this.connection.getTokenAccountBalance(new this.web3.PublicKey(vault), 'confirmed').catch(() => null))?.value?.amount ?? 0);
        if (held < q.minClaim) return;
        if (held > owed) { this.log({ event: 'launchlab_stray_vault_skipped', network: this.network?.key, vault, asset, held: String(held), owed: String(owed) }); return; }
        const signature = await this.sendOnce(`stray:${vault}:${held}${q.wsol ? '' : `:${q.symbol}`}`, this.claimInstructions(q, vault));
        this.recordClaim(signature, held, vault, q.symbol);
      });
    }
  }
  /** True when `vault` is the platform's legacy fee vault for `symbol` and LaunchLab no longer accepts it. */
  legacyRefused(vault, symbol = 'SOL') {
    if (this.now() < LEGACY_FEE_VAULT_CUTOFF) return false;
    const q = this.quote(symbol);
    return this.ll.platformFeeVaultLegacy(this.platformId, q.mint).toBase58() === vault;
  }
  /**
   * One stray vault's sweep. A failure is logged and skipped so it never holds up the treasury, creator or airdrop
   * payments; only the failover lock and the reconcile halt stop the tick, as everywhere else.
   */
  async strayStep(vault, asset, fn) {
    try { await fn(); }
    catch (error) {
      if (error?.code === 'lease_lost' || error?.code === 'LAUNCHLAB_RECONCILE') throw error;
      this.log({ event: 'launchlab_stray_claim_failed', network: this.network?.key, vault, asset, code: String(error?.code ?? error?.name ?? 'ERROR').replace(/[^a-zA-Z0-9_]/g, '').slice(0, 64) });
    }
  }
  /** A journaled transaction's signature if it landed; it is never sent again. An expired or failed one is dropped. */
  async landedOnly(key) {
    const c = this.connection, row = this.db.prepare('SELECT signature, last_valid FROM pending WHERE key=?').get(key);
    if (!row) return null;
    const { value: [status] } = await c.getSignatureStatuses([row.signature], { searchTransactionHistory: true });
    if (status && !status.err && ['confirmed', 'finalized'].includes(status.confirmationStatus)) { this.db.prepare('DELETE FROM pending WHERE key=?').run(key); return row.signature; }
    if (status?.err || await c.getBlockHeight('confirmed') > row.last_valid) this.db.prepare('DELETE FROM pending WHERE key=?').run(key);
    return null;
  }
  /** Sweep an asset's fee vault (the platform's own, or a stray one) into the claim wallet; SOL is unwrapped. */
  claimInstructions(q, vault = null) {
    const me = this.payer.publicKey, program = this.program(q);
    const claim = this.ll.claimPlatformFeeFromVault({ platformId: this.platformId, claimFeeWallet: me, mintB: q.mint, quoteTokenProgram: program });
    if (vault) claim.keys[3] = { pubkey: new this.web3.PublicKey(vault), isWritable: true, isSigner: false };
    return [this.ll.createAtaIdempotent(me, me, q.mint, program), claim, ...(q.wsol ? [this.ll.unwrapSol(me)] : [])];
  }

  /** Claims the platform fee vault when it holds at least `minClaimLamports`, then pays the treasury what it is owed. */
  async claim() {
    for (const q of this.quotes) {
      const vault = this.ll.platformFeeVault(this.platformId, q.mint);
      const held = BigInt((await this.connection.getTokenAccountBalance(vault, 'confirmed').catch(() => null))?.value?.amount ?? 0);
      // A claim sent before a timeout or restart is settled first (its amount is in its journal key); the vault is then
      // empty if it landed, so the amount cannot be read again. An unlanded, expired one is sent again for that amount
      // (anything that arrived since stays in the vault, or in the wallet unsplit, never paid out twice).
      // Keys: `claim:<amount>` for SOL (as before USDC pairs), `claim-<ASSET>:<amount>` for another asset.
      const prefix = q.wsol ? 'claim:' : `claim-${q.symbol}:`;
      const pendingClaim = this.db.prepare('SELECT key FROM pending WHERE key LIKE ?').get(`${prefix}%`)?.key;
      const amount = pendingClaim ? BigInt(pendingClaim.slice(prefix.length)) : held;
      if (pendingClaim || held >= q.minClaim) {
        const signature = await this.sendOnce(pendingClaim ?? `${prefix}${held}`, this.claimInstructions(q));
        this.recordClaim(signature, amount, null, q.symbol);
      }
    }
    await this.claimStray();
    // Treasury shares not sent yet (also after a restart between the claim and the transfer), each in its asset.
    for (const row of this.db.prepare('SELECT signature, treasury, asset FROM claims WHERE treasury_sig IS NULL').all()) {
      const amount = BigInt(row.treasury);
      if (amount > 0n) {
        const sig = await this.sendOnce(`treasury:${row.signature}`, this.pay(this.quote(row.asset), this.treasury, amount));
        this.db.prepare('UPDATE claims SET treasury_sig=? WHERE signature=?').run(sig, row.signature);
        this.log({ event: 'launchlab_treasury_paid', network: this.network?.key, ...(row.asset === 'SOL' ? { lamports: String(amount) } : { asset: row.asset, amount: String(amount) }), signature: sig });
      } else this.db.prepare("UPDATE claims SET treasury_sig='none' WHERE signature=?").run(row.signature);
    }
  }

  /**
   * The previous month's trader airdrop, one round per asset (SOL rounds keep the month as their id): planned once
   * (after the month settles), then sent in journaled batches.
   */
  /**
   * Tells `onPaid` (the chat bots, 28 Dec 2026: "for every payout round user gets notified") about a send that went
   * through. It never waits for the bots and never lets them fail a payout.
   */
  tellPaid({ quote, ...e }) {
    if (!this.onPaid) return;
    const asset = quote?.wsol ? 'native' : quote?.mint ?? null;
    try { Promise.resolve(this.onPaid({ network: 'solana', ...e, asset, symbol: quote?.wsol ? 'SOL' : quote?.symbol ?? null, decimals: quote?.decimals ?? null, stock: !!quote?.stock })).catch(() => {}); } catch { /* the bots never stop a payout */ }
  }

  async airdrop() {
    const month = previousMonth(this.now());
    if (this.now() < month.end + this.settleSeconds) return;
    for (const q of this.quotes) {
      const id = roundId(month.id, q.symbol);
      if (!this.db.prepare('SELECT 1 FROM rounds WHERE month=?').get(id)) await this.planRound(month, q);
      const round = this.db.prepare('SELECT status FROM rounds WHERE month=?').get(id);
      if (round?.status !== 'sending') continue;
      // Batches are fixed when the round is planned, so a resumed batch is the same transaction's recipients.
      const batches = this.db.prepare('SELECT DISTINCT batch FROM sends WHERE month=? AND signature IS NULL ORDER BY batch').all(id).map(r => r.batch);
      let recipients = 0;
      for (const b of batches) {
        const batch = this.db.prepare('SELECT wallet, lamports FROM sends WHERE month=? AND batch=? ORDER BY wallet').all(id, b), total = batch.reduce((a, r) => a + BigInt(r.lamports), 0n);
        const key = `airdrop:${id}:${b}`;
        if (!this.db.prepare('SELECT 1 FROM pending WHERE key=?').get(key)) {
          // USDC sends may open recipients' token accounts (rent in SOL), so the gas reserve always applies in SOL.
          const short = q.wsol ? await this.balance() < total + this.gasReserveLamports : await this.held(q) < total || await this.balance() < this.gasReserveLamports;
          if (short) throw Object.assign(new Error('Claim wallet balance is below the airdrop batch plus the gas reserve.'), { code: 'LAUNCHLAB_KEEPER_LOW_BALANCE' });
        }
        const sig = await this.sendOnce(key, batch.flatMap(r => this.pay(q, r.wallet, r.lamports)));
        this.db.prepare('UPDATE sends SET signature=? WHERE month=? AND batch=?').run(sig, id, b);
        this.tellPaid({ kind: 'airdrop', round: id, quote: q, tx: sig, payments: batch.map(r => ({ account: r.wallet, amount: String(r.lamports) })) });
        recipients += batch.length;
      }
      this.db.prepare("UPDATE rounds SET status='paid' WHERE month=?").run(id);
      this.log({ event: 'launchlab_airdrop_paid', network: this.network?.key, month: month.id, asset: q.symbol, recipients });
    }
  }

  async planRound(month, q = this.sol) {
    const id = roundId(month.id, q.symbol), carriedTotal = this.carriedOf(q.symbol);
    const pool = this.airdropAvailable(q.symbol) + carriedTotal;
    const carried = new Map(this.db.prepare('SELECT wallet, amount FROM carried_assets WHERE asset=?').all(q.symbol).map(r => [r.wallet, BigInt(r.amount)]));
    // Every Solana trade of the month, in dollars: a trader qualifies on all of them (rows from before USDC pairs are SOL).
    const trades = this.index.db.prepare("SELECT data, timestamp FROM trades WHERE timestamp >= ? AND timestamp < ? AND json_extract(data,'$.launchlab')=1").all(month.start, month.end)
      .map(r => { const t = JSON.parse(r.data); return { r, t, a: this.quoteOfMint(t.quoteMint ?? null) }; }).filter(({ a }) => a)
      .map(({ r, t, a }) => ({ account: t.account, timestamp: r.timestamp, feeRaw: t.feeRaw ?? 0, quoteRaw: t.quoteRaw, quoteDecimals: a.decimals, asset: a.symbol }));
    // Dollars per unit: SOL and stocks at their reference price, USDC at $1. A missing price would wrongly shut traders
    // out, so the round waits for it, up to PRICE_WAIT; after that, trades without a price count for nothing.
    const prices = new Map();
    for (const a of this.quotes) if (trades.some(t => t.asset === a.symbol)) prices.set(a.symbol, a.wsol ? await this.priceUsd?.() : a.stock ? await this.stockUsd?.(a.mint) : 1);
    if ([...prices.values()].some(p => !p) && this.now() < month.end + PRICE_WAIT) { this.log({ event: 'launchlab_airdrop_waiting', network: this.network?.key, month: month.id, asset: q.symbol, reason: 'no_price' }); return; }
    for (const t of trades) t.quoteUsd = Number(t.quoteRaw) / 10 ** t.quoteDecimals * (prices.get(t.asset) || 0);
    const traded = trades.some(t => t.asset === q.symbol), usd = prices.get(q.symbol);
    const creators = this.index.db.prepare('SELECT creator FROM ll_launches').all().map(r => r.creator);
    // USDC batches are smaller: each recipient may need a token account opened in the same transaction.
    const size = q.wsol ? this.batchSize : Math.max(1, Math.floor(this.batchSize / 2));
    const insert = this.db.prepare('INSERT INTO sends(month, wallet, lamports, batch) VALUES(?,?,?,?)'), keep = this.db.prepare('INSERT INTO carried_assets(asset, wallet, amount) VALUES(?,?,?) ON CONFLICT(asset, wallet) DO UPDATE SET amount=excluded.amount');
    if (!usd || pool <= 0n || !traded) {
      this.db.prepare("INSERT INTO rounds(month, at, pool, traders, status, asset) VALUES(?,?,?,?,'empty',?)").run(id, Math.floor(this.now()), String(pool), 0, q.symbol);
      this.log({ event: 'launchlab_airdrop_empty', network: this.network?.key, month: month.id, asset: q.symbol, reason: pool <= 0n ? 'no_funds' : !traded ? 'no_trades' : 'no_price' });
      return;
    }
    // Funds already carried for small wallets are part of the pool; the round re-allocates the rest.
    const { payouts, carried: next, traders } = ewprAssetRound({ trades, start: month.start, end: month.end, usdPerUnit: a => prices.get(a) || 0, asset: q.symbol, decimals: q.decimals,
      pool: pool - carriedTotal, carried, creatorLinked: creators });
    this.db.exec('BEGIN');
    try {
      this.db.prepare('DELETE FROM carried_assets WHERE asset=?').run(q.symbol);
      for (const [wallet, amount] of next) keep.run(q.symbol, wallet, String(amount));
      [...payouts].sort(([a], [b]) => (a < b ? -1 : 1)).forEach(([wallet, amount], i) => insert.run(id, wallet, String(amount), Math.floor(i / size)));
      this.db.prepare("INSERT INTO rounds(month, at, pool, traders, status, asset) VALUES(?,?,?,?,?,?)").run(id, Math.floor(this.now()), String(pool), traders, payouts.size ? 'sending' : 'empty', q.symbol);
      this.db.exec('COMMIT');
    } catch (error) { this.db.exec('ROLLBACK'); throw error; }
    this.log({ event: 'launchlab_airdrop_planned', network: this.network?.key, month: month.id, asset: q.symbol, pool: String(pool), recipients: payouts.size, traders });
  }

  tick() { return this.serial(() => this.#tick()); }
  async #tick() {
    if (this.canSign && !this.canSign()) return;
    await this.loadSplits();
    try { await this.claim(); await this.syncLpFees(); await this.airdrop(); await this.holders(); this.lastError = null; }
    catch (error) { this.lastError = String(error.code ?? error.name ?? 'KEEPER_ERROR').replace(/[^a-zA-Z0-9_]/g, '').slice(0, 64); this.log({ event: 'launchlab_keeper_error', network: this.network?.key, code: this.lastError }); }
  }
}

/** The keeper from the environment, or null when it is not configured. */
export function configuredLaunchLabKeeper({ env, web3, connection, solanaNet, index, path, log, priceUsd, stockUsd = null, metadataDocument = null, swap = null, canSign = null }) {
  if (!env.ELPIDA_LAUNCHLAB_KEEPER_KEY || !solanaNet?.launchlab) return null;
  // Spaces, quotes or a line ending around the value (easy to add in a .env file) are not part of the address.
  // The treasury defaults to the platform record's launch-fee treasury (the Squads vault on mainnet).
  const treasury = String(env.ELPIDA_LAUNCHLAB_TREASURY || solanaNet.launchlab.launchFee?.treasury || '').trim().replace(/^["']|["']$/g, '');
  if (!treasury) throw new Error('ELPIDA_LAUNCHLAB_TREASURY is required with ELPIDA_LAUNCHLAB_KEEPER_KEY (or a launchFee.treasury in the platform record)');
  if (!/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(treasury)) throw new Error('ELPIDA_LAUNCHLAB_TREASURY is not a Solana address (check the .env line for extra characters).');
  let payer;
  try { payer = web3.Keypair.fromSecretKey(Uint8Array.from(JSON.parse(env.ELPIDA_LAUNCHLAB_KEEPER_KEY))); } catch { throw new Error('ELPIDA_LAUNCHLAB_KEEPER_KEY must be a keypair JSON byte array'); }
  const keeper = new LaunchLabKeeper({ web3, connection, launchlab: solanaNet.launchlab, network: solanaNet, payer, treasury, index, path, log, priceUsd, stockUsd, metadataDocument, canSign });
  // Holder rounds paid in the other asset swap through Jupiter (JUPITER_API_KEY), checked on the wallet's balances.
  const usdc = keeper.quotes.find(q => q.symbol === 'USDC')?.mint;
  if (swap?.available) keeper.swapper = jupiterSwapper(keeper, swap, { usdOf: async mint => (mint === WSOL_MINT ? await priceUsd?.() : mint === usdc ? 1 : null) });
  return keeper;
}
export { SOL };
