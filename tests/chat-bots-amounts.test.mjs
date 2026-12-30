// The trade card, its amounts and Settings (Ulquiorra, 29 Dec 2026): fixed SOL and dollar buttons on both sides, Custom in
// percent or an amount, personal buttons and slippage, links in the card's text, exact price impact, USDG on Robinhood.
import test from 'node:test';
import assert from 'node:assert/strict';
import { Keypair } from '@solana/web3.js';
import { BotStore } from '../apps/bots/core/store.mjs';
import { WalletService } from '../apps/bots/core/wallets.mjs';
import { CodeGuard } from '../apps/bots/core/auth.mjs';
import { BotEngine } from '../apps/bots/core/engine.mjs';
import { TOKEN_PROGRAM } from '../apps/bots/core/token-movers.mjs';
import { defaultAnyTools } from '../apps/bots/core/any-token.mjs';
import { KYBER_ROUTER } from '../apps/api/swap.mjs';
import { RELAY_SOLANA_ID } from '../apps/bots/core/relay.mjs';
import { readAmount, readAmountData, readPresets, parseSlippage, presetsOf, unitsWorth, impactText, toUnits, validPreset, DEFAULT_PRESETS } from '../apps/bots/core/amounts.mjs';

const KEY = Buffer.alloc(32, 5), TREASURY = '0x' + 'f'.repeat(40), SOL_TREASURY = Keypair.generate().publicKey.toBase58(), MINT = Keypair.generate().publicKey.toBase58();
const TOKEN = '0x04f23F6510664a154a54dB920C910f9116C37777', USDG = '0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168', RELAY = '0x' + 'a'.repeat(40), REQ = '0x' + '1'.repeat(64), SOL = 10n ** 9n, E18 = 10n ** 18n;
const net = (key, name, symbol, chainId, extra = {}) => ({ key, name, chainId, kind: 'evm', mainnet: true, explorer: 'https://x.example', nativeCurrency: { symbol, decimals: 18 }, v2: { shared: { treasury: TREASURY } }, ...extra });
const BNB = net('bnb-mainnet', 'BNB Chain', 'BNB', 56), ROBIN = net('robinhood-mainnet', 'Robinhood Chain', 'ETH', 4663, { payoutStable: { address: USDG, symbol: 'USDG', decimals: 6 } });

