// Swap page (Malik, 20 November 2026): native coin, USDC and the network's stocks, routed by KyberSwap.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { Interface, keccak256, solidityPacked } from 'ethers';
import { createSwap, swapTokens, KYBER_ROUTER, KYBER_CHAINS, NATIVE } from '../apps/api/swap.mjs';
import './helpers/browser-modules.mjs';

const base = { key: 'base-mainnet', mainnet: true, nativeCurrency: { symbol: 'ETH', name: 'Ether' }, payoutStable: { address: '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913', symbol: 'USDC', decimals: 6 } };
const list = JSON.parse(readFileSync(new URL('../config/stocks/base-mainnet.json', import.meta.url), 'utf8'));
const AAPL = list.stocks[0].address;

test('tokens: native, USDC and the verified stocks; only Kyber chains', () => {
  const t = swapTokens(base, list);
  assert.equal(t[0].address, NATIVE); assert.equal(t[1].symbol, 'USDC'); assert.equal(t.filter(x => x.kind === 'xstock').length, list.stocks.length);
  assert.deepEqual(swapTokens({ ...base, key: 'solana-mainnet' }, list), []);
  assert.equal(KYBER_CHAINS['robinhood-mainnet'], 'robinhood', 'Robinhood Chain swaps through Kyber too (24 November 2026)');
  assert.equal(KYBER_CHAINS['bnb-mainnet'], 'bsc');
  const arbitrum = { ...base, key: 'arbitrum-mainnet', chainId: 42161, payoutStable: { ...base.payoutStable, address: '0xaf88d065e77c8cC2239327C5EDb3A432268e5831' } };
  assert.equal(KYBER_CHAINS[arbitrum.key], 'arbitrum');
  assert.deepEqual(swapTokens(arbitrum).map(t => t.symbol), ['ETH', 'USDC']);
  for (const [chain, usdc] of [['hyperevm', '0xb88339CB7199b77E23DB6E890353E22632Ba630f'], ['elysium', '0xb47c4C8F73F009CC0C0d3f92B388d13E293F0B65']]) {
    const net = { key: `${chain}-mainnet`, nativeCurrency: { symbol: 'HYPE' }, usd: { usdc } };
    assert.equal(KYBER_CHAINS[net.key], chain);
    assert.deepEqual(swapTokens(net).map(t => [t.symbol, t.address]), [['HYPE', NATIVE], ['USDC', usdc]]);
  }
});

test('HYPE bridge prepares a native deposit to the verified Inbox and reserves source gas', async () => {
  const { quoteHypeDeposit, ELYSIUM_INBOX } = await import('../apps/web/hype-bridge.mjs');
  const from = '0x' + '1'.repeat(40);
  const provider = { getCode: async () => '0x', getBalance: async () => 1000n,
    getFeeData: async () => ({ maxFeePerGas: 3n }), estimateGas: async () => 100n };
  const quote = await quoteHypeDeposit(provider, from, 600n);
  assert.deepEqual(quote, { transaction: { from, to: ELYSIUM_INBOX, data: '0x439370b1', chainId: 999, value: 600n }, gasFee: 300n });
  await assert.rejects(quoteHypeDeposit(provider, from, 750n), /cover the transfer and gas/);
  await assert.rejects(quoteHypeDeposit({ ...provider, getCode: async () => '0xef0100' }, from, 600n), /smart-account delegation/);
});

test('HYPE bridge 25/50/Max: shares of the balance that always keep HYPE for gas', async () => {
  const { bridgePortion, BRIDGE_MIN_RESERVE, BRIDGE_PORTIONS } = await import('../apps/web/hype-bridge.mjs');
  const e = 10n ** 18n, bal = e / 10n; // 0.1 HYPE
  assert.deepEqual(BRIDGE_PORTIONS, [25, 50, 100]);
  assert.equal(bridgePortion(bal, 25), bal / 4n);
  assert.equal(bridgePortion(bal, 50), bal / 2n);
  assert.equal(bridgePortion(bal, 100), bal - BRIDGE_MIN_RESERVE, 'Max keeps the minimum reserve');
  assert.equal(bridgePortion(bal, 100, 10n ** 15n), bal - 10n ** 15n, 'a larger gas estimate reserve wins');
  assert.equal(bridgePortion(bal, 100, 1n), bal - BRIDGE_MIN_RESERVE, 'never below the minimum reserve');
  assert.equal(bridgePortion(BRIDGE_MIN_RESERVE, 50), 0n, 'nothing to send when the balance is only the reserve');
  assert.equal(bridgePortion(0n, 100), 0n);
  const src = readFileSync(new URL('../apps/web/hype-bridge.mjs', import.meta.url), 'utf8');
  assert.match(src, /Balance: \$\{shortHype\(balance\)\} HYPE/);
  assert.match(src, /p === 100 \? 'Max' : `\$\{p\}%`/);
});

