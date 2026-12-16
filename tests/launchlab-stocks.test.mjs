// Tokenized stock pairs on Solana (16 December 2026): Ondo's Token-2022 stocks as LaunchLab quotes. Raydium has not
// made a LaunchLab config for any of them yet, so these tests use a stand-in config; the mint is TSLAon's real mainnet
// account (tests/fixtures/tslaon-solana-mint.b64, read 16 December 2026).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import * as web3 from '@solana/web3.js';
import { DatabaseSync } from 'node:sqlite';
import './helpers/browser-modules.mjs';
import { ONDO_SOLANA_STOCKS, stockMintCheck, mintExtensions, reviewedStockQuotes, stockConfigCandidates, ondoStockBySymbol, EXT } from '../packages/solana/stock-quotes.mjs';
import { createLaunchLab, launchlabQuotes, decodePool, IX, LAUNCHLAB_PROGRAM, WSOL_MINT, TOKEN_2022_PROGRAM, TOKEN_PROGRAM, elpidaCurve } from '../packages/solana/launchlab.mjs';
import { DISCRIMINATORS, SOL_USD_FEED_ID, SOL_USD_PRICE_ACCOUNT, PYTH_RECEIVER } from '../packages/solana/client.mjs';
import { LaunchLabKeeper } from '../apps/api/launchlab-keeper.mjs';
import { launchlabTables } from '../packages/indexer/launchlab-sync.mjs';
import { StockPrices } from '../apps/api/stock-prices.mjs';

globalThis.solanaWeb3 = web3;
const { SolanaWallet } = await import('../apps/web/solana-wallet.mjs');
const { launchlabSetup, quoteUsdOf } = await import('../apps/web/launchlab-wallet.mjs');

const TSLA = ondoStockBySymbol('TSLAon'), TSLA_KEY = new web3.PublicKey(TSLA.mint), T22 = new web3.PublicKey(TOKEN_2022_PROGRAM);
const mintBytes = () => Buffer.from(readFileSync(new URL('./fixtures/tslaon-solana-mint.b64', import.meta.url), 'utf8'), 'base64');
// TSLAon's extensions, in account order: scaledUiAmount, metadataPointer, pausable, defaultAccountState,
// confidentialTransferMint, transferHook, tokenMetadata. Offsets of the values used below.
const PAUSED_AT = 298 + 32, STATE_AT = 335, HOOK_PROGRAM_AT = 409 + 32, PAUSABLE_TYPE_AT = 294;

test('TSLAon\'s real mainnet mint passes the stock check', () => {
  const data = mintBytes();
  assert.deepEqual([...mintExtensions(data).keys()], [EXT.scaledUiAmount, EXT.metadataPointer, EXT.pausable, EXT.defaultAccountState, EXT.confidentialTransferMint, EXT.transferHook, EXT.tokenMetadata]);
  assert.deepEqual(stockMintCheck(data, TOKEN_2022_PROGRAM), { problems: [], multiplier: 1 });
  assert.equal(data[44], TSLA.decimals);
});

test('a paused stock, an active hook, frozen new accounts or an unreviewed extension turn the pair off', () => {
  const change = f => { const d = mintBytes(); f(d); return stockMintCheck(d, TOKEN_2022_PROGRAM).problems; };
  assert.deepEqual(change(d => { d[PAUSED_AT] = 1; }), ['Ondo has paused transfers']);
  assert.deepEqual(change(d => { d[HOOK_PROGRAM_AT] = 7; }), ['a transfer hook is active']);
  assert.deepEqual(change(d => { d[STATE_AT] = 2; }), ['new token accounts start frozen']);
  assert.deepEqual(change(d => { d.writeUInt16LE(EXT.permanentDelegate, PAUSABLE_TYPE_AT); }), [`unreviewed Token-2022 extension ${EXT.permanentDelegate}`]);
  assert.deepEqual(stockMintCheck(mintBytes(), TOKEN_PROGRAM).problems, ['not a Token-2022 mint']);
  assert.deepEqual(stockMintCheck(Buffer.alloc(100)).problems, ['mint account could not be read']);
  const truncated = mintBytes().subarray(0, 300);
  assert.equal(mintExtensions(truncated), null, 'an entry running past the end is not trusted');
  const plain = Buffer.alloc(82); plain[45] = 1;
  assert.deepEqual(stockMintCheck(plain).problems, [], 'a plain mint has nothing to refuse');
});

