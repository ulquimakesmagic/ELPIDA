// Solana USDC as a cash balance through Relay (Malik, 28 December 2026).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as web3 from '@solana/web3.js';
import './helpers/browser-modules.mjs';
import {
  relayChain, relayAddresses, cashNetworks, cashInRequest, cashOutRequest, checkCashIn, checkCashOut, solanaProblems, quotedInstructions,
  transactionProblems, usdcText, cashFee, CASH_FEE_BPS, SOLANA_RELAY_ID, SOLANA_USDC, MAX_LAMPORTS,
  stableOf, moveRequest, checkMove, payoutRows, decimalText,
} from '../apps/web/solana-cash.mjs';
import { solanaUsdc } from '../apps/api/wallet-data.mjs';

const user = web3.Keypair.generate().publicKey.toBase58();
const other = web3.Keypair.generate().publicKey.toBase58();
const relayProgram = web3.Keypair.generate().publicKey.toBase58();
const evm = '0x1111111111111111111111111111111111111111';
const depository = '0x4cd00e387622c35bddb9b4c962c136462338bc31';
const REQ = '0x' + 'ab'.repeat(32);
const chains = { chains: [
  { id: SOLANA_RELAY_ID, name: 'solana', vmType: 'svm', protocol: { v2: { depository: relayProgram } }, solverCurrencies: [{ address: SOLANA_USDC }] },
  { id: 8453, name: 'base', protocol: { v2: { depository } }, erc20Currencies: [{ address: '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913' }] },
  { id: 56, name: 'bsc', disabled: true },
] };
const base = { key: 'base-mainnet', kind: 'evm', mainnet: true, chainId: 8453 };

test('a chain is offered only while Relay lists it and Solana, and only on mainnets', () => {
  assert.deepEqual(cashNetworks(chains, [base, { ...base, key: 'bnb-mainnet', chainId: 56 }, { ...base, key: 'ink-mainnet', chainId: 57073 }, { ...base, key: 'base-sepolia', mainnet: false, chainId: 84532 }]).map(n => n.key), ['base-mainnet']);
  assert.deepEqual(cashNetworks({ chains: chains.chains.slice(1) }, [base]), [], 'no Solana listed, nothing offered');
  assert.equal(relayChain(chains, 56), null, 'a chain Relay has switched off');
});

test('Relay addresses come from its contract sections, never from token lists', () => {
  assert.deepEqual([...relayAddresses(relayChain(chains, SOLANA_RELAY_ID), { svm: true })], [relayProgram]);
  assert.deepEqual([...relayAddresses(relayChain(chains, 8453))], [depository]);
});

test('quote requests: exact coin out for a buy, exact coin in for a sell', () => {
  assert.deepEqual(cashInRequest({ solana: user, evm, chainId: 8453, amount: 5n }), { user, recipient: evm, originChainId: SOLANA_RELAY_ID, destinationChainId: 8453, originCurrency: SOLANA_USDC, destinationCurrency: '0x0000000000000000000000000000000000000000', amount: '5', tradeType: 'EXACT_OUTPUT' });
  assert.equal(cashOutRequest({ solana: user, evm, chainId: 8453, amount: 5n }).recipient, user);
});

const ix = (programId, keys, data) => ({ programId, keys: keys.map(([pubkey, isSigner = false]) => ({ pubkey, isSigner, isWritable: true })), data });
const usdcTransfer = amount => { const b = Buffer.alloc(10); b[0] = 12; b.writeBigUInt64LE(amount, 1); b[9] = 6; return b.toString('hex'); };
const inQuote = (over = {}) => ({
  steps: [{ id: 'deposit', kind: 'transaction', requestId: REQ, items: [{ data: { instructions: [
    ix('ComputeBudget111111111111111111111111111111', [], '02a0860100'),
    ix(relayProgram, [[user, true], [other]], 'aa'),
  ], addressLookupTableAddresses: [] } }] }],
  details: { currencyIn: { currency: { chainId: SOLANA_RELAY_ID, address: SOLANA_USDC }, amount: '30120000', amountUsd: '30.12' },
    currencyOut: { currency: { chainId: 8453, address: '0x0000000000000000000000000000000000000000' }, amount: '10000000000000000', amountUsd: '30.00' },
    recipient: evm, timeEstimate: 4 },
  ...over,
});
const want = { solana: user, evm, chainId: 8453, amount: 10_000_000_000_000_000n, maxUsdc: 50_000_000n };

