// The public Solana index for Elpida's Raydium LaunchLab platform (packages/indexer/launchlab-sync.mjs): pools become
// listed tokens with their Metaplex name and logo URI, and launches, buys and sells on the platform become trades read
// from the vault balances, alone (mainnet) or beside the Elpida program (devnet).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as web3 from '@solana/web3.js';
import { SolanaIndexer } from '../packages/indexer/solana-indexer.mjs';
import { launchlabActivity, launchListed } from '../packages/indexer/launchlab-sync.mjs';
import { getTransactionAnyVersion, MAX_TRANSACTION_VERSION } from '../packages/solana/transactions.mjs';
import bs58 from 'bs58';
import { createLaunchLab, decodePool, IX, LAUNCHLAB_PROGRAM, WSOL_MINT } from '../packages/solana/launchlab.mjs';

const vectors = JSON.parse(readFileSync(new URL('./fixtures/launchlab-sdk-vectors.json', import.meta.url)));
const bytes = name => Buffer.from(vectors.layouts[name].hex, 'hex');
const PROGRAM = new web3.PublicKey(LAUNCHLAB_PROGRAM.devnet), ll = createLaunchLab(web3, { cluster: 'devnet' });
const poolBytes = bytes('pool'), pool = decodePool(poolBytes, b => new web3.PublicKey(b));
const configId = web3.Keypair.generate().publicKey;
const launchlab = { programId: PROGRAM.toBase58(), platformId: pool.platformId.toBase58(), globalConfigs: { SOL: configId.toBase58() } };
const poolId = ll.pool(pool.mintA, WSOL_MINT);
const trader = web3.Keypair.generate().publicKey;
const feeVaults = [ll.platformFeeVault(pool.platformId, WSOL_MINT), ll.creatorFeeVault(pool.creator, WSOL_MINT)];
const network = { key: 'solana-devnet', cluster: 'devnet', name: 'Solana Devnet', explorer: 'https://explorer.solana.com' };

function metadataAccount(name, symbol, uri) {
  const str = s => { const b = Buffer.from(s); const len = Buffer.alloc(4); len.writeUInt32LE(b.length); return Buffer.concat([len, b]); };
  return Buffer.concat([Buffer.from([4]), Buffer.alloc(64), str(name), str(symbol), str(uri)]);
}
/** A buy or sell transaction in getTransaction's shape: the LaunchLab instruction and the vault balance changes. */
const treasury = web3.Keypair.generate().publicKey;
function tradeTx({ kind = 'buyExactIn', vaultA, vaultB, fees = [0n, 0n], launch = false, treasuryGain = 0n }) {
  const keys = [trader, ll.auth, configId, pool.platformId, poolId, web3.Keypair.generate().publicKey, web3.Keypair.generate().publicKey, pool.vaultA, pool.vaultB, pool.mintA, new web3.PublicKey(WSOL_MINT),
    web3.Keypair.generate().publicKey, web3.Keypair.generate().publicKey, ll.eventAuthority, PROGRAM, web3.SystemProgram.programId, ...feeVaults, pool.creator, treasury];
  const at = k => keys.findIndex(x => x.equals(k));
  const instructions = [{ programIdIndex: at(PROGRAM), accounts: [...Array(18).keys()], data: [...IX[kind], ...Array(24).fill(0)] }];
  if (launch) instructions.unshift({ programIdIndex: at(PROGRAM), accounts: [0, at(pool.creator), 2, 3, 1, 4, 9, 10, 7, 8], data: [...IX.initializeV2, 0] });
  const bal = (k, amount) => ({ accountIndex: at(k), mint: '', uiTokenAmount: { amount: String(amount) } });
  const pre = [...(vaultA[0] === null ? [] : [bal(pool.vaultA, vaultA[0])]), bal(pool.vaultB, vaultB[0]), bal(feeVaults[0], 100n), bal(feeVaults[1], 100n)];
  const post = [bal(pool.vaultA, vaultA[1]), bal(pool.vaultB, vaultB[1]), bal(feeVaults[0], 100n + fees[0]), bal(feeVaults[1], 100n + fees[1])];
  return { blockTime: 1_797_350_000, transaction: { message: { accountKeys: keys, instructions } }, meta: { err: null, preTokenBalances: pre, postTokenBalances: post, innerInstructions: [],
    preBalances: keys.map(() => 5_000_000_000), postBalances: keys.map(k => 5_000_000_000 + (k.equals(treasury) ? Number(treasuryGain) : 0)) } };
}