test('HYPE bridge matches a native deposit receipt to its verified Elysium transaction', async () => {
  const { elysiumDepositHash, ELYSIUM_INBOX } = await import('../apps/web/hype-bridge.mjs');
  const abi = new Interface([
    'event InboxMessageDelivered(uint256 indexed messageNum, bytes data)',
    'event MessageDelivered(uint256 indexed messageIndex, bytes32 indexed beforeInboxAcc, address inbox, uint8 kind, address sender, bytes32 messageDataHash, uint256 baseFeeL1, uint64 timestamp)',
  ]);
  // Deposit values from a successful canonical bridge transaction.
  const account = '0x9c99387c63a5d893d3bde9c71cf2fe2b1191f08e', amount = 10n ** 16n, message = 2665968n;
  const payload = solidityPacked(['address', 'uint256'], [account, amount]);
  const inbox = { address: ELYSIUM_INBOX, ...abi.encodeEventLog('InboxMessageDelivered', [message, payload]) };
  const bridge = { address: '0x503d572157113faaad4dbed2647bb10b949216b6',
    ...abi.encodeEventLog('MessageDelivered', [message, '0x' + '0'.repeat(64), ELYSIUM_INBOX, 12,
      '0xadaa387c63a5d893d3bde9c71cf2fe2b1192019f', keccak256(payload), 0, 0]) };
  assert.equal(elysiumDepositHash({ logs: [bridge, inbox] }, account, amount), '0x734937f057806c23bc5e1d61c5be074e2371a3ef2d6eb009baeaa1b06d2a1496');
  assert.throws(() => elysiumDepositHash({ logs: [bridge, inbox] }, account, amount + 1n), /could not be matched/);
  assert.throws(() => elysiumDepositHash({ logs: [bridge] }, account, amount), /could not be matched/);
});

test('HYPE bridge restores the last transfer for the matching wallet after a reload', async () => {
  const { saveHypeDeposit } = await import('../apps/web/hype-bridge.mjs');
  const records = new Map();
  const session = {
    get: key => records.has(key) ? JSON.parse(records.get(key)) : null,
    set: (key, value) => records.set(key, JSON.stringify(value)),
  };
  const account = '0x' + 'a'.repeat(40), different = '0x' + 'b'.repeat(40);
  const first = { hash: '0x' + '1'.repeat(64), address: account, amount: 10n ** 16n, phase: 'submitted', submittedAt: 1000 };
  saveHypeDeposit(first, session);
  const { readHypeDeposit } = await import('../apps/web/hype-bridge.mjs?test-restored-session');
  assert.deepEqual(readHypeDeposit('0x' + 'A'.repeat(40), session), first);
  assert.equal(readHypeDeposit(different, session), null);
  assert.equal(readHypeDeposit(null, session), null);

  const pending = { ...first, phase: 'pending', childHash: '0x' + '2'.repeat(64) };
  saveHypeDeposit(pending, session);
  assert.deepEqual(readHypeDeposit(account, session), pending);
  const [key] = records.keys();
  session.set(key, { ...pending, amount: pending.amount.toString(), childHash: 'invalid' });
  assert.equal(readHypeDeposit(account, session), null);
});

test('quote and build: offered tokens only, Kyber router only, slippage bounds', async () => {
  const calls = [];
  const fetchImpl = async (url, init) => { calls.push({ url, init });
    if (url.includes('/routes')) return new Response(JSON.stringify({ data: { routerAddress: KYBER_ROUTER, routeSummary: { tokenIn: NATIVE, tokenOut: AAPL, amountIn: '1000', amountOut: '5', gasUsd: '0.01' } } }));
    return new Response(JSON.stringify({ data: { routerAddress: KYBER_ROUTER, data: '0xabcdef', transactionValue: '1000', amountOut: '5', amountIn: '1000' } })); };
  const swap = createSwap({ fetchImpl, tokensFor: k => k === 'base-mainnet' ? swapTokens(base, list) : [] });
  const q = await swap.quote({ network: 'base-mainnet', tokenIn: NATIVE, tokenOut: AAPL, amountIn: '1000' });
  assert.equal(q.amountOut, '5'); assert.match(calls[0].url, /^https:\/\/aggregator-api\.kyberswap\.com\/base\/api\/v1\/routes\?/); assert.equal(calls[0].init.headers['x-client-id'], 'elpida');
  await assert.rejects(swap.quote({ network: 'base-mainnet', tokenIn: NATIVE, tokenOut: '0x' + '9'.repeat(40), amountIn: '1' }), /two different assets/);
  await assert.rejects(swap.quote({ network: 'base-sepolia', tokenIn: NATIVE, tokenOut: AAPL, amountIn: '1' }), /not available/);
  await assert.rejects(swap.quote({ network: 'base-mainnet', tokenIn: NATIVE, tokenOut: AAPL, amountIn: '0' }), /amount/);
  const b = await swap.build({ network: 'base-mainnet', routeSummary: q.routeSummary, sender: '0x' + '1'.repeat(40), slippageBps: 100 });
  assert.equal(b.to, KYBER_ROUTER); assert.equal(b.value, '1000');
  const sent = JSON.parse(calls.at(-1).init.body); assert.equal(sent.recipient, sent.sender); assert.equal(sent.slippageTolerance, 100);
  await assert.rejects(swap.build({ network: 'base-mainnet', routeSummary: q.routeSummary, sender: '0x' + '1'.repeat(40), slippageBps: 900 }), /Slippage/);
  const evil = createSwap({ fetchImpl: async () => new Response(JSON.stringify({ data: { routerAddress: '0x' + '6'.repeat(40), routeSummary: {} } })), tokensFor: () => swapTokens(base, list) });
  await assert.rejects(evil.quote({ network: 'base-mainnet', tokenIn: NATIVE, tokenOut: AAPL, amountIn: '1' }), /Unexpected swap router/);
});

