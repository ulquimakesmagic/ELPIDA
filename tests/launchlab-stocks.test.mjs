// Tokenized stock pairs on Solana (16 December 2026): Ondo's Token-2022 stocks as LaunchLab quotes. Raydium has not
// made a LaunchLab config for any of them yet, so these tests use a stand-in config; the mint is TSLAon's real mainnet
// account (tests/fixtures/tslaon-solana-mint.b64, read 16 December 2026).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
const require = createRequire(import.meta.url);
import * as web3 from '@solana/web3.js';
import { DatabaseSync } from 'node:sqlite';
import './helpers/browser-modules.mjs';
import { stockMintCheck, mintExtensions, reviewedStockQuotes, stockConfigCandidates, stockMetadata, ondoInTokenList, pythFeedFor, ondoTicker, ONDO_MINT_AUTHORITY, EXT } from '../packages/solana/stock-quotes.mjs';
import { createLaunchLab, launchlabQuotes, decodePool, IX, LAUNCHLAB_PROGRAM, WSOL_MINT, TOKEN_2022_PROGRAM, TOKEN_PROGRAM, elpidaCurve } from '../packages/solana/launchlab.mjs';
import { DISCRIMINATORS, SOL_USD_FEED_ID, SOL_USD_PRICE_ACCOUNT, PYTH_RECEIVER } from '../packages/solana/client.mjs';
import { LaunchLabKeeper } from '../apps/api/launchlab-keeper.mjs';
import { launchlabTables } from '../packages/indexer/launchlab-sync.mjs';
import { StockPrices } from '../apps/api/stock-prices.mjs';
import { SolanaStockPrices, STOCK_MAX_AGE, MAX_GAP_BPS, MIN_LIQUIDITY_USD } from '../apps/api/solana-stock-prices.mjs';

globalThis.solanaWeb3 = web3;
const { SolanaWallet } = await import('../apps/web/solana-wallet.mjs');
const { launchlabSetup, quoteUsdOf } = await import('../apps/web/launchlab-wallet.mjs');

const TSLA = { symbol: 'TSLAon', name: 'Tesla (Ondo Tokenized)', mint: 'KeGv7bsfR4MheC1CkmnAVceoApjrkvBhHYjWb67ondo', decimals: 9 }, TSLA_KEY = new web3.PublicKey(TSLA.mint), T22 = new web3.PublicKey(TOKEN_2022_PROGRAM);
const mintBytes = () => Buffer.from(readFileSync(new URL('./fixtures/tslaon-solana-mint.b64', import.meta.url), 'utf8'), 'base64');
// TSLAon's extensions, in account order: scaledUiAmount, metadataPointer, pausable, defaultAccountState,
// confidentialTransferMint, transferHook, tokenMetadata. Offsets of the values used below.
const PAUSED_AT = 298 + 32, STATE_AT = 335, HOOK_PROGRAM_AT = 409 + 32, PAUSABLE_TYPE_AT = 294;

test('TSLAon\'s real mainnet mint passes the stock check', () => {
  const data = mintBytes();
  assert.deepEqual([...mintExtensions(data).keys()], [EXT.scaledUiAmount, EXT.metadataPointer, EXT.pausable, EXT.defaultAccountState, EXT.confidentialTransferMint, EXT.transferHook, EXT.tokenMetadata]);
  assert.deepEqual(stockMintCheck(data, TOKEN_2022_PROGRAM), { problems: [], multiplier: 1 });
  assert.equal(data[44], TSLA.decimals);
  assert.deepEqual(stockMetadata(data), { name: 'Tesla (Ondo Tokenized)', symbol: 'TSLAon' });
  assert.ok(new web3.PublicKey(data.subarray(4, 36)).equals(new web3.PublicKey(ONDO_MINT_AUTHORITY)), 'Ondo\'s mint authority');
});