/** SOL and USDC on Solana, USDG and a token on Robinhood Chain. The outside token sells at 1,000 tokens for 1 SOL. */
function harness({ lamports = 10n * SOL, held = 5_000_000_000n, usdc = 1_000_000_000n, usdg = 200_000_000n, gas = E18, on = 'robinhood-mainnet', platform = 'telegram' } = {}) {
  let t = 1_000_000_000_000;
  const store = new BotStore(':memory:', { now: () => t }), wallets = new WalletService({ store, masterKey: KEY }), codes = new CodeGuard({ store, masterKey: KEY, now: () => t });
  const sent = [], calls = [], connection = { getBalance: async () => Number(lamports), getTokenAccountBalance: async () => ({ value: { amount: String(usdc) } }), getParsedAccountInfo: async k => (k.toBase58() === MINT ? { value: { owner: { toBase58: () => TOKEN_PROGRAM }, data: { parsed: { type: 'mint', info: { decimals: 6 } } } } } : { value: null }) };
  const engine = new BotEngine({ store, wallets, codes, networks: [BNB, ROBIN], providerFor: n => ({ key: n.key, getBalance: async () => gas, getFeeData: async () => ({ maxFeePerGas: 1n }) }), now: () => t, solanaConnection: () => connection, eventsPerMinute: 1000, market: async () => [],
    solanaLauncher: { net: { key: 'solana', launchlab: { launchFee: { treasury: SOL_TREASURY } } }, connection: () => connection, tiers: async () => [], execute: async () => ({}) }, publishMetadata: async () => 'ipfs://x', relayFeeAddress: '0x' + 'e'.repeat(40), jupiterKey: 'k' });
  engine.tokenTools = { findToken: async () => { throw new Error('not Elpida'); }, tokenBalance: async (p, a) => (a.toLowerCase() === USDG.toLowerCase() ? usdg : a.toLowerCase() === TOKEN.toLowerCase() ? 1000n * E18 : 0n) };
  engine.anyTokenTools = { lookup: async () => [], evmToken: async (p, a) => (p.key === on ? { address: a, symbol: 'FOMO', name: 'Fomo', decimals: 18 } : null),
    evmQuote: async a => ({ out: a.amountIn }),
    solOrder: async a => { calls.push(['solOrder', a]); return { out: a.amount, priceImpact: 0.1318, transaction: 'AAAA', requestId: 'r' }; } };
  // 1 token is $0.50 through Relay.
  const relay = { chains: async () => new Map([[RELAY_SOLANA_ID, { disabled: false, targets: new Set([RELAY]) }], [4663, { disabled: false, targets: new Set([RELAY.toLowerCase()]) }]]), quote: async b => {
    calls.push(['quote', b]);
    const amount = BigInt(b.amount), out = b.originCurrency.toLowerCase() === USDG.toLowerCase() ? amount * 2n * 10n ** 12n : amount / (2n * 10n ** 12n);
    return { steps: [{ id: 'deposit', kind: 'transaction', requestId: REQ, items: [{ data: { chainId: b.originChainId, from: b.user, to: RELAY, data: '0x1234', value: '0', gas: '200000' } }] }], details: { currencyIn: { amount: b.amount, amountUsd: '50' }, currencyOut: { amount: String(out), minimumAmount: String(out), amountUsd: '49.5' }, timeEstimate: 5 } };
  } };
  engine.cashTools = { client: () => relay };
  const user = platform === 'telegram' ? 'tg:1' : 'dc:1', io = { send: async m => { sent.push(m); return {}; }, deleteIncoming: async () => {} };
  const say = async (type, extra) => { await engine.handle({ userId: user, platform, account: '@m', type, ...extra }, io); return sent.at(-1); };
  const h = { store, engine, wallets, sent, calls, user, say, text: x => say('text', { text: x }), press: d => say('button', { data: d }), start: p => say('command', { command: 'start', args: [p] }) };
  const read = engine.balanceReader; engine.balanceReader = function (card, side) { return card.chain === 'solana' ? async () => (side === 'buy' ? lamports : held) : read.call(this, card, side); };
  h.sol = async () => { const m = await h.text(MINT); return { m, id: idOf(m) }; };
  return h;
}
const buttons = m => (m?.buttons ?? []).flat(), data = m => buttons(m).map(b => b.data).filter(Boolean), idOf = m => data(m).find(d => d.startsWith('xr:')).split(':')[1];

test('typed amounts: percent, the button\'s coin or dollars; the wrong unit is refused, never converted', () => {
  const buy = { coin: 'SOL', side: 'buy', token: 'FOMO' }, sell = { coin: 'SOL', side: 'sell', token: 'FOMO' }, cash = { coin: 'USD', side: 'buy', token: 'FOMO' }, cashSell = { coin: 'USD', side: 'sell', token: 'FOMO' };
  for (const [text, o, want] of [
    ['25%', buy, { pct: 25 }], ['12,5 %', buy, { pct: 12.5 }], ['0.2', buy, { amount: '0.2', bare: true }], ['0,2', buy, { amount: '0.2', bare: true }], ['0.2 sol', buy, { amount: '0.2' }], ['25', buy, { amount: '25', bare: true }],
    ['30', cash, { amount: '30', bare: true }], ['$30', cash, { amount: '30' }], ['30 usdc', cash, { amount: '30' }], ['$1,000', cash, { amount: '1000' }],
    ['25', sell, { ask: '25' }], ['0.2', sell, { amount: '0.2', bare: true }], ['2 SOL', sell, { amount: '2' }], ['1000 fomo', sell, { tokens: '1000' }], ['50', cashSell, { ask: '50' }], ['$50', cashSell, { amount: '50' }],
  ]) assert.deepEqual(readAmount(text, o), want, `${text} (${o.side} ${o.coin})`);
  for (const [text, o, why] of [['30 usdc', buy, /in SOL, not USDC/], ['$30', buy, /in SOL/], ['0.2 SOL', cash, /in USDC, not SOL/], ['1,000', buy, /1000 or 1\.000/], ['1000 fomo', buy, /in SOL/], ['0', buy, /above zero/], ['0%', buy, /above 0%/], ['101%', buy, /up to 100%/], ['-1', buy, /Send a percent/], ['lots', buy, /Send a percent/], ['1e9', buy, /not E9/]])
    assert.throws(() => readAmount(text, o), why, `${text} (${o.side} ${o.coin})`);
  assert.throws(() => toUnits('0.1234567891', 9, 'SOL'), /at most 9 decimals/);
});

