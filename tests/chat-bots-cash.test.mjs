// Cash: one USDC balance in the user's Solana wallet that buys any token on any network through Relay or Jupiter
// (Malik, 21 Dec 2026: "unified usdc balance", "I thought sol was the base chain?", "Users keep SOL").
import test from 'node:test';
import assert from 'node:assert/strict';
import { Keypair, PublicKey } from '@solana/web3.js';
import { Interface, MaxUint256, getAddress } from 'ethers';
import { BotStore } from '../apps/bots/core/store.mjs';
import { WalletService } from '../apps/bots/core/wallets.mjs';
import { CodeGuard } from '../apps/bots/core/auth.mjs';
import { BotEngine, MENU } from '../apps/bots/core/engine.mjs';
import { RELAY_SOLANA_ID, checkRelayQuote, relayTargets, waitForRelay } from '../apps/bots/core/relay.mjs';
import { USDC_MINT, usdcAccount, checkSolanaRelayQuote, guardBySimulation, dollars, parseDollars, MAX_SOL_SPEND } from '../apps/bots/core/cash.mjs';
import { TOKEN_PROGRAM, ATA_PROGRAM } from '../apps/bots/core/token-movers.mjs';
import { botConfig } from '../apps/bots/index.mjs';

const KEY = Buffer.alloc(32, 9), TREASURY = '0x' + 'f'.repeat(40), FEE_TO = '0x' + 'e'.repeat(40), SOL_TREASURY = Keypair.generate().publicKey.toBase58();
const BNB_USDC = '0x8AC76a51cc950d9822D68b83fE1Ad97B32Cd580d', OUTSIDE = '0x04f23F6510664a154a54dB920C910f9116C37777', MINT = Keypair.generate().publicKey.toBase58();
const RELAY_EVM = '0x' + 'a'.repeat(40), RELAY_SOL = Keypair.generate().publicKey.toBase58(), REQ = '0x' + '1'.repeat(64);
const COMPUTE = 'ComputeBudget111111111111111111111111111111', SYSTEM = '11111111111111111111111111111111';
const net = (key, name, symbol, chainId, extra = {}) => ({ key, name, chainId, kind: 'evm', mainnet: true, explorer: 'https://x.example', nativeCurrency: { symbol, decimals: 18 }, v2: { shared: { treasury: TREASURY } }, ...extra });
const BNB = net('bnb-mainnet', 'BNB Chain', 'BNB', 56, { payoutStable: { address: BNB_USDC, symbol: 'USDC', decimals: 18 } });
const BASE = net('base-mainnet', 'Base', 'ETH', 8453, { payoutStable: { address: '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913', symbol: 'USDC', decimals: 6 } });
const APPROVE = new Interface(['function approve(address,uint256) returns (bool)']);
const hex = b => Buffer.from(b).toString('hex');
const u64 = (prefix, v, tail = []) => { const b = Buffer.alloc(prefix.length + 8 + tail.length); Buffer.from(prefix).copy(b); b.writeBigUInt64LE(BigInt(v), prefix.length); Buffer.from(tail).copy(b, prefix.length + 8); return b; };

/** A Solana-origin quote as Relay's Solana adapter reads it: instructions and lookup tables. */
function solQuote(user, units, { extra = [], transfer = units, out = 99n * 10n ** 18n, outUsd = '24.5' } = {}) {
  const ata = usdcAccount(user);
  return { steps: [{ id: 'deposit', kind: 'transaction', requestId: REQ, items: [{ status: 'incomplete', data: { addressLookupTableAddresses: [], instructions: [
    { programId: COMPUTE, keys: [], data: '02c0270900' },
    { programId: TOKEN_PROGRAM, keys: [{ pubkey: ata, isSigner: false, isWritable: true }, { pubkey: USDC_MINT, isSigner: false, isWritable: false }, { pubkey: RELAY_SOL, isSigner: false, isWritable: true }, { pubkey: user, isSigner: true, isWritable: false }], data: hex(u64([12], transfer, [6])) },
    { programId: RELAY_SOL, keys: [{ pubkey: user, isSigner: true, isWritable: true }], data: 'ab' },
    ...extra] } }] }],
  details: { currencyIn: { amount: String(units), amountUsd: '25' }, currencyOut: { amount: String(out), minimumAmount: String(out * 98n / 100n), amountUsd: outUsd }, timeEstimate: 12 } };
}
/** An EVM-origin quote: approve (unlimited, which the bot rewrites) then the deposit. */
function evmQuote(user, chainId, token, { to = RELAY_EVM, out = 2_900_000n } = {}) {
  return { steps: [
    { id: 'approve', kind: 'transaction', items: [{ data: { chainId, from: user, to: token, data: APPROVE.encodeFunctionData('approve', [RELAY_EVM, MaxUint256]), value: '0' } }] },
    { id: 'deposit', kind: 'transaction', requestId: REQ, items: [{ data: { chainId, from: user, to, data: '0x1234', value: '0', gas: '200000' } }] }],
  details: { currencyIn: { amount: '1', amountUsd: '3' }, currencyOut: { amount: String(out), minimumAmount: String(out), amountUsd: '2.9' }, timeEstimate: 20 } };
}

