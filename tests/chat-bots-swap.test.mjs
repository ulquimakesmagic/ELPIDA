// Swap across networks, stock payouts and message settings (Malik, 28 Dec 2026: "a swap for bridging across chains ...
// tokens that pay users out in the stock pair ... a command called alerts for all alert bot sends ... on, silent or mute").
import test from 'node:test';
import assert from 'node:assert/strict';
import { Keypair } from '@solana/web3.js';
import { Interface, MaxUint256 } from 'ethers';
import { BotStore } from '../apps/bots/core/store.mjs';
import { WalletService } from '../apps/bots/core/wallets.mjs';
import { CodeGuard } from '../apps/bots/core/auth.mjs';
import { BotEngine } from '../apps/bots/core/engine.mjs';
import { RELAY_SOLANA_ID, RELAY_SOL_NATIVE, RELAY_NATIVE } from '../apps/bots/core/relay.mjs';
import { USDC_MINT, usdcAccount } from '../apps/bots/core/cash.mjs';
import { TOKEN_PROGRAM } from '../apps/bots/core/token-movers.mjs';
import { SOL_MINT } from '../apps/bots/core/any-token.mjs';

const KEY = Buffer.alloc(32, 5), TREASURY = '0x' + 'f'.repeat(40), FEE_TO = '0x' + 'e'.repeat(40), SOL_TREASURY = Keypair.generate().publicKey.toBase58();
const BASE_USDC = '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913', STOCK = '0x04f23F6510664a154a54dB920C910f9116C37777', CURVE = '0x' + '7'.repeat(40);
const BONK = Keypair.generate().publicKey.toBase58(), WIF = Keypair.generate().publicKey.toBase58();
const RELAY_EVM = '0x' + 'a'.repeat(40), RELAY_SOL = Keypair.generate().publicKey.toBase58(), REQ = '0x' + '1'.repeat(64);
const net = (key, name, symbol, chainId, extra = {}) => ({ key, name, chainId, kind: 'evm', mainnet: true, explorer: 'https://x.example', nativeCurrency: { symbol, decimals: 18 }, v2: { shared: { treasury: TREASURY } }, ...extra });
const BASE = net('base-mainnet', 'Base', 'ETH', 8453, { payoutStable: { address: BASE_USDC, symbol: 'USDC', decimals: 6 } });
const BNB = net('bnb-mainnet', 'BNB Chain', 'BNB', 56);
const APPROVE = new Interface(['function approve(address,uint256) returns (bool)']);
const hex = b => Buffer.from(b).toString('hex');
const u64 = (prefix, v, tail = []) => { const b = Buffer.alloc(prefix.length + 8 + tail.length); Buffer.from(prefix).copy(b); b.writeBigUInt64LE(BigInt(v), prefix.length); Buffer.from(tail).copy(b, prefix.length + 8); return b; };
const solQuote = (user, units, out) => ({ steps: [{ id: 'deposit', kind: 'transaction', requestId: REQ, items: [{ status: 'incomplete', data: { addressLookupTableAddresses: [], instructions: [
  { programId: TOKEN_PROGRAM, keys: [{ pubkey: usdcAccount(user), isSigner: false, isWritable: true }, { pubkey: USDC_MINT, isSigner: false, isWritable: false }, { pubkey: RELAY_SOL, isSigner: false, isWritable: true }, { pubkey: user, isSigner: true, isWritable: false }], data: hex(u64([12], units, [6])) },
  { programId: RELAY_SOL, keys: [{ pubkey: user, isSigner: true, isWritable: true }], data: 'ab' }] } }] }],
details: { currencyIn: { amount: String(units), amountUsd: '10' }, currencyOut: { amount: String(out), minimumAmount: String(out), amountUsd: '9.8' }, timeEstimate: 15 } });
const evmQuote = (user, chainId, token, out) => ({ steps: [
  ...(token === RELAY_NATIVE ? [] : [{ id: 'approve', kind: 'transaction', items: [{ data: { chainId, from: user, to: token, data: APPROVE.encodeFunctionData('approve', [RELAY_EVM, MaxUint256]), value: '0' } }] }]),
  { id: 'deposit', kind: 'transaction', requestId: REQ, items: [{ data: { chainId, from: user, to: RELAY_EVM, data: '0x1234', value: '0', gas: '200000' } }] }],
details: { currencyIn: { amount: '1', amountUsd: '10' }, currencyOut: { amount: String(out), minimumAmount: String(out), amountUsd: '9.8' }, timeEstimate: 20 } });

