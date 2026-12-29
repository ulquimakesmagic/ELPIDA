// "Cash (USDC)" in the buy box: one Solana signature buys a token on Base (Ulquiorra, 29 December 2026).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { Interface } from 'ethers';
import './helpers/browser-modules.mjs';
import { cashBuyCalls, cashBuyRequest, checkCashBuy, cashQuote, solanaProblems, quotedInstructions, SOLANA_USDC, CASH_GAS_WEI } from '../apps/web/solana-cash.mjs';
const { V4_ROUTER_ABI } = await import('../apps/web/v4-launchpad.mjs');
import { V2_MODEL } from '../packages/core/v2-economics.mjs';
import { createCashQuotes, cleanCashRequest, VISITOR_QUOTES_PER_MINUTE, SITE_QUOTES_PER_MINUTE } from '../apps/api/cash-quotes.mjs';
const { parseUsdc, estimateCoin, afterSlippage, minimumFor, quoteCashBuy, cashBuyEstimate } = await import('../apps/web/cash-buy.mjs');
import { restoreTradeDraft } from '../apps/web/trade-draft.mjs';

// A real answer from Relay (29 December 2026): 0.002 ETH of a Base token plus 0.0001 ETH, for unowned test addresses.
const recorded = () => JSON.parse(readFileSync(new URL('./fixtures/relay-cash-buy-base.json', import.meta.url), 'utf8'));
const solana = 'DRpbCBMxVnDK7maPM5tGv6MvB3v1sRMC86PZ8okm21hy', evm = '0x000000000000000000000000000000000000dEaD';
const router = '0x1908CF65F0650ccf0A211986442f6FF9ed342119', token = '0x6FBA8eB5dFFE122b2C6D959C273355dD225D37A9';
const deadline = 0x6b343be1; // the deadline inside the recorded call
const call = { router, token, coin: 2_000_000_000_000_000n, minOut: 0n, deadline, gas: CASH_GAS_WEI };
const want = { solana, evm, chainId: 8453, maxUsdc: 5_000_000n, ...call };
const fee = { address: '0x77cc0d45ad157411daac79dbff2b34809ffe4790', bps: 100 };

test('the call is the launchpad router\'s own buy, with the visitor\'s EVM wallet as recipient', () => {
  const [buy, gas] = cashBuyCalls({ ...call, evm, minOut: 7n });
  assert.equal(buy.data, new Interface(V4_ROUTER_ABI).encodeFunctionData('buy', [token, call.coin, 7n, evm, deadline]));
  assert.deepEqual([buy.to, buy.value], [router, '2000000000000000']);
  assert.deepEqual(gas, { to: evm, value: '100000000000000', data: '0x' });
  assert.equal(cashBuyCalls({ ...call, evm, gas: 0n }).length, 1);
  const r = cashBuyRequest({ solana, evm, chainId: 8453, fee, ...call });
  assert.equal(r.amount, '2100000000000000', 'Relay delivers exactly what the calls spend');
  assert.equal(r.refundTo, solana); assert.equal(r.tradeType, 'EXACT_OUTPUT'); assert.deepEqual(r.appFees, [{ recipient: fee.address, fee: '100' }]);
});

