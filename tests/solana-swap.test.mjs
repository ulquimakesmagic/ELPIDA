// Solana swap (18 December 2026): Jupiter orders through the server, the transaction check before signing, amounts.
import test from 'node:test';
import assert from 'node:assert/strict';
import * as web3 from '@solana/web3.js';
import { readFileSync } from 'node:fs';
import { createSolanaSwap, solanaSwapTokens, SOL_MINT, USDC_MINT } from '../apps/api/solana-swap.mjs';
import { swapTransactionProblems, JUPITER_PROGRAM, fromUnits, toUnitsText, solanaPortion, SOL_RESERVE } from '../apps/web/solana-swap-check.mjs';

const T22 = 'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb';
const TSLA = 'KeGv7bsfR4MheC1CkmnAVceoApjrkvBhHYjWb67ondo', FAKE = 'Fake1111111111111111111111111111111111111ondo';
// TSLAon's real mainnet mint account (tests/fixtures), and a look-alike whose mint authority is not Ondo's.
const ondoMint = () => Buffer.from(readFileSync(new URL('./fixtures/tslaon-solana-mint.b64', import.meta.url), 'utf8'), 'base64');
const lookAlike = () => { const d = ondoMint(); d[10] ^= 1; return d; };
const readMints = async mints => mints.map(m => ({ data: m === FAKE ? lookAlike() : ondoMint(), owner: T22 }));
const verified = [
  { id: TSLA, symbol: 'TSLAon', name: 'Tesla (Ondo Tokenized)', decimals: 9, tokenProgram: T22, icon: 'https://example.com/t.png' },
  { id: FAKE, symbol: 'SPYSHIELDon', name: 'Look-alike', decimals: 9, tokenProgram: T22 },
  { id: 'Bad1111111111111111111111111111111111111ondo', symbol: 'XYZ', name: 'Not a stock', decimals: 9, tokenProgram: T22 },
  { id: 'So1ana11111111111111111111111111111111111ondo', symbol: 'ABCon', name: 'Wrong decimals', decimals: 6, tokenProgram: T22 },
  { id: USDC_MINT, symbol: 'USDC', decimals: 6, tokenProgram: 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA' },
];

test('the Solana swap lists SOL, USDC and only well-formed Ondo stocks', () => {
  const list = solanaSwapTokens(verified, new Set([TSLA]));
  assert.deepEqual(list.map(t => t.symbol), ['SOL', 'USDC', 'TSLAon']);
  assert.equal(list[0].address, SOL_MINT);
  assert.equal(list[2].kind, 'xstock'); assert.equal(list[2].icon, 'https://example.com/t.png');
});

function fakeJupiter(order = {}, execute = {}) {
  const calls = [];
  const fetchImpl = async (url, init = {}) => {
    calls.push({ url: String(url), init });
    const json = String(url).includes('/tokens/v2/') ? verified
      : String(url).includes('/swap/v2/order') ? { inputMint: new URL(url).searchParams.get('inputMint'), outputMint: new URL(url).searchParams.get('outputMint'), inAmount: new URL(url).searchParams.get('amount'), outAmount: '2500000', otherAmountThreshold: '2475000', slippageBps: 100, priceImpact: -0.12, router: 'metis', routePlan: [{ swapInfo: { label: 'Manifest' } }], transaction: new URL(url).searchParams.get('taker') ? 'AQID' : null, requestId: 'req-12345678', ...order }
      : { status: 'Success', signature: '5'.repeat(88), totalOutputAmount: '2500000', ...execute };
    return { ok: !json.code || json.code === 0, status: json.code ? 400 : 200, json: async () => json };
  };
  return { calls, fetchImpl };
}

test('the swap lists only stocks Ondo minted, and none when the mints cannot be read', async () => {
  const s = createSolanaSwap({ fetchImpl: fakeJupiter().fetchImpl, apiKey: 'test-key-123', readMints });
  assert.deepEqual((await s.tokens()).map(t => t.symbol), ['SOL', 'USDC', 'TSLAon']);
  const blind = createSolanaSwap({ fetchImpl: fakeJupiter().fetchImpl, apiKey: 'test-key-123' });
  assert.deepEqual((await blind.tokens()).map(t => t.symbol), ['SOL', 'USDC']);
});

test('without a Jupiter key the Solana swap is off and lists nothing', async () => {
  const s = createSolanaSwap({ fetchImpl: fakeJupiter().fetchImpl });
  assert.equal(s.available, false);
  assert.deepEqual(await s.tokens(), []);
  await assert.rejects(s.order({ inputMint: SOL_MINT, outputMint: TSLA, amount: '1000' }), /not set up/);
});

test('an order goes to Jupiter with the key, Jupiter\'s own router only and version 0', async () => {
  const j = fakeJupiter();
  const s = createSolanaSwap({ fetchImpl: j.fetchImpl, apiKey: 'test-key-123', readMints });
  const q = await s.order({ inputMint: SOL_MINT, outputMint: TSLA, amount: '1000000', slippageBps: 100 });
  assert.equal(q.outAmount, '2500000'); assert.deepEqual(q.route, ['Manifest']); assert.equal(q.transaction, undefined);
  const call = j.calls.find(c => c.url.includes('/swap/v2/order')), p = new URL(call.url).searchParams;
  assert.equal(call.init.headers['x-api-key'], 'test-key-123');
  assert.equal(p.get('excludeRouters'), 'jupiterz,dflow,okx'); assert.equal(p.get('maxSupportedTransactionVersion'), '0'); assert.equal(p.get('taker'), null);
  const signed = await s.order({ inputMint: SOL_MINT, outputMint: TSLA, amount: '1000000', slippageBps: 100, taker: '9foMHsSDq7nMg4WPusSz9eY7tyxyukqborA8GyU5cUxD' });
  assert.equal(signed.transaction, 'AQID'); assert.equal(signed.requestId, 'req-12345678');
});

test('orders refuse unknown assets, odd slippage, another router and a stock Ondo has paused', async () => {
  const s = createSolanaSwap({ fetchImpl: fakeJupiter().fetchImpl, apiKey: 'test-key-123', readMints });
  await assert.rejects(s.order({ inputMint: SOL_MINT, outputMint: 'Bad1111111111111111111111111111111111111ondo', amount: '1' }), /two different assets/);
  await assert.rejects(s.order({ inputMint: SOL_MINT, outputMint: SOL_MINT, amount: '1' }), /two different assets/);
  await assert.rejects(s.order({ inputMint: SOL_MINT, outputMint: USDC_MINT, amount: '1', slippageBps: 5000 }), /slippage/);
  await assert.rejects(s.order({ inputMint: SOL_MINT, outputMint: USDC_MINT, amount: '0' }), /Enter an amount/);
  const other = createSolanaSwap({ fetchImpl: fakeJupiter({ router: 'okx' }).fetchImpl, apiKey: 'test-key-123', readMints });
  await assert.rejects(other.order({ inputMint: SOL_MINT, outputMint: USDC_MINT, amount: '1', taker: '9foMHsSDq7nMg4WPusSz9eY7tyxyukqborA8GyU5cUxD' }), /unavailable/);
  const paused = createSolanaSwap({ fetchImpl: fakeJupiter().fetchImpl, apiKey: 'test-key-123', readMints, readMint: async () => ({ data: new Uint8Array(82), owner: 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA' }) });
  await assert.rejects(paused.order({ inputMint: SOL_MINT, outputMint: TSLA, amount: '1' }), /TSLAon can't be traded right now/);
});

// xStocks (18 December 2026, "Add them to Swap"): the record's xStocks, checked against the recorded mint authority.
const AAPLX = 'XsbEhLAtcf6HdfpFZ5xEMdqW8nfAvcsP5bdudRLJzJp', TSLAX = 'XsDoVfqeBukxuZHWhdvWHBhgEHjGNst4MLodqsJHzoB', GOOGLX = 'XsCPL9dNWBMvFtTmwcCA5v3xWPSMEBCszbQdiLLq6aN';
const BACKED = '7pt9tkctJPK7PPNQJ77GKg8ZffSF6QxoMiCFYHxrtaCj';
const xstockEntry = (mint, symbol) => ({ mint, configId: '9RkoV181ksAPNnZmGMyici4MgswhewW2hqvhkVd4DoHi', symbol, name: `${symbol} xStock`, provider: 'xStocks', mintAuthority: BACKED, decimals: 8 });
const RECORD = [xstockEntry(AAPLX, 'AAPLx'), xstockEntry(TSLAX, 'TSLAx'), xstockEntry(GOOGLX, 'GOOGLx')];
// A Token-2022 mint with Backed's authority, 8 decimals and a permanent delegate; `hook` adds an active transfer hook.
function xstockMint({ authority = BACKED, decimals = 8, hook = false } = {}) {
  const tlv = [[12, new web3.PublicKey(BACKED).toBytes()], ...(hook ? [[14, Buffer.concat([Buffer.alloc(32), Buffer.from(new web3.PublicKey(SOL_MINT).toBytes())])]] : [])];
  const b = Buffer.alloc(166 + tlv.reduce((n, [, d]) => n + 4 + d.length, 0));
  b[0] = 1; Buffer.from(new web3.PublicKey(authority).toBytes()).copy(b, 4); b[44] = decimals; b[45] = 1; b[165] = 1;
  let at = 166;
  for (const [type, d] of tlv) { b.writeUInt16LE(type, at); b.writeUInt16LE(d.length, at + 2); Buffer.from(d).copy(b, at + 4); at += 4 + d.length; }
  return b;
}
const withXstocks = (j, list) => async (url, init) => (String(url).includes('/tokens/v2/') ? { ok: true, status: 200, json: async () => list } : j.fetchImpl(url, init));

test('the Solana swap also lists the xStocks Elpida pairs with, when Jupiter verifies them and Backed minted them', async () => {
  const list = [...verified,
    { id: AAPLX, symbol: 'AAPLx', name: 'Apple xStock', decimals: 8, tokenProgram: T22, icon: 'https://example.com/aapl.png' },
    { id: TSLAX, symbol: 'TSLAx', name: 'Tesla xStock', decimals: 8, tokenProgram: T22 }];
  // GOOGLx is in the record but not in Jupiter's verified list here; TSLAx's mint has another authority.
  const mints = async ms => ms.map(m => m === AAPLX ? { data: xstockMint(), owner: T22 } : m === TSLAX ? { data: xstockMint({ authority: SOL_MINT }), owner: T22 } : m === GOOGLX ? { data: xstockMint(), owner: T22 } : { data: m === FAKE ? lookAlike() : ondoMint(), owner: T22 });
  const s = createSolanaSwap({ fetchImpl: withXstocks(fakeJupiter(), list), apiKey: 'test-key-123', readMints: mints, stocks: () => RECORD });
  const tokens = await s.tokens();
  assert.deepEqual(tokens.map(t => t.symbol), ['SOL', 'USDC', 'AAPLx', 'TSLAon']);
  assert.deepEqual(tokens.find(t => t.symbol === 'AAPLx'), { address: AAPLX, symbol: 'AAPLx', name: 'AAPLx xStock', decimals: 8, kind: 'xstock', provider: 'xStocks', icon: 'https://example.com/aapl.png' });
  assert.equal(tokens.find(t => t.symbol === 'TSLAon').provider, 'Ondo');
  // "Add all to swap": verified xStocks that are not in the record are offered too, checked against Backed's authority.
  const NVDAX = 'Xsc9qvGR1efVDFGLrVsmkzv3qi45LTBjeUKSPmx9qEh';
  const more = [...list, { id: NVDAX, symbol: 'NVDAx', name: 'NVIDIA xStock', decimals: 8, tokenProgram: T22 }];
  const all = createSolanaSwap({ fetchImpl: withXstocks(fakeJupiter(), more), apiKey: 'test-key-123', readMints: async ms => ms.map(m => (m === NVDAX ? { data: xstockMint(), owner: T22 } : null)).map((x, i) => x ?? { data: ms[i] === TSLAX ? xstockMint({ authority: SOL_MINT }) : ms[i] === FAKE ? lookAlike() : ms[i].startsWith('Xs') ? xstockMint() : ondoMint(), owner: T22 }) });
  assert.deepEqual((await all.tokens()).map(t => t.symbol), ['SOL', 'USDC', 'AAPLx', 'NVDAx', 'TSLAon'], 'TSLAx\'s mint has another authority');
  assert.equal((await all.tokens()).find(t => t.symbol === 'NVDAx').provider, 'xStocks');
});

test('an xStock order passes Backed\'s mint check with its permanent delegate, and is refused when a hook is switched on', async () => {
  const list = [...verified, { id: AAPLX, symbol: 'AAPLx', name: 'Apple xStock', decimals: 8, tokenProgram: T22 }];
  const mints = async ms => ms.map(m => ({ data: m === AAPLX ? xstockMint() : m === FAKE ? lookAlike() : ondoMint(), owner: T22 }));
  const ok = createSolanaSwap({ fetchImpl: withXstocks(fakeJupiter(), list), apiKey: 'test-key-123', readMints: mints, stocks: () => RECORD,
    readMint: async m => ({ data: m === AAPLX ? xstockMint() : ondoMint(), owner: T22 }) });
  assert.equal((await ok.order({ inputMint: USDC_MINT, outputMint: AAPLX, amount: '1000000' })).outAmount, '2500000');
  assert.equal((await ok.order({ inputMint: AAPLX, outputMint: TSLA, amount: '100000000' })).outAmount, '2500000', 'an xStock and an Ondo stock, each with its own issuer');
  const hooked = createSolanaSwap({ fetchImpl: withXstocks(fakeJupiter(), list), apiKey: 'test-key-123', readMints: mints, stocks: () => RECORD,
    readMint: async () => ({ data: xstockMint({ hook: true }), owner: T22 }) });
  await assert.rejects(hooked.order({ inputMint: SOL_MINT, outputMint: AAPLX, amount: '1' }), /AAPLx can't be traded right now: a transfer hook is active/);
});

test('execute relays the signed transaction and explains an expired one', async () => {
  const ok = createSolanaSwap({ fetchImpl: fakeJupiter().fetchImpl, apiKey: 'test-key-123', readMints });
  const done = await ok.execute({ signedTransaction: 'AQID', requestId: 'req-12345678' });
  assert.equal(done.status, 'Success'); assert.equal(done.outAmount, '2500000');
  await assert.rejects(ok.execute({ signedTransaction: 'not base64!', requestId: 'req-12345678' }), /could not be sent/);
  const late = createSolanaSwap({ fetchImpl: fakeJupiter({}, { status: 'Failed', code: -1005, signature: null }).fetchImpl, apiKey: 'test-key-123', readMints });
  await assert.rejects(late.execute({ signedTransaction: 'AQID', requestId: 'req-12345678' }), /expired/);
});

function v0(payer, programs) {
  const keys = programs.map(p => new web3.TransactionInstruction({ programId: new web3.PublicKey(p), keys: [{ pubkey: payer, isSigner: true, isWritable: true }], data: Buffer.from([1]) }));
  const msg = new web3.TransactionMessage({ payerKey: payer, recentBlockhash: '11111111111111111111111111111111', instructions: keys }).compileToV0Message();
  return new web3.VersionedTransaction(msg).serialize();
}

test('the page signs only a version 0 Jupiter swap paid by the visitor', () => {
  const me = web3.Keypair.generate().publicKey, other = web3.Keypair.generate().publicKey;
  assert.deepEqual(swapTransactionProblems(web3, v0(me, ['ComputeBudget111111111111111111111111111111', JUPITER_PROGRAM]), me.toBase58()), []);
  assert.match(swapTransactionProblems(web3, v0(other, [JUPITER_PROGRAM]), me.toBase58()).join(), /someone else pays/);
  assert.match(swapTransactionProblems(web3, v0(me, [JUPITER_PROGRAM, web3.Keypair.generate().publicKey.toBase58()]), me.toBase58()).join(), /unexpected program/);
  assert.match(swapTransactionProblems(web3, v0(me, ['11111111111111111111111111111111']), me.toBase58()).join(), /does not call Jupiter/);
  assert.match(swapTransactionProblems(web3, new Uint8Array([1, 2, 3]), me.toBase58()).join(), /could not be read/);
});

test('Solana swap amounts: exact base units, and SOL keeps a reserve for fees', () => {
  assert.equal(toUnitsText('1.5', 9), 1_500_000_000n); assert.equal(toUnitsText('0.0000000001', 9), null); assert.equal(toUnitsText('0', 9), null);
  assert.equal(fromUnits(1_500_000_000n, 9), '1.5'); assert.equal(fromUnits(2_000_000n, 6), '2');
  assert.equal(solanaPortion(1_000_000_000n, 100, true), 1_000_000_000n - SOL_RESERVE);
  assert.equal(solanaPortion(1_000_000_000n, 50, false), 500_000_000n);
  assert.equal(solanaPortion(SOL_RESERVE, 100, true), 0n);
});