function harness({ usdc = 100_000_000n, lamports = 50_000_000, relayFee = FEE_TO, elsewhere = 5n * 10n ** 18n } = {}) {
  let t = 1_000_000_000_000;
  const store = new BotStore(':memory:', { now: () => t }), wallets = new WalletService({ store, masterKey: KEY }), codes = new CodeGuard({ store, masterKey: KEY, now: () => t });
  const calls = [], sent = [];
  const provider = { getBalance: async () => 10n ** 16n };
  const connection = {
    getBalance: async () => lamports,
    getTokenAccountBalance: async () => ({ value: { amount: String(usdc) } }),
    getParsedAccountInfo: async k => (k.toBase58() === MINT ? { value: { owner: { toBase58: () => TOKEN_PROGRAM }, data: { parsed: { type: 'mint', info: { decimals: 6 } } } } } : { value: null }),
  };
  const engine = new BotEngine({ store, wallets, codes, networks: [BNB, BASE], providerFor: n => ({ ...provider, key: n.key }), now: () => t, solanaConnection: () => connection, eventsPerMinute: 1000, market: async () => [],
    solanaLauncher: { net: { key: 'solana', launchlab: { launchFee: { treasury: SOL_TREASURY } } }, connection: () => connection, tiers: async () => [], execute: async () => ({}) },
    publishMetadata: async () => 'ipfs://x', relayFeeAddress: relayFee, jupiterKey: 'k' });
  engine.tokenTools = { findToken: async () => { throw new Error('not Elpida'); }, tokenBalance: async (p, token) => (token === BNB_USDC ? elsewhere : token === OUTSIDE ? 3n * 10n ** 18n : 0n) };
  engine.anyTokenTools = {
    lookup: async () => [],
    evmToken: async (p, a) => (p.key === 'bnb-mainnet' ? { address: a, symbol: 'FOMO', name: 'Fomo', decimals: 18 } : null),
    solOrder: async a => { calls.push(['solOrder', a]); return { out: 7_000_000n, transaction: 'AAAA', requestId: 'req-12345678' }; },
    solExecute: async a => { calls.push(['solExecute', a]); return { signature: '5'.repeat(88), out: 7_000_000n }; },
  };
  const chains = new Map([[RELAY_SOLANA_ID, { disabled: false, targets: new Set([RELAY_SOL]) }], [56, { disabled: false, targets: new Set([RELAY_EVM]) }], [8453, { disabled: false, targets: new Set([RELAY_EVM]) }]]);
  const relay = { chains: async () => chains, quote: async body => {
    calls.push(['quote', body]);
    if (body.tradeType === 'EXACT_OUTPUT') return solQuote(body.user, 30_000_000n, { out: BigInt(body.amount) });
    return body.originChainId === RELAY_SOLANA_ID ? solQuote(body.user, BigInt(body.amount), h.solQuoteOptions) : evmQuote(body.user, body.originChainId, body.originCurrency);
  } };
  engine.cashTools = {
    client: () => relay,
    sendSolana: async (conn, keypair, items, o) => { calls.push(['sendSolana', { items, o, signer: keypair.publicKey.toBase58() }]); return '4'.repeat(88); },
    sendEvm: async (signer, txs) => { calls.push(['sendEvm', { txs, from: signer.address }]); return '0x' + 'b'.repeat(64); },
    wait: async (client, requestId) => { calls.push(['wait', requestId]); return { phase: 'done', hash: null }; },
    fee: async a => { calls.push(['fee', a]); return 'sig'; },
  };
  const io = { send: async m => { sent.push(m); return {}; }, deleteIncoming: async () => {} };
  const say = async (user, type, extra) => { await engine.handle({ userId: user, platform: 'telegram', account: '@m', type, ...extra }, io); return sent.at(-1); };
  const h = { store, engine, sent, calls, say, wallets, solQuoteOptions: {} };
  return h;
}
const data = m => (m?.buttons ?? []).flat().map(b => b.data).filter(Boolean);
/** Data for a card's button: its id is in the card's Refresh button. */
const on = (m, key, v = null) => `${key}:${data(m).find(d => d.startsWith('xr:')).split(':')[1]}${v == null ? '' : `:${v}`}`;
const confirm = (h, m) => h.say('tg:1', 'button', { data: data(m).find(d => d.startsWith('ok:')) });

test('dollars: shown to the cent, typed with or without a $ sign', () => {
  assert.equal(dollars(12_345_678n), '$12.34');
  assert.equal(dollars(1_234_000_000n), '$1,234.00');
  assert.equal(parseDollars('$25'), 25_000_000n);
  assert.equal(parseDollars('12.5'), 12_500_000n);
  assert.throws(() => parseDollars('ten'), /dollar amount/);
  assert.throws(() => parseDollars('0'), /above zero/);
});

test('Relay targets: Solana programs are kept as written, EVM addresses lower-cased, token lists ignored', () => {
  const t = relayTargets({ id: RELAY_SOLANA_ID, vmType: 'svm', contracts: { depository: RELAY_SOL }, currency: { address: USDC_MINT }, erc20Currencies: [{ address: USDC_MINT }] });
  assert.deepEqual([...t], [RELAY_SOL]);
  assert.deepEqual([...relayTargets({ id: 56, contracts: { router: RELAY_EVM.toUpperCase().replace('0X', '0x') } })], [RELAY_EVM]);
  assert.equal(relayTargets({ id: 56, disabled: true, contracts: { router: RELAY_EVM } }).size, 0);
});

test('Solana-origin quotes: only the user signs, only trusted programs, no more cash than chosen', () => {
  const user = Keypair.generate().publicKey.toBase58(), targets = new Set([RELAY_SOL]);
  const ok = checkSolanaRelayQuote(solQuote(user, 25_000_000n), { user, amount: 25_000_000n, targets });
  assert.equal(ok.requestId, REQ); assert.equal(ok.items[0].instructions.length, 3);
  assert.throws(() => checkSolanaRelayQuote(solQuote(user, 25_000_000n, { transfer: 26_000_000n }), { user, amount: 25_000_000n, targets }), /more cash/);
  assert.throws(() => checkSolanaRelayQuote(solQuote(user, 25_000_000n), { user, amount: 25_000_000n, targets: new Set() }), /does not trust/);
  const stranger = Keypair.generate().publicKey.toBase58();
  assert.throws(() => checkSolanaRelayQuote(solQuote(user, 1n, { extra: [{ programId: SYSTEM, keys: [{ pubkey: stranger, isSigner: true, isWritable: true }], data: hex(u64([2, 0, 0, 0], 1)) }] }), { user, amount: 1n, targets }), /another signer/);
  assert.throws(() => checkSolanaRelayQuote(solQuote(user, 1n, { extra: [{ programId: SYSTEM, keys: [{ pubkey: user, isSigner: true, isWritable: true }, { pubkey: stranger, isSigner: false, isWritable: true }], data: hex(u64([2, 0, 0, 0], MAX_SOL_SPEND + 1n)) }] }), { user, amount: 1n, targets }), /more SOL/);
  // Approve (Token instruction 4) on the user's account: refused.
  assert.throws(() => checkSolanaRelayQuote(solQuote(user, 1n, { extra: [{ programId: TOKEN_PROGRAM, keys: [{ pubkey: usdcAccount(user), isSigner: false, isWritable: true }, { pubkey: stranger, isSigner: false, isWritable: false }, { pubkey: user, isSigner: true, isWritable: false }], data: hex(u64([4], 1)) }] }), { user, amount: 1n, targets }), /permission/);
  // A transfer out of another token account the user owns: refused.
  const q = solQuote(user, 1n); q.steps[0].items[0].data.instructions[1].keys[0].pubkey = stranger;
  assert.throws(() => checkSolanaRelayQuote(q, { user, amount: 1n, targets }), /other than your cash/);
  assert.throws(() => checkSolanaRelayQuote({ steps: [{ kind: 'signature', items: [{ data: {} }] }] }, { user, amount: 1n, targets }), /signature/);
  assert.equal(ATA_PROGRAM.length > 0, true);
});