test('page: units parsing, router pinned, nav and route wired', async () => {
  const { toUnits, KYBER_ROUTER: pinned } = await import('../apps/web/swap-view.mjs');
  assert.equal(pinned, KYBER_ROUTER);
  assert.equal(toUnits('1.5', 6), 1500000n); assert.equal(toUnits('0', 6), null); assert.equal(toUnits('abc', 6), null); assert.equal(toUnits('1.1234567', 6), null);
  const html = readFileSync(new URL('../apps/web/index.html', import.meta.url), 'utf8');
  assert.match(html, /href="#\/swap" class="dock-link" aria-label="Swap" data-nav="swap"/);
  const app = readFileSync(new URL('../apps/web/app.mjs', import.meta.url), 'utf8');
  assert.match(app, /swap: \(\) => import\('\.\/swap-view\.mjs'\)/); assert.match(app, /'\/swap': 'swap'/);
  const page = readFileSync(new URL('../apps/web/swap-view.mjs', import.meta.url), 'utf8');
  assert.match(page, /if \(!same\(tx\.to, KYBER_ROUTER\)\) throw/);
  assert.match(page, /token\.approve\(KYBER_ROUTER, units\)/, 'approves exactly the input');
});

test('fee: 0.5% default to the treasury Safe, native/USDC side, enforced at build', async () => {
  const { swapFeeFor, feeSide } = await import('../apps/api/swap.mjs');
  const treasury = '0x' + '7'.repeat(40), net = { ...base, v2: { shared: { treasury } } };
  assert.deepEqual(swapFeeFor(net, {}), { bps: 50, receiver: treasury });
  assert.equal(swapFeeFor(net, { ELPIDA_SWAP_FEE_BPS: '0' }), null);
  assert.equal(swapFeeFor(net, { ELPIDA_SWAP_FEE_BPS: '500' }).bps, 100, 'capped at 1%');
  assert.equal(swapFeeFor(base, {}), null, 'no treasury, no fee');
  const tokens = swapTokens(base, list);
  assert.equal(feeSide(tokens, NATIVE), 'currency_in'); assert.equal(feeSide(tokens, tokens[1].address), 'currency_in'); assert.equal(feeSide(tokens, AAPL), 'currency_out');
  const calls = [];
  const fetchImpl = async (url, init) => { calls.push({ url, init });
    if (url.includes('/routes')) { const q = new URL(url).searchParams; return new Response(JSON.stringify({ data: { routerAddress: KYBER_ROUTER, routeSummary: { tokenIn: q.get('tokenIn'), tokenOut: q.get('tokenOut'), amountIn: '1000', amountOut: '5', extraFee: { feeAmount: q.get('feeAmount'), chargeFeeBy: q.get('chargeFeeBy'), isInBps: q.get('isInBps') === 'true', feeReceiver: q.get('feeReceiver') } } } })); }
    return new Response(JSON.stringify({ data: { routerAddress: KYBER_ROUTER, data: '0xab', transactionValue: '0', amountOut: '5', amountIn: '1000' } })); };
  const swap = createSwap({ fetchImpl, tokensFor: () => tokens, feeFor: () => swapFeeFor(net, {}) });
  const q = await swap.quote({ network: 'base-mainnet', tokenIn: AAPL, tokenOut: NATIVE, amountIn: '1000' });
  assert.match(calls[0].url, /feeAmount=50&isInBps=true&chargeFeeBy=currency_out&feeReceiver=0x7{40}/); assert.deepEqual(q.fee, { bps: 50, side: 'out' });
  const sender = '0x' + '1'.repeat(40);
  await swap.build({ network: 'base-mainnet', routeSummary: q.routeSummary, sender, slippageBps: 100 });
  await assert.rejects(swap.build({ network: 'base-mainnet', routeSummary: { ...q.routeSummary, extraFee: { feeAmount: '0', chargeFeeBy: '', isInBps: false, feeReceiver: '' } }, sender, slippageBps: 100 }), /out of date/);
  await assert.rejects(swap.build({ network: 'base-mainnet', routeSummary: { ...q.routeSummary, extraFee: { ...q.routeSummary.extraFee, feeReceiver: sender } }, sender, slippageBps: 100 }), /out of date/);
});

test('page: 25/50/Max portions keep a gas reserve on the native coin', async () => {
  const { portionOf } = await import('../apps/web/swap-view.mjs');
  assert.equal(portionOf(1000n, 25), 250n); assert.equal(portionOf(1000n, 100), 1000n);
  assert.equal(portionOf(1000n, 100, { native: true, reserve: 200n }), 800n);
  assert.equal(portionOf(1000n, 50, { native: true, reserve: 200n }), 500n);
  assert.equal(portionOf(100n, 100, { native: true, reserve: 200n }), 0n);
});