test('a buy, a sell and a launch-with-first-buy are read from the vault balances, fees included', () => {
  const ids = { programId: launchlab.programId, platformId: launchlab.platformId };
  const buy = launchlabActivity(tradeTx({ vaultA: [900n, 800n], vaultB: [1_000n, 1_990n], fees: [7n, 3n] }), ids);
  assert.deepEqual(buy.trades.map(t => [t.side, t.tokenRaw, t.quoteRaw, t.feeRaw, t.account]), [['buy', 100n, 1_000n, 10n, trader.toBase58()]]);
  assert.equal(buy.trades[0].feeVault, feeVaults[0].toBase58(), 'records the platform fee vault the trade paid (bots may pass their own, 16 Dec)');
  const sell = launchlabActivity(tradeTx({ kind: 'sellExactIn', vaultA: [800n, 850n], vaultB: [1_990n, 1_500n], fees: [4n, 1n] }), ids);
  assert.deepEqual(sell.trades.map(t => [t.side, t.tokenRaw, t.quoteRaw]), [['sell', 50n, 485n]]);
  const launch = launchlabActivity(tradeTx({ launch: true, vaultA: [null, 982_041_699_941_929n], vaultB: [0n, 990_000_000n], fees: [7_500_000n, 2_500_000n] }), ids);
  assert.deepEqual(launch.launches, [{ pool: poolId.toBase58(), mint: pool.mintA.toBase58(), creator: pool.creator.toBase58(), feeLamports: 0n }]);
  const paid = launchlabActivity(tradeTx({ launch: true, vaultA: [null, 982_041_699_941_929n], vaultB: [0n, 990_000_000n], treasuryGain: 172_000_000n }), { ...ids, treasury: treasury.toBase58() });
  assert.equal(paid.launches[0].feeLamports, 172_000_000n, 'the $10 launch fee the treasury received');
  assert.deepEqual(launch.trades.map(t => [t.launch, t.tokenRaw, t.quoteRaw]), [[true, 17_958_300_058_071n, 1_000_000_000n]], 'Malik\'s 1 SOL first buy (15 Dec)');
  assert.deepEqual(launchlabActivity(tradeTx({ vaultA: [900n, 800n], vaultB: [1n, 2n] }), { ...ids, platformId: web3.Keypair.generate().publicKey.toBase58() }).trades, [], 'other platforms are ignored');
});