test('EVM-origin quotes: an unlimited approve is rewritten to the exact amount; strange targets are refused', () => {
  const user = '0x' + '2'.repeat(40), q = checkRelayQuote(evmQuote(user, 56, OUTSIDE), { originChainId: 56, user, currency: OUTSIDE, amount: 5n, targets: new Set([RELAY_EVM]) });
  const [spender, amount] = APPROVE.decodeFunctionData('approve', q.transactions[0].data);
  assert.equal(String(spender).toLowerCase(), RELAY_EVM); assert.equal(amount, 5n);
  assert.equal(q.transactions[1].kind, 'deposit');
  assert.throws(() => checkRelayQuote(evmQuote(user, 56, OUTSIDE, { to: '0x' + '3'.repeat(40) }), { originChainId: 56, user, currency: OUTSIDE, amount: 5n, targets: new Set([RELAY_EVM]) }), /does not trust/);
  assert.throws(() => checkRelayQuote(evmQuote(user, 1, OUTSIDE), { originChainId: 56, user, currency: OUTSIDE, amount: 5n, targets: new Set([RELAY_EVM]) }), /did not match/);
});

test('the simulation guard refuses a transaction that would take more cash or SOL than chosen', async () => {
  const user = Keypair.generate().publicKey.toBase58(), token = amt => { const b = Buffer.alloc(165); b.writeBigUInt64LE(amt, 64); return [b.toString('base64'), 'base64']; };
  const conn = (after, lamportsAfter = 49_000_000) => ({ getTokenAccountBalance: async () => ({ value: { amount: '100000000' } }), getBalance: async () => 50_000_000,
    simulateTransaction: async () => ({ value: { err: null, accounts: [{ data: token(after) }, { lamports: lamportsAfter }] } }) });
  await guardBySimulation(conn(75_000_000n), {}, { user, amount: 25_000_000n });
  await assert.rejects(guardBySimulation(conn(70_000_000n), {}, { user, amount: 25_000_000n }), /more cash/);
  await assert.rejects(guardBySimulation(conn(75_000_000n, 0), {}, { user, amount: 25_000_000n }), /more SOL/);
  await assert.rejects(guardBySimulation({ ...conn(1n), simulateTransaction: async () => ({ value: { err: { InstructionError: [1, { Custom: 1 }] }, logs: ['insufficient funds'] } }) }, {}, { user, amount: 1n }), /Not enough/);
});

test('Relay status: waits through failure (it can still refund) and reports a refund', async () => {
  let n = 0, clock = 0;
  const client = { status: async () => ({ status: ['waiting', 'failure', 'refund'][Math.min(n++, 2)] }) };
  assert.equal((await waitForRelay(client, REQ, { sleep: async ms => { clock += ms; }, now: () => clock })).phase, 'refunded');
  const stuck = { status: async () => ({ status: 'pending' }) };
  assert.equal((await waitForRelay(stuck, REQ, { sleep: async ms => { clock += ms; }, now: () => clock, timeoutMs: 20_000 })).phase, 'slow');
});

test('home card and /cash show the USDC balance, SOL for fees and USDC on other networks to move in', async () => {
  const h = harness();
  let m = await h.say('tg:1', 'command', { command: 'start' });
  assert.match(m.text, /\*\*Cash:\*\* \$100\.00 USDC · \{e:fuel\} 0\.05 SOL for fees/);
  assert.ok(MENU.flat().some(b => b.data === 'cash'));
  m = await h.say('tg:1', 'button', { data: 'cash' });
  const sol = h.wallets.defaultWallet('tg:1', 'solana').address;
  assert.match(m.text, /send USDC on Solana to/);
  assert.ok(m.text.includes(sol));
  assert.match(m.text, /BNB Chain: 5 USDC/);
  assert.ok(data(m).includes('cm:bnb-mainnet'));
  assert.ok(!data(m).includes('cm:base-mainnet'), 'nothing to move on Base');
});

test('low SOL: the home card warns, and a buy with cash is refused before any quote', async () => {
  const h = harness({ lamports: 1_000_000 });
  let m = await h.say('tg:1', 'command', { command: 'start' });
  assert.match(m.text, /Keep about 0\.01 SOL/);
  m = await h.say('tg:1', 'text', { text: MINT });
  m = await h.say('tg:1', 'button', { data: on(m, 'cb', '10') });
  assert.match(m.text, /Keep about 0\.01 SOL in your Solana wallet/);
  assert.ok(!h.calls.some(c => (c[0] === 'solOrder' && c[1].inputMint === USDC_MINT) || c[0] === 'quote'));
});

