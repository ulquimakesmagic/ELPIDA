// Indexing for Elpida's Raydium LaunchLab platform (Malik, 15 December 2026), run by SolanaIndexer next to (or, on
// mainnet, instead of) Elpida's own Solana program. Read-only; never holds keys.
//
// - Pools: getProgramAccounts on LaunchLab filtered by PoolState size and Elpida's platform id. Names and symbols
//   come from each token's Metaplex metadata (read once), its URI goes to token_meta, so the server keeps the staged
//   logo and details (retainPublished) and resolves them.
// - Trades: every LaunchLab trade and launch on the platform lists the platform account, so one cursor over
//   getSignaturesForAddress(platform) finds them all. Each trade is read from the pool vaults' token-balance changes
//   (plus the platform and creator fee vaults for what the trader paid or received), like the DEX swaps.
// - Fee vaults: LaunchLab accepts any WSOL account owned by its fee-vault authority as a trade's platform fee vault,
//   and some bots pass one they made themselves (PEPE, 15 Dec 2026: 11 trades, 0.0457 SOL). Each trade records the
//   vault its fee went to (`feeVault`), so the keeper can sweep those too (apps/api/launchlab-keeper.mjs).
// - Quote assets (16 Dec 2026): pools pair with SOL or USDC (launchlabQuotes). Tokens and trades carry their pool's
//   quote symbol and decimals; trade rows also name the quote mint (`quoteMint`) for the keeper's per-asset ledger.
import { createLaunchLab, decodeTokenMetadata, quoteBuy, launchlabQuoteOf, STATUS, TOKEN_DECIMALS, TOKEN_SUPPLY } from '../solana/launchlab.mjs';
import { getTransactionAnyVersion } from '../solana/transactions.mjs';
import { createCpmm, decodeCpmmPool, cpmmReserves } from '../solana/cpmm.mjs';

const json = value => JSON.stringify(value, (_, v) => typeof v === 'bigint' ? v.toString() : v);
const sleep = ms => new Promise(r => setTimeout(r, ms));
const B58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
function base58Bytes(text) {
  if (typeof text !== 'string') return Uint8Array.from(text ?? []);
  let n = 0n; for (const c of text) { const i = B58.indexOf(c); if (i < 0) return new Uint8Array(); n = n * 58n + BigInt(i); }
  const bytes = []; while (n > 0n) { bytes.unshift(Number(n & 0xffn)); n >>= 8n; }
  for (const c of text) { if (c !== '1') break; bytes.unshift(0); }
  return Uint8Array.from(bytes);
}
const DISC = Object.freeze({
  initializeV2: [67, 153, 175, 39, 218, 16, 38, 32],
  buyExactIn: [250, 234, 13, 123, 213, 156, 19, 236], buyExactOut: [24, 211, 116, 40, 105, 3, 153, 56],
  sellExactIn: [149, 39, 222, 155, 211, 124, 152, 26], sellExactOut: [95, 200, 71, 34, 8, 9, 11, 166],
});
const kindOf = data => Object.entries(DISC).find(([, d]) => d.every((b, i) => data[i] === b))?.[0] ?? null;

/** Every LaunchLab instruction in a transaction (top level and inner), with account addresses. */
function launchlabInstructions(tx, programId) {
  const message = tx?.transaction?.message ?? {};
  const keys = (message.staticAccountKeys ?? message.accountKeys ?? []).map(k => (k.pubkey ?? k).toBase58?.() ?? String(k.pubkey ?? k));
  const loaded = [...(tx?.meta?.loadedAddresses?.writable ?? []), ...(tx?.meta?.loadedAddresses?.readonly ?? [])].map(k => k.toBase58?.() ?? String(k));
  const all = [...keys, ...loaded];
  const top = (message.compiledInstructions ?? message.instructions ?? []).map(ix => ({ program: all[ix.programIdIndex], accounts: (ix.accountKeyIndexes ?? ix.accounts ?? []).map(i => all[i]), data: base58Bytes(ix.data) }));
  const inner = (tx?.meta?.innerInstructions ?? []).flatMap(g => g.instructions.map(ix => ({ program: all[ix.programIdIndex], accounts: (ix.accounts ?? []).map(i => all[i]), data: base58Bytes(ix.data) })));
  return { all, list: [...top, ...inner].filter(ix => ix.program === programId).map(ix => ({ ...ix, kind: kindOf(ix.data) })).filter(ix => ix.kind) };
}

/**
 * Launches and trades on Elpida's platform in one transaction: { launches: [{ pool, mint, creator }], trades: [{ pool,
 * side, account, tokenRaw, quoteRaw, feeRaw, launch }] }. Amounts come from balance changes; a transaction with more
 * than one trade on the same pool is recorded as one trade (its net change), the way the vaults saw it.
 */