test('Relay\'s real answer passes; any change to the order is refused', () => {
  const q = checkCashBuy(recorded(), want);
  assert.equal(q.usdcIn, 3_289_080n);
  const relay = recorded().protocol.v2.paymentDetails.depository;
  assert.deepEqual(solanaProblems(quotedInstructions(q.instructions), { solana, programs: new Set([relay]), maxUsdc: q.usdcIn }), []);
  const bad = (mutate, re = /did not match this purchase/) => { const b = recorded(); mutate(b, b.protocol.v2.orderData); assert.throws(() => checkCashBuy(b, want), re); };
  bad((b, o) => { o.output.calls[0] = o.output.calls[0].replace(/dead(?=0{56})/i, 'beef'); });
  bad((b, o) => { o.output.calls.pop(); });
  bad((b, o) => { o.output.calls.push(o.output.calls[1]); });
  bad((b, o) => { o.inputs[0].refunds[0].recipient = '9VNyfogF9yTFNQRpCnYFaCaaEybXwoC2ffzf4gGydLrn'; });
  bad((b, o) => { o.inputs[0].refunds = []; });
  bad(b => { b.protocol.v2.orderId = '0x' + '11'.repeat(32); });
  bad(b => { delete b.protocol; });
  bad(b => { b.details.currencyIn.amount = '5000001'; }, /more USDC/);
  assert.throws(() => checkCashBuy(recorded(), { ...want, minOut: 1n }), /did not match/, 'another minimum is another purchase');
});

const net = { key: 'base-mainnet', kind: 'evm', mainnet: true, chainId: 8453, v2: { shared: { router }, lowcap: { router: '0x2222222222222222222222222222222222222222' } } };
const ask = (over = {}) => ({ kind: 'buy', solana, evm, chainId: 8453, router, token, coin: '2000', minOut: '5', deadline: 1_100, gas: '0', ...over });
test('the server builds Relay\'s request itself and accepts only Elpida\'s routers', async () => {
  assert.equal(cleanCashRequest(ask(), [net], 1_000).router, router);
  assert.ok(cleanCashRequest(ask({ router: net.v2.lowcap.router }), [net], 1_000), 'low-cap tokens have their own router');
  for (const over of [{ router: evm }, { chainId: 56 }, { kind: 'x' }, { coin: '-1' }, { minOut: '0' }, { gas: String(CASH_GAS_WEI + 1n) }, { deadline: 999 }, { deadline: 99_999 }, { solana: 'x' }, { evm: '0x1' }])
    assert.throws(() => cleanCashRequest(ask(over), [net], 1_000), JSON.stringify(over));
  let sent;
  const quotes = createCashQuotes({ apiKey: 'secret', networks: [net], fee, now: () => 1_000_000, fetchImpl: async (url, init) => { sent = { url, init }; return new Response('{"steps":[]}'); } });
  const answer = await quotes.quote(ask({ appFees: [], txs: [{ to: evm }], refundTo: evm }), 'a');
  assert.deepEqual(answer, { quote: { steps: [], details: {} } }); assert.doesNotMatch(JSON.stringify(answer), /secret/);
  const body = JSON.parse(sent.init.body);
  assert.equal(sent.init.headers['x-api-key'], 'secret'); assert.equal(body.refundTo, solana); assert.equal(body.txs[0].to, router);
  assert.deepEqual(body.appFees, [{ recipient: fee.address, fee: '100' }], 'the fee is the server\'s, not the browser\'s');
});

test('one visitor or a rush cannot use up the Relay key the bot shares', async () => {
  const make = () => createCashQuotes({ apiKey: 'k', networks: [net], fee, now: () => 1_000_000, fetchImpl: async () => new Response('{"steps":[]}') });
  const one = make(); for (let i = 0; i < VISITOR_QUOTES_PER_MINUTE; i++) await one.quote(ask(), 'a');
  await assert.rejects(one.quote(ask(), 'a'), e => e.status === 429); await one.quote(ask(), 'b');
  const all = make(); for (let i = 0; i < SITE_QUOTES_PER_MINUTE; i++) await all.quote(ask(), 'v' + i);
  await assert.rejects(all.quote(ask(), 'z'), e => e.status === 429);
});