test('first-buy conversion: native → launch pair carries no Elpida fee; anything else with that purpose is refused', async () => {
  const { swapFeeFor } = await import('../apps/api/swap.mjs');
  const net = { ...base, v2: { shared: { treasury: '0x' + '7'.repeat(40) } } }, tokens = swapTokens(base, list), urls = [];
  const fetchImpl = async (url, init) => { urls.push({ url, body: init?.body });
    if (url.includes('/routes')) { const q = new URL(url).searchParams; return new Response(JSON.stringify({ data: { routerAddress: KYBER_ROUTER, routeSummary: { tokenIn: q.get('tokenIn'), tokenOut: q.get('tokenOut'), amountIn: '1000', amountOut: '7' } } })); }
    return new Response(JSON.stringify({ data: { routerAddress: KYBER_ROUTER, data: '0xab', transactionValue: '1000', amountOut: '7', amountIn: '1000' } })); };
  const swap = createSwap({ fetchImpl, tokensFor: () => tokens, feeFor: () => swapFeeFor(net, {}), launchPairsFor: () => [AAPL, base.payoutStable.address] });
  const q = await swap.quote({ network: 'base-mainnet', tokenIn: NATIVE, tokenOut: AAPL, amountIn: '1000', purpose: 'first-buy' });
  assert.doesNotMatch(urls[0].url, /feeAmount/); assert.equal(q.fee, null);
  await swap.build({ network: 'base-mainnet', routeSummary: q.routeSummary, sender: '0x' + '1'.repeat(40), slippageBps: 100, purpose: 'first-buy' });
  await assert.rejects(swap.quote({ network: 'base-mainnet', tokenIn: AAPL, tokenOut: NATIVE, amountIn: '1000', purpose: 'first-buy' }), /between the native coin and the launch pair/, 'selling is not a first buy');
  await assert.rejects(swap.build({ network: 'base-mainnet', routeSummary: q.routeSummary, sender: '0x' + '1'.repeat(40), slippageBps: 100 }), /out of date/, 'a fee-free route cannot be built as an ordinary swap');
  const normal = await swap.quote({ network: 'base-mainnet', tokenIn: NATIVE, tokenOut: AAPL, amountIn: '1000' });
  assert.deepEqual(normal.fee, { bps: 50, side: 'in' }, 'ordinary swaps still pay 0.5%');
});