test('a Solana token bought with cash: Jupiter swaps 99% of the USDC and 1% goes to the Solana treasury', async () => {
  const h = harness();
  let m = await h.say('tg:1', 'text', { text: MINT });
  assert.doesNotMatch(m.text, /Elpida (bot )?fee|Route|Cashback|Blue buttons|before the trade stops|Trading fee/, 'reviews and cards stay lean (22 Dec 2026)');
  m = await h.say('tg:1', 'button', { data: on(m, 'cb', '25') });
  assert.match(m.text, /Spend \$25\.00 of cash \(USDC\) on \$/);
  assert.doesNotMatch(m.text, /Elpida (bot )?fee|Route|Cashback|Blue buttons|before the trade stops|Trading fee/, 'reviews and cards stay lean (22 Dec 2026)');
  m = await confirm(h, m);
  const order = h.calls.filter(c => c[0] === 'solOrder').at(-1)[1];
  assert.equal(order.inputMint, USDC_MINT); assert.equal(order.amount, 24_750_000n); assert.ok(order.taker);
  const fee = h.calls.find(c => c[0] === 'fee')[1];
  assert.equal(fee.to, SOL_TREASURY); assert.equal(fee.units, 250_000n);
  assert.match(m.text, /Bought about 7 \$\S+ with \$25\.00 of cash/);
});

test('an EVM token bought with cash: Relay from Solana USDC to the user\'s EVM wallet, 1% app fee, gas top-up when empty', async () => {
  const h = harness();
  h.engine.providerFor = n => ({ key: n.key, getBalance: async () => 0n });
  let m = await h.say('tg:1', 'text', { text: OUTSIDE });
  assert.match(m.text, /\$FOMO\*\* · Fomo · \{e:bnb\} BNB Chain/);
  m = await h.say('tg:1', 'button', { data: on(m, 'cb', '25') });
  assert.match(m.text, /Review your buy with cash/);
  assert.doesNotMatch(m.text, /Elpida (bot )?fee|Route|Cashback|Blue buttons|before the trade stops|Trading fee/, 'reviews and cards stay lean (22 Dec 2026)');
  assert.match(m.text, /It arrives in your EVM wallet/);
  assert.match(m.text, /a little BNB for gas on BNB Chain/);
  const body = h.calls.find(c => c[0] === 'quote')[1];
  const sol = h.wallets.defaultWallet('tg:1', 'solana').address, evm = h.wallets.defaultWallet('tg:1', 'evm').address;
  assert.equal(body.originChainId, RELAY_SOLANA_ID); assert.equal(body.destinationChainId, 56);
  assert.equal(body.user, sol); assert.equal(body.recipient, evm); assert.equal(body.refundTo, sol);
  assert.equal(body.originCurrency, USDC_MINT); assert.equal(body.amount, '25000000');
  // The 1% app fee, with the trader's 15% cashback share as a second app fee to the rewards wallet (22 Dec 2026).
  assert.deepEqual(body.appFees, [{ recipient: getAddress(FEE_TO), fee: '70' }, { recipient: h.store.wallets('sys:rewards', 'evm')[0].address, fee: '30' }]);
  assert.equal(body.topupGas, true);
  await confirm(h, m);
  const send = h.calls.find(c => c[0] === 'sendSolana')[1];
  assert.equal(send.signer, sol); assert.equal(send.o.amount, 25_000_000n);
  assert.ok(h.sent.some(x => /Relay is delivering it now/.test(x.text)));
  await h.engine.relayWatch;
  assert.match(h.sent.at(-1).text, /Your \$FOMO from \$25\.00 of cash arrived/);
  assert.equal(h.store.trades('tg:1', 'bnb-mainnet', OUTSIDE).length, 1);
});

test('a price that moved below the review\'s minimum stops the buy before anything is signed', async () => {
  const h = harness();
  let m = await h.say('tg:1', 'text', { text: OUTSIDE });
  m = await h.say('tg:1', 'button', { data: on(m, 'cb', '10') });
  h.solQuoteOptions = { out: 50n * 10n ** 18n };
  m = await confirm(h, m);
  assert.match(m.text, /price moved/);
  assert.ok(!h.calls.some(c => c[0] === 'sendSolana'));
});

test('no Relay fee address: outside EVM tokens cannot be bought with cash, and nothing is quoted', async () => {
  const h = harness({ relayFee: null });
  let m = await h.say('tg:1', 'text', { text: OUTSIDE });
  m = await h.say('tg:1', 'button', { data: on(m, 'cb', '10') });
  assert.match(m.text, /Relay fee address set up/);
  assert.ok(!h.calls.some(c => c[0] === 'quote'));
});

test('selling an EVM token into cash and moving USDC in: Relay to the Solana wallet, approve rewritten to the amount', async () => {
  const h = harness();
  let m = await h.say('tg:1', 'text', { text: OUTSIDE });
  m = await h.say('tg:1', 'button', { data: on(m, 'cs', '50') });
  assert.match(m.text, /Sell 1\.5 \$FOMO on BNB Chain/);
  assert.match(m.text, /You get about \$2\.90 in cash/);
  m = await confirm(h, m);
  const sell = h.calls.find(c => c[0] === 'sendEvm')[1];
  assert.equal(APPROVE.decodeFunctionData('approve', sell.txs[0].data)[1], 15n * 10n ** 17n);
  const body = h.calls.filter(c => c[0] === 'quote').at(-1)[1];
  assert.equal(body.destinationChainId, RELAY_SOLANA_ID); assert.equal(body.recipient, h.wallets.defaultWallet('tg:1', 'solana').address);
  // The 1% app fee, with the trader's 15% cashback share as a second app fee to the rewards wallet (22 Dec 2026).
  assert.deepEqual(body.appFees, [{ recipient: getAddress(FEE_TO), fee: '70' }, { recipient: h.store.wallets('sys:rewards', 'evm')[0].address, fee: '30' }]);
  await h.engine.relayWatch;
  m = await h.say('tg:1', 'button', { data: 'cm:bnb-mainnet' });
  assert.match(m.text, /Move 5 USDC from BNB Chain into your Solana cash/);
  m = await confirm(h, m);
  const move = h.calls.filter(c => c[0] === 'quote').at(-1)[1];
  assert.equal(move.originCurrency, BNB_USDC); assert.equal(move.appFees, undefined, 'no Elpida fee on moving your own USDC');
  await h.engine.relayWatch;
  assert.match(h.sent.at(-1).text, /Your USDC arrived\. It is in your cash now/);
});