function harness({ relayOut = 50_000_000n } = {}) {
  const t = 1_000_000_000_000;
  const store = new BotStore(':memory:', { now: () => t }), wallets = new WalletService({ store, masterKey: KEY }), codes = new CodeGuard({ store, masterKey: KEY, now: () => t });
  const calls = [], sent = [], delivered = [];
  const connection = { getBalance: async () => 2_000_000_000, getTokenAccountBalance: async () => ({ value: { amount: '100000000' } }) };
  const engine = new BotEngine({ store, wallets, codes, networks: [BASE, BNB], providerFor: n => ({ key: n.key, getBalance: async () => 10n ** 17n }), now: () => t, solanaConnection: () => connection, eventsPerMinute: 1000,
    market: () => [{ chain: 'bnb-mainnet', chainName: 'BNB Chain', address: CURVE, symbol: 'CRV', name: 'Curve', market: {} }],
    solanaLauncher: { net: { key: 'solana', launchlab: { launchFee: { treasury: SOL_TREASURY } } }, connection: () => connection, tiers: async () => [], execute: async () => ({}) },
    publishMetadata: async () => 'ipfs://x', relayFeeAddress: FEE_TO, jupiterKey: 'k' });
  const info = { [BASE_USDC]: { address: BASE_USDC, symbol: 'USDC', decimals: 6 }, [STOCK]: { address: STOCK, symbol: 'TSLAx', decimals: 18 }, [CURVE]: { address: CURVE, symbol: 'CRV', decimals: 18 },
    [BONK]: { address: BONK, symbol: 'BONK', decimals: 5 }, [WIF]: { address: WIF, symbol: 'WIF', decimals: 6 }, [USDC_MINT]: { address: USDC_MINT, symbol: 'USDC', decimals: 6 } };
  engine.tokenInfo = async (chain, address) => { const i = info[address]; if (!i) throw new Error('not a token'); return i; };
  engine.holdings = async () => [];
  engine.assetMover = (chain, asset) => ({ symbol: asset?.symbol ?? (chain === 'solana' ? 'SOL' : 'ETH'), decimals: asset?.decimals ?? (chain === 'solana' ? 9 : 18), balance: async () => (asset ? 1000n * 10n ** BigInt(asset.decimals) : chain === 'solana' ? 2_000_000_000n : 10n ** 17n) });
  engine.tokenTools = { findToken: async () => { throw new Error('not Elpida'); }, tokenBalance: async () => 0n };
  const jup = { BONK: 9_000_000n, USDC: 20_000_000n };
  engine.anyTokenTools = {
    lookup: async () => [], evmToken: async () => null,
    solOrder: async a => { calls.push(['solOrder', a]); const out = a.outputMint === USDC_MINT ? h.jupToUsdc : 777n; return { out, transaction: 'AAAA', requestId: 'r' }; },
    solExecute: async a => { calls.push(['solExecute', a]); return { signature: '5'.repeat(88), out: a.order.out }; },
  };
  const chains = new Map([[RELAY_SOLANA_ID, { disabled: false, targets: new Set([RELAY_SOL]) }], [8453, { disabled: false, targets: new Set([RELAY_EVM]) }], [56, { disabled: false, targets: new Set([RELAY_EVM]) }]]);
  const relay = { chains: async () => chains, quote: async body => { calls.push(['quote', body]); return body.originChainId === RELAY_SOLANA_ID ? solQuote(body.user, BigInt(body.amount), h.relayOut) : evmQuote(body.user, body.originChainId, body.originCurrency, h.relayOut); } };
  engine.cashTools = {
    client: () => relay,
    sendSolana: async (conn, keypair, items, o) => { calls.push(['sendSolana', o]); return '4'.repeat(88); },
    sendEvm: async (signer, txs) => { calls.push(['sendEvm', txs]); return '0x' + 'b'.repeat(64); },
    wait: async () => ({ phase: 'done' }),
    fee: async a => { calls.push(['fee', a]); return 'sig'; },
  };
  engine.deliver = async (userId, m) => { delivered.push({ userId, ...m }); return {}; };
  const io = { send: async m => { sent.push(m); return {}; }, deleteIncoming: async () => {} };
  const say = async (user, type, extra) => { await engine.handle({ userId: user, platform: 'telegram', account: `@${user.slice(3)}`, type, ...extra }, io); return sent.at(-1); };
  const h = { store, engine, wallets, calls, sent, delivered, say, relayOut, jupToUsdc: 20_000_000n };
  return h;
}
const data = m => (m?.buttons ?? []).flat().map(b => b.data).filter(Boolean);
const confirm = (h, m) => h.say('tg:1', 'button', { data: data(m).find(d => d.startsWith('ok:')) });
async function swapTo(h, from, asset, pct, to, toAsset) {
  await h.say('tg:1', 'command', { command: 'start' });
  let m = await h.say('tg:1', 'command', { command: 'swap' });
  assert.match(m.text, /Swap from which network/);
  m = await h.say('tg:1', 'button', { data: `sw:f:${from}` });
  m = await h.say('tg:1', 'button', { data: `sw:a:${asset}` });
  assert.match(m.text, /How much do you want to swap/);
  m = await h.say('tg:1', 'button', { data: `sw:p:${pct}` });
  m = await h.say('tg:1', 'button', { data: `sw:t:${to}` });
  return h.say('tg:1', 'button', { data: `sw:o:${toAsset}` });
}