test('button data: p is a share and a an amount; a bare number keeps what it meant on older cards', () => {
  assert.deepEqual(readAmountData('p25', 'amount'), { pct: 25 }); assert.deepEqual(readAmountData('a0.5', 'pct'), { amount: '0.5' });
  assert.deepEqual(readAmountData('25', 'pct'), { pct: 25 }); assert.deepEqual(readAmountData('25', 'amount'), { amount: '25' });
  for (const bad of ['p0', 'p101', 'a0', 'x', '', '-1', 'a1e5']) assert.equal(readAmountData(bad, 'pct'), null, bad);
});

test('presets: SOL and dollar defaults, own ones, older sell percents kept; three typed values', () => {
  assert.deepEqual(DEFAULT_PRESETS.SOL, ['0.5', '1', '5']); assert.deepEqual(DEFAULT_PRESETS.USD, ['50', '100', '500']);
  assert.deepEqual(presetsOf({}, 'sell', 'SOL'), ['0.5', '1', '5']);
  assert.deepEqual(presetsOf({ sellPresets: [10, 50, 100] }, 'sell', 'SOL'), ['10%', '50%', '100%']);
  assert.deepEqual(presetsOf({ sellPresets: [25, 50, 100] }, 'sell', 'SOL'), ['0.5', '1', '5'], 'the old default is not a choice');
  assert.deepEqual(presetsOf({ tradePresets: { buy: { SOL: ['2', '3', '25%'] } } }, 'buy', 'SOL'), ['2', '3', '25%']);
  assert.deepEqual(presetsOf({ tradePresets: { buy: { SOL: ['2', 'x', '25%'] } } }, 'buy', 'SOL'), ['0.5', '1', '2', '5'], 'a damaged setting falls back');
  assert.deepEqual(readPresets('0.2 0.5 3 25%', { coin: 'SOL', side: 'buy' }), { list: ['0.2', '0.5', '3', '25%'] });
  assert.deepEqual(readPresets('0.5 SOL, 1 SOL, 100 %', { coin: 'SOL', side: 'sell' }), { list: ['0.5', '1', '100%'] });
  assert.deepEqual(readPresets('25 50 100', { coin: 'USD', side: 'sell' }), { ask: ['25', '50', '100'] });
  assert.throws(() => readPresets('1 2', { coin: 'SOL', side: 'buy' }), /four values/); assert.throws(() => readPresets('1 2', { coin: 'USD', side: 'buy' }), /three values/);
  assert.equal(validPreset('0'), false);
  assert.equal(parseSlippage('12.5%'), 1250); assert.throws(() => parseSlippage('0'), /from 0\.1 to 20/); assert.throws(() => parseSlippage('21'), /from 0\.1 to 20/);
});

test('price impact is an exact figure', () => {
  assert.equal(impactText(0.1318), '0.132%'); assert.equal(impactText(1.254), '1.25%'); assert.equal(impactText(0), '0%'); assert.equal(impactText(0.0002), '<0.001%');
});

test('selling a fixed worth: scaled quotes; a holding worth less, or a pool too thin, is never sold as something else', async () => {
  const flat = async u => ({ out: u / 2n });
  assert.equal((await unitsWorth({ target: 100n, held: 1000n, quote: flat })).units, 200n);
  assert.equal((await unitsWorth({ target: 600n, held: 1000n, quote: flat })).short.out, 500n);
  const curve = async u => ({ out: u * 1_000_000n / (u + 1_000_000n) });   // a pool with real price impact
  const r = await unitsWorth({ target: 400_000n, held: 10_000_000n, quote: curve }); assert.ok(r.quote.out > 390_000n && r.quote.out < 410_000n);
  await assert.rejects(unitsWorth({ target: 100n, held: 10n ** 9n, quote: async u => ({ out: u > 500n ? 10n ** 9n : 1n }) }), /too thin|No price/);
});