test('a scheduled share multiplier applies from its time', () => {
  const d = mintBytes(), at = 170; // the scaled-UI value: authority, multiplier, new time, new multiplier
  d.writeDoubleLE(1.5, at + 48); d.writeBigInt64LE(1n, at + 40);
  assert.equal(stockMintCheck(d, TOKEN_2022_PROGRAM).multiplier, 1.5);
  d.writeBigInt64LE(BigInt(Math.floor(Date.now() / 1000) + 86_400), at + 40);
  assert.equal(stockMintCheck(d, TOKEN_2022_PROGRAM).multiplier, 1, 'not yet');
});

test('stock quotes come only from reviewed Ondo mints with a config, on mainnet, as Token-2022', () => {
  const config = web3.Keypair.generate().publicKey.toBase58();
  const rec = { globalConfigs: { SOL: config }, stockQuotes: [{ mint: TSLA.mint, configId: config }, { mint: web3.Keypair.generate().publicKey.toBase58(), configId: config }, { mint: ondoStockBySymbol('NVDAon').mint }] };
  assert.deepEqual(reviewedStockQuotes(rec.stockQuotes), [{ mint: TSLA.mint, configId: config }]);
  assert.deepEqual(reviewedStockQuotes(null), []);
  const quotes = launchlabQuotes(rec, 'mainnet');
  assert.deepEqual(quotes.map(q => [q.symbol, q.pair, q.decimals, q.tokenProgram]), [['SOL', 'native', 9, TOKEN_PROGRAM], ['TSLAon', 'xstock', 9, TOKEN_2022_PROGRAM]]);
  assert.equal(quotes[1].stock.provider, 'Ondo');
  assert.deepEqual(launchlabQuotes(rec, 'devnet').map(q => q.symbol), ['SOL'], 'Ondo stocks exist on mainnet only');
  assert.equal(ONDO_SOLANA_STOCKS.length, 3);
  assert.ok(ONDO_SOLANA_STOCKS.every(s => s.mint.endsWith('ondo') && s.decimals === 9));
});

test('the twelve LaunchLab config addresses a stock could get, and TransferChecked', () => {
  const ll = createLaunchLab(web3, { cluster: 'mainnet' });
  const c = stockConfigCandidates(ll, TSLA.mint);
  assert.equal(c.length, 12);
  assert.equal(new Set(c.map(x => x.address.toBase58())).size, 12);
  assert.ok(c[0].address.equals(ll.globalConfig(TSLA.mint, 0, 0)));
  const owner = web3.Keypair.generate().publicKey, a = web3.Keypair.generate().publicKey, b = web3.Keypair.generate().publicKey;
  const ix = ll.tokenTransferChecked({ source: a, mint: TSLA_KEY, destination: b, owner, amount: 5n, decimals: 9, program: T22 });
  assert.ok(ix.programId.equals(T22));
  assert.deepEqual([...ix.data], [12, 5, 0, 0, 0, 0, 0, 0, 0, 9]);
  assert.deepEqual(ix.keys.map(k => k.pubkey.toBase58()), [a, TSLA_KEY, b, owner].map(k => k.toBase58()));
});