test('a Solana USDC quote is accepted only for this wallet, chain, coin and amount', () => {
  const q = checkCashIn(inQuote(), want);
  assert.equal(q.usdcIn, 30_120_000n); assert.equal(q.out, want.amount); assert.equal(q.requestId, REQ); assert.equal(q.seconds, 4);
  const bad = (mutate, re) => { const body = inQuote(); mutate(body); assert.throws(() => checkCashIn(body, want), re); };
  bad(b => { b.details.recipient = '0x2222222222222222222222222222222222222222'; }, /another wallet/);
  bad(b => { b.details.currencyOut.amount = '1'; }, /amount you asked for/);
  bad(b => { b.details.currencyOut.currency.chainId = 42161; }, /amount you asked for/);
  bad(b => { b.details.currencyIn.currency.address = other; }, /Solana USDC/);
  bad(b => { b.details.currencyOut.amountUsd = '20'; }, /unusually high/);
  bad(b => { b.steps[0].items[0].data.instructions[1].keys[1].isSigner = true; }, /another signer/);
  bad(b => { b.steps.push({ ...b.steps[0] }); }, /does not support/);
  assert.throws(() => checkCashIn(inQuote(), { ...want, maxUsdc: 1_000_000n }), /more USDC than your Solana wallet holds/);
});

test('a Solana deposit may call only allowed programs, move only the quoted USDC and a little SOL', () => {
  const opts = { solana: user, programs: new Set([relayProgram]), maxUsdc: 30_120_000n };
  assert.deepEqual(solanaProblems(quotedInstructions(checkCashIn(inQuote(), want).instructions), opts), []);
  const run = list => solanaProblems(quotedInstructions(list), opts);
  assert.match(run([ix(other, [[user, true]], '00')]).join(), /does not list/);
  assert.match(run([ix('TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA', [[other], [user, true]], '04' + '00'.repeat(8))]).join(), /control of your tokens/, 'Approve');
  assert.deepEqual(run([ix('TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA', [[other], [SOLANA_USDC], [other], [user, true]], usdcTransfer(30_120_000n))]), []);
  assert.match(run([ix('TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA', [[other], [SOLANA_USDC], [other], [user, true]], usdcTransfer(30_120_001n))]).join(), /more USDC/);
  const sol = n => { const b = Buffer.alloc(12); b.writeUInt32LE(2, 0); b.writeBigUInt64LE(n, 4); return b.toString('hex'); };
  assert.deepEqual(run([ix('11111111111111111111111111111111', [[user, true], [other]], sol(2_039_280n))]), [], 'rent for a token account');
  assert.match(run([ix('11111111111111111111111111111111', [[user, true], [other]], sol(MAX_LAMPORTS + 1n))]).join(), /more SOL/);
});

test('the signed transaction is read back from its bytes: one signer, allowed programs', () => {
  const programs = new Set([relayProgram]);
  const build = (instructions, payer = new web3.PublicKey(user)) => new web3.VersionedTransaction(new web3.TransactionMessage({
    payerKey: payer, recentBlockhash: web3.Keypair.generate().publicKey.toBase58(), instructions }).compileToV0Message()).serialize();
  const relayIx = new web3.TransactionInstruction({ programId: new web3.PublicKey(relayProgram), keys: [{ pubkey: new web3.PublicKey(user), isSigner: true, isWritable: true }], data: Buffer.from('aa', 'hex') });
  const priority = web3.ComputeBudgetProgram.setComputeUnitPrice({ microLamports: 1000 });
  assert.deepEqual(transactionProblems(web3, build([priority, relayIx]), { solana: user, programs, maxUsdc: 1n }), [], 'a wallet may add its own priority fee');
  const drain = web3.SystemProgram.transfer({ fromPubkey: new web3.PublicKey(user), toPubkey: new web3.PublicKey(other), lamports: 1_000_000_000 });
  assert.match(transactionProblems(web3, build([relayIx, drain]), { solana: user, programs, maxUsdc: 1n }).join(), /more SOL/);
  const stranger = new web3.TransactionInstruction({ programId: new web3.PublicKey(other), keys: [], data: Buffer.alloc(0) });
  assert.match(transactionProblems(web3, build([relayIx, stranger]), { solana: user, programs, maxUsdc: 1n }).join(), /does not list/);
  assert.match(transactionProblems(web3, build([relayIx], new web3.PublicKey(other)), { solana: user, programs, maxUsdc: 1n }).join(), /another signer/);
});