test('a Solana card: 0.5, 1, 5 SOL and $50, $100, $500 on both sides, each with Custom; exact impact; no PnL card yet', async () => {
  const h = harness(), { m, id } = await h.sol(), d = data(m);
  for (const [p, custom] of [['xb', `xx:${id}:buy`], ['xs', `xx:${id}:sell`]]) { for (const v of ['0.5', '1', '5']) assert.ok(d.includes(`${p}:${id}:a${v}`)); assert.ok(d.includes(custom)); }
  for (const [p, custom] of [['cb', `cx:${id}`], ['cs', `cs:${id}:x`]]) { for (const v of ['50', '100', '500']) assert.ok(d.includes(`${p}:${id}:a${v}`)); assert.ok(d.includes(custom)); }
  assert.ok(!d.some(x => x.startsWith('xp:')), 'no position taken, no PnL card');
  assert.ok(!buttons(m).some(b => /^(Alert|Share|Info|Menu|Home)$/.test(b.label)), 'those are links in the text');
  h.store.recordTrade({ userId: h.user, network: 'solana', token: MINT, wallet: h.wallets.defaultWallet(h.user, 'solana').address, side: 'buy', native: SOL, tokens: 1000n, tx: 't1', usd: 1 });
  assert.ok(data(await h.text(MINT)).some(x => x.startsWith('xp:')), 'after a buy it shows');
});

test('Alert, Share, Info and Menu links open their screens; another user\'s or an unknown card opens Home', async () => {
  const h = harness(), { m, id } = await h.sol();
  for (const p of [`t_a_${id}`, `t_s_${id}`, `t_i_${id}`, 't_menu']) assert.ok(m.text.includes(`?start=${p})`), p);
  assert.match((await h.start(`t_s_${id}`)).text, /Share \$.* and earn/);
  assert.match((await h.start(`t_a_${id}`)).text, /Alert for/);
  assert.ok(data(await h.start(`t_i_${id}`)).some(d => d.startsWith(`xi:${id}`) || d.startsWith(`xr:${id}`)));
  const home = (await h.start('t_menu')).text;
  assert.equal((await h.start('t_s_czzzz')).text, home);
  const discord = harness({ platform: 'discord' }), c = (await discord.sol()).m;
  assert.doesNotMatch(c.text, /\?start=/); assert.ok(buttons(c).length <= 25);
  for (const l of ['Alert', 'Share', 'Info', 'Home']) assert.ok(buttons(c).some(b => b.label === l), `Discord keeps ${l}`);
});

test('Custom on a buy: percent of the SOL, SOL, a refused unit, and more than the wallet holds', async () => {
  const h = harness(), { id } = await h.sol();
  await h.press(`xx:${id}:buy`);
  assert.match((await h.text('30 usdc')).text, /in SOL, not USDC/);
  assert.match((await h.text('25%')).text, /Spend 2\.5 SOL on/, 'the question stayed open');
  await h.press(`xx:${id}:buy`); assert.match((await h.text('0.2')).text, /Spend 0\.2 SOL on/);
  await h.press(`xx:${id}:buy`); assert.match((await h.text('11')).text, /holds 10 SOL, less than 11 SOL/);
  await h.press(`xx:${id}:buy`); const all = (await h.text('100%')).text; assert.match(all, /Spend 9\.\d+ SOL on/, 'the network fee is left behind');
});

test('Custom on a sale: percent, SOL worth and tokens; a bare 25 asks, and more than it is worth asks', async () => {
  const h = harness(), { id } = await h.sol();   // 5,000 tokens held, 1,000 for 1 SOL
  await h.press(`xx:${id}:sell`); assert.match((await h.text('50%')).text, /Sell 2,?500 \$/);
  await h.press(`xx:${id}:sell`); assert.match((await h.text('2 SOL')).text, /Sell 2,?02\d(\.\d+)? \$/, 'after the 1% fee it brings 2 SOL');
  await h.press(`xx:${id}:sell`);
  let m = await h.text('25');
  assert.deepEqual(data(m).slice(0, 2), [`xs:${id}:p25`, `xs:${id}:a25`]);
  m = await h.press(`xs:${id}:a25`);
  assert.match(m.text, /would sell for about \*\*4\.95 SOL\*\* now, less than 25 SOL\. Nothing was sold/);
  assert.ok(data(m).includes(`xs:${id}:p100`)); assert.ok(!data(m).some(d => d.startsWith('ok:')));
  assert.match((await h.press(`xs:${id}:50`)).text, /Sell 2,?500 \$/, 'a button on an older card is a percent');
});