test('the keeper sweeps and pays a stock in Token-2022 with TransferChecked, and values it by its feed', () => {
  const payer = web3.Keypair.generate(), config = web3.Keypair.generate().publicKey.toBase58();
  const db = new DatabaseSync(':memory:');
  db.exec('CREATE TABLE trades (signature TEXT, idx INTEGER, mint TEXT, slot INTEGER, timestamp INTEGER, data TEXT)'); launchlabTables(db);
  const launchlab = { programId: LAUNCHLAB_PROGRAM.mainnet, platformId: web3.Keypair.generate().publicKey.toBase58(), claimFeeWallet: payer.publicKey.toBase58(),
    globalConfigs: { SOL: config }, stockQuotes: [{ mint: TSLA.mint, configId: config }], feeRate: '10000', creatorFeeRate: '0' };
  const k = new LaunchLabKeeper({ web3, connection: {}, launchlab, network: { key: 'solana-mainnet', mainnet: true }, payer, treasury: web3.Keypair.generate().publicKey,
    index: { db, firstSeen: () => null }, now: () => 1_800_000_000, priceUsd: async () => 100 });
  const q = k.quote('TSLAon');
  assert.equal(q.minClaim, 5_000_000n); assert.equal(q.minCreator, 1_000_000n);
  const creator = web3.Keypair.generate().publicKey, ll = createLaunchLab(web3, { cluster: 'mainnet' });
  const [open, send] = k.pay(q, creator.toBase58(), 2_000_000n);
  assert.ok(open.keys.at(-1).pubkey.equals(T22), 'the creator\'s account is a Token-2022 one');
  assert.ok(send.programId.equals(T22)); assert.equal(send.data[0], 12); assert.equal(send.data.at(-1), 9);
  assert.ok(send.keys[2].pubkey.equals(ll.ata(creator, TSLA.mint, T22)));
  const claim = k.claimInstructions(q);
  assert.ok(claim[0].keys.at(-1).pubkey.equals(T22));
  assert.ok(claim[1].keys.some(x => x.pubkey.equals(T22)), 'the sweep names Token-2022');
  assert.ok(claim[1].keys.some(x => x.pubkey.equals(ll.ata(payer.publicKey, TSLA.mint, T22))));
  assert.equal(claim.length, 2, 'nothing to unwrap');
  const fresh = k.summary({ solanaStocks: { [TSLA.mint]: { status: 'fresh', usd: 420 } } });
  assert.deepEqual(fresh.assets[TSLA.mint], { symbol: 'TSLAon', decimals: 9, usd: 420 });
  assert.equal(k.summary({}).assets[TSLA.mint].usd, null, 'no price, no dollar value');
});

test('Solana stocks are priced by the same stock\'s Ondo feed on BNB Chain, and stock-paired listings carry it', async () => {
  const NOW = 1_800_000_000, QUOTE = '0xf2a06e0000000000000000000000000000000001';
  const sp = new StockPrices({ networks: ['bnb-mainnet'], now: () => NOW, providerFor: () => ({}),
    listFor: key => (key === 'bnb-mainnet' ? { stocks: [{ symbol: 'TSLAon', address: QUOTE, feed: '0xf2A06e0000000000000000000000000000000002', maxAge: 345_600 }] } : { stocks: [] }) });
  assert.deepEqual(sp.solanaStocks(), {}, 'no reading yet: no price');
  sp.read = async () => ({ price: 431.5, updatedAt: NOW - 60, maxAge: 345_600, source: 'TSLAon feed' });
  await sp.refs.refresh([{ network: 'bnb-mainnet', quote: QUOTE }]);
  const p = sp.solanaStocks();
  assert.deepEqual(Object.keys(p), [TSLA.mint]);
  assert.equal(p[TSLA.mint].usd, 431.5); assert.equal(p[TSLA.mint].status, 'fresh');
  const t = sp.decorate('solana-mainnet', { launchlab: true, pair: 'xstock', quoteAddress: TSLA.mint, quoteSymbol: 'TSLAon' });
  assert.deepEqual(t.stock, { provider: 'Ondo', symbol: 'TSLAon', real: true, price: 431.5, updatedAt: NOW - 60, maxAge: 345_600 });
  assert.equal(sp.decorate('solana-mainnet', { launchlab: true, pair: 'xstock', quoteAddress: 'other', quoteSymbol: 'X' }).stock.price, undefined);
});