test('the server reads the Relay key and fee address from its environment', () => {
  const c = botConfig({ ELPIDA_BOT_KEY: 'x'.repeat(64), TELEGRAM_BOT_TOKEN: '1:abc', RELAY_API_KEY: 'rk', ELPIDA_RELAY_FEE_ADDRESS: FEE_TO });
  if (c.enabled) { assert.equal(c.relayKey, 'rk'); assert.equal(c.relayFeeAddress, FEE_TO); }
  assert.equal(new PublicKey(USDC_MINT).toBase58(), USDC_MINT);
});

test('launch from cash: a short EVM launch buys exactly the missing coin through Relay, then the launch review comes back', async () => {
  const h = harness();
  h.wallets.ensureDefaults('tg:1', 'telegram');
  const evm = h.wallets.defaultWallet('tg:1', 'evm');
  h.engine.launcher = { quote: async () => ({ balance: 10n ** 16n, total: 10n ** 17n, gasCost: 10n ** 15n }) };
  const reviews = [];
  h.engine.launchReview = async (userId, io) => { reviews.push({ ...h.engine.session(userId).draft }); return io.send({ text: 'launch review' }); };
  const s = h.engine.session('tg:1'); s.flow = 'launch'; s.step = 'review';
  s.draft = { chain: 'bnb-mainnet', tier: 't', name: 'Moon', symbol: 'MOON', feeBps: 100, wallet: evm.id, firstBuy: String(5n * 10n ** 16n) };
  let m = await h.say('tg:1', 'button', { data: 'cf' });
  assert.match(m.text, /BNB from your cash/);
  assert.match(m.text, /at most \$/);
  assert.match(m.text, /Then your launch review comes back/);
  assert.match(m.text, /No Elpida fee/);
  const body = h.calls.find(c => c[0] === 'quote')[1];
  assert.equal(body.tradeType, 'EXACT_OUTPUT'); assert.equal(body.destinationCurrency, '0x0000000000000000000000000000000000000000');
  assert.equal(body.recipient, evm.address); assert.equal(body.destinationChainId, 56);
  assert.equal(BigInt(body.amount), (10n ** 17n + 10n ** 15n - 10n ** 16n) * 10500n / 10000n, 'the gap plus 5%');
  assert.equal(body.appFees, undefined);
  await confirm(h, m);
  const send = h.calls.find(c => c[0] === 'sendSolana')[1];
  assert.equal(send.o.amount, 30_000_000n * 10_300n / 10_000n, 'at most the quoted cash plus slippage');
  await h.engine.relayWatch;
  assert.ok(h.sent.some(x => /Your BNB on BNB Chain arrived/.test(x.text ?? '')));
  assert.equal(reviews.length, 1); assert.equal(reviews[0].name, 'Moon', 'the launch details come back');
  assert.equal(h.engine.session('tg:1').step, 'review');
});

test('launch from cash on Solana: Jupiter, only into the cash wallet, sized from SOL\'s price', async () => {
  const h = harness();
  h.wallets.ensureDefaults('tg:1', 'telegram');
  const sol = h.wallets.defaultWallet('tg:1', 'solana').address;
  const plan = await h.engine.fuelPlan('tg:1', { chain: 'solana', address: sol, need: 5_000_000n });
  assert.equal(plan.route, 'jupiter'); assert.equal(plan.units, String(7_000_000n * 103n / 100n + 10_000n));
  await assert.rejects(h.engine.fuelPlan('tg:1', { chain: 'solana', address: Keypair.generate().publicKey.toBase58(), need: 1n }), /only your default Solana wallet/);
});

test('an Elpida token on an EVM network: cash buys the coin first, then the curve buy is reviewed', async () => {
  const h = harness();
  const id = h.engine.keepCard('tg:1', { chain: 'bnb-mainnet', address: OUTSIDE, symbol: 'ELP', decimals: 18, elpida: { feeBps: 100, native: true } });
  let m = await h.say('tg:1', 'button', { data: `xr:${id}` }).catch(() => null);
  assert.deepEqual(h.engine.cashCardRows({ chain: 'bnb-mainnet', elpida: { native: true } }, 'z', 'tg:1').flat().map(b => b.data), ['cb:z:a50', 'cb:z:a100', 'cb:z:a500', 'cx:z', 'cs:z:a50', 'cs:z:a100', 'cs:z:a500', 'cs:z:x'], 'buys, and sales to cash since 28 Dec 2026');
  const buys = [];
  h.engine.cardReview = async (userId, io, cardId, side, amount) => { buys.push({ side, amount, card: h.engine.cardOf(userId, cardId) }); return io.send({ text: 'buy review' }); };
  m = await h.say('tg:1', 'button', { data: `cb:${id}:25` });
  assert.match(m.text, /BNB from your cash/);
  assert.match(m.text, /Then you review the buy of \$ELP/);
  const body = h.calls.find(c => c[0] === 'quote')[1];
  assert.equal(body.tradeType, 'EXACT_INPUT'); assert.equal(body.amount, '25000000'); assert.equal(body.appFees, undefined);
  await confirm(h, m);
  await h.engine.relayWatch;
  assert.equal(buys.length, 1); assert.equal(buys[0].side, 'buy'); assert.equal(buys[0].card.symbol, 'ELP');
  assert.equal(buys[0].amount, 99n * 10n ** 18n * 98n / 100n * 9700n / 10000n, 'the guaranteed amount, less 3% kept for gas');
});

test('tokenized stocks trade with cash like any token, with no region question (Malik, 21 Dec: "let it without a gate")', async () => {
  const h = harness();
  const stock = (await import('../config/stocks/base-mainnet.json', { with: { type: 'json' } })).default.stocks[0];
  const id = h.engine.keepCard('tg:1', { chain: 'base-mainnet', address: stock.address, symbol: stock.symbol, decimals: stock.decimals, elpida: null });
  const m = await h.say('tg:1', 'button', { data: `cb:${id}:50` });
  assert.match(m.text, /Review your buy with cash/);
  assert.doesNotMatch(m.text, /region|country/i);
  const body = h.calls.find(c => c[0] === 'quote')[1];
  assert.equal(body.destinationChainId, 8453); assert.equal(body.destinationCurrency.toLowerCase(), stock.address.toLowerCase());
  // The 1% app fee, with the trader's 15% cashback share as a second app fee to the rewards wallet (22 Dec 2026).
  assert.deepEqual(body.appFees, [{ recipient: getAddress(FEE_TO), fee: '70' }, { recipient: h.store.wallets('sys:rewards', 'evm')[0].address, fee: '30' }]);
});

