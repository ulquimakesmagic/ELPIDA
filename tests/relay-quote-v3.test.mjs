// Relay retires /quote/v2 on 23 February 2027. With a key, the bot and the site ask /quote/v3; its answer has flat steps
// (api.relay.link/documentation/json, read 30 December 2026), which fromQuoteV3 turns into what the checks read.
// The v3 answers below are a recorded v2 answer rewritten to that schema: no live v3 answer was available without a key.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import './helpers/browser-modules.mjs';
import { RelayClient, fromQuoteV3, checkRelayQuote, keptBps } from '../apps/bots/core/relay.mjs';
import { checkCashBuy, cashQuoteBody, CASH_GAS_WEI } from '../apps/web/solana-cash.mjs';
import { createCashQuotes } from '../apps/api/cash-quotes.mjs';

const recorded = () => JSON.parse(readFileSync(new URL('./fixtures/relay-cash-buy-base.json', import.meta.url), 'utf8'));
const REQ = '0x' + '12'.repeat(32), evm = '0x000000000000000000000000000000000000dEaD', solana = 'DRpbCBMxVnDK7maPM5tGv6MvB3v1sRMC86PZ8okm21hy';
/** A v2 answer as v3 would give it. */
const asV3 = quote => ({ ...quote, requestId: quote.requestId ?? quote.steps[0].requestId,
  steps: quote.steps.flatMap(({ items, requestId, ...step }) => items.map(i => ({ ...step, status: i.status ?? 'incomplete', data: i.data, ...(i.check ? { check: i.check } : {}) }))) });
const purchase = { solana, evm, chainId: 8453, maxUsdc: 5_000_000n, router: '0x1908CF65F0650ccf0A211986442f6FF9ed342119', token: '0x6FBA8eB5dFFE122b2C6D959C273355dD225D37A9',
  coin: 2_000_000_000_000_000n, minOut: 0n, deadline: 0x6b343be1, gas: CASH_GAS_WEI };

test('a v3 cash quote passes the same checks as v2 and gives the same transaction', () => {
  const v3 = asV3(recorded());
  assert.ok(v3.steps.every(s => !s.items && s.data && !s.requestId));
  assert.throws(() => checkCashBuy(v3, purchase), 'unconverted, it is refused');
  assert.deepEqual(checkCashBuy(fromQuoteV3(v3), purchase), checkCashBuy(recorded(), purchase));
});

test('a v3 quote from an EVM chain: approval and deposit in order, the quote\'s request id, unknown dollars stay unknown', () => {
  const token = '0x' + '55'.repeat(20), depository = '0x' + 'ab'.repeat(20), user = '0x' + '77'.repeat(20);
  const tx = (to, data) => ({ from: user, to, data, value: '0', chainId: 56 });
  const v3 = { requestId: REQ, steps: [
    { id: 'approve', action: 'a', description: 'd', kind: 'transaction', status: 'incomplete', data: tx(token, '0x095ea7b3' + depository.slice(2).padStart(64, '0') + 'f'.repeat(64)) },
    { id: 'deposit', action: 'a', description: 'd', kind: 'transaction', status: 'incomplete', data: tx(depository, '0xabcd'), check: { endpoint: '/x', method: 'GET' } }],
    details: { currencyIn: { amount: '1000', amountUsd: '10' }, currencyOut: { amount: '900', amountUsd: null }, timeEstimate: 3 } };
  const q = checkRelayQuote(fromQuoteV3(v3), { originChainId: 56, user, currency: token, amount: 1000n, targets: new Set([depository]) });
  assert.deepEqual(q.transactions.map(t => t.kind), ['approve', 'deposit']);
  assert.equal(q.requestId, REQ); assert.equal(q.outUsd, null); assert.equal(keptBps(q), keptBps({ inUsd: 10, outUsd: null }));
  assert.equal(q.transactions[0].data.slice(-64), 1000n.toString(16).padStart(64, '0'), 'only the exact amount is approved');
});