test('launch page: first buy can be paid in the native coin on mainnet V2, converted through KyberSwap first', () => {
  const flow = readFileSync(new URL('../apps/web/launch-flow.mjs', import.meta.url), 'utf8');
  // 19 December 2026: also a Raydium LaunchLab stock pair on Solana mainnet, converted through Jupiter.
  assert.match(flow, /connected\(\) && \(!net\(\)\?\.mainnet \|\| v2Chosen\(\) \|\| llStockNative\(\)\) && typeof ctx\.wallet\.firstBuyConversionQuote/);
  assert.match(flow, /net\(\)\?\.mainnet \? 'KyberSwap'/);
  const v2 = readFileSync(new URL('../apps/web/v2-launchpad.mjs', import.meta.url), 'utf8');
  assert.match(v2, /purpose=\$\{purpose\}/); assert.match(v2, /purpose = 'first-buy'/); assert.match(v2, /firstBuy = got > cap \? cap : got;/);
  assert.match(v2, /BigInt\(tx\.value \?\? '0'\) !== nativeIn/);
  assert.doesNotMatch(v2, /testnet-only for now/);
  const wallet = readFileSync(new URL('../apps/web/wallet.mjs', import.meta.url), 'utf8');
  assert.doesNotMatch(wallet, /testnet-only for now/); assert.match(wallet, /kyberFirstBuyQuote\(this\.net\.key, quoteAsset/);
});

test('token page native trades: purpose "pair" allows both directions between the native coin and a launch pair, fee-free', async () => {
  const tokens = swapTokens(base, list), urls = [];
  const fetchImpl = async url => { urls.push(url); const q = new URL(url).searchParams; return new Response(JSON.stringify({ data: { routerAddress: KYBER_ROUTER, routeSummary: { tokenIn: q.get('tokenIn'), tokenOut: q.get('tokenOut'), amountIn: '5', amountOut: '9' } } })); };
  const swap = createSwap({ fetchImpl, tokensFor: () => tokens, feeFor: () => ({ bps: 50, receiver: '0x' + '7'.repeat(40) }), launchPairsFor: () => [AAPL] });
  await swap.quote({ network: 'base-mainnet', tokenIn: AAPL, tokenOut: NATIVE, amountIn: '5', purpose: 'pair' });
  await swap.quote({ network: 'base-mainnet', tokenIn: NATIVE, tokenOut: AAPL, amountIn: '5', purpose: 'pair' });
  assert.ok(urls.every(u => !/feeAmount/.test(u)));
  await assert.rejects(swap.quote({ network: 'base-mainnet', tokenIn: NATIVE, tokenOut: tokens[1].address === AAPL ? tokens[2].address : '0x' + '5'.repeat(40), amountIn: '5', purpose: 'pair' }), /launch conversion|Unknown|not offered|Choose/i);
});

test('the network dollar keeps its own name in Swap (USDG on Robinhood Chain), USD Coin otherwise', () => {
  const usdg = swapTokens({ ...base, key: 'robinhood-mainnet', payoutStable: { address: base.payoutStable?.address ?? base.usd?.usdc, symbol: 'USDG', name: 'Global Dollar', decimals: 6 } }, list).find(t => t.kind === 'usdc');
  if (usdg) { assert.equal(usdg.symbol, 'USDG'); assert.equal(usdg.name, 'Global Dollar'); }
  const plain = swapTokens({ ...base, payoutStable: undefined }, list).find(t => t.kind === 'usdc');
  if (plain) { assert.equal(plain.symbol, 'USDC'); assert.equal(plain.name, 'USD Coin'); }
});

test('HYPE bridge panel renders the HyperEVM balance; 25% / 50% / Max fill the amount and keep gas', async () => {
  const { installFakeDom, settle } = await import('./helpers/fake-dom.mjs');
  const dom = installFakeDom();
  const { renderHypeBridge, BRIDGE_MIN_RESERVE } = await import('../apps/web/hype-bridge.mjs');
  const e = 10n ** 18n, balance = e / 10n; // 0.1 HYPE
  const address = '0x9D92cd8e26C0b6F3da282182B12132d2c86CB29B';
  const provider = { getBalance: async () => balance, getCode: async () => '0x', getFeeData: async () => ({ maxFeePerGas: 1_000_000_000n }), estimateGas: async () => 50_000n };
  const source = { key: 'hyperevm-mainnet', name: 'HyperEVM', chainId: 999, explorer: 'https://hyperevmscan.io', rpcUrl: 'https://rpc.hyperliquid.xyz/evm' };
  const destination = { key: 'elysium-mainnet', name: 'Elysium', chainId: 99901, explorer: 'https://elysiumexplore.com', rpcUrl: 'https://rpc.elysium.kinetiq.xyz' };
  const ctx = { wallet: { signer: {}, address, provider, net: { key: 'hyperevm-mainnet' }, checkNetwork: async () => {} }, walletButtons: () => dom.createElement('div'), api: noServerKey };
  const root = renderHypeBridge(ctx, source, destination);
  dom.body.append(root);
  await settle(); await settle();
  assert.match(root.textContent, /Balance: 0\.1 HYPE/);
  const buttons = root.querySelectorAll('button').filter(b => ['25%', '50%', 'Max'].includes(b.textContent));
  assert.deepEqual(buttons.map(b => b.textContent), ['25%', '50%', 'Max']);
  assert.ok(buttons.every(b => !b.disabled), 'buttons enable once the balance is read');
  const input = root.querySelector('input');
  buttons[0].click(); assert.equal(input.value, '0.025');
  buttons[1].click(); assert.equal(input.value, '0.05');
  buttons[2].click();
  // Reserve = max(2 × 50,000 gas × 1 gwei, minimum) = the 0.0002 HYPE minimum.
  assert.equal(input.value, String(Number(balance - BRIDGE_MIN_RESERVE) / 1e18));
  await settle(400);
  assert.match(root.textContent, /HYPE/);
  root.remove();
});

// Malik, 30 Nov 2026: Elysium HYPE back to HyperEVM HYPE, through Relay (minutes) instead of the ~5.5-day withdrawal.
const RELAY_USER = '0x9D92cd8e26C0b6F3da282182B12132d2c86CB29B';
const RELAY_DEPOSITORY = '0x' + 'ab'.repeat(20);
const RELAY_REQUEST = '0x' + '12'.repeat(32);
/** The site's API on a server without a Relay key: the browser then asks Relay itself. */
function noServerKey() { return Promise.resolve({ direct: true }); }
const relayChains = { chains: [
  { id: 1, name: 'ethereum', contracts: { relayReceiver: '0x' + 'cd'.repeat(20) } },
  { id: 99901, name: 'elysium', disabled: false, protocol: { v2: { depository: '0x' + '4c'.repeat(20) } },
    contracts: { multicall3: '', erc20Router: RELAY_DEPOSITORY, 'v3.2': { erc20Router: RELAY_DEPOSITORY } },
    erc20Currencies: [{ address: '0xb47c4C8F73F009CC0C0d3f92B388d13E293F0B65' }], featuredTokens: [{ address: '0x' + 'fe'.repeat(20) }] },
] };
const relayQuote = (amount, overrides = {}, out = amount * 99n / 100n) => ({
  steps: [{ id: 'deposit', kind: 'transaction', requestId: RELAY_REQUEST, items: [{ status: 'incomplete',
    data: { from: RELAY_USER, to: RELAY_DEPOSITORY, data: '0x00fad611', value: amount.toString(), chainId: 99901, ...overrides } }] }],
  details: { currencyOut: { amount: out.toString() }, timeEstimate: 20 },
});
function relayFetch(log = [], { quote = relayQuote, status = 'success' } = {}) {
  return async (url, init) => {
    log.push([url, init?.method ?? 'GET']);
    const path = url.replace('https://api.relay.link', '');
    const body = path === '/chains' ? relayChains
      : path === '/quote/v2' ? quote(BigInt(JSON.parse(init.body).amount))
      : path.startsWith('/intents/status/v3') ? { status, txHashes: ['0x' + '34'.repeat(32)] } : null;
    return { ok: !!body, json: async () => body ?? { message: 'not found' } };
  };
}

test('Relay: only Elysium addresses from Relay\'s own config are accepted as the deposit target', async () => {
  const { relayChainAddresses } = await import('../apps/web/relay-bridge.mjs');
  const set = relayChainAddresses(relayChains);
  assert.ok(set.has(RELAY_DEPOSITORY));
  assert.ok(set.has('0x' + '4c'.repeat(20)), 'the protocol depository counts too');
  assert.ok(!set.has('0xb47c4c8f73f009cc0c0d3f92b388d13e293f0b65'), 'token addresses are not deposit targets');
  assert.ok(!set.has('0x' + 'fe'.repeat(20)), 'featured tokens are not deposit targets');
  assert.ok(!set.has('0x' + 'cd'.repeat(20)), 'another chain\'s contracts are not accepted');
  assert.equal(relayChainAddresses({ chains: [{ id: 99901, disabled: true, contracts: { erc20Router: RELAY_DEPOSITORY } }] }).size, 0);
});

test('Relay: the quote\'s transaction must match the wallet, chain, amount and a known target', async () => {
  const { checkRelayQuote } = await import('../apps/web/relay-bridge.mjs');
  const amount = 10n ** 17n, targets = new Set([RELAY_DEPOSITORY]);
  const ok = checkRelayQuote(relayQuote(amount), { address: RELAY_USER, amount, targets });
  assert.deepEqual(ok.transaction, { from: RELAY_USER, to: RELAY_DEPOSITORY, data: '0x00fad611', value: amount, chainId: 99901 });
  assert.equal(ok.out, amount * 99n / 100n); assert.equal(ok.fee, amount / 100n); assert.equal(ok.requestId, RELAY_REQUEST); assert.equal(ok.seconds, 20);
  const bad = [
    [{ to: '0x' + 'ee'.repeat(20) }, /did not match/], [{ value: (amount + 1n).toString() }, /did not match/],
    [{ chainId: 999 }, /did not match/], [{ from: '0x' + '11'.repeat(20) }, /did not match/], [{ data: 'zz' }, /did not match/],
  ];
  for (const [o, re] of bad) assert.throws(() => checkRelayQuote(relayQuote(amount, o), { address: RELAY_USER, amount, targets }), re);
  assert.throws(() => checkRelayQuote(relayQuote(amount, {}, amount / 2n), { address: RELAY_USER, amount, targets }), /fee is unusually high/);
  assert.throws(() => checkRelayQuote(relayQuote(amount, {}, amount + 1n), { address: RELAY_USER, amount, targets }), /no usable amount/);
  const two = relayQuote(amount); two.steps.push({ ...two.steps[0] });
  assert.throws(() => checkRelayQuote(two, { address: RELAY_USER, amount, targets }), /does not support/);
});

test('Relay: quote and status go through the API; statuses map to the panel\'s phases', async () => {
  const { quoteRelayWithdraw, relayStatus, relayEta, resetRelayCache } = await import('../apps/web/relay-bridge.mjs');
  resetRelayCache();
  const log = [], asked = [], amount = 5n * 10n ** 16n;
  const q = await quoteRelayWithdraw(relayFetch(log), async (path, body) => { asked.push([path, body]); return { direct: true }; }, { address: RELAY_USER, amount });
  assert.equal(q.transaction.to, RELAY_DEPOSITORY);
  assert.deepEqual(asked, [['cash/quote', { kind: 'hype', evm: RELAY_USER, amount: amount.toString() }]], 'the server is asked first');
  assert.deepEqual(log.map(([u, m]) => [u.replace('https://api.relay.link', ''), m]), [['/chains', 'GET'], ['/quote/v2', 'POST']]);
  assert.deepEqual(await relayStatus(relayFetch([], { status: 'success' }), RELAY_REQUEST), { phase: 'delivered', destinationHash: '0x' + '34'.repeat(32) });
  assert.equal((await relayStatus(relayFetch([], { status: 'waiting' }), RELAY_REQUEST)).phase, 'pending');
  assert.equal((await relayStatus(relayFetch([], { status: 'refund' }), RELAY_REQUEST)).phase, 'refunded');
  await assert.rejects(relayStatus(relayFetch(), 'x'), /Unknown Relay request/);
  await assert.rejects(quoteRelayWithdraw(async () => { throw new Error('offline'); }, noServerKey, { address: RELAY_USER, amount: 1n }), /./);
  assert.equal(relayEta(20), 'about 20 seconds'); assert.equal(relayEta(300), 'about 5 minutes'); assert.equal(relayEta(null), 'a few minutes');
});

test('HYPE bridge flips to Elysium → HyperEVM, quotes Relay and sends the checked transaction', async () => {
  const { installFakeDom, settle } = await import('./helpers/fake-dom.mjs');
  const dom = installFakeDom();
  const { renderHypeBridge, readRelayWithdraw } = await import('../apps/web/hype-bridge.mjs');
  const { resetRelayCache } = await import('../apps/web/relay-bridge.mjs');
  resetRelayCache();
  const e = 10n ** 18n, sent = [];
  const hyper = { key: 'hyperevm-mainnet', name: 'HyperEVM', chainId: 999, explorer: 'https://hyperevmscan.io', rpcUrl: 'https://rpc.hyperliquid.xyz/evm' };
  const elysium = { key: 'elysium-mainnet', name: 'Elysium', chainId: 99901, explorer: 'https://elysiumexplore.com', rpcUrl: 'https://rpc.elysium.kinetiq.xyz' };
  const provider = { getBalance: async () => e / 10n };
  const signer = { sendTransaction: async tx => { sent.push(tx); return { hash: '0x' + '56'.repeat(32) }; } };
  const ctx = { wallet: { signer, address: RELAY_USER, provider, net: { key: 'elysium-mainnet' }, checkNetwork: async () => {} }, walletButtons: () => dom.createElement('div'), api: noServerKey };
  const store = new Map();
  globalThis.sessionStorage = { getItem: k => store.get(k) ?? null, setItem: (k, v) => store.set(k, v), removeItem: k => store.delete(k) };
  try {
    const root = renderHypeBridge(ctx, hyper, elysium, { fetch: relayFetch() });
    dom.body.append(root);
    await settle(); await settle();
    assert.match(root.textContent, /Relay fee/, 'a wallet on Elysium opens the reverse direction');
    assert.match(root.textContent, /Balance: 0\.1 HYPE/);
    root.querySelectorAll('button').find(b => b.textContent === '50%').click();
    const input = root.querySelector('input');
    assert.equal(input.value, '0.05');
    await settle(600); await settle();
    assert.match(root.textContent, /0\.0495 HYPE/);
    assert.match(root.textContent, /about 20 seconds/);
    const submit = root.querySelectorAll('button').find(b => b.textContent === 'Bridge HYPE');
    assert.equal(submit.disabled, false);
    submit.click();
    await settle(); await settle(); await settle(); await settle();
    assert.equal(sent.length, 1);
    assert.equal(sent[0].to, RELAY_DEPOSITORY); assert.equal(sent[0].value, e / 20n); assert.equal(sent[0].chainId, 99901);
    await settle(50); await settle();
    assert.equal(readRelayWithdraw(RELAY_USER)?.phase, 'delivered');
    assert.match(root.textContent, /arrived on HyperEVM/);
    // The arrow flips back to the deposit direction, and the choice is remembered.
    root.querySelectorAll('button').find(b => b.classList.contains('swap-flip')).click();
    assert.match(root.textContent, /HyperEVM gas estimate/);
    assert.equal(JSON.parse(store.get('elpida:hype-bridge-direction')), 'forward');
    root.remove();
  } finally { delete globalThis.sessionStorage; }
});

test('Relay: error answers, saved transfers and the disconnected and refunded panel states', async () => {
  const { installFakeDom, settle } = await import('./helpers/fake-dom.mjs');
  const dom = installFakeDom();
  const { quoteRelayWithdraw, relayStatus, resetRelayCache, checkRelayQuote, relayChainAddresses } = await import('../apps/web/relay-bridge.mjs');
  const { renderHypeBridge, readRelayWithdraw, saveRelayWithdraw } = await import('../apps/web/hype-bridge.mjs');
  resetRelayCache();
  const answer = (ok, body) => async () => ({ ok, json: async () => { if (body === undefined) throw new Error('bad'); return body; } });
  await assert.rejects(quoteRelayWithdraw(answer(false, { message: 'Amount too low' }), noServerKey, { address: RELAY_USER, amount: 1n }), /Relay: Amount too low/);
  await assert.rejects(quoteRelayWithdraw(answer(false, undefined), noServerKey, { address: RELAY_USER, amount: 1n }), /could not quote/);
  await assert.rejects(quoteRelayWithdraw(answer(true, undefined), noServerKey, { address: RELAY_USER, amount: 1n }), /unreadable/);
  await assert.rejects(quoteRelayWithdraw(answer(true, { chains: [] }), noServerKey, { address: RELAY_USER, amount: 1n }), /does not list Elysium/);
  await assert.rejects(quoteRelayWithdraw(relayFetch(), noServerKey, { address: 'nope', amount: 1n }), /Connect a wallet/);
  await assert.rejects(quoteRelayWithdraw(relayFetch(), noServerKey, { address: RELAY_USER, amount: 0n }), /Enter an amount/);
  assert.equal((await relayStatus(answer(true, { status: 'failure' }), RELAY_REQUEST)).phase, 'failed');
  assert.deepEqual(await relayStatus(answer(true, { status: 'mystery', txHashes: 'x' }), RELAY_REQUEST), { phase: 'pending', destinationHash: null });
  assert.equal(relayChainAddresses(null).size, 0);
  const targets = new Set([RELAY_DEPOSITORY]), amount = 10n ** 17n;
  assert.throws(() => checkRelayQuote({}, { address: RELAY_USER, amount, targets }), /does not support/);
  const noId = relayQuote(amount); noId.steps[0].requestId = 'x';
  assert.throws(() => checkRelayQuote(noId, { address: RELAY_USER, amount, targets }), /no request id/);
  const badValue = relayQuote(amount, { value: 'abc' });
  assert.throws(() => checkRelayQuote(badValue, { address: RELAY_USER, amount, targets }), /did not match/);
  const noOut = relayQuote(amount); noOut.details = { currencyOut: { amount: 'x' }, timeEstimate: 'soon' };
  assert.throws(() => checkRelayQuote(noOut, { address: RELAY_USER, amount, targets }), /no usable amount/);
  const withGas = relayQuote(amount, { gas: '21000' }); withGas.details.timeEstimate = 0;
  const g = checkRelayQuote(withGas, { address: RELAY_USER, amount, targets });
  assert.equal(g.transaction.gasLimit, 21000n); assert.equal(g.seconds, null);

  const store = new Map();
  globalThis.sessionStorage = { getItem: k => store.get(k) ?? null, setItem: (k, v) => store.set(k, v), removeItem: k => store.delete(k) };
  try {
    assert.equal(readRelayWithdraw('nope'), null);
    store.set(`elpida:elysium-relay:${RELAY_USER.toLowerCase()}`, JSON.stringify({ address: RELAY_USER, hash: 'x' }));
    assert.equal(readRelayWithdraw(RELAY_USER), null, 'a malformed record is ignored');
    saveRelayWithdraw({ address: RELAY_USER, hash: '0x' + '56'.repeat(32), requestId: RELAY_REQUEST, amount: 5n, phase: 'pending', submittedAt: Date.now() });
    assert.equal(readRelayWithdraw(RELAY_USER).amount, 5n);
    const hyper = { key: 'hyperevm-mainnet', name: 'HyperEVM', chainId: 999, explorer: 'https://hyperevmscan.io', rpcUrl: 'https://rpc.hyperliquid.xyz/evm' };
    const elysium = { key: 'elysium-mainnet', name: 'Elysium', chainId: 99901, explorer: 'https://elysiumexplore.com', rpcUrl: 'https://rpc.elysium.kinetiq.xyz' };
    // A pending transfer resumes tracking on render; Relay refunds it.
    const wallet = { signer: {}, address: RELAY_USER, provider: { getBalance: async () => 10n ** 16n }, net: { key: 'elysium-mainnet' }, checkNetwork: async () => {} };
    const root = renderHypeBridge({ wallet, walletButtons: () => dom.createElement('div'), api: noServerKey }, hyper, elysium, { fetch: relayFetch([], { status: 'refund' }) });
    dom.body.append(root);
    await settle(); await settle(); await settle();
    assert.match(root.textContent, /refunded your HYPE on Elysium/);
    assert.match(root.textContent, /View on HyperEVM/);
    const input = root.querySelector('input');
    input.value = '1'; input.dispatchEvent(new Event('input'));
    assert.match(root.textContent, /Leave some HYPE on Elysium/);
    input.value = 'abc'; input.dispatchEvent(new Event('input'));
    root.querySelectorAll('button').find(b => b.textContent === 'Max').click();
    assert.equal(input.value, '0.007', 'Max keeps the 0.003 HYPE Relay gas reserve on Elysium');
    root.remove();
    // A quote error shows in the panel.
    store.clear();
    const errRoot = renderHypeBridge({ wallet: { ...wallet, provider: { getBalance: async () => 10n ** 18n } }, walletButtons: () => dom.createElement('div'), api: noServerKey }, hyper, elysium, { fetch: answer(false, { message: 'No route' }) });
    dom.body.append(errRoot);
    await settle(); await settle();
    const i2 = errRoot.querySelector('input'); i2.value = '0.1'; i2.dispatchEvent(new Event('input'));
    await settle(600); await settle();
    assert.match(errRoot.textContent, /Relay/);
    errRoot.remove();
    // Saved 'reverse' choice without a wallet: the panel asks to connect on Elysium.
    store.set('elpida:hype-bridge-direction', JSON.stringify('reverse'));
    const off = renderHypeBridge({ wallet: null, walletButtons: () => dom.createElement('div'), api: noServerKey }, hyper, elysium, { fetch: relayFetch() });
    assert.match(off.textContent, /Connect a wallet on Elysium/);
  } finally { delete globalThis.sessionStorage; resetRelayCache(); }
});

test('Relay: the quote\'s gas must fit beside the amount; Max then keeps twice that fee', async () => {
  const { installFakeDom, settle } = await import('./helpers/fake-dom.mjs');
  const dom = installFakeDom();
  const { renderHypeBridge } = await import('../apps/web/hype-bridge.mjs');
  const { checkRelayQuote, resetRelayCache } = await import('../apps/web/relay-bridge.mjs');
  resetRelayCache();
  const e = 10n ** 18n, gasFields = { gas: '400000', maxFeePerGas: '12500000000' }; // 0.005 HYPE
  const amount = e / 10n;
  assert.equal(checkRelayQuote(relayQuote(amount, gasFields), { address: RELAY_USER, amount, targets: new Set([RELAY_DEPOSITORY]) }).gasFee, 5n * 10n ** 15n);
  assert.equal(checkRelayQuote(relayQuote(amount), { address: RELAY_USER, amount, targets: new Set([RELAY_DEPOSITORY]) }).gasFee, null);
  const hyper = { key: 'hyperevm-mainnet', name: 'HyperEVM', chainId: 999, explorer: 'https://hyperevmscan.io', rpcUrl: 'https://rpc.hyperliquid.xyz/evm' };
  const elysium = { key: 'elysium-mainnet', name: 'Elysium', chainId: 99901, explorer: 'https://elysiumexplore.com', rpcUrl: 'https://rpc.elysium.kinetiq.xyz' };
  const wallet = { signer: {}, address: RELAY_USER, provider: { getBalance: async () => e / 10n }, net: { key: 'elysium-mainnet' }, checkNetwork: async () => {} };
  const root = renderHypeBridge({ wallet, walletButtons: () => dom.createElement('div'), api: noServerKey }, hyper, elysium, { fetch: relayFetch([], { quote: a => relayQuote(a, gasFields) }) });
  dom.body.append(root);
  await settle(); await settle();
  const input = root.querySelector('input');
  input.value = '0.098'; input.dispatchEvent(new Event('input'));
  await settle(600); await settle();
  assert.match(root.textContent, /Leave about 0\.01 HYPE on Elysium for gas/);
  assert.equal(root.querySelectorAll('button').find(b => b.textContent === 'Bridge HYPE').disabled, true);
  root.querySelectorAll('button').find(b => b.textContent === 'Max').click();
  assert.equal(input.value, '0.09', 'Max now keeps twice the quoted 0.005 HYPE gas');
  await settle(600); await settle();
  assert.doesNotMatch(root.textContent, /Leave about/);
  root.remove();
});

test('swap reads retry an edge outage once, skipping superseded quotes and rate limits', async () => {
  const { swapRead } = await import('../apps/web/swap-view.mjs');
  let calls = 0;
  const request = async () => ({ status: ++calls === 1 ? 503 : 200 });
  assert.equal((await swapRead('/quote', () => true, request)).status, 200);
  assert.equal(calls, 2);
  calls = 0;
  assert.equal((await swapRead('/quote', () => false, request)).status, 503);
  assert.equal(calls, 1);
  assert.equal((await swapRead('/tokens', () => true, async () => ({ status: ++calls === 2 ? 429 : 200 }))).status, 429);
});