test('Relay keys: a refused main key switches to the backup once and tells the admins; a 429 retries on the same key', async () => {
  const { RelayClient } = await import('../apps/bots/core/relay.mjs');
  const seen = [], failovers = [];
  const answers = [{ status: 401 }, { status: 429 }, { status: 200, body: { chains: [{ id: 1 }] } }];
  const fetchImpl = async (url, init) => { seen.push(init.headers['x-api-key']); const a = answers.shift(); return { ok: a.status === 200, status: a.status, headers: { get: () => null }, json: async () => a.body ?? {} }; };
  const c = new RelayClient({ fetchImpl, apiKey: 'main', backupKey: 'spare', onFailover: s => failovers.push(s), sleep: async () => {} });
  await c.chains();
  assert.deepEqual(seen, ['main', 'spare', 'spare'], 'the 429 asked again with the same (backup) key');
  assert.deepEqual(failovers, [401]);
  // Without a backup, a refused key is just an error; rate limits never switch keys.
  const only = new RelayClient({ fetchImpl: async () => ({ ok: false, status: 429, headers: { get: () => null }, json: async () => ({}) }), apiKey: 'main', sleep: async () => {} });
  await assert.rejects(only.chains(), /busy/);
  // The engine tells each Telegram admin.
  const h = harness(), told = [];
  h.engine.admins = new Set(['tg:6744346194', 'tg:7487712982']); h.engine.deliver = async (id, m) => { told.push([id, m.text]); };
  h.engine.relayKeyFailed(401);
  assert.equal(told.length, 2); assert.match(told[0][1], /switched to the backup key/);
});

test('Robinhood Chain\'s USDG can be moved into cash', async () => {
  const h = harness();
  h.engine.networks = [...h.engine.networks, { key: 'robinhood-mainnet', name: 'Robinhood Chain', chainId: 4663, kind: 'evm', nativeCurrency: { symbol: 'ETH', decimals: 18 }, explorer: 'https://x.example', payoutStable: { address: '0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168', symbol: 'USDG', decimals: 6 } }];
  h.engine.tokenTools.tokenBalance = async (p, token) => (token === '0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168' ? 7_000_000n : 0n);
  const m = await h.say('tg:1', 'button', { data: 'cash' });
  assert.match(m.text, /Robinhood Chain: 7 USDG/);
  assert.ok((m.buttons ?? []).flat().some(b => b.data === 'cm:robinhood-mainnet'));
});

test('Elpida\'s own Solana tokens carry the 1% bot fee with cash, like outside tokens (28 Dec 2026)', async () => {
  const h = harness();
  const id = h.engine.keepCard('tg:1', { chain: 'solana', address: MINT, symbol: 'ELP', decimals: 6, program: TOKEN_PROGRAM, elpida: { solana: true } });
  const m = await h.say('tg:1', 'button', { data: `cb:${id}:10` });
  assert.doesNotMatch(m.text, /Elpida (bot )?fee|Route|Cashback|Blue buttons|before the trade stops|Trading fee/, 'reviews and cards stay lean (22 Dec 2026)');
  await confirm(h, m);
  assert.equal(h.calls.find(c => c[0] === 'fee')[1].units, 100_000n);
  assert.equal(h.calls.filter(c => c[0] === 'solOrder').at(-1)[1].amount, 10_000_000n - 100_000n);
});

// Rewards on cash trades (Malik, 22 Dec 2026: "Yes, add it"): USDC balances, set aside inside each trade.
test('a Solana cash trade splits the USDC fee with the rewards wallet in one transaction; the cashback is claimed to cash', async () => {
  const h = harness();
  const conn = h.engine.solanaConnection();
  conn.getAccountInfo = async () => ({ data: Buffer.alloc(165) });          // the rewards wallet's and the user's USDC accounts are open
  h.engine.cashTools.feeSplit = async a => { h.calls.push(['feeSplit', a]); return 'sig'; };
  h.engine.anyTokenTools.lookup = async () => [{ chain: 'solana', symbol: 'SOLX', name: 'Solx', priceUsd: 1, mcap: 1e6, liquidityUsd: 1e5 }];
  await h.say('tg:1', 'command', { command: 'rewards' });
  for (let i = 0; i < 4; i++) {
    let m = await h.say('tg:1', 'text', { text: MINT });
    m = await h.say('tg:1', 'button', { data: data(m).find(d => d.startsWith('cb:') && d.endsWith(':250')) ?? data(m).find(d => d.startsWith('cb:')) });
    await confirm(h, m);
  }
  const split = h.calls.find(c => c[0] === 'feeSplit')[1];
  const vault = h.store.wallets('sys:rewards', 'solana')[0].address;
  assert.equal(split.parts[0].to, SOL_TREASURY);
  assert.equal(split.parts[1].to, vault);
  assert.equal(split.parts[1].units * 70n, split.parts[0].units * 30n, '70% treasury, 30% rewards wallet');
  const b = h.store.rewardBalances('tg:1').find(r => r.chain === 'cash-sol');
  assert.ok(b.cash > 0n);
  let m = await h.say('tg:1', 'command', { command: 'rewards' });
  assert.match(m.text, /Cash on Solana: \*\*[\d.]+ USDC\*\*/);
  h.store.credit({ userId: 'tg:1', chain: 'cash-sol', kind: 'ref', amount: 2_000_000n, source: 'tg:2', tx: 'x' });   // past the $1 minimum
  {
    const total = h.store.rewardBalances('tg:1').find(r => r.chain === 'cash-sol').available;
    m = await h.say('tg:1', 'button', { data: 'rw:c:cash-sol' });
    assert.match(m.text, /Elpida pays the network fee/);
    m = await confirm(h, m);
    const sent = h.calls.filter(c => c[0] === 'fee').at(-1)[1];
    assert.equal(sent.to, h.wallets.defaultWallet('tg:1', 'solana').address);
    assert.equal(sent.units, total);
    assert.match(m.text, /Claimed .* USDC/);
  }
});