test('an answer that is not v3 is refused, not guessed at', () => {
  for (const bad of [null, {}, { steps: 'x' }, { steps: [null] }, recorded()]) assert.throws(() => fromQuoteV3(bad), /unreadable quote/);
  assert.throws(() => checkRelayQuote(fromQuoteV3({ requestId: REQ, steps: [{ id: 'authorize', kind: 'signature', status: 'incomplete', data: {} }], details: {} }), { originChainId: 56, user: evm, currency: evm, amount: 1n, targets: new Set() }), /signature/);
});

const client = (over = {}) => {
  const calls = [];
  const fetchImpl = async (url, init) => { calls.push([url.replace('https://api.relay.link', ''), init.headers['x-api-key'] ?? null]); return new Response(JSON.stringify(url.endsWith('/v3') ? asV3(recorded()) : recorded())); };
  return { calls, relay: new RelayClient({ fetchImpl, quoteVersion: undefined, ...over }), fetchImpl };
};
test('v3 with a key; the old endpoint without one or when set back to v2, and both read the same', async () => {
  const answers = [];
  for (const [over, path] of [[{ apiKey: 'k' }, '/quote/v3'], [{}, '/quote/v2'], [{ apiKey: 'k', quoteVersion: 'v2' }, '/quote/v2']]) {
    const c = client(over); answers.push(checkCashBuy(await c.relay.quote({}), purchase));
    assert.deepEqual(c.calls, [[path, over.apiKey ?? null]]);
  }
  assert.deepEqual(answers[0], answers[1]);
});

test('the HYPE bridge asks through the server too, with no Elpida fee and no cash setup needed', async () => {
  let sent;
  const quotes = createCashQuotes({ apiKey: 'k', networks: [], fee: null, now: () => 1_000_000, fetchImpl: async (url, init) => { sent = { url, body: JSON.parse(init.body) }; return new Response(JSON.stringify({ requestId: REQ, steps: [], details: {} })); } });
  await quotes.quote({ kind: 'hype', evm, amount: '5', appFees: [{}] }, 'a');
  assert.match(sent.url, /\/quote\/v3$/);
  assert.deepEqual(sent.body, { user: evm, recipient: evm, originChainId: 99901, destinationChainId: 999, originCurrency: '0x' + '0'.repeat(40), destinationCurrency: '0x' + '0'.repeat(40), amount: '5', tradeType: 'EXACT_INPUT' });
  await assert.rejects(quotes.quote({ kind: 'hype', evm: 'x', amount: '5' }, 'a'), e => e.status === 400);
  await assert.rejects(quotes.quote({ kind: 'in' }, 'a'), e => e.status === 503);
});

// v3 refuses unknown fields. These are the ones the bot and site send, all in v3's request schema on 30 December 2026.
const V3_FIELDS = new Set(['user', 'recipient', 'originChainId', 'destinationChainId', 'originCurrency', 'destinationCurrency', 'amount', 'tradeType', 'txs', 'refundTo', 'appFees', 'slippageTolerance', 'topupGas']);
test('every quote request uses only fields v3 accepts', () => {
  const fee = { address: evm, bps: 100 }, base = { solana, evm, chainId: 8453, amount: 5n, token: evm };
  for (const kind of ['in', 'out', 'move', 'hype']) for (const k of Object.keys(cashQuoteBody({ ...base, kind }, fee))) assert.ok(V3_FIELDS.has(k), `${kind}: ${k}`);
  for (const k of Object.keys(cashQuoteBody({ ...purchase, kind: 'buy' }, fee))) assert.ok(V3_FIELDS.has(k), k);
  for (const file of ['cash-flow', 'swap']) {
    const src = readFileSync(new URL(`../apps/bots/core/${file}.mjs`, import.meta.url), 'utf8');
    assert.doesNotMatch(src, /useExternalLiquidity|useFallbacks|protocolVersion|useRebalancer|userOperationGasOverhead|quote\/v2/);
  }
});