test('Settings: own buy and sell buttons land on the card, unclear percents ask, Reset; custom slippage', async () => {
  const h = harness();
  let m = await h.say('command', { command: 'settings' });
  for (const d of ['pset:buy', 'pset:sell', 'slip:x']) assert.ok(data(m).includes(d), d);
  assert.ok(data(await h.press('pset:buy')).includes('pset:buy:SOL'));
  await h.press('pset:buy:SOL'); await h.text('0.3 2 3 25%');
  await h.press('pset:sell:USD'); m = await h.text('25 50 100');
  assert.match(m.text, /percents of your holding, or amounts in dollars/);
  await h.press(data(m).find(d => d.includes('p25')));
  let { m: card, id } = await h.sol();
  for (const d of [`xb:${id}:a0.3`, `xb:${id}:a2`, `xb:${id}:p25`, `cs:${id}:p25`, `cs:${id}:p100`]) assert.ok(data(card).includes(d), d);
  assert.ok(data(card).includes(`xx:${id}:buy`), 'Custom stays');
  await h.press('pset:buy:SOL:r'); assert.ok(data((await h.sol()).m).some(d => d.endsWith(':a0.5')));
  await h.press('slip:x'); assert.match((await h.text('50')).text, /from 0\.1 to 20/); await h.text('12.5');
  assert.equal(h.engine.slippageOf(h.user), 1250);
  h.calls.length = 0; ({ id } = await h.sol()); await h.press(`xb:${id}:a1`);
  assert.ok(h.calls.some(c => c[0] === 'solOrder' && c[1].slippageBps === 1250), 'it reaches the quote');
});

test('TP / SL: a typed level and share', async () => {
  const h = harness(), { id } = await h.sol(), seen = [];
  h.engine.orderReview = async (u, io, ...a) => { seen.push(a); return io.send({ text: 'review' }); };
  let m = await h.press(`xo:${id}`); assert.ok(data(m).includes(`oc:${id}:tp:x`));
  await h.press(`oc:${id}:tp:x`); m = await h.text('+42.5%');
  await h.press(data(m).find(d => d.endsWith(':x'))); assert.match((await h.text('0')).text, /1 to 100/); await h.text('33%');
  assert.deepEqual(seen, [[id, 'tp', 4250, 33]]);
  await h.press(`oc:${id}:sl:x`); assert.match((await h.text('100')).text, /from 1 to 99/);
});

test('Robinhood Chain: USDG icon, and the buttons really spend and return USDG there', async () => {
  const h = harness(), m = await h.text(TOKEN), id = idOf(m), evm = h.wallets.defaultWallet(h.user, 'evm').address;
  assert.match(m.text, /\{e:usdg\} 200/); assert.doesNotMatch(m.text, /\{e:usdc\}/);
  assert.ok(buttons(m).filter(b => /^(cb|cx):/.test(b.data ?? '')).every(b => b.icon === 'usdg'));
  let r = await h.press(`cb:${id}:a50`);
  assert.match(r.text, /buy with USDG[\s\S]*Spend \$50\.00 of USDG on/);
  let b = h.calls.filter(c => c[0] === 'quote').at(-1)[1];
  assert.deepEqual([b.originChainId, b.destinationChainId, b.originCurrency, b.destinationCurrency, b.user, b.recipient, b.amount], [4663, 4663, USDG, TOKEN, evm, evm, '50000000']);
  r = await h.press(`cs:${id}:a100`);
  assert.match(r.text, /sale to USDG[\s\S]*You get about \$100\.00 in USDG/);
  b = h.calls.filter(c => c[0] === 'quote').at(-1)[1]; assert.deepEqual([b.originCurrency, b.destinationCurrency, b.recipient], [TOKEN, USDG, evm]);
  await h.press(`cx:${id}`); assert.match((await h.text('25%')).text, /Spend \$50\.00 of USDG/, 'a quarter of the $200');
});

test('Robinhood Chain without enough USDG: nothing is swapped unasked; USDC is its own button', async () => {
  const h = harness({ usdg: 10_000_000n }), id = idOf(await h.text(TOKEN)); h.calls.length = 0;
  const m = await h.press(`cb:${id}:a50`);
  assert.match(m.text, /holds \$10\.00 of USDG on Robinhood Chain, less than \$50\.00/);
  assert.equal(h.calls.filter(c => c[0] === 'quote').length, 0);
  assert.equal(buttons(m)[0].label, 'Use $50 of USDC'); assert.equal(buttons(m)[0].data, `cb:${id}:a50:u`);
  const poor = harness({ usdg: 0n, usdc: 0n }), p = await poor.press(`cb:${idOf(await poor.text(TOKEN))}:a50`);
  assert.ok(!data(p).some(d => d.endsWith(':u')), 'no USDC to offer');
});