test('a sell to Solana USDC: the EVM transaction must go to Relay with exactly the amount', () => {
  const q = (over = {}) => ({ steps: [{ id: 'deposit', kind: 'transaction', requestId: REQ, items: [{ data: { chainId: 8453, from: evm, to: depository, value: '5000000000000000', data: '0x', ...over } }] }],
    details: { currencyIn: { currency: { chainId: 8453, address: '0x0000000000000000000000000000000000000000' }, amount: '5000000000000000', amountUsd: '15' },
      currencyOut: { currency: { chainId: SOLANA_RELAY_ID, address: SOLANA_USDC }, amount: '14900000', amountUsd: '14.9' }, recipient: user } });
  const opts = { solana: user, evm, chainId: 8453, amount: 5_000_000_000_000_000n, targets: new Set([depository]) };
  const ok = checkCashOut(q(), opts);
  assert.equal(ok.usdcOut, 14_900_000n); assert.equal(ok.transaction.to, depository); assert.equal(ok.transaction.value, opts.amount);
  assert.throws(() => checkCashOut(q({ to: '0x3333333333333333333333333333333333333333' }), opts), /did not match/);
  assert.throws(() => checkCashOut(q({ value: '6000000000000000' }), opts), /did not match/);
  assert.throws(() => checkCashOut(q({ from: '0x2222222222222222222222222222222222222222' }), opts), /did not match/);
  const other2 = q(); other2.details.recipient = other;
  assert.throws(() => checkCashOut(other2, opts), /another wallet/);
});

test('USDC amounts read as money', () => {
  assert.equal(usdcText(30_120_000n), '30.12'); assert.equal(usdcText(1_500_000n), '1.5'); assert.equal(usdcText(2_000_000n), '2'); assert.equal(usdcText(1_999_999n), '2');
});