// The browser wallet on mainnet with a stand-in TSLAon config.
const vectors = JSON.parse(readFileSync(new URL('./fixtures/launchlab-sdk-vectors.json', import.meta.url)));
const bytes = name => Buffer.from(vectors.layouts[name].hex, 'hex');
const PROGRAM = new web3.PublicKey(LAUNCHLAB_PROGRAM.devnet);
const poolBytes = bytes('pool'), poolState = decodePool(poolBytes, b => new web3.PublicKey(b));
const discriminatorIs = (ix, name) => Buffer.from(ix.data.subarray(0, 8)).equals(Buffer.from(IX[name]));
function priceData(usd = 58) {
  const data = Buffer.alloc(133); Buffer.from(DISCRIMINATORS.PriceUpdateV2).copy(data); data[40] = 1;
  Buffer.from(SOL_USD_FEED_ID, 'hex').copy(data, 41);
  const price = BigInt(Math.round(usd * 1e8));
  data.writeBigInt64LE(price, 73); data.writeBigUInt64LE(price / 1000n, 81); data.writeInt32LE(-8, 89);
  data.writeBigInt64LE(BigInt(Math.floor(Date.now() / 1000) - 5), 93);
  return data;
}
function stockWallet({ mint = mintBytes(), stockUsd = 430, held = 2_000_000_000n } = {}) {
  const solConfig = web3.Keypair.generate().publicKey, stockConfig = web3.Keypair.generate().publicKey, me = web3.Keypair.generate().publicKey;
  const record = { programId: LAUNCHLAB_PROGRAM.devnet, platformId: poolState.platformId.toBase58(), globalConfigs: { SOL: solConfig.toBase58() }, stockQuotes: [{ mint: TSLA.mint, configId: stockConfig.toBase58() }] };
  const ll = createLaunchLab(web3, { cluster: 'mainnet', programId: record.programId });
  const owned = (data, owner = PROGRAM) => ({ data, owner, lamports: 1, executable: false });
  const stockPool = Buffer.from(poolBytes); TSLA_KEY.toBuffer().copy(stockPool, 237);
  const stockConfigBytes = Buffer.from(bytes('globalConfig')); stockConfigBytes.writeBigUInt64LE(1n, 75); // no minimum raise, like Raydium's USDC config
  const heldBytes = Buffer.alloc(165); heldBytes.writeBigUInt64LE(held, 64);
  const log = { sent: [] }, w = Object.create(SolanaWallet.prototype);
  Object.assign(w, {
    publicKey: me, address: me.toBase58(), net: { name: 'Solana', key: 'solana-mainnet', cluster: 'mainnet', mainnet: true, launchlab: record, deployment: null }, onProgress: () => {},
    _connection: {
      getMultipleAccountsInfo: async keys => keys.map(k => k.equals(poolState.platformId) ? owned(bytes('platformConfig')) : k.equals(solConfig) ? owned(bytes('globalConfig'))
        : k.equals(stockConfig) ? owned(stockConfigBytes) : k.equals(TSLA_KEY) ? owned(w.mint, T22) : k.equals(ll.pool(poolState.mintA, TSLA_KEY)) ? owned(stockPool) : null),
      getAccountInfo: async k => k.toBase58() === SOL_USD_PRICE_ACCOUNT ? owned(priceData(), new web3.PublicKey(PYTH_RECEIVER)) : k.equals(ll.ata(me, TSLA_KEY, T22)) ? owned(heldBytes, T22) : null,
      getBalance: async () => 5_000_000_000,
    },
    mint,
    sendInstructions: async (instructions, extra = [], message) => { log.sent.push({ instructions, extra, message }); return 'SIG'; },
  });
  globalThis.fetch = async url => ({ ok: true, json: async () => (String(url).includes('solana-stock-prices') && stockUsd
    ? { [TSLA.mint]: { symbol: 'TSLAon', usd: stockUsd, updatedAt: Math.floor(Date.now() / 1000) - 60, maxAge: 345_600, status: 'fresh', source: 'TSLAon Ondo price feed on bnb-mainnet' } } : {}) });
  return { w, log, me, ll, stockConfig };
}