test('a slippage above 5% reaches KyberSwap as it was set (it acted as 5% before); Jupiter\'s impact is read as a loss', async () => {
  let built = null;
  const json = d => ({ ok: true, status: 200, json: async () => d, text: async () => JSON.stringify(d), headers: new Headers() });
  const kyber = async (url, o) => { if (o?.body) built = JSON.parse(o.body); return json({ code: 0, data: built ? { routerAddress: KYBER_ROUTER, data: '0x12', transactionValue: '1', amountOut: '5' } : { routerAddress: KYBER_ROUTER, routeSummary: { tokenIn: '0xEeeeeEeeeEeEeeEeEeEeeEEEeeeeEeeeeeeeEEeE', tokenOut: TOKEN, amountIn: '1', amountOut: '5' } } }); };
  const signer = { address: '0x' + '2'.repeat(40), sendTransaction: async () => ({ hash: '0x1', wait: async () => ({ status: 1 }) }) };
  for (const [set, want] of [[1000, 1000], [2000, 2000], [300, 300]]) { built = null; await defaultAnyTools.evmTrade({ net: BNB, signer, token: TOKEN, side: 'buy', amountIn: 1n, slippageBps: set, fee: null, fetchImpl: kyber }); assert.equal(built.slippageTolerance, want); }
  const order = i => defaultAnyTools.solOrder({ apiKey: 'k', inputMint: 'A', outputMint: 'B', amount: 1n, slippageBps: 300, fetchImpl: async () => json({ inputMint: 'A', outputMint: 'B', outAmount: '5', ...(i == null ? {} : { priceImpact: i }) }) }).then(o => o.priceImpact);
  assert.equal(await order(-0.132), 0.132); assert.equal(await order(0.01), 0); assert.equal(await order(null), null);
});

test('labels (29 Dec 2026): X SOL and $X, Sell on the first native button only; Alert with the other links, the price on its own line', async () => {
  const h = harness(), { id } = await h.sol(), labels = (m, i) => m.buttons[i].map(b => b.label);
  h.engine.saveCardAs(h.user, id, { ...h.engine.cardOf(h.user, id), dex: { priceUsd: 0.5, mcap: 1e6, liquidityUsd: 5e4 } });
  const m = h.engine.cardMessage(h.user, id, h.engine.cardOf(h.user, id), { coin: 0n, nat: { symbol: 'SOL', decimals: 9 } });
  assert.deepEqual([0, 1, 2, 3, 4].map(i => labels(m, i)), [['0.5 SOL', '1 SOL', '2 SOL'], ['5 SOL', 'X SOL'], ['Sell 0.5', '1 SOL', '5 SOL', 'X SOL'], ['$50', '$100', '$500', '$X'], ['$50', '$100', '$500', '$X']]);
  assert.match(m.text, /Liq: \$50\.0K\n\{e:balance\} Price: \$0\.500\n/);
  assert.match(m.text.split('\n').at(-1), /\[Alert\].* · .*\[Share\].* · .*\[Info\].* · .*\[Menu\]/);
  // Too wide for one row: still one Sell.
  h.engine.savePresets(h.user, 'sell', 'SOL', ['0.125', '0.25', '10']);
  const wide = h.engine.presetRow(h.user, 'sell', 'SOL', { prefix: 'xs:c1', custom: 'xx:c1:sell', style: 'danger', word: 'Sell' });
  assert.deepEqual(wide.map(r => r.map(b => b.label)), [['Sell 0.125 SOL', '0.25 SOL'], ['10 SOL', 'X SOL']]);
});

test('five green buy buttons (30 Dec 2026): three on top, two below, from 0.5; three saved before stay; long ones go two to a row', async () => {
  const h = harness(), row = () => h.engine.presetRow(h.user, 'buy', 'SOL', { prefix: 'xb:c1', custom: 'xx:c1:buy', style: 'success' }).map(r => r.map(b => b.label));
  assert.deepEqual(row(), [['0.5 SOL', '1 SOL', '2 SOL'], ['5 SOL', 'X SOL']]);
  h.engine.savePresets(h.user, 'buy', 'SOL', ['0.3', '2', '25%']);
  assert.deepEqual(row(), [['0.3 SOL', '2 SOL', '25%'], ['X SOL']]);
  h.engine.savePresets(h.user, 'buy', 'SOL', ['0.12345678', '1', '2', '3']);
  assert.deepEqual(row(), [['0.12345678 SOL', '1 SOL'], ['2 SOL', '3 SOL'], ['X SOL']]);
  assert.match((await h.press('pset:buy:SOL')).text, /Send four new ones/); assert.match((await h.press('pset:sell:SOL')).text, /Send three new ones/);
});