export function launchlabActivity(tx, { programId, platformId, supply = TOKEN_SUPPLY, treasury = null }) {
  const { all, list } = launchlabInstructions(tx, programId);
  // The launch fee: what the treasury gained in SOL in the launch transaction.
  const t = treasury ? all.indexOf(treasury) : -1;
  const feeLamports = t >= 0 && tx.meta.postBalances?.[t] != null ? BigInt(tx.meta.postBalances[t]) - BigInt(tx.meta.preBalances[t]) : 0n;
  const launches = list.filter(ix => ix.kind === 'initializeV2' && ix.accounts[3] === platformId).map(ix => ({ pool: ix.accounts[5], mint: ix.accounts[6], creator: ix.accounts[1], feeLamports: feeLamports > 0n ? feeLamports : 0n }));
  const launched = new Set(launches.map(l => l.pool));
  const balance = (side, address) => { const i = all.indexOf(address); const hit = (side === 'pre' ? tx.meta.preTokenBalances : tx.meta.postTokenBalances)?.find(b => b.accountIndex === i); return hit ? BigInt(hit.uiTokenAmount.amount) : null; };
  const delta = address => (balance('post', address) ?? 0n) - (balance('pre', address) ?? 0n);
  const byPool = new Map();
  for (const ix of list) {
    if (!ix.kind.startsWith('buy') && !ix.kind.startsWith('sell')) continue;
    if (ix.accounts[3] !== platformId) continue;
    const pool = ix.accounts[4];
    if (!byPool.has(pool)) byPool.set(pool, { pool, account: ix.accounts[0], vaultA: ix.accounts[7], vaultB: ix.accounts[8], quoteMint: ix.accounts[10], feeVaults: ix.accounts.slice(-2) });
  }
  const trades = [];
  for (const t of byPool.values()) {
    const preA = balance('pre', t.vaultA) ?? (launched.has(t.pool) ? BigInt(supply) : null);
    const postA = balance('post', t.vaultA);
    if (preA === null || postA === null) continue;
    const dA = postA - preA, dB = delta(t.vaultB), fees = t.feeVaults.reduce((sum, v) => sum + delta(v), 0n);
    const buy = dA < 0n && dB > 0n, sell = dA > 0n && dB < 0n;
    if (!buy && !sell) continue;
    trades.push({ pool: t.pool, side: buy ? 'buy' : 'sell', account: t.account, tokenRaw: buy ? -dA : dA, quoteRaw: buy ? dB + fees : -dB - fees, feeRaw: fees, feeVault: t.feeVaults[0] ?? null, quoteMint: t.quoteMint ?? null, launch: launched.has(t.pool) });
  }
  return { launches, trades };
}

const fmt = (units, decimals) => { const v = BigInt(units), neg = v < 0n, a = neg ? -v : v, s = a.toString().padStart(decimals + 1, '0'); const out = `${s.slice(0, -decimals)}.${s.slice(-decimals)}`.replace(/\.?0+$/, ''); return neg ? `-${out}` : out; };

/** The shape of LaunchLab trade rows; a higher version re-reads the platform's history once. */
export const LAUNCHLAB_TRADES_VERSION = 3;