test('a mint that is not Ondo\'s is refused, whatever the record says', () => {
  const d = mintBytes(); d[10] ^= 1;
  assert.deepEqual(stockMintCheck(d, TOKEN_2022_PROGRAM).problems, ['not minted by Ondo']);
  const e = mintBytes(); e[0] = 0;
  assert.deepEqual(stockMintCheck(e, TOKEN_2022_PROGRAM).problems, ['not minted by Ondo'], 'no mint authority');
  const f = mintBytes(); f[44] = 6;
  assert.deepEqual(stockMintCheck(f, TOKEN_2022_PROGRAM).problems, ['6 decimals, not 9']);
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
  const plain = Buffer.alloc(82); mintBytes().copy(plain, 0, 0, 82);
  assert.deepEqual(stockMintCheck(plain).problems, [], 'a plain Ondo-shaped mint has no extension to refuse');
});

test('a scheduled share multiplier applies from its time', () => {
  const d = mintBytes(), at = 170; // the scaled-UI value: authority, multiplier, new time, new multiplier
  d.writeDoubleLE(1.5, at + 48); d.writeBigInt64LE(1n, at + 40);
  assert.equal(stockMintCheck(d, TOKEN_2022_PROGRAM).multiplier, 1.5);
  d.writeBigInt64LE(BigInt(Math.floor(Date.now() / 1000) + 86_400), at + 40);
  assert.equal(stockMintCheck(d, TOKEN_2022_PROGRAM).multiplier, 1, 'not yet');
});

test('stock quotes come from well-formed Ondo record entries, on mainnet, as Token-2022', () => {
  const config = web3.Keypair.generate().publicKey.toBase58(), other = web3.Keypair.generate().publicKey.toBase58();
  const entries = [{ mint: TSLA.mint, configId: config, symbol: 'TSLAon', name: 'Tesla (Ondo Tokenized)' }, { mint: other, configId: config, symbol: 'FAKEon' },
    { mint: TSLA.mint, configId: config, symbol: 'TSLAon' }, { mint: 'gEGtLTPNQ7jcg25zTetkbmF7teoDLcrfTnQfmn2ondo', configId: config, symbol: 'NVDA' }, { mint: '123mYEnRLM2LLYsJW3K6oyYh8uP1fngj732iG638ondo', symbol: 'AAPLon' }];
  assert.deepEqual(reviewedStockQuotes(entries), [{ mint: TSLA.mint, configId: config, symbol: 'TSLAon', name: 'Tesla (Ondo Tokenized)' }], 'Ondo mint, symbol and config; no duplicates');
  assert.deepEqual(reviewedStockQuotes(null), []);
  const rec = { globalConfigs: { SOL: config }, stockQuotes: entries };
  const quotes = launchlabQuotes(rec, 'mainnet');
  assert.deepEqual(quotes.map(q => [q.symbol, q.pair, q.decimals, q.tokenProgram]), [['SOL', 'native', 9, TOKEN_PROGRAM], ['TSLAon', 'xstock', 9, TOKEN_2022_PROGRAM]]);
  assert.deepEqual(quotes[1].stock, { provider: 'Ondo', name: 'Tesla (Ondo Tokenized)' });
  assert.deepEqual(launchlabQuotes(rec, 'devnet').map(q => q.symbol), ['SOL'], 'Ondo stocks exist on mainnet only');
});