test('a LaunchLab-only index (mainnet shape) lists the platform\'s tokens, their trades and candles', async () => {
  const owned = data => ({ data, owner: PROGRAM, lamports: 1, executable: false });
  const metadata = metadataAccount('Hope Coin', 'HOPE', 'ipfs://bafyhope');
  const txs = { LAUNCH: tradeTx({ launch: true, vaultA: [null, 999_000_000_000_000n], vaultB: [0n, 990_000_000n], fees: [7_500_000n, 2_500_000n] }), BUY: tradeTx({ vaultA: [999_000_000_000_000n, 998_000_000_000_000n], vaultB: [990_000_000n, 1_980_000_000n], fees: [7_500_000n, 2_500_000n] }) };
  txs.BUY.blockTime += 90;
  const connection = {
    getGenesisHash: async () => 'EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG',
    getMultipleAccountsInfo: async keys => keys.map(k => k.equals(pool.platformId) ? owned(bytes('platformConfig')) : k.equals(configId) ? owned(bytes('globalConfig')) : k.equals(ll.metadata(pool.mintA)) ? owned(metadata) : null),
    getProgramAccounts: async (program, { filters }) => (program.equals(PROGRAM) && filters[1].memcmp.bytes === launchlab.platformId ? [{ pubkey: poolId, account: owned(poolBytes) }] : []),
    getSignaturesForAddress: async (address, { until }) => (address.equals(pool.platformId) && !until ? [{ signature: 'BUY', slot: 11, blockTime: txs.BUY.blockTime }, { signature: 'LAUNCH', slot: 10, blockTime: txs.LAUNCH.blockTime }] : []),
    getTransaction: async signature => txs[signature],
  };
  const retained = [];
  const index = new SolanaIndexer({ web3, connection, deployment: null, launchlab, network, spacingMs: 0, metadataStore: { retainPublished: uri => retained.push(uri), resolve: async uri => ({ name: 'Hope Coin', symbol: 'HOPE', image: '/api/content/bafyimg', uri }) } });
  await index.sync();
  assert.equal(index.lastError, null);
  const [token] = index.listings();
  assert.equal(token.address, pool.mintA.toBase58()); assert.equal(token.name, 'Hope Coin'); assert.equal(token.symbol, 'HOPE');
  assert.equal(token.launchlab, true); assert.equal(token.created, txs.LAUNCH.blockTime * 1000, 'launch time from the platform history');
  assert.equal(token.metadata.image, '/api/content/bafyimg'); assert.deepEqual(retained, ['ipfs://bafyhope'], 'the staged logo and details are kept');
  assert.equal(token.devBoughtRaw, String(1_000_000_000_000n));
  const trades = index.trades(token.address);
  assert.deepEqual(trades.map(t => [t.side, t.quoteAmount, t.launch]), [['buy', '1', false], ['buy', '1', true]]);
  assert.equal(index.candles(token.address, 60).length, 2);
  assert.equal(index.status().launchlabPlatform, launchlab.platformId);
  await index.sync();
  assert.equal(index.trades(token.address).length, 2, 'the cursor does not re-read history');
});

test('launches since the launch fee started are listed only when they paid at least its floor', () => {
  const fee = { usd: 10, treasury: treasury.toBase58(), minLamports: '20000000', since: '2026-12-15T19:30:00.000Z' }, since = Date.parse(fee.since) / 1000;
  assert.equal(launchListed({ timestamp: since + 60, fee_lamports: '172000000' }, fee), true);
  assert.equal(launchListed({ timestamp: since + 60, fee_lamports: '0' }, fee), false);
  assert.equal(launchListed({ timestamp: since + 60, fee_lamports: '19999999' }, fee), false);
  assert.equal(launchListed({ timestamp: since - 60, fee_lamports: '0' }, fee), true, 'older launches stay listed');
  assert.equal(launchListed(undefined, fee), true, 'a pool whose launch was never indexed stays listed');
  assert.equal(launchListed({ timestamp: since + 60, fee_lamports: '0' }, null), true, 'no launch fee configured');
});

for (const [label, gain, listed] of [['paid', 172_000_000n, true], ['unpaid', 0n, false]]) {
  test(`a ${label} launch after the fee started is ${listed ? 'listed' : 'left out of the listings but still has its token page'}`, async () => {
    const owned = data => ({ data, owner: PROGRAM, lamports: 1, executable: false });
    const launchFee = { usd: 10, treasury: treasury.toBase58(), minLamports: '20000000', since: '2026-12-15T19:30:00.000Z' };
    const tx = tradeTx({ launch: true, vaultA: [null, 999_000_000_000_000n], vaultB: [0n, 990_000_000n], treasuryGain: gain });
    tx.blockTime = Date.parse(launchFee.since) / 1000 + 600;
    const connection = {
      getGenesisHash: async () => 'EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG',
      getMultipleAccountsInfo: async keys => keys.map(k => k.equals(pool.platformId) ? owned(bytes('platformConfig')) : k.equals(configId) ? owned(bytes('globalConfig')) : null),
      getProgramAccounts: async program => (program.equals(PROGRAM) ? [{ pubkey: poolId, account: owned(poolBytes) }] : []),
      getSignaturesForAddress: async (address, { until }) => (address.equals(pool.platformId) && !until ? [{ signature: 'LAUNCH', slot: 10, blockTime: tx.blockTime }] : []),
      getTransaction: async () => tx,
    };
    const index = new SolanaIndexer({ web3, connection, deployment: null, launchlab: { ...launchlab, launchFee }, network, spacingMs: 0 });
    await index.sync();
    assert.equal(index.lastError, null);
    assert.equal(index.listings().length, listed ? 1 : 0);
    assert.equal(index.token(pool.mintA.toBase58())?.address, pool.mintA.toBase58(), 'the token page still opens');
    assert.deepEqual(index.unlistedLaunches(), listed ? [] : [pool.mintA.toBase58()]);
  });
}