/** Creates the LaunchLab tables on an indexer's database. */
export function launchlabTables(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS ll_cursor (id INTEGER PRIMARY KEY CHECK(id=1), signature TEXT NOT NULL, slot INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS ll_launches (mint TEXT PRIMARY KEY, pool TEXT NOT NULL, creator TEXT NOT NULL, signature TEXT NOT NULL, timestamp INTEGER NOT NULL, fee_lamports TEXT NOT NULL DEFAULT '0');`);
  if (!db.prepare('PRAGMA table_info(ll_launches)').all().some(c => c.name === 'fee_lamports')) db.exec("ALTER TABLE ll_launches ADD COLUMN fee_lamports TEXT NOT NULL DEFAULT '0'");
  // Version 2 (16 Dec 2026): trades record their fee vault; version 3 their quote mint (USDC pairs). Older rows are read
  // again once (the cursor restarts and each trade's row is replaced), so fees already sent to a bot's vault are known.
  db.exec('CREATE TABLE IF NOT EXISTS ll_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)');
  const version = Number(db.prepare("SELECT value FROM ll_meta WHERE key='trades'").get()?.value ?? 1);
  if (version < LAUNCHLAB_TRADES_VERSION) {
    db.exec('DELETE FROM ll_cursor');
    db.prepare("INSERT INTO ll_meta(key, value) VALUES('trades', ?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").run(String(LAUNCHLAB_TRADES_VERSION));
  }
}

/**
 * Whether a launch is listed: launches since the launch fee started must have paid at least its floor to the treasury.
 * Launches before then, and pools whose launch was never indexed (older than the backfill), stay listed.
 */
export function launchListed(launch, fee) {
  if (!fee || !launch) return true;
  if (launch.timestamp * 1000 < Date.parse(fee.since)) return true;
  return BigInt(launch.fee_lamports ?? 0) >= BigInt(fee.minLamports);
}

/** Refreshes the token rows of every pool on Elpida's platform. */
/**
 * Price and quote reserve of each graduated token's Raydium CPMM pool (at the platform's CPMM config), by mint. The
 * reserves leave out the fees booked on the pool, as the program does.
 */
export async function graduatedMarkets(ix, pools, quoteOf) {
  const out = new Map(), rec = ix.launchlab;
  const grad = pools.filter(({ pool }) => pool.status === STATUS.trade);
  if (!grad.length || !rec.cpConfigId) return out;
  const cp = ix.cpmm ??= createCpmm(ix.web3, { cluster: ix.network?.mainnet ? 'mainnet' : 'devnet' });
  for (let i = 0; i < grad.length; i += 50) {
    const slice = grad.slice(i, i + 50), ids = slice.map(({ pool }) => cp.poolAddress(rec.cpConfigId, pool.mintA, pool.mintB));
    const infos = await ix.connection.getMultipleAccountsInfo(ids, 'confirmed');
    const decoded = infos.map(info => (info?.owner.equals(cp.programId) ? decodeCpmmPool(info.data, b => new ix.web3.PublicKey(b)) : null));
    const vaults = await ix.connection.getMultipleAccountsInfo(decoded.flatMap(p => (p ? [p.vault0, p.vault1] : [])), 'confirmed');
    let v = 0;
    slice.forEach(({ pool }, j) => {
      const p = decoded[j];
      if (!p) return;
      const amount = x => (x?.data?.length >= 72 ? x.data.readBigUInt64LE(64) : null), a0 = amount(vaults[v++]), a1 = amount(vaults[v++]);
      if (a0 === null || a1 === null) return;
      try {
        const [r0, r1] = cpmmReserves(p, a0, a1), quoteIs0 = p.mint0.equals(pool.mintB), [rq, rt] = quoteIs0 ? [r0, r1] : [r1, r0], q = quoteOf(pool);
        if (rt > 0n && q) out.set(pool.mintA.toBase58(), { price: Number(rq) / Number(rt) * 10 ** (TOKEN_DECIMALS - q.decimals), quoteReserve: rq, poolId: ids[j].toBase58() });
      } catch { /* a pool whose vaults are short of its booked fees is left unpriced */ }
    });
  }
  return out;
}

export async function syncLaunchlabPools(ix) {
  const rec = ix.launchlab, { PublicKey } = ix.web3;
  const ll = ix.ll ??= createLaunchLab(ix.web3, { cluster: ix.network?.mainnet ? 'mainnet' : 'devnet', programId: rec.programId });
  const platformId = new PublicKey(rec.platformId);
  if (!ix.llRates) {
    const [platform, config] = await ix.connection.getMultipleAccountsInfo([platformId, new PublicKey(rec.globalConfigs.SOL)], 'confirmed');
    if (!platform || !config) throw Object.assign(new Error('LaunchLab platform not found.'), { code: 'LAUNCHLAB_PLATFORM_MISSING' });
    const p = ll.decodePlatformConfig(platform.data), c = ll.decodeGlobalConfig(config.data);
    ix.llRates = { protocolFeeRate: c.tradeFeeRate, platformFeeRate: p.feeRate, creatorFeeRate: p.creatorFeeRate, shareFeeRate: 0n };
  }
  const accounts = await ix.connection.getProgramAccounts(ll.programId, { commitment: 'confirmed', filters: ll.poolFilters(platformId) });
  const quoteOf = pool => launchlabQuoteOf(rec, ix.network?.mainnet ? 'mainnet' : 'devnet', pool.mintB.toBase58());
  const pools = accounts.map(({ pubkey, account }) => ({ pubkey, pool: ll.decodePool(account.data) })).filter(({ pool }) => pool.platformId.equals(platformId) && quoteOf(pool));
  // Names and symbols from Metaplex, once per token (immutable); the URI joins token_meta for logos and retention.
  const known = new Map(ix.db.prepare('SELECT mint, uri FROM token_meta').all().map(r => [r.mint, r.uri]));
  ix.llNames ??= new Map();
  const missing = pools.filter(({ pool }) => !ix.llNames.has(pool.mintA.toBase58()));
  for (let i = 0; i < missing.length; i += 100) {
    const slice = missing.slice(i, i + 100), infos = await ix.connection.getMultipleAccountsInfo(slice.map(({ pool }) => ll.metadata(pool.mintA)), 'confirmed');
    slice.forEach(({ pool }, j) => { const m = infos[j] ? decodeTokenMetadata(infos[j].data) : null; if (m) ix.llNames.set(pool.mintA.toBase58(), m); });
  }
  const market = await graduatedMarkets(ix, pools, quoteOf).catch(() => new Map());
  const saveMeta = ix.db.prepare('INSERT OR IGNORE INTO token_meta(mint, uri) VALUES(?,?)');
  const launchOf = ix.db.prepare('SELECT signature, creator, timestamp, fee_lamports FROM ll_launches WHERE mint=?');
  const devBuy = ix.db.prepare("SELECT data FROM trades WHERE mint=? AND json_extract(data,'$.launch')=1 ORDER BY slot LIMIT 1");
  const upsert = ix.db.prepare('INSERT INTO tokens(mint, created, data) VALUES(?,?,?) ON CONFLICT(mint) DO UPDATE SET created=excluded.created, data=excluded.data');
  ix.db.exec('BEGIN');
  try {
    for (const { pubkey, pool } of pools) {
      const mint = pool.mintA.toBase58(), meta = ix.llNames.get(mint), launch = launchOf.get(mint), first = devBuy.get(mint);
      if (meta?.uri && !known.has(mint)) { saveMeta.run(mint, meta.uri); known.set(mint, meta.uri); }
      const q = quoteOf(pool), D = q.decimals;
      // A graduated token is priced by its Raydium CPMM pool (16 Dec 2026), not the closed curve.
      const live = market.get(mint);
      const a = Number(pool.virtualA - pool.realA), b = Number(pool.virtualB + pool.realB), price = live?.price ?? b / a * 10 ** (TOKEN_DECIMALS - D);
      const complete = pool.status !== STATUS.fund, graduated = pool.status === STATUS.trade;
      const created = launch?.timestamp ?? 0;
      upsert.run(mint, created, json({
        address: mint, pool: pubkey.toBase58(), config: pool.configId.toBase58(), name: meta?.name || mint.slice(0, 6), symbol: meta?.symbol || '???',
        creator: pool.creator.toBase58(), reward: pool.creator.toBase58(), created: created * 1000, pair: q.pair, quoteSymbol: q.symbol, quoteDecimals: D, quoteAddress: q.mint, decimals: TOKEN_DECIMALS,
        launchlab: true, dex: 'Raydium', venue: graduated ? 'Raydium' : 'Raydium LaunchLab', model: 'launchlab', ...(launchListed(launch, rec.launchFee) ? {} : { unlisted: true }),
        reserve: fmt(live?.quoteReserve ?? pool.realB, D), ...(live ? { dexPool: live.poolId } : {}), sold: fmt(pool.realA, TOKEN_DECIMALS), circulatingSupply: fmt(pool.supply, TOKEN_DECIMALS), saleCap: fmt(pool.totalSellA, TOKEN_DECIMALS), supply: fmt(pool.supply, TOKEN_DECIMALS),
        spotPrice: price, marketCap: price * Number(pool.supply) / 10 ** TOKEN_DECIMALS, progress: graduated ? 1 : Math.min(1, Number(pool.realB) / Number(pool.totalFundRaisingB)),
        remainingBuy: complete ? '0' : fmt(quoteBuy(pool, 2n ** 63n, ix.llRates).amountB, D), raised: fmt(pool.realB, D), raiseTarget: fmt(pool.totalFundRaisingB, D),
        feeBps: Number((ix.llRates.protocolFeeRate + ix.llRates.platformFeeRate + ix.llRates.creatorFeeRate) / 100n), complete, graduated, migrationPending: pool.status === STATUS.migrate, liquidityLocked: true,
        protocolFees: fmt(pool.platformFee, D), creatorFees: '0', metadataURI: meta?.uri ?? known.get(mint) ?? '',
        ...(graduated ? { dexUrl: `https://raydium.io/swap/?inputMint=${q.wsol ? 'sol' : q.mint}&outputMint=${mint}` } : {}),
        ...(launch ? { launchHash: launch.signature } : {}),
        ...(first ? (() => { const raw = JSON.parse(first.data).tokenRaw; return { devBoughtRaw: raw, devBoughtPct: Number(BigInt(raw) * 10_000n / pool.supply) / 100 }; })() : {}),
      }));
    }
    ix.db.exec('COMMIT');
  } catch (error) { ix.db.exec('ROLLBACK'); throw error; }
  ix.llPools = new Map(pools.map(({ pubkey, pool }) => [pubkey.toBase58(), pool.mintA.toBase58()]));
  ix.llQuotes = new Map(pools.map(({ pubkey, pool }) => [pubkey.toBase58(), quoteOf(pool)]));
  return pools.length;
}