test('Ondo stocks are found in Jupiter\'s list and matched to Pyth\'s equity feeds', () => {
  const T22s = TOKEN_2022_PROGRAM;
  assert.deepEqual(ondoInTokenList([{ id: TSLA.mint, tokenProgram: T22s }, { id: TSLA.mint, tokenProgram: TOKEN_PROGRAM }, { id: WSOL_MINT, tokenProgram: T22s }, null]), [TSLA.mint]);
  assert.equal(ondoTicker('TSLAon'), 'TSLA');
  const feeds = new Map([['EQUITY.US.TSLA/USD', '0x01'], ['EQUITY.US.BRK-B/USD', '0x02']]);
  assert.equal(pythFeedFor('TSLAon', feeds), '0x01');
  assert.equal(pythFeedFor('BRK.Bon', feeds), '0x02', 'class shares as Pyth writes them');
  assert.equal(pythFeedFor('ZZZon', feeds), null);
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
    globalConfigs: { SOL: config }, stockQuotes: [{ mint: TSLA.mint, configId: config, symbol: 'TSLAon', name: TSLA.name }], feeRate: '10000', creatorFeeRate: '0' };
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

test('Solana stocks are priced by Jupiter\'s last swap price, or the EVM feed, and stock-paired listings carry it', async () => {
  const NOW = Math.floor(Date.now() / 1000), SLOT = 400_000_000;
  const NVDA = { mint: 'gEGtLTPNQ7jcg25zTetkbmF7teoDLcrfTnQfmn2ondo', symbol: 'NVDAon' }, ZZZ = { mint: '123mYEnRLM2LLYsJW3K6oyYh8uP1fngj732iG638ondo', symbol: 'ZZZon' };
  const GAP = { mint: web3.Keypair.generate().publicKey.toBase58(), symbol: 'GAPon' }, OLD = { mint: web3.Keypair.generate().publicKey.toBase58(), symbol: 'OLDon' };
  const tsla = mintBytes(); tsla.writeDoubleLE(1.25, 170 + 32); tsla.writeDoubleLE(1.25, 170 + 48); // a 1.25 multiplier (current and scheduled)
  const notOndo = mintBytes(); notOndo[10] ^= 1;
  const accounts = new Map([[TSLA.mint, tsla], [NVDA.mint, mintBytes()], [ZZZ.mint, mintBytes()], [GAP.mint, mintBytes()], [OLD.mint, mintBytes()]]);
  const connection = { getSlot: async () => SLOT, getMultipleAccountsInfo: async keys => keys.map(k => (accounts.has(k.toBase58()) ? { data: accounts.get(k.toBase58()), owner: T22 } : null)) };
  const asked = [];
  const fetchImpl = async (url, init) => {
    asked.push({ url: String(url), key: init?.headers?.['x-api-key'] });
    return { ok: true, status: 200, json: async () => ({
      [TSLA.mint]: { usdPrice: 500, blockId: SLOT - 75, decimals: 9, liquidity: 2_400_000, priceChange24h: 1.2 },
      [NVDA.mint]: { usdPrice: 190, blockId: SLOT - 10, decimals: 9, liquidity: 4_000 }, // too thin to trust
      [GAP.mint]: { usdPrice: 130, blockId: SLOT - 5, decimals: 9, liquidity: 900_000 },
      [OLD.mint]: { usdPrice: 50, blockId: SLOT - Math.ceil((STOCK_MAX_AGE + 3_600) / 0.4), decimals: 9, liquidity: 900_000 },
    }) };
  };
  const evmFeed = symbol => (symbol === 'ZZZon' ? { usd: 12, updatedAt: NOW - 100, maxAge: 345_600, source: 'ZZZon Ondo price feed on bnb-mainnet' }
    : symbol === 'GAPon' ? { usd: 100, updatedAt: NOW - 50, maxAge: 345_600, source: 'GAPon Ondo price feed on bnb-mainnet' } : null);
  const sp = new SolanaStockPrices({ entries: () => [{ ...TSLA }, NVDA, ZZZ, GAP, OLD], connection, web3, fetchImpl, jupiterKey: 'jup-key-123', evm: evmFeed, now: () => NOW });
  assert.equal(await sp.refresh(), 4);
  assert.equal(asked.length, 1, 'one Price API call for every stock');
  assert.equal(asked[0].key, 'jup-key-123');
  assert.match(asked[0].url, /^https:\/\/api\.jup\.ag\/price\/v3\?ids=/);
  const p = sp.snapshot();
  assert.equal(p[TSLA.mint].usd, 500, 'Jupiter prices the token as it trades');
  assert.equal(p[TSLA.mint].updatedAt, NOW - 30, '75 slots behind is about 30 seconds');
  assert.equal(p[TSLA.mint].status, 'fresh'); assert.equal(p[TSLA.mint].maxAge, STOCK_MAX_AGE);
  assert.match(p[TSLA.mint].source, /Jupiter last swap price, 2,400,000 USD liquidity/);
  assert.equal(p[NVDA.mint], undefined, `under ${MIN_LIQUIDITY_USD} USD of liquidity a last swap is not used, and NVDAon has no EVM fallback here`);
  assert.equal(p[ZZZ.mint].usd, 12, 'Jupiter has no price: the EVM Ondo feed');
  assert.equal(p[GAP.mint].usd, 100, `more than ${MAX_GAP_BPS / 100}% from Ondo's own reading: Ondo's is used`);
  assert.equal(p[OLD.mint].status, 'stale', 'a last swap older than four days is stale');
  const t = sp.decorate({ launchlab: true, pair: 'xstock', quoteAddress: TSLA.mint, quoteSymbol: 'TSLAon' });
  assert.deepEqual(t.stock, { provider: 'Ondo', symbol: 'TSLAon', real: true, price: 500, updatedAt: NOW - 30, maxAge: STOCK_MAX_AGE });
  assert.equal(sp.decorate({ launchlab: true, pair: 'native' }).stock, undefined);
  const old = new SolanaStockPrices({ entries: () => [TSLA], now: () => NOW + STOCK_MAX_AGE + 60 });
  old.values = sp.values;
  assert.equal(old.snapshot()[TSLA.mint].status, 'stale');
  assert.deepEqual(new SolanaStockPrices().snapshot(), {});
  assert.equal(await new SolanaStockPrices({ entries: () => [TSLA] }).refresh(), 0, 'no connection, nothing read');
  // Without a Jupiter key only the EVM fallback is used, and a mint that is not Ondo's gets no price at all.
  accounts.set(ZZZ.mint, notOndo);
  const keyless = new SolanaStockPrices({ entries: () => [{ ...TSLA }, ZZZ], connection, web3, fetchImpl, evm: evmFeed, now: () => NOW });
  assert.equal(await keyless.refresh(), 0); assert.equal(asked.length, 1, 'no call without a key');
  // A failed Price API call is logged; the stocks with an EVM feed keep a price.
  accounts.set(ZZZ.mint, mintBytes());
  const logs = [];
  const down = new SolanaStockPrices({ entries: () => [ZZZ], connection, web3, jupiterKey: 'jup-key-123', fetchImpl: async () => ({ ok: false, status: 503, json: async () => ({}) }), evm: evmFeed, now: () => NOW, log: e => logs.push(e) });
  assert.equal(await down.refresh(), 1);
  assert.deepEqual(logs, [{ event: 'solana_stock_jupiter_failed', error: 'Jupiter prices: HTTP 503' }]);

  // The EVM fallback: the freshest reading of the symbol on a network we read.
  const QUOTE = '0xf2a06e0000000000000000000000000000000001';
  const evm = new StockPrices({ networks: ['bnb-mainnet'], now: () => NOW, providerFor: () => ({}),
    listFor: () => ({ stocks: [{ symbol: 'TSLAon', address: QUOTE, feed: '0xf2A06e0000000000000000000000000000000002', maxAge: 345_600 }] }) });
  assert.equal(evm.bySymbol('TSLAon'), null);
  evm.read = async () => ({ price: 431.5, updatedAt: NOW - 60, maxAge: 345_600, source: 'TSLAon feed' });
  await evm.refs.refresh([{ network: 'bnb-mainnet', quote: QUOTE }]);
  assert.deepEqual(evm.bySymbol('tslaon'), { usd: 431.5, updatedAt: NOW - 60, maxAge: 345_600, source: 'TSLAon Ondo price feed on bnb-mainnet' });
  assert.equal(evm.bySymbol('NVDAon'), null);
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
  const record = { programId: LAUNCHLAB_PROGRAM.devnet, platformId: poolState.platformId.toBase58(), globalConfigs: { SOL: solConfig.toBase58() }, stockQuotes: [{ mint: TSLA.mint, configId: stockConfig.toBase58(), symbol: 'TSLAon', name: TSLA.name }] };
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
  const { mkdtempSync, writeFileSync } = require('node:fs'), dir = mkdtempSync(join(tmpdir(), 'll-stocks-')), file = join(dir, 'list.json');
  writeFileSync(file, JSON.stringify([{ id: WSOL_MINT, tokenProgram: TOKEN_PROGRAM }]));
  const empty = execFileSync(process.execPath, [script, 'stocks', '--cluster', 'mainnet', '--rpc', 'https://127.0.0.1:9', '--list', file], { encoding: 'utf8', stdio: 'pipe' });
  assert.match(empty, /0 Ondo stocks/); assert.match(empty, /stock pairs stay off/);
});

test('Ondo, 17 December 2026: a Solana stock is priced as on EVM; Jupiter\'s price more than 2% off Ondo\'s own reading gives way to it', async () => {
  const NOW = Math.floor(Date.now() / 1000), SLOT = 400_000_000;
  const connection = { getSlot: async () => SLOT, getMultipleAccountsInfo: async keys => keys.map(() => ({ data: mintBytes(), owner: T22 })) };
  const fetchImpl = async () => ({ ok: true, status: 200, json: async () => ({ [TSLA.mint]: { usdPrice: 500, blockId: SLOT - 75, decimals: 9, liquidity: 2_400_000 } }) });
  const logs = [];
  const priced = async ondo => {
    const sp = new SolanaStockPrices({ entries: () => [{ ...TSLA }], connection, web3, fetchImpl, jupiterKey: 'jup-key-123', log: e => logs.push(e), now: () => NOW,
      evm: () => (ondo ? { usd: ondo, updatedAt: NOW - 60, maxAge: 345_600, source: 'TSLAon Ondo price feed on bnb-mainnet' } : null) });
    await sp.refresh();
    return sp.snapshot()[TSLA.mint];
  };
  assert.equal(MAX_GAP_BPS, 200);
  assert.equal((await priced(505)).usd, 500, '1% apart: Jupiter\'s price, the fresher reading');
  assert.equal(logs.length, 0);
  const off = await priced(450);
  assert.equal(off.usd, 450, '11% apart: Ondo\'s own reading');
  assert.match(off.source, /Ondo price feed/);
  assert.deepEqual(logs.map(e => e.event), ['solana_stock_price_gap']);
  assert.equal((await priced(null)).usd, 500, 'no EVM reading: Jupiter\'s price');
});

test('xStocks are priced by Jupiter too, checked against Backed\'s recorded mint authority, with no EVM fallback (18 December 2026)', async () => {
  const NOW = Math.floor(Date.now() / 1000), SLOT = 400_000_000, BACKED = '7pt9tkctJPK7PPNQJ77GKg8ZffSF6QxoMiCFYHxrtaCj';
  const AAPLX = { mint: 'XsbEhLAtcf6HdfpFZ5xEMdqW8nfAvcsP5bdudRLJzJp', configId: '9RkoV181ksAPNnZmGMyici4MgswhewW2hqvhkVd4DoHi', symbol: 'AAPLx', name: 'Apple xStock', provider: 'xStocks', mintAuthority: BACKED, decimals: 8 };
  // A Token-2022 mint with Backed's authority, 8 decimals and a permanent delegate.
  const xMint = (authority = BACKED) => {
    const b = Buffer.alloc(166 + 4 + 32); b[0] = 1; Buffer.from(new web3.PublicKey(authority).toBytes()).copy(b, 4); b[44] = 8; b[45] = 1; b[165] = 1;
    b.writeUInt16LE(12, 166); b.writeUInt16LE(32, 168); Buffer.from(new web3.PublicKey(BACKED).toBytes()).copy(b, 170); return b;
  };
  let data = xMint();
  const connection = { getSlot: async () => SLOT, getMultipleAccountsInfo: async keys => keys.map(() => ({ data, owner: T22 })) };
  const fetchImpl = async () => ({ ok: true, status: 200, json: async () => ({ [AAPLX.mint]: { usdPrice: 271.4, blockId: SLOT - 150, decimals: 8, liquidity: 1_900_000 } }) });
  let asked = 0;
  const sp = new SolanaStockPrices({ entries: () => [AAPLX], connection, web3, fetchImpl, jupiterKey: 'jup-key-123', now: () => NOW, evm: () => { asked++; return { usd: 1, updatedAt: NOW, maxAge: 345_600 }; } });
  assert.equal(await sp.refresh(), 1);
  assert.deepEqual({ ...sp.snapshot()[AAPLX.mint], source: undefined }, { symbol: 'AAPLx', usd: 271.4, updatedAt: NOW - 60, maxAge: STOCK_MAX_AGE, status: 'fresh', source: undefined });
  assert.equal(asked, 0, 'Ondo\'s EVM feeds are for Ondo\'s tokens only');
  assert.deepEqual(sp.decorate({ launchlab: true, pair: 'xstock', quoteAddress: AAPLX.mint, quoteSymbol: 'AAPLx' }).stock, { provider: 'xStocks', symbol: 'AAPLx', real: true, price: 271.4, updatedAt: NOW - 60, maxAge: STOCK_MAX_AGE });
  data = xMint(TSLA.mint.slice(0, 43));
  const other = new SolanaStockPrices({ entries: () => [AAPLX], connection, web3, fetchImpl, jupiterKey: 'jup-key-123', now: () => NOW });
  assert.equal(await other.refresh(), 0, 'a mint Backed did not mint gets no price');
});

test('xStocks in a Jupiter list are found for the platform script (18 December 2026)', async () => {
  const { xStocksInTokenList } = await import('../packages/solana/stock-quotes.mjs');
  const T22 = 'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb';
  const list = [
    { id: 'XsDoVfqeBukxuZHWhdvWHBhgEHjGNst4MLodqsJHzoB', symbol: 'TSLAx', tokenProgram: T22 },
    { id: 'XsDoVfqeBukxuZHWhdvWHBhgEHjGNst4MLodqsJHzoB', symbol: 'TSLA', tokenProgram: T22 },
    { id: 'KeGv7bsfR4MheC1CkmnAVceoApjrkvBhHYjWb67ondo', symbol: 'TSLAon', tokenProgram: T22 },
    { id: 'XsAbc1111111111111111111111111111111111111', symbol: 'SPYx', tokenProgram: 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA' },
  ];
  assert.deepEqual(xStocksInTokenList(list), [{ mint: 'XsDoVfqeBukxuZHWhdvWHBhgEHjGNst4MLodqsJHzoB', symbol: 'TSLAx', name: 'TSLAx' }]);
});

test('xStocks as LaunchLab quotes (Malik, 18 December 2026): recorded authority and decimals, permanent delegate allowed', async () => {
  const { issuerOf, stockTicker, mintAuthorityOf } = await import('../packages/solana/stock-quotes.mjs');
  const XAUTH = '9foMHsSDq7nMg4WPusSz9eY7tyxyukqborA8GyU5cUxD', config = 'G95xxie3XbkCqtE39GgQ9Ggc7xBC8Uceve7HFDEFApkc';
  const x = { mint: 'XsDoVfqeBukxuZHWhdvWHBhgEHjGNst4MLodqsJHzoB', configId: config, symbol: 'TSLAx', name: 'Tesla xStock', provider: 'xStocks', mintAuthority: XAUTH, decimals: 8 };
  assert.deepEqual(reviewedStockQuotes([x]), [x]);
  assert.deepEqual(reviewedStockQuotes([{ ...x, mintAuthority: undefined }]), [], 'no recorded authority, no quote');
  assert.deepEqual(reviewedStockQuotes([{ ...x, provider: undefined }]), [], 'an Xs mint is not taken for an Ondo stock');
  const quotes = launchlabQuotes({ globalConfigs: { SOL: config }, stockQuotes: [x] }, 'mainnet');
  const q = quotes.find(v => v.symbol === 'TSLAx');
  assert.equal(q.decimals, 8); assert.equal(q.stock.provider, 'xStocks'); assert.deepEqual(q.issuer, { provider: 'xStocks', authority: XAUTH, decimals: 8, permanentDelegate: true });
  assert.deepEqual(issuerOf({ symbol: 'TSLAon' }).provider, 'Ondo');
  // The issuer's authority and decimals are what the check compares (TSLAon's real mint stands in for the bytes).
  const data = mintBytes();
  assert.deepEqual(mintAuthorityOf(data), { authority: ONDO_MINT_AUTHORITY, decimals: 9 });
  assert.deepEqual(stockMintCheck(data, TOKEN_2022_PROGRAM, undefined, { provider: 'xStocks', authority: ONDO_MINT_AUTHORITY, decimals: 9, permanentDelegate: true }).problems, []);
  assert.deepEqual(stockMintCheck(data, TOKEN_2022_PROGRAM, undefined, { provider: 'xStocks', authority: config, decimals: 8, permanentDelegate: true }).problems, ['not minted by xStocks', '9 decimals, not 8']);
  assert.equal(stockTicker('BRK.Bx', 'xStocks'), 'BRK.B'); assert.equal(stockTicker('TSLAon'), 'TSLA');
  const feeds = new Map([['EQUITY.US.TSLA/USD', 'aa']]);
  assert.equal(pythFeedFor('TSLAx', feeds, 'xStocks'), 'aa');
});

// Paying or receiving SOL on a stock pair (Malik, 19 December 2026): Jupiter swaps SOL and the stock, then the curve trades.
function jupiterRoute(w, held) {
  const calls = [];
  const store = new Map();
  globalThis.localStorage = { getItem: k => store.get(k) ?? null, setItem: (k, v) => store.set(k, String(v)), removeItem: k => store.delete(k) };
  w.config = { csrf: 'csrf-1' };
  w.signVersioned = async (tx, check) => { calls.push({ signed: tx, checked: typeof check === 'function' }); return 'SIGNED'; };
  globalThis.fetch = async (url, init = {}) => {
    const u = new URL(String(url), 'http://x');
    calls.push({ path: u.pathname, query: Object.fromEntries(u.searchParams), method: init.method ?? 'GET', headers: init.headers });
    if (u.pathname === '/api/public/solana-swap/order') {
      const toStock = u.searchParams.get('outputMint') === TSLA.mint, amount = u.searchParams.get('amount');
      const out = toStock ? 2_000_000_000n : 900_000_000n; // 2 TSLAon for the SOL in; 0.9 SOL for the stock in
      return { ok: true, json: async () => ({ inAmount: amount, outAmount: String(out), otherAmountThreshold: String(out * 99n / 100n), ...(u.searchParams.get('taker') ? { transaction: 'AQID', requestId: 'req-12345678' } : {}) }) };
    }
    if (u.pathname === '/api/solana-swap/execute') { held.value += 1_990_000_000n; return { ok: true, json: async () => ({ status: 'Success', signature: '5'.repeat(88) }) }; }
    if (u.pathname.includes('solana-stock-prices')) return { ok: true, json: async () => ({ [TSLA.mint]: { symbol: 'TSLAon', usd: 430, updatedAt: Math.floor(Date.now() / 1000) - 60, maxAge: 345_600, status: 'fresh', source: 'test' } }) };
    return { ok: false, status: 404, json: async () => ({}) };
  };
  return calls;
}
function withHeld(w, me, ll) {
  const held = { value: 0n }, base = w._connection.getAccountInfo;
  w._connection.getAccountInfo = async k => {
    if (k.equals(ll.ata(me, TSLA_KEY, T22))) { const b = Buffer.alloc(165); b.writeBigUInt64LE(held.value, 64); return { data: b, owner: T22, lamports: 1, executable: false }; }
    return base(k);
  };
  return held;
}

test('a stock-paired token can be bought with SOL and sold for SOL: Jupiter swaps the SOL leg, the curve trades the stock', async () => {
  const { w, log, me, ll } = stockWallet();
  const held = withHeld(w, me, ll), calls = jupiterRoute(w, held), token = poolState.mintA.toBase58();
  try {
    const q = await w.getNativePairTradeQuote({ token, side: 'buy', amount: '1' });
    assert.equal(q.twoStep, true); assert.equal(q.via, 'Jupiter'); assert.equal(q.pairSymbol, 'TSLAon');
    assert.equal(q.lamports, '1000000000'); assert.equal(q.pairAmount, '1980000000', 'the curve quote uses Jupiter\'s slippage floor');
    assert.ok(Number(q.output) > 0);
    const order = calls.find(c => c.path === '/api/public/solana-swap/order');
    assert.deepEqual([order.query.inputMint, order.query.outputMint, order.query.amount, order.query.slippageBps, order.query.taker], ['So11111111111111111111111111111111111111112', TSLA.mint, '1000000000', '100', undefined]);

    const bought = await w.transact('trade-native-pair', { ...q, symbol: 'HOPE' });
    assert.match(bought.message, /Bought HOPE with SOL, through TSLAon/);
    assert.ok(calls.some(c => c.path === '/api/public/solana-swap/order' && c.query.taker === w.address), 'the swap is built for the wallet');
    assert.ok(calls.some(c => c.checked), 'the page checks the Jupiter transaction before the wallet signs');
    const exec = calls.find(c => c.path === '/api/solana-swap/execute');
    assert.equal(exec.method, 'POST'); assert.equal(exec.headers['X-Elpida-Token'], 'csrf-1');
    const buy = log.sent.at(-1).instructions.find(ix => discriminatorIs(ix, 'buyExactIn'));
    assert.equal(buy.data.readBigUInt64LE(8), 1_990_000_000n, 'the curve buy spends exactly the TSLAon the swap delivered');

    // Selling: the curve pays TSLAon, then Jupiter swaps exactly that into SOL.
    const sq = await w.getNativePairTradeQuote({ token, side: 'sell', amount: '1000' });
    assert.equal(sq.twoStep, true); assert.equal(sq.output, '0.9');
    const sendInstructions = w.sendInstructions;
    w.sendInstructions = async (ixs, extra, message) => { if (ixs.some(ix => discriminatorIs(ix, 'sellExactIn'))) held.value += 5_000_000n; return sendInstructions(ixs, extra, message); };
    const before = calls.length;
    const sold = await w.transact('trade-native-pair', { ...sq, symbol: 'HOPE' });
    assert.match(sold.message, /Sold HOPE for SOL, through TSLAon/);
    const swapBack = calls.slice(before).find(c => c.path === '/api/public/solana-swap/order' && c.query.taker);
    assert.deepEqual([swapBack.query.inputMint, swapBack.query.amount], [TSLA.mint, '5000000']);

    // A stale quote is refused before anything is signed.
    await assert.rejects(w.transact('trade-native-pair', { ...q, quotedAt: Date.now() - 120_000 }), /Quote expired/);
  } finally { delete globalThis.fetch; delete globalThis.localStorage; }
});

test('a stock launch\'s first buy can be paid in SOL: converted through Jupiter first, reused if the launch stops', async () => {
  const { w, log, me, ll } = stockWallet();
  const held = withHeld(w, me, ll), calls = jupiterRoute(w, held);
  try {
    const preview = await w.firstBuyConversionQuote({ quoteAsset: TSLA.mint, nativeAmount: '1' });
    assert.deepEqual(preview, { output: '2.0', minimum: '1.98', symbol: 'TSLAon', pending: null, via: 'Jupiter' });
    w.publishLaunchMetadata = async () => ({ uri: 'ipfs://bafyexample', storage: 'public-ipfs' });
    // The launch transaction fails once: the converted TSLAon is kept for the next attempt.
    const sendInstructions = w.sendInstructions;
    w.sendInstructions = async () => { throw new Error('User rejected the request.'); };
    const body = { model: 'launchlab', tier: 'lowcap', pair: 'xstock', quoteAsset: TSLA.mint, name: 'Hope Coin', symbol: 'HOPE', firstBuy: '0', firstBuyPayment: 'native', nativeBuy: '1' };
    await assert.rejects(w.transact('launch', body), /rejected/);
    assert.equal(calls.filter(c => c.path === '/api/solana-swap/execute').length, 1);
    assert.equal((await w.firstBuyConversionQuote({ quoteAsset: TSLA.mint, nativeAmount: '1' })).pending, '1.99');
    w.sendInstructions = sendInstructions;
    await w.transact('launch', body);
    assert.equal(calls.filter(c => c.path === '/api/solana-swap/execute').length, 1, 'the second attempt converts nothing new');
    const buy = log.sent.at(-1).instructions.find(ix => discriminatorIs(ix, 'buyExactIn'));
    assert.equal(buy.data.readBigUInt64LE(8), 1_990_000_000n, 'the first buy spends what the conversion delivered');
    assert.equal((await w.firstBuyConversionQuote({ quoteAsset: TSLA.mint, nativeAmount: '1' })).pending, null, 'cleared after the launch');
    // Off mainnet there is no Jupiter.
    w.net = { ...w.net, mainnet: false, name: 'Solana Devnet' };
    await assert.rejects(w.firstBuyConversionQuote({ quoteAsset: TSLA.mint, nativeAmount: '1' }), /Solana mainnet only/);
  } finally { delete globalThis.fetch; delete globalThis.localStorage; }
});
