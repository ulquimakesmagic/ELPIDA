// Payout messages and "Move rewards to cash" (Malik, 28 Dec 2026: "add a button and also for every payout round user
// gets notifed even for send aswell").
import test from 'node:test';
import assert from 'node:assert/strict';
import { Keypair } from '@solana/web3.js';
import { Interface, MaxUint256 } from 'ethers';
import { BotStore } from '../apps/bots/core/store.mjs';
import { WalletService } from '../apps/bots/core/wallets.mjs';
import { CodeGuard } from '../apps/bots/core/auth.mjs';
import { BotEngine } from '../apps/bots/core/engine.mjs';
import { RELAY_SOLANA_ID } from '../apps/bots/core/relay.mjs';
import { USDC_MINT } from '../apps/bots/core/cash.mjs';
import { VAULT_USER } from '../apps/bots/core/rewards.mjs';
import { V2Keeper } from '../apps/api/v2-keeper.mjs';

const KEY = Buffer.alloc(32, 7), TREASURY = '0x' + 'f'.repeat(40), FEE_TO = '0x' + 'e'.repeat(40);
const BNB_USDC = '0x8AC76a51cc950d9822D68b83fE1Ad97B32Cd580d', BASE_USDC = '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913', OTHER = '0x04f23F6510664a154a54dB920C910f9116C37777';
const RELAY_EVM = '0x' + 'a'.repeat(40), RELAY_SOL = Keypair.generate().publicKey.toBase58(), REQ = '0x' + '1'.repeat(64);
const net = (key, name, symbol, chainId, extra = {}) => ({ key, name, chainId, kind: 'evm', mainnet: true, explorer: 'https://x.example', nativeCurrency: { symbol, decimals: 18 }, v2: { shared: { treasury: TREASURY } }, ...extra });
const BNB = net('bnb-mainnet', 'BNB Chain', 'BNB', 56, { payoutStable: { address: BNB_USDC, symbol: 'USDC', decimals: 18 } });
const BASE = net('base-mainnet', 'Base', 'ETH', 8453, { payoutStable: { address: BASE_USDC, symbol: 'USDC', decimals: 6 } });
const APPROVE = new Interface(['function approve(address,uint256) returns (bool)']);
const evmQuote = (user, chainId, token, out) => ({ steps: [
  { id: 'approve', kind: 'transaction', items: [{ data: { chainId, from: user, to: token, data: APPROVE.encodeFunctionData('approve', [RELAY_EVM, MaxUint256]), value: '0' } }] },
  { id: 'deposit', kind: 'transaction', requestId: REQ, items: [{ data: { chainId, from: user, to: RELAY_EVM, data: '0x1234', value: '0', gas: '200000' } }] }],
details: { currencyIn: { amount: '1', amountUsd: '3' }, currencyOut: { amount: String(out), minimumAmount: String(out), amountUsd: '2.9' }, timeEstimate: 20 } });