test('a stock pair is offered, traded in TSLAon through Token-2022, and launched on the stock\'s config', async () => {
  const { w, log, me, ll, stockConfig } = stockWallet();
  try {
    const s = await launchlabSetup(w, web3);
    const q = s.quotes.find(x => x.symbol === 'TSLAon');
    assert.deepEqual(q.problems, []); assert.equal(q.usd, 430); assert.equal(quoteUsdOf(q, 58), 430);
    await w.launchlabTiers();
    const stock = w.pairOptions('lowcap').xstock.assets[0];
    assert.equal(stock.id, 'launchlab-tslaon'); assert.equal(stock.decimals, 9); assert.equal(stock.address, TSLA.mint); assert.equal(stock.feeSymbol, 'SOL');
    const curve = elpidaCurve('lowcap', { quoteUsd: 430, quoteDecimals: 9, migrateFee: s.quotes[1].config.migrateFee });
    assert.equal(w.llTiers[0].byQuote.TSLAon.curve.totalFundRaisingB, curve.totalFundRaisingB, 'the curve is priced in TSLAon at its feed price');

    await w.transact('buy', { token: poolState.mintA.toBase58(), amount: '0.5', slippage: '1', symbol: 'HOPE' });
    const buy = log.sent[0].instructions.find(ix => discriminatorIs(ix, 'buyExactIn'));
    assert.ok(buy.keys[6].pubkey.equals(ll.ata(me, TSLA_KEY, T22)), 'pays from the Token-2022 TSLAon account');
    assert.ok(buy.keys[12].pubkey.equals(T22), 'the quote token program is Token-2022');
    await w.transact('sell', { token: poolState.mintA.toBase58(), amount: '1000', slippage: '1' });
    const sell = log.sent[1].instructions;
    assert.ok(sell[1].keys.at(-1).pubkey.equals(T22), 'proceeds land in a Token-2022 account');
    assert.ok(sell.find(ix => discriminatorIs(ix, 'sellExactIn')).keys[12].pubkey.equals(T22));

    w.publishLaunchMetadata = async () => ({ uri: 'ipfs://bafyexample', storage: 'public-ipfs' });
    await w.transact('launch', { model: 'launchlab', tier: 'lowcap', pair: 'xstock', quoteAsset: TSLA.mint, name: 'Hope Coin', symbol: 'HOPE', firstBuy: '0.2' });
    const sent = log.sent.at(-1), init = sent.instructions.find(ix => discriminatorIs(ix, 'initializeV2'));
    assert.ok(init.keys[2].pubkey.equals(stockConfig), 'the stock\'s LaunchLab config');
    assert.ok(init.keys[7].pubkey.equals(TSLA_KEY), 'TSLAon is the quote');
    assert.ok(init.keys.some(k => k.pubkey.equals(T22)));
    assert.ok(sent.instructions.find(ix => discriminatorIs(ix, 'buyExactIn')).keys[12].pubkey.equals(T22));
    assert.match(sent.message, /TSLAon pair/);

    // Ondo pauses TSLAon: trades and launches stop before anything is signed.
    w.mint = mintBytes(); w.mint[PAUSED_AT] = 1;
    await assert.rejects(w.transact('buy', { token: poolState.mintA.toBase58(), amount: '0.5', slippage: '1' }), /TSLAon pairs are paused: Ondo has paused transfers/);
    await assert.rejects(w.transact('launch', { model: 'launchlab', tier: 'lowcap', pair: 'xstock', quoteAsset: TSLA.mint, name: 'Hope Coin', symbol: 'HOPE', firstBuy: '0' }), /paused/);
    assert.equal(log.sent.length, 3);
    await w.launchlabTiers();
    assert.match(w.pairOptions('lowcap').xstock.unavailable, /Ondo has paused transfers/);
  } finally { delete globalThis.fetch; }
});

test('without a fresh stock price the stock pair stays off; without a Raydium config it says so', async () => {
  const { w } = stockWallet({ stockUsd: 0 });
  try {
    await launchlabSetup(w, web3);
    await w.launchlabTiers();
    const group = w.pairOptions('lowcap').xstock;
    assert.equal(group.assets.length, 0);
    assert.match(group.unavailable, /no fresh price/);
    await assert.rejects(w.transact('launch', { model: 'launchlab', tier: 'lowcap', pair: 'xstock', quoteAsset: 'NOPE', name: 'Hope Coin', symbol: 'HOPE', firstBuy: '0' }), /stock pair is not available/);
  } finally { delete globalThis.fetch; }
  const { w: plain } = stockWallet();
  plain.net.launchlab = { ...plain.net.launchlab, stockQuotes: [] };
  try {
    await launchlabSetup(plain, web3);
    await plain.launchlabTiers();
    assert.match(plain.pairOptions('lowcap').xstock.unavailable, /waiting on Raydium/);
  } finally { delete globalThis.fetch; }
});

test('the platform script checks stocks on mainnet only, before reading anything', () => {
  const script = new URL('../scripts/launchlab-platform.mjs', import.meta.url).pathname;
  let out = '';
  try { execFileSync(process.execPath, [script, 'stocks', '--cluster', 'devnet', '--rpc', 'https://127.0.0.1:9'], { encoding: 'utf8', stdio: 'pipe' }); } catch (e) { out = `${e.stdout}${e.stderr}`; }
  assert.match(out, /Ondo stocks are on mainnet only/);
});