/** tradeTx as the RPC returns it in JSON, as a version 1 transaction (16 Dec 2026: most mainnet bot trades are v1). */
function asRpcJson(tx, version = 1) {
  const m = tx.transaction.message;
  return { ...tx, version, transaction: { signatures: ['SIG'], message: { accountKeys: m.accountKeys.map(k => k.toBase58()), header: { numRequiredSignatures: 1, numReadonlySignedAccounts: 0, numReadonlyUnsignedAccounts: 5 },
    recentBlockhash: '11111111111111111111111111111111', instructions: m.instructions.map(ix => ({ ...ix, data: bs58.encode(Uint8Array.from(ix.data)), stackHeight: 1 })),
    ...(version === 1 ? { transactionConfig: { computeUnitLimit: 200000, heapSize: null, loadedAccountsDataSizeLimit: null, priorityFee: 0 } } : {}) } },
    meta: { ...tx.meta, loadedAddresses: { writable: [], readonly: [] }, status: { Ok: null } } };
}

test('version 1 transactions (mainnet bots, 16 Dec 2026) are read and indexed; asking for version 0 is what stalled mainnet', async () => {
  assert.equal(MAX_TRANSACTION_VERSION, 1);
  const owned = data => ({ data, owner: PROGRAM, lamports: 1, executable: false });
  const launch = asRpcJson(tradeTx({ launch: true, vaultA: [null, 999_000_000_000_000n], vaultB: [0n, 990_000_000n], fees: [10_000_000n, 0n] }), 'legacy');
  const bot = asRpcJson(tradeTx({ vaultA: [999_000_000_000_000n, 998_000_000_000_000n], vaultB: [990_000_000n, 1_980_000_000n], fees: [10_000_000n, 0n] }), 1);
  bot.blockTime += 30;
  const txs = { LAUNCH: launch, BOT: bot }, asked = [];
  const connection = {
    getGenesisHash: async () => '5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d',
    getMultipleAccountsInfo: async keys => keys.map(k => k.equals(pool.platformId) ? owned(bytes('platformConfig')) : k.equals(configId) ? owned(bytes('globalConfig')) : null),
    getProgramAccounts: async program => (program.equals(PROGRAM) ? [{ pubkey: poolId, account: owned(poolBytes) }] : []),
    getSignaturesForAddress: async (address, { until }) => (address.equals(pool.platformId) && !until ? [{ signature: 'BOT', slot: 11, blockTime: bot.blockTime }, { signature: 'LAUNCH', slot: 10, blockTime: launch.blockTime }] : []),
    // A real RPC: a v1 transaction is refused unless the client accepts version 1.
    _rpcRequest: async (method, [signature, options]) => {
      asked.push(options.maxSupportedTransactionVersion);
      const tx = txs[signature];
      if (tx.version === 1 && !(options.maxSupportedTransactionVersion >= 1)) return { error: { code: -32015, message: 'Transaction version (1) is not supported by the requesting client.' } };
      return { result: tx };
    },
  };
  const old = { ...connection, getTransaction: async (s, o) => { const r = await connection._rpcRequest('getTransaction', [s, { ...o, maxSupportedTransactionVersion: 0 }]); if (r.error) throw Object.assign(new Error(r.error.message), { code: r.error.code }); return r.result; } };
  await assert.rejects(old.getTransaction('BOT', {}), e => e.code === -32015, 'the RPC refuses a version 0 client');
  assert.equal((await getTransactionAnyVersion(connection, 'BOT')).version, 1);
  asked.length = 0;
  const index = new SolanaIndexer({ web3, connection, deployment: null, launchlab, network: { ...network, key: 'solana-mainnet', cluster: 'mainnet', mainnet: true }, spacingMs: 0 });
  await index.sync();
  assert.equal(index.lastError, null);
  assert.deepEqual(index.trades(pool.mintA.toBase58()).map(t => [t.side, t.launch]), [['buy', false], ['buy', true]], 'the v1 bot trade is indexed after the launch');
  assert.ok(asked.every(v => v === 1), 'every read accepts version 1');
});