test('without a server key the browser asks Relay itself; a busy server is not worked around', async () => {
  assert.deepEqual(await createCashQuotes({ networks: [net], fee, now: () => 1_000_000 }).quote(ask(), 'a'), { direct: true });
  const calls = [], fetchFn = async (url, init) => { calls.push([url, JSON.parse(init.body)]); return new Response('{"ok":1}'); };
  assert.deepEqual(await cashQuote({ api: async () => ({ direct: true }), fetchFn, fee }, { kind: 'in', solana, evm, chainId: 8453, amount: 5n }), { ok: 1 });
  assert.equal(calls[0][1].amount, '5'); assert.equal(calls[0][1].originCurrency, SOLANA_USDC);
  await assert.rejects(cashQuote({ api: async () => { throw new Error('busy'); }, fetchFn, fee }, { kind: 'in', solana, evm, chainId: 8453, amount: 5n }), /busy/);
  assert.equal(calls.length, 1);
});

test('dollars, the estimate and slippage', () => {
  assert.equal(parseUsdc('25'), 25_000_000n); assert.equal(parseUsdc('0.5'), 500_000n);
  for (const v of ['', '0', '-1', '1e3', '1.1234567']) assert.equal(parseUsdc(v), null, v);
  assert.equal(estimateCoin(3_000_000n, 3000), 975_000_000_000_000n);
  assert.throws(() => estimateCoin(1n, null), /price is unavailable/);
  assert.equal(afterSlippage(1000n, '1'), 990n); assert.equal(afterSlippage(1000n, '0.5'), 995n);
});

test('the buy box keeps Cash through a background refresh', () => {
  let chosen; const input = { dataset: { context: 'c' }, dispatchEvent() {} };
  restoreTradeDraft({ context: 'c', side: 'buy', settlement: 'cash' }, { input, panel: { selectCurrency: v => { chosen = v; } } });
  assert.equal(chosen, 'cash');
});

test('wiring: served, linked without a network switch or signature, and the account is checked before buying', () => {
  const read = f => readFileSync(new URL('../' + f, import.meta.url), 'utf8'), server = read('apps/api/server.mjs'), app = read('apps/web/app.mjs');
  assert.match(server, /resources\.set\('\/cash-buy\.mjs'/); assert.match(server, /action==='cash\/quote'/);
  const link = app.slice(app.indexOf('async function linkAccounts'), app.indexOf('async function confirmEvmAccount'));
  assert.doesNotMatch(link, /wallet_switchEthereumChain|signMessage|authorizeWallet/);
  const buy = read('apps/web/cash-buy.mjs');
  assert.ok(buy.indexOf('ctx.confirmEvmAccount()') < buy.indexOf('sendCashDeposit(sol, q)'));
  assert.equal(typeof quoteCashBuy, 'function');
});

test('the minimum shown is the least a buy may deliver, and a worse price is shown before signing', () => {
  assert.equal(minimumFor(1000n, '1', 900n), 990n, 'a better price raises the minimum');
  assert.equal(minimumFor(1000n, '1', 995n), 995n, 'a small move within the shown minimum goes ahead');
  assert.equal(minimumFor(994n, '1', 995n), null);
});

test('the shown estimate leaves out the coin sent along for later sales, as the purchase does', async () => {
  const pool = new Interface(['function quote(address token,bool isBuy,uint256 amountIn) returns(uint256 paid,uint256 out)']);
  const hook = '0x3333333333333333333333333333333333333333', withHook = { ...net, v4: { poolManager: evm }, v2: { shared: { router, factory: evm, hook } } };
  const estimate = async balance => {
    let asked;
    const provider = { getBalance: async () => balance, resolveName: async a => a, call: async tx => { asked = pool.decodeFunctionData('quote', tx.data)[2]; return pool.encodeFunctionResult('quote', [asked, asked * 2n]); } };
    const r = await cashBuyEstimate({ evmAccount: evm, wallet: { net: withHook, provider } }, { address: token, model: V2_MODEL }, 10_000_000n, 2000);
    return { ...r, asked };
  };
  const empty = await estimate(0n), funded = await estimate(10n ** 18n);
  assert.deepEqual([empty.gas, funded.gas], [CASH_GAS_WEI, 0n]);
  assert.equal(funded.asked - empty.asked, CASH_GAS_WEI);
  assert.equal(empty.tokens, empty.asked * 2n);
});