function harness({ bnb = 5n * 10n ** 18n, base = 7_000_000n, gas = { 'bnb-mainnet': 10n ** 16n, 'base-mainnet': 10n ** 15n } } = {}) {
  const t = 1_000_000_000_000;
  const store = new BotStore(':memory:', { now: () => t }), wallets = new WalletService({ store, masterKey: KEY }), codes = new CodeGuard({ store, masterKey: KEY, now: () => t });
  const calls = [], sent = [], delivered = [];
  const connection = { getBalance: async () => 50_000_000, getTokenAccountBalance: async () => ({ value: { amount: '1000000' } }) };
  const engine = new BotEngine({ store, wallets, codes, networks: [BNB, BASE], providerFor: n => ({ key: n.key, getBalance: async () => gas[n.key] ?? 0n }), now: () => t, solanaConnection: () => connection, eventsPerMinute: 1000, market: async () => [],
    solanaLauncher: null, publishMetadata: async () => 'ipfs://x', relayFeeAddress: FEE_TO, jupiterKey: 'k' });
  engine.tokenTools = { findToken: async () => { throw new Error('not Elpida'); }, tokenBalance: async (p, token) => (token === BNB_USDC ? bnb : token === BASE_USDC ? base : 0n) };
  engine.anyTokenTools = { lookup: async () => [], evmToken: async () => null };
  const chains = new Map([[RELAY_SOLANA_ID, { disabled: false, targets: new Set([RELAY_SOL]) }], [56, { disabled: false, targets: new Set([RELAY_EVM]) }], [8453, { disabled: false, targets: new Set([RELAY_EVM]) }]]);
  const relay = { chains: async () => chains, quote: async body => { calls.push(['quote', body]); return evmQuote(body.user, body.originChainId, body.originCurrency, body.originChainId === 56 ? 4_900_000n : 6_850_000n); } };
  engine.cashTools = {
    client: () => relay,
    sendEvm: async (signer, txs) => { calls.push(['sendEvm', { txs, from: signer.address }]); return '0x' + 'b'.repeat(64); },
    wait: async (client, requestId) => { calls.push(['wait', requestId]); return { phase: 'done', hash: null }; },
  };
  engine.deliver = async (userId, m) => { delivered.push({ userId, ...m }); return {}; };
  const io = { send: async m => { sent.push(m); return {}; }, deleteIncoming: async () => {} };
  const say = async (user, type, extra) => { await engine.handle({ userId: user, platform: 'telegram', account: `@${user.slice(3)}`, type, ...extra }, io); return sent.at(-1); };
  return { store, engine, wallets, calls, sent, delivered, say };
}
const data = m => (m?.buttons ?? []).flat().map(b => b.data).filter(Boolean);

test('a payout round tells each bot user it paid, once, with a button to move USDC into cash', async () => {
  const h = harness();
  await h.say('tg:1', 'command', { command: 'start' }); await h.say('tg:2', 'command', { command: 'start' });
  const a = h.wallets.defaultWallet('tg:1', 'evm').address, b = h.wallets.defaultWallet('tg:2', 'evm').address;
  const e = { network: 'base-mainnet', kind: 'airdrop', round: 4, asset: BASE_USDC, tx: '0x' + 'c'.repeat(64),
    payments: [{ account: a.toLowerCase(), amount: '12340000' }, { account: b, amount: '500000' }, { account: '0x' + '9'.repeat(40), amount: '1' }] };
  assert.equal(await h.engine.notifyPayout(e), 2, 'the stranger outside the bot is not told');
  const one = h.delivered.find(d => d.userId === 'tg:1');
  assert.match(one.text, /Elpida paid you: Trader airdrop/);
  assert.match(one.text, /\*\*12\.34 USDC\*\* on \{e:\w+\} Base/);
  assert.match(one.text, /https:\/\/x\.example\/tx\/0x/);
  assert.ok(data(one).includes('cma'), 'Move rewards to cash');
  assert.equal(await h.engine.notifyPayout(e), 0, 'a resumed round is not told twice');
  assert.equal(h.delivered.length, 2);
  assert.equal(h.store.db.prepare("SELECT COUNT(*) AS n FROM bot_audit WHERE action='payout_received'").get().n, 2);
});

test('payouts in the network coin or a token get no move button; Elpida\'s own wallets are never told', async () => {
  const h = harness();
  await h.say('tg:1', 'command', { command: 'start' });
  const a = h.wallets.defaultWallet('tg:1', 'evm').address;
  await h.engine.notifyPayout({ network: 'bnb-mainnet', kind: 'holder', round: 2, asset: '0x0000000000000000000000000000000000000000', tx: null, payments: [{ account: a, amount: String(25n * 10n ** 15n) }] });
  const m = h.delivered.at(-1);
  assert.match(m.text, /Holder rewards/); assert.match(m.text, /0\.025 BNB/);
  assert.ok(!data(m).includes('cma'));
  h.engine.tokenInfo = async () => ({ symbol: 'MOON', decimals: 18 });
  await h.engine.notifyPayout({ network: 'bnb-mainnet', kind: 'token', token: OTHER, round: 9, asset: OTHER, payments: [{ account: a, amount: String(3n * 10n ** 18n) }] });
  assert.match(h.delivered.at(-1).text, /Token holder rewards from \$MOON/);
  // A system wallet at the same address (as a test can make): only the person is told.
  h.store.db.prepare("INSERT INTO bot_wallets (user_id, kind, address, label, sealed, origin, created_at) VALUES (?, 'evm', ?, 'Rewards', 'x', 'generated', 0)").run(VAULT_USER, a);
  const before = h.delivered.length;
  assert.equal(await h.engine.notifyPayout({ network: 'bnb-mainnet', kind: 'airdrop', round: 3, asset: BNB_USDC, payments: [{ account: a, amount: '1' }] }), 1);
  assert.deepEqual(h.delivered.slice(before).map(d => d.userId), ['tg:1']);
});