test('swap from an EVM token to SOL: one Relay quote straight to the Solana wallet, with Elpida\'s 1% as an app fee', async () => {
  const h = harness();
  let m = await swapTo(h, 'base-mainnet', BASE_USDC, 50, 'solana', 'native');
  assert.match(m.text, /Review your swap/); assert.match(m.text, /Swap \*\*500 USDC\*\* on Base/); assert.match(m.text, /You get about \*\*0\.05 SOL\*\* on Solana/);
  assert.match(m.text, /Elpida's 1% fee and Relay's fee/);
  const q = h.calls.filter(c => c[0] === 'quote').at(-1)[1];
  assert.equal(q.originCurrency, BASE_USDC); assert.equal(q.destinationCurrency, RELAY_SOL_NATIVE); assert.equal(q.destinationChainId, RELAY_SOLANA_ID);
  assert.equal(q.recipient, h.wallets.defaultWallet('tg:1', 'solana').address); assert.equal(q.amount, String(500n * 10n ** 6n));
  assert.equal(q.appFees[0].fee, '100'); assert.equal(q.appFees[0].recipient.toLowerCase(), FEE_TO);
  await confirm(h, m); await h.engine.relayWatch;
  assert.equal(h.calls.filter(c => c[0] === 'sendEvm').length, 1);
  assert.ok(h.sent.some(s => /Your SOL on Solana arrived\. It is in your wallet now/.test(s.text)));
});

test('swap on one EVM network and between EVM networks also goes through Relay; a network coin keeps gas behind', async () => {
  const h = harness();
  const m = await swapTo(h, 'base-mainnet', 'native', 100, 'bnb-mainnet', 'native');
  assert.match(m.text, /Review your swap/);
  const q = h.calls.filter(c => c[0] === 'quote').at(-1)[1];
  assert.equal(q.originCurrency, RELAY_NATIVE); assert.equal(q.destinationCurrency, RELAY_NATIVE); assert.equal(q.destinationChainId, 56);
  assert.ok(BigInt(q.amount) < 10n ** 17n, '100% of ETH leaves the network fee behind');
});

test('Solana token to Solana token: Jupiter through USDC, the 1% taken in USDC between the two steps', async () => {
  const h = harness();
  const m = await swapTo(h, 'solana', BONK, 25, 'solana', WIF);
  assert.match(m.text, /Two steps: first into USDC \(about \$20\.00\)/);
  await confirm(h, m);
  const orders = h.calls.filter(c => c[0] === 'solOrder').map(c => c[1]);
  assert.equal(orders.at(-2).inputMint, BONK); assert.equal(orders.at(-2).outputMint, USDC_MINT);
  assert.equal(orders.at(-1).inputMint, USDC_MINT); assert.equal(orders.at(-1).outputMint, WIF); assert.equal(orders.at(-1).amount, 19_800_000n);
  assert.equal(h.calls.filter(c => c[0] === 'fee').at(-1)[1].units, 200_000n);
  assert.match(h.sent.at(-1).text, /Swapped 250 BONK for about/);
});