test('a Relay cash trade adds the rewards wallet as a second app fee and books the cashback once Relay delivers', async () => {
  const h = harness();
  let m = await h.say('tg:1', 'text', { text: OUTSIDE });
  m = await h.say('tg:1', 'button', { data: data(m).find(d => d.startsWith('cb:')) });
  await confirm(h, m);
  await h.engine.relayWatch;
  const body = h.calls.filter(c => c[0] === 'quote').at(-1)[1];
  const vault = h.store.wallets('sys:rewards', 'evm')[0].address;
  assert.deepEqual(body.appFees.map(f => f.recipient), [getAddress(FEE_TO), vault]);
  const b = h.store.rewardBalances('tg:1').find(r => r.chain === 'cash-relay');
  assert.equal(b.cash, BigInt(body.amount) * 30n / 10000n, '30 basis points of the cash spent');
});

test('Cash via Relay is claimed by Relay paying the user\'s EVM wallet from the rewards wallet\'s app fees, after a checked signature', async () => {
  const h = harness();
  await h.say('tg:1', 'command', { command: 'start' });
  const vault = h.engine.rewardVault('evm').address, user = h.wallets.defaultWallet('tg:1', 'evm').address;
  h.store.credit({ userId: 'tg:1', chain: 'cash-relay', kind: 'cash', amount: 2_500_000n, source: 'tg:1', tx: REQ });
  const relay = h.engine.cashTools.client();
  relay.appFeeBalances = async w => { h.calls.push(['balances', w]); return [{ chainId: 8453, currency: '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913', symbol: 'USDC', decimals: 6, amount: 9_000_000n, minimum: 100_000n }]; };
  relay.claimAppFee = async a => { h.calls.push(['claimAppFee', { ...a, signer: a.signer.address }]); return { requestId: 'claim-123456', amount: a.amount }; };
  let m = await h.say('tg:1', 'button', { data: 'rw:c:cash-relay' });
  assert.match(m.text, /Relay sends it as USDC on Base/);
  m = await confirm(h, m);
  const claim = h.calls.find(c => c[0] === 'claimAppFee')[1];
  assert.equal(claim.wallet, vault); assert.equal(claim.signer, vault); assert.equal(claim.recipient, user);
  assert.equal(claim.amount, 2_500_000n); assert.equal(claim.chainId, 8453);
  assert.match(m.text, /Relay is paying 2\.5 USDC/);
  assert.equal(h.store.rewardBalances('tg:1').find(r => r.chain === 'cash-relay').available, 0n);
});

test('Relay\'s staged claim is signed only when it pays exactly what was asked', async () => {
  const { RelayClient } = await import('../apps/bots/core/relay.mjs');
  const { Wallet } = await import('ethers');
  const signer = Wallet.createRandom(), recipient = '0x' + '2'.repeat(40), currency = '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913';
  const posted = [];
  const staged = to => ({ steps: [{ id: 'authorize', kind: 'signature', items: [{ data: {
    sign: { domain: { name: 'Relay', version: '1', chainId: 8453 }, primaryType: 'AppFeeClaim', types: { AppFeeClaim: [{ name: 'wallet', type: 'address' }, { name: 'recipient', type: 'address' }, { name: 'chainId', type: 'uint256' }, { name: 'currency', type: 'address' }, { name: 'amount', type: 'uint256' }, { name: 'nonce', type: 'uint256' }, { name: 'expiry', type: 'uint256' }] },
      value: { wallet: signer.address, recipient: to, chainId: 8453, currency, amount: '1000000', nonce: '77', expiry: '9999999999' } },
    post: { endpoint: '/execute/permits/v2', method: 'POST', body: { kind: 'claim', requestId: 'req77abc' } } } }] }] });
  const make = to => new RelayClient({ fetchImpl: async (url, init) => { posted.push([url, init?.body]); return { ok: true, status: 200, json: async () => (url.includes('/claim/v2') ? staged(to) : { message: 'ok' }) }; } });
  const r = await make(recipient).claimAppFee({ wallet: signer.address, signer, chainId: 8453, currency, amount: 1_000_000n, recipient });
  assert.equal(r.requestId, 'req77abc');
  assert.ok(posted.at(-1)[0].includes('/execute/permits/v2?signature=0x'));
  posted.length = 0;
  await assert.rejects(make('0x' + '3'.repeat(40)).claimAppFee({ wallet: signer.address, signer, chainId: 8453, currency, amount: 1_000_000n, recipient }), /did not match/);
  assert.ok(!posted.some(([u]) => u.includes('/execute/permits')), 'nothing signed or sent');
});

// Cash on every Elpida network (Malik, 28 Dec 2026: "Yes, add to bot").
function nativeQuote(user, chainId, { value = 10n ** 15n, to = RELAY_EVM, out = 2_000_000n } = {}) {
  return { steps: [{ id: 'deposit', kind: 'transaction', requestId: REQ, items: [{ data: { chainId, from: user, to, data: '0x1234', value: String(value), gas: '100000' } }] }],
    details: { currencyIn: { amount: String(value), amountUsd: '2.1' }, currencyOut: { amount: String(out), minimumAmount: String(out), amountUsd: '2' }, timeEstimate: 15 } };
}

test('a quote that starts from the network\'s coin: sent only to Relay, never more than chosen, and no approvals', async () => {
  const { checkRelayQuote } = await import('../apps/bots/core/relay.mjs');
  const user = '0x' + 'c'.repeat(40), targets = new Set([RELAY_EVM]), opts = { originChainId: 56, user, currency: '0x0000000000000000000000000000000000000000', amount: 10n ** 15n, targets };
  const q = checkRelayQuote(nativeQuote(user, 56), opts);
  assert.equal(q.transactions.length, 1); assert.equal(q.transactions[0].value, 10n ** 15n);
  assert.throws(() => checkRelayQuote(nativeQuote(user, 56, { value: 10n ** 15n + 1n }), opts), /sends more than you chose/);
  assert.throws(() => checkRelayQuote(nativeQuote(user, 56, { to: '0x' + 'd'.repeat(40) }), opts), /does not trust/);
  assert.throws(() => checkRelayQuote(nativeQuote(user, 56), { ...opts, currency: OUTSIDE }), /did not match/, 'a token quote still sends no coin');
});