test('USDC paid on Solana to the cash wallet is already cash', async () => {
  const h = harness();
  await h.say('tg:1', 'command', { command: 'start' });
  const sol = h.wallets.defaultWallet('tg:1', 'solana').address;
  await h.engine.notifyPayout({ network: 'solana', kind: 'airdrop', round: '2026-11:USDC', asset: USDC_MINT, symbol: 'USDC', decimals: 6, tx: '5'.repeat(88), payments: [{ account: sol, amount: '3000000' }] });
  const m = h.delivered.at(-1);
  assert.match(m.text, /\*\*3 USDC\*\* on .* Solana/); assert.match(m.text, /in your cash now/);
  assert.ok(!data(m).includes('cma'));
  await h.engine.notifyPayout({ network: 'solana', kind: 'creator', token: null, round: 'creator:7', asset: 'native', tx: '6'.repeat(88), payments: [{ account: sol, amount: '1500000000' }] });
  assert.match(h.delivered.at(-1).text, /Creator fees[\s\S]*1\.5 SOL/);
});

test('Move rewards to cash: every network with dollars in one review, then each move runs and is held to its quote', async () => {
  const h = harness();
  await h.say('tg:1', 'command', { command: 'start' });
  let m = await h.say('tg:1', 'button', { data: 'cash' });
  assert.ok(data(m).includes('cma'), 'Move all on /cash when two networks hold dollars');
  m = await h.say('tg:1', 'button', { data: 'cma' });
  assert.match(m.text, /move your rewards into cash/);
  assert.match(m.text, /BNB Chain: 5 USDC → about \$4\.90/); assert.match(m.text, /Base: 7 USDC → about \$6\.85/);
  assert.match(m.text, /about \*\*\$11\.75\*\*/);
  await h.say('tg:1', 'button', { data: data(m).find(d => d.startsWith('ok:')) });
  await h.engine.relayWatch;
  const sends = h.calls.filter(c => c[0] === 'sendEvm');
  assert.equal(sends.length, 2);
  const quotes = h.calls.filter(c => c[0] === 'quote').map(c => c[1]);
  assert.ok(quotes.every(q => q.destinationCurrency === USDC_MINT), 'into Solana cash');
  assert.ok(quotes.every(q => q.appFees?.length === 1 && q.appFees[0].recipient.toLowerCase() === FEE_TO && q.appFees[0].fee === '100'), 'Elpida\'s 1% as a Relay app fee ("take the 1%")');
  assert.match(m.text, /Elpida's 1% fee/);
  assert.ok(h.sent.some(s => /Your USDC arrived/.test(s.text)));
});

test('Move rewards to cash leaves out a network with no coin for the network fee and says why', async () => {
  const h = harness({ gas: { 'bnb-mainnet': 10n ** 16n, 'base-mainnet': 0n } });
  await h.say('tg:1', 'command', { command: 'start' });
  let m = await h.say('tg:1', 'button', { data: 'cma' });
  assert.match(m.text, /BNB Chain: 5 USDC → about/);
  assert.match(m.text, /Not moving now[\s\S]*Base: 7 USDC stays, it needs a little ETH there for the network fee/);
  const h2 = harness({ bnb: 0n, base: 0n });
  await h2.say('tg:1', 'command', { command: 'start' });
  m = await h2.say('tg:1', 'button', { data: 'cma' });
  assert.match(m.text, /holds no rewards to move/);
});

test('a single move from /cash stays free; Move rewards to cash needs the fee address', async () => {
  const h = harness();
  await h.say('tg:1', 'command', { command: 'start' });
  const m = await h.say('tg:1', 'button', { data: 'cm:bnb-mainnet' });
  assert.match(m.text, /move USDC into cash/);
  assert.equal(h.calls.filter(c => c[0] === 'quote').at(-1)[1].appFees, undefined);
  h.engine.relayFeeAddress = null;
  const r = await h.say('tg:1', 'button', { data: 'cma' });
  assert.match(r.text, /None of your rewards can move[\s\S]*fee address/);
});

test('rewards screen offers Move rewards to cash', async () => {
  const h = harness();
  await h.say('tg:1', 'command', { command: 'start' });
  const m = await h.say('tg:1', 'button', { data: 'rw' });
  assert.ok(data(m).includes('cma'));
});

test('the EVM keeper tells onPaid what each pushed batch paid, and a slow or failing listener never stops it', async () => {
  const k = Object.create(V2Keeper.prototype);
  const seen = [];
  k.onPaid = async e => { seen.push(e); throw new Error('bot down'); };
  const w = { chain: 'base-mainnet', deployment: { usdcAirdrop: '0x' + '4'.repeat(40), usdcHolder: '0x' + '5'.repeat(40) } };
  assert.equal(k.payoutKind(w, { target: '0x' + '4'.repeat(40) }, 'distributor'), 'airdrop');
  assert.equal(k.payoutKind(w, { target: '0x' + '5'.repeat(40) }, 'distributor'), 'holder');
  assert.equal(k.payoutKind(w, { target: '0x' + '6'.repeat(40) }, 'vault'), 'token');
  k.tellPaid({ network: 'base-mainnet', kind: 'token', round: 1, asset: BASE_USDC, vault: { token: async () => OTHER }, tx: '0x1', payments: [{ account: '0x' + '2'.repeat(40), amount: '5' }] });
  await new Promise(r => setTimeout(r, 5));
  assert.equal(seen.length, 1); assert.equal(seen[0].token, OTHER); assert.equal(seen[0].vault, undefined);
  k.onPaid = null; k.tellPaid({ payments: [] });
});

test('payouts show in the user\'s /stats and in the admin\'s stats ("payout stats should also show in stats")', async () => {
  const h = harness();
  h.engine.admins = new Set(['tg:9']);
  await h.say('tg:1', 'command', { command: 'start' });
  const a = h.wallets.defaultWallet('tg:1', 'evm').address;
  await h.engine.notifyPayout({ network: 'base-mainnet', kind: 'airdrop', round: 1, asset: BASE_USDC, payments: [{ account: a, amount: '12500000' }] });
  await h.engine.notifyPayout({ network: 'base-mainnet', kind: 'holder', round: 1, asset: BASE_USDC, payments: [{ account: a, amount: '2500000' }] });
  let m = await h.say('tg:1', 'button', { data: 'stt:all' });
  assert.match(m.text, /Payouts received: \*\*2\*\* worth \*\*\$15\.00\*\*/);
  assert.match(m.text, /trader airdrop 1 · holder rewards 1/);
  assert.match(m.text, /Last: holder rewards, Base/);
  await h.say('tg:9', 'command', { command: 'start' });
  m = await h.say('tg:9', 'button', { data: 'ad:stats' });
  assert.match(m.text, /Payouts to bot users: \*\*2\*\* in 7 days \(1 users, \$15\.00\)/);
  const h2 = harness(); await h2.say('tg:1', 'command', { command: 'start' });
  m = await h2.say('tg:1', 'button', { data: 'stt:all' });
  assert.doesNotMatch(m.text, /Payouts received/, 'nothing shown before the first payout');
});

test('the server hands payout rounds to the bot once it has started, not only when starting it failed', async () => {
  const { readFileSync } = await import('node:fs');
  const src = readFileSync(new URL('../apps/api/server.mjs', import.meta.url), 'utf8');
  const start = src.indexOf('const chatBots='), wired = src.indexOf('if(chatBots)payoutListener=', start), caught = src.indexOf('chat_bots_unavailable', start);
  assert.ok(start > 0 && caught > start && wired > caught);
  assert.match(src.slice(caught, wired), /return null;\}\);/, 'the catch ends before the listener is set');
});