/** New platform transactions since the cursor (oldest first), as trades; backfills `ix.backfill` signatures at first. */
export async function syncLaunchlabTrades(ix) {
  const rec = ix.launchlab, platform = new ix.web3.PublicKey(rec.platformId);
  const cursor = ix.db.prepare('SELECT signature, slot FROM ll_cursor WHERE id=1').get();
  const fresh = [];
  let before;
  for (;;) {
    const page = await ix.connection.getSignaturesForAddress(platform, { until: cursor?.signature, before, limit: 1000 }, 'confirmed');
    fresh.push(...page);
    if (page.length < 1000 || (!cursor && fresh.length >= ix.backfill)) break;
    before = page.at(-1).signature;
  }
  if (!fresh.length) return 0;
  const insert = ix.db.prepare('INSERT INTO trades(signature, idx, mint, slot, timestamp, data) VALUES(?,?,?,?,?,?) ON CONFLICT(signature, idx) DO UPDATE SET data=excluded.data WHERE trades.data IS NOT excluded.data');
  const saveLaunch = ix.db.prepare('INSERT OR IGNORE INTO ll_launches(mint, pool, creator, signature, timestamp, fee_lamports) VALUES(?,?,?,?,?,?)');
  const move = ix.db.prepare('INSERT INTO ll_cursor(id, signature, slot) VALUES(1,?,?) ON CONFLICT(id) DO UPDATE SET signature=excluded.signature, slot=excluded.slot');
  let added = 0, refreshed = false;
  for (const sig of fresh.reverse()) {
    let activity = { launches: [], trades: [] }, tx = null;
    if (!sig.err) {
      tx = await getTransactionAnyVersion(ix.connection, sig.signature);
      if (!tx?.meta) throw Object.assign(new Error('Transaction details not available yet.'), { code: 'TRANSACTION_PENDING' });
      if (!tx.meta.err) activity = launchlabActivity(tx, { programId: rec.programId, platformId: rec.platformId, treasury: rec.launchFee?.treasury ?? null });
    }
    const time = tx?.blockTime ?? sig.blockTime ?? 0;
    // A pool newer than the last snapshot: load the pools once, so its mint is known.
    if (!refreshed && activity.trades.some(t => !ix.llPools?.has(t.pool)) && !activity.launches.length) { refreshed = true; await syncLaunchlabPools(ix); }
    ix.db.exec('BEGIN');
    try {
      for (const l of activity.launches) { saveLaunch.run(l.mint, l.pool, l.creator, sig.signature, time, String(l.feeLamports ?? 0n)); ix.llPools ??= new Map(); ix.llPools.set(l.pool, l.mint); }
      activity.trades.forEach((t, idx) => {
        const mint = ix.llPools?.get(t.pool);
        if (!mint) return;
        const q = ix.llQuotes?.get(t.pool) ?? launchlabQuoteOf(rec, ix.network?.mainnet ? 'mainnet' : 'devnet', t.quoteMint), D = q?.decimals ?? 9;
        added += Number(insert.run(sig.signature, idx, mint, sig.slot, time, json({
          hash: sig.signature, token: mint, side: t.side, account: t.account, quoteRaw: t.quoteRaw, tokenRaw: t.tokenRaw,
          quoteAmount: fmt(t.quoteRaw, D), tokenAmount: fmt(t.tokenRaw, TOKEN_DECIMALS), feeRaw: t.feeRaw, feeVault: t.feeVault, quoteMint: q?.mint ?? t.quoteMint, quoteSymbol: q?.symbol ?? 'SOL', quoteDecimals: D,
          priceQuote: t.tokenRaw > 0n ? Number(t.quoteRaw) / 10 ** D / (Number(t.tokenRaw) / 10 ** TOKEN_DECIMALS) : null, launch: t.launch, timestamp: time, slot: sig.slot, launchlab: true,
        })).changes);
      });
      move.run(sig.signature, sig.slot);
      ix.db.exec('COMMIT');
    } catch (error) { ix.db.exec('ROLLBACK'); throw error; }
    if (!sig.err && ix.spacingMs) await sleep(ix.spacingMs);
  }
  return added;
}