test('an Elpida EVM token sells to cash: the curve sale, then its coin into cash through Relay, held to the review', async () => {
  const h = harness();
  const id = h.engine.keepCard('tg:1', { chain: 'bnb-mainnet', address: OUTSIDE, symbol: 'ELP', decimals: 18, elpida: { feeBps: 100, native: true } });
  h.wallets.ensureDefaults('tg:1', 'telegram');
  let bal = 10n ** 16n; const evm = h.wallets.defaultWallet('tg:1', 'evm');
  h.engine.providerFor = () => ({ getBalance: async () => bal });
  const token = { address: OUTSIDE, symbol: 'ELP', name: 'Elp', native: true, feeBps: 100 };
  h.engine.tokenTools = { findToken: async () => token, tokenBalance: async () => 4n * 10n ** 18n, quoteTrade: async ({ amountIn }) => ({ out: amountIn / 1000n }) };
  const sales = []; h.engine.runTokenAction = async (u, io, action, p) => { sales.push([action, p.amount, p.botFee.bps]); bal += 2n * 10n ** 15n; return io.send({ text: 'sold on the curve' }); };
  h.engine.relay = () => ({ chains: async () => new Map([[RELAY_SOLANA_ID, { disabled: false, targets: new Set([RELAY_SOL]) }], [56, { disabled: false, targets: new Set([RELAY_EVM]) }]]),
    quote: async body => { h.calls.push(['quote', body]); return nativeQuote(evm.address, 56, { value: BigInt(body.amount), out: BigInt(body.amount) * 600n / 10n ** 12n }); } });
  let m = await h.say('tg:1', 'button', { data: `cs:${id}:50` });
  assert.match(m.text, /Review your sale to cash/); assert.match(m.text, /Sell 2 \$ELP on its Elpida curve on BNB Chain/); assert.match(m.text, /stays in your wallet/);
  const body = h.calls.find(c => c[0] === 'quote')[1];
  assert.equal(body.originCurrency, '0x0000000000000000000000000000000000000000'); assert.equal(body.originChainId, 56); assert.equal(body.amount, String(2n * 10n ** 15n * 99n / 100n), 'the coin the sale brings, after the 1% bot fee');
  m = await confirm(h, m);
  assert.deepEqual(sales, [['sell', String(2n * 10n ** 18n), 100]]);
  const sent = h.calls.find(c => c[0] === 'sendEvm')[1];
  assert.equal(sent.txs[0].value, 2n * 10n ** 15n, 'what the sale actually brought');
  await h.engine.relayWatch;
  assert.match(h.sent.at(-1).text, /Your cash from selling \$ELP arrived/);
});

test('cash buttons go on networks Relay does not carry or that failed the admin\'s check', async () => {
  const h = harness({});
  h.engine.relayKey = 'k';
  h.engine.relayChainsSeen = { at: 1_000_000_000_000, map: new Map([[RELAY_SOLANA_ID, { disabled: false, targets: new Set() }], [56, { disabled: true, targets: new Set() }], [8453, { disabled: false, targets: new Set() }]]) };
  assert.deepEqual(h.engine.cashCardRows({ chain: 'bnb-mainnet', elpida: null }, 'z'), [], 'switched off at Relay');
  assert.ok(h.engine.cashCardRows({ chain: 'base-mainnet', elpida: null }, 'z').length);
  assert.ok(h.engine.cashCardRows({ chain: 'solana', elpida: null }, 'z').length, 'Solana cash always works');
  h.engine.cashChecks = new Map([['base-mainnet', { ok: false, at: 1_000_000_000_000 }]]);
  assert.deepEqual(h.engine.cashCardRows({ chain: 'base-mainnet', elpida: null }, 'z'), [], 'failed the admin check');
  const id = h.engine.keepCard('tg:1', { chain: 'base-mainnet', address: OUTSIDE, symbol: 'X', decimals: 18, elpida: null });
  assert.match((await h.say('tg:1', 'button', { data: `cb:${id}:10` })).text, /Cash cannot reach Base right now/);
});

test('admin: cash routes asks Relay both ways on each network, with the admin\'s wallets, and sends nothing', async () => {
  const h = harness();
  h.engine.admins = new Set(['tg:1']);
  const evm = () => h.wallets.defaultWallet('tg:1', 'evm').address;
  h.engine.relay = () => ({ chains: async () => new Map([[RELAY_SOLANA_ID, { disabled: false, targets: new Set([RELAY_SOL]) }], [56, { disabled: false, targets: new Set([RELAY_EVM]) }]]),
    quote: async body => { h.calls.push(['quote', body]); return body.originChainId === RELAY_SOLANA_ID ? solQuote(body.user, BigInt(body.amount), { out: 10n ** 15n }) : nativeQuote(evm(), 56, { value: BigInt(body.amount) }); } });
  await h.say('tg:1', 'command', { command: 'start' });
  const m = await h.say('tg:1', 'button', { data: 'ad:cash' });
  assert.match(m.text, /\{e:yes\} BNB Chain/); assert.match(m.text, /\{e:no\} Base: buy: Relay does not list this network/);
  assert.match(m.text, /Cash buttons are hidden on Base for 6 hours/);
  assert.equal(h.calls.filter(c => c[0] === 'quote').length, 2, 'one quote each way on BNB Chain');
  assert.ok(!h.calls.some(c => c[0] === 'sendEvm' || c[0] === 'sendSolana'), 'nothing sent');
  assert.equal(h.engine.cashReaches('base-mainnet'), false); assert.equal(h.engine.cashReaches('bnb-mainnet'), true);
});