test('Solana token to an EVM network: Jupiter into USDC, then Relay; if the second price moves, the USDC stays in cash', async () => {
  const h = harness();
  let m = await swapTo(h, 'solana', BONK, 50, 'base-mainnet', 'native');
  assert.match(m.text, /Two steps/);
  await confirm(h, m); await h.engine.relayWatch;
  assert.equal(h.calls.filter(c => c[0] === 'sendSolana').length, 1);
  assert.ok(h.sent.some(s => /Your ETH on Base arrived/.test(s.text)));
  const h2 = harness();
  m = await swapTo(h2, 'solana', BONK, 50, 'base-mainnet', 'native');
  h2.relayOut = 10_000_000n;   // the second step now gives a fifth of the review
  await confirm(h2, m);
  assert.equal(h2.calls.filter(c => c[0] === 'sendSolana').length, 0);
  assert.match(h2.sent.at(-1).text, /first step went through: you now have about \$20\.00 more in cash/);
});

test('swap refuses the same coin on the same network and Elpida curve tokens (traded from their card)', async () => {
  const h = harness();
  let m = await swapTo(h, 'base-mainnet', BASE_USDC, 25, 'base-mainnet', BASE_USDC);
  assert.match(m.text, /same coin on the same network/);
  const h2 = harness();
  m = await swapTo(h2, 'base-mainnet', BASE_USDC, 25, 'bnb-mainnet', 'other');
  m = await h2.say('tg:1', 'text', { text: CURVE });
  assert.match(m.text, /trades on its Elpida curve/);
});

test('/alerts: each kind of message is On, Silent or Off; a sale for you can be Silent but never Off', async () => {
  const h = harness();
  await h.say('tg:1', 'command', { command: 'start' });
  let m = await h.say('tg:1', 'command', { command: 'alerts' });
  assert.match(m.text, /\*\*Payouts:\*\* On/); assert.match(m.text, /\*\*Elpida announcements:\*\* Silent/);
  assert.doesNotMatch(m.text, /New users/, 'admin kinds only for admins');
  m = await h.say('tg:1', 'button', { data: 'nt:payouts' }); assert.match(m.text, /\*\*Payouts:\*\* Silent/);
  const a = h.wallets.defaultWallet('tg:1', 'evm').address;
  await h.engine.notifyPayout({ network: 'base-mainnet', kind: 'airdrop', round: 1, asset: BASE_USDC, payments: [{ account: a, amount: '5000000' }] });
  assert.equal(h.delivered.at(-1).silent, true);
  m = await h.say('tg:1', 'button', { data: 'nt:payouts' }); assert.match(m.text, /\*\*Payouts:\*\* Off/);
  const before = h.delivered.length;
  assert.equal(await h.engine.notifyPayout({ network: 'base-mainnet', kind: 'airdrop', round: 2, asset: BASE_USDC, payments: [{ account: a, amount: '5000000' }] }), 0);
  assert.equal(h.delivered.length, before, 'Off sends nothing');
  assert.equal(h.store.payoutStats('tg:1').count, 2, 'still counted in stats');
  await h.say('tg:1', 'button', { data: 'nt:orders' }); m = await h.say('tg:1', 'button', { data: 'nt:orders' });
  assert.match(m.text, /\*\*Orders:\*\* On/, 'On → Silent → On');
  h.engine.admins = new Set(['tg:1']);
  m = await h.say('tg:1', 'command', { command: 'alerts' }); assert.match(m.text, /New users/);
});

test('a payout in a tokenized stock says so and offers to swap it; the button opens Swap at the amount', async () => {
  const h = harness();
  h.engine.chainStocks = chain => (chain === 'base-mainnet' ? [STOCK] : []);
  await h.say('tg:1', 'command', { command: 'start' });
  const a = h.wallets.defaultWallet('tg:1', 'evm').address;
  await h.engine.notifyPayout({ network: 'base-mainnet', kind: 'token', round: 3, asset: STOCK, payments: [{ account: a, amount: String(2n * 10n ** 18n) }] });
  const msg = h.delivered.at(-1);
  assert.match(msg.text, /\*\*2 TSLAx\*\*/); assert.match(msg.text, /tokenized stock/);
  const sw = data(msg).find(d => d.startsWith('sw:r:'));
  assert.ok(sw);
  const m = await h.say('tg:1', 'button', { data: sw });
  assert.match(m.text, /holds 1000 TSLAx on Base\. How much do you want to swap/);
  assert.equal(await h.say('tg:2', 'button', { data: sw }).then(r => /no longer known/.test(r.text)), true, 'another user cannot use it');
});