test('trade rows of version 1 are read again once (16 Dec: each trade records its fee vault)', async () => {
  const { DatabaseSync } = await import('node:sqlite');
  const { launchlabTables, LAUNCHLAB_TRADES_VERSION } = await import('../packages/indexer/launchlab-sync.mjs');
  const db = new DatabaseSync(':memory:');
  db.exec('CREATE TABLE ll_cursor (id INTEGER PRIMARY KEY CHECK(id=1), signature TEXT NOT NULL, slot INTEGER NOT NULL)');
  db.prepare('INSERT INTO ll_cursor VALUES(1,?,?)').run('OLD', 5);
  launchlabTables(db);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM ll_cursor').get().n, 0, 'the cursor restarts once');
  assert.equal(db.prepare("SELECT value FROM ll_meta WHERE key='trades'").get().value, String(LAUNCHLAB_TRADES_VERSION));
  db.prepare('INSERT INTO ll_cursor VALUES(1,?,?)').run('NEW', 9);
  launchlabTables(db);
  assert.equal(db.prepare('SELECT signature FROM ll_cursor').get().signature, 'NEW', 'and only once');
});

// 16 Dec 2026, USDC pairs: a USDC pool is listed with USDC as its quote (6 decimals), and its trades are in USDC and name
// their quote mint, so the keeper can keep a USDC ledger.
test('USDC pools: listed as USDC pairs, their trades read in USDC and tagged with the quote mint', async () => {
  const { USDC_MINT } = await import('../packages/solana/launchlab.mjs');
  const USDC = new web3.PublicKey(USDC_MINT.devnet), usdcConfig = web3.Keypair.generate().publicKey;
  const rec = { ...launchlab, globalConfigs: { ...launchlab.globalConfigs, USDC: usdcConfig.toBase58() } };
  const usdcPool = Buffer.from(poolBytes); USDC.toBuffer().copy(usdcPool, 237);
  const owned = data => ({ data, owner: PROGRAM, lamports: 1, executable: false });
  const tx = tradeTx({ vaultA: [999_000_000_000_000n, 998_000_000_000_000n], vaultB: [10_000_000n, 35_000_000n], fees: [250_000n, 0n] });
  tx.transaction.message.accountKeys[10] = USDC; // the quote mint in the buy's accounts
  const connection = {
    getGenesisHash: async () => 'EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG',
    getMultipleAccountsInfo: async keys => keys.map(k => k.equals(pool.platformId) ? owned(bytes('platformConfig')) : k.equals(configId) ? owned(bytes('globalConfig')) : null),
    getProgramAccounts: async program => (program.equals(PROGRAM) ? [{ pubkey: poolId, account: owned(usdcPool) }] : []),
    getSignaturesForAddress: async (address, { until }) => (address.equals(pool.platformId) && !until ? [{ signature: 'BUY', slot: 11, blockTime: tx.blockTime }] : []),
    getTransaction: async () => tx,
  };
  const index = new SolanaIndexer({ web3, connection, deployment: null, launchlab: rec, network, spacingMs: 0 });
  await index.sync();
  assert.equal(index.lastError, null);
  const token = index.token(pool.mintA.toBase58());
  assert.deepEqual([token.pair, token.quoteSymbol, token.quoteDecimals, token.quoteAddress], ['usdc', 'USDC', 6, USDC.toBase58()]);
  const [trade] = index.trades(token.address);
  assert.deepEqual([trade.side, trade.quoteAmount, trade.quoteMint, trade.quoteSymbol], ['buy', '25.25', USDC.toBase58(), 'USDC'], '25 USDC plus the 0.25 USDC fee');
});