test('wiring: served, allowed by the CSP, and shown beside native-pair buys and launches', () => {
  const server = readFileSync(new URL('../apps/api/server.mjs', import.meta.url), 'utf8');
  assert.match(server, /resources\.set\('\/solana-cash\.mjs'/); assert.match(server, /resources\.set\('\/solana-cash-view\.mjs'/);
  assert.match(server, /net\.mainnet && solana\.mainnet && !solana\.disabled\)\) \? \['https:\/\/api\.relay\.link'\]/);
  const page = readFileSync(new URL('../apps/web/token-page.mjs', import.meta.url), 'utf8');
  assert.match(page, /if \(token\.pair === 'native'\) \{\n    const cashIn = cashOffered \? null : solanaCashPanel\(ctx, \{ mode: 'in'/);
  const launch = readFileSync(new URL('../apps/web/launch-flow.mjs', import.meta.url), 'utf8');
  assert.match(launch, /draft\.pair==='native'&&!solana\(\)\?solanaCashPanel\(/);
  const view = readFileSync(new URL('../apps/web/solana-cash-view.mjs', import.meta.url), 'utf8');
  assert.match(view, /A fresh quote right before signing/);
  assert.match(view, /sol\.signVersioned\(btoa\(text\), check\)/, 'the wallet signs only after the bytes are checked, and again after it signs');
});

test('Elpida takes 1% on every cash trade as a Relay app fee to its fee address; no address, no panel', () => {
  const fee = cashFee({ cashFee: { address: depository, bps: 100 } });
  assert.deepEqual(fee, { address: depository, bps: CASH_FEE_BPS });
  assert.equal(cashFee({ cashFee: { address: depository, bps: 50 } }), null, 'only the 1% Malik set');
  assert.equal(cashFee({ cashFee: null }), null);
  assert.deepEqual(cashInRequest({ solana: user, evm, chainId: 8453, amount: 5n, fee }).appFees, [{ recipient: depository, fee: '100' }]);
  assert.deepEqual(cashOutRequest({ solana: user, evm, chainId: 8453, amount: 5n, fee }).appFees, [{ recipient: depository, fee: '100' }]);
  assert.equal('appFees' in cashInRequest({ solana: user, evm, chainId: 8453, amount: 5n }), false);
  const view = readFileSync(new URL('../apps/web/solana-cash-view.mjs', import.meta.url), 'utf8');
  assert.match(view, /!ctx\.config\.solana\.disabled && !!cashFee\(ctx\.config\)/, 'hidden until the server has a fee address');
  assert.match(view, /This includes Elpida's 1% fee and Relay's fee/);
  const server = readFileSync(new URL('../apps/api/server.mjs', import.meta.url), 'utf8');
  assert.match(server, /process\.env\.ELPIDA_RELAY_FEE_ADDRESS[^\n]*bps: 100 \} : null;/);
  assert.match(server, /cashFee: cashFeeConfig, consent:/);
});

test('one portfolio: the balances API takes an EVM owner, a Solana owner or both, and returns the Solana USDC cash', async () => {
  const server = readFileSync(new URL('../apps/api/server.mjs', import.meta.url), 'utf8');
  assert.match(server, /solOwner=String\(url\.searchParams\.get\('solana'\)\?\?''\)/);
  assert.match(server, /cash=\{network:solanaNet\.key,symbol:'USDC',amount:sol\.usdc\}/);
  const connection = { getParsedTokenAccountsByOwner: async (_owner, filter) => {
    assert.equal(filter.mint.toBase58(), SOLANA_USDC);
    return { value: [{ account: { data: { parsed: { info: { tokenAmount: { amount: '12500000' } } } } } }, { account: { data: { parsed: { info: { tokenAmount: { amount: '250000' } } } } } }] };
  } };
  assert.equal(await solanaUsdc({ connection }, user), '12.75');
  const view = readFileSync(new URL('../apps/web/portfolio-view.mjs', import.meta.url), 'utf8');
  assert.match(view, /public\/balances\?\$\{balancesQuery\}/);
  assert.match(view, /'Cash \(Solana USDC\)'/);
  assert.match(view, /'Add Solana wallet'/);
  const app = readFileSync(new URL('../apps/web/app.mjs', import.meta.url), 'utf8');
  assert.match(app, /get evmWallet\(\) \{ return evmWallet; \}/);
});

test('the 1% cash fee is in the Terms (version 9, everyone accepts again) and in the docs', async () => {
  const { termsDocument, TERMS_VERSION } = await import('../apps/web/terms.mjs');
  assert.equal(TERMS_VERSION, 9);
  const text = JSON.stringify(termsDocument({}));
  assert.match(text, /costs an Elpida fee of 1% of the trade, in addition to the fees above/);
  const docs = readFileSync(new URL('../apps/web/docs-view.mjs', import.meta.url), 'utf8');
  assert.match(docs, /costs a 1% Elpida fee on top of the token’s own fee/);
});

test('moving rewards to cash: the network\'s dollar in, Solana USDC out, Elpida\'s 1% fee, approval rewritten to the amount', () => {
  const usdc = '0x833589fcd6edb6e08f4c7c32d4f71b54bda02913', amount = 12_340_000n;
  assert.deepEqual(stableOf(base, { 'base-mainnet': { usdc } }), { address: usdc, symbol: 'USDC', decimals: 6 });
  assert.deepEqual(stableOf({ key: 'rh', payoutStable: { address: '0x5555555555555555555555555555555555555555', symbol: 'USDG', decimals: 6 } }), { address: '0x5555555555555555555555555555555555555555', symbol: 'USDG', decimals: 6 });
  assert.equal(stableOf({ key: 't', payoutStable: { address: '0x5555555555555555555555555555555555555555', symbol: 'tUSDC', test: true } }), null, 'a test dollar is never moved');
  const req = moveRequest({ solana: user, evm, chainId: 8453, token: usdc, amount });
  assert.deepEqual(req, { user: evm, recipient: user, originChainId: 8453, destinationChainId: SOLANA_RELAY_ID, originCurrency: usdc, destinationCurrency: SOLANA_USDC, amount: '12340000', tradeType: 'EXACT_INPUT' });
  assert.equal(req.appFees, undefined, 'no fee address, no app fee');
  const fee = { address: '0x77cc0d45ad157411daac79dbff2b34809ffe4790', bps: 100 };
  assert.deepEqual(moveRequest({ solana: user, evm, chainId: 8453, token: usdc, amount, fee }).appFees, [{ recipient: fee.address, fee: '100' }]);
  assert.match(readFileSync(new URL('../apps/web/rewards-cash-view.mjs', import.meta.url), 'utf8'), /cashQuote\(\{ api: ctx\.api, fetchFn, fee \}, \{ kind: 'move', \.\.\.args \}\)/);
  const approve = spender => '0x095ea7b3' + '0'.repeat(24) + spender.slice(2) + 'f'.repeat(64);
  const q = ({ items, over = {} } = {}) => ({ steps: [
    { id: 'approve', kind: 'transaction', items: items ?? [{ data: { chainId: 8453, from: evm, to: usdc, value: '0', data: approve(depository) } }] },
    { id: 'deposit', kind: 'transaction', requestId: REQ, items: [{ data: { chainId: 8453, from: evm, to: depository, value: '0', data: '0xabcd', ...over } }] }],
    details: { currencyIn: { currency: { chainId: 8453, address: usdc }, amount: '12340000', amountUsd: '12.34' },
      currencyOut: { currency: { chainId: SOLANA_RELAY_ID, address: SOLANA_USDC }, amount: '12300000', amountUsd: '12.3' }, recipient: user } });
  const opts = { solana: user, evm, chainId: 8453, token: usdc, amount, targets: new Set([depository]) };
  const ok = checkMove(q(), opts);
  assert.deepEqual(ok.transactions.map(t => t.kind), ['approve', 'deposit']);
  assert.equal(ok.transactions[0].data, '0x095ea7b3' + '0'.repeat(24) + depository.slice(2) + amount.toString(16).padStart(64, '0'), 'an unlimited approval becomes exactly the amount');
  assert.equal(ok.usdcOut, 12_300_000n); assert.equal(ok.requestId, REQ);
  assert.throws(() => checkMove(q({ items: [{ data: { chainId: 8453, from: evm, to: usdc, value: '0', data: approve('0x3333333333333333333333333333333333333333') } }] }), opts), /approve an address/);
  assert.throws(() => checkMove(q({ items: [{ data: { chainId: 8453, from: evm, to: '0x3333333333333333333333333333333333333333', value: '0', data: '0x' } }] }), opts), /does not trust/);
  assert.throws(() => checkMove(q({ over: { value: '1' } }), opts), /did not match/);
  assert.throws(() => checkMove(q({ over: { from: '0x2222222222222222222222222222222222222222' } }), opts), /did not match/);
  assert.throws(() => checkMove(q(), { ...opts, amount: 1n }), /not for this amount/);
  const elsewhere = q(); elsewhere.details.recipient = other;
  assert.throws(() => checkMove(elsewhere, opts), /another wallet/);
  const view = readFileSync(new URL('../apps/web/rewards-cash-view.mjs', import.meta.url), 'utf8');
  assert.match(view, /const q = await getQuote\(\); \/\/ fresh, right before signing/);
  assert.match(view, /checkMove\(body, \{ \.\.\.args, targets \}\)/);
});

test('reward payments: named in the network\'s dollar, one notice each, shown on the Portfolio and after connecting', () => {
  const usdc = '0x833589fcd6edb6e08f4c7c32d4f71b54bda02913';
  const rows = payoutRows([{ network: 'base-mainnet', name: 'Base', explorer: 'https://basescan.org', nativeSymbol: 'ETH', stable: { address: usdc, symbol: 'USDC', decimals: 6 }, payouts: [
    { kind: 'airdrop', round: 2, asset: usdc, amount: '12345678', time: 200, tx: REQ },
    { kind: 'holder', round: 0, asset: '0x0000000000000000000000000000000000000000', amount: '1500000000000000', time: 300, tx: '0x' + 'cd'.repeat(32) },
    { kind: 'airdrop', round: 1, asset: usdc, amount: '0', time: 100, tx: REQ }] }]);
  assert.equal(rows.length, 2);
  assert.equal(rows[0].text, '0.0015 ETH'); assert.equal(rows[0].kind, 'holder');
  assert.equal(rows[1].text, '12.35 USDC'); assert.equal(rows[1].key, `base-mainnet:${REQ}:airdrop:2`);
  assert.equal(decimalText(500_000_000n, 6), '500'); assert.equal(decimalText(1_999_999n, 6), '2');
  const app = readFileSync(new URL('../apps/web/app.mjs', import.meta.url), 'utf8');
  assert.match(app, /import\('\.\/rewards-cash-view\.mjs'\)\.then\(m=>m\.payoutNotices\(ctx\)\)/);
  const portfolio = readFileSync(new URL('../apps/web/portfolio-view.mjs', import.meta.url), 'utf8');
  assert.match(portfolio, /crossChain && evmAddr \? rewardsBox\(ctx\) : null/);
  const server = readFileSync(new URL('../apps/api/server.mjs', import.meta.url), 'utf8');
  assert.match(server, /resources\.set\('\/rewards-cash-view\.mjs'/);
});
