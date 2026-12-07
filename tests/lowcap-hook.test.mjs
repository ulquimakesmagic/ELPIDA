// ELPIDA low-cap contracts on a local chain: the low-cap factory and hook against Uniswap's own v4 PoolManager. Default
// terms: start $3,000, graduate at $30,000 (×10) in the same locked pool, launch fee configurable. The reference numbers come from
// packages/core/lowcap-economics.mjs.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parseEther, ZeroAddress } from 'ethers';
import { lowCapFixture, launchLowCap, deployHook, trade, v4Art, parse, mined, ETH_USD } from './helpers/lowcap-fixture.mjs';
import { revertsWith, errorSelector } from './helpers/v2-fixture.mjs';
import { poolPrice } from './helpers/v4-fixture.mjs';
import { lowCapTerms, lowCapVirtualToken, lowCapSaleTicks, lowCapVirtualQuote } from '../packages/core/lowcap-economics.mjs';
import { V2, firstBuyCapTokens, maxFirstBuyGross, saleTokens } from '../packages/core/v2-economics.mjs';

const E18 = 10n ** 18n, SUPPLY = V2.tokenSupply;
/** Market cap in US dollars from the pool's sqrt price (tokens per quote unit, both 18 decimals; ETH at $2,500). */
const mcapUsd = sqrtPrice => { const p = (Number(sqrtPrice) / 2 ** 96) ** 2; return 1e9 / p * Number(ETH_USD); };
const VQ = lowCapVirtualQuote({ startMcapUsd: 3_000, graduationMcapUsd: 30_000 }, { quoteUsdE6: 2_500_000_000n, quoteDecimals: 18 });

test('the low-cap factory and hook carry the model: ×10 curve, $3,000 start, MODEL_VERSION 24, launch fee off', async t => {
  const f = await lowCapFixture(t);
  assert.equal(await f.factory.MODEL_VERSION(), 24n);
  assert.equal(await f.hook.MODEL_VERSION(), 24n);
  assert.equal(await f.factory.startMcapUsd(), 3_000n);
  assert.equal(await f.factory.graduationMcapUsd(), 30_000n);
  assert.equal(await f.factory.launchFee(), 0n, 'launch fee off');
  assert.equal(await f.factory.launchFeeUsd(), 0n);
  assert.equal(await f.factory.testSized(), false);
  assert.equal(await f.factory.virtualToken(), lowCapVirtualToken());
  assert.equal(await f.hook.VIRTUAL_TOKEN(), lowCapVirtualToken());
  assert.equal(await f.hook.SALE_TICKS(), 23_030n);
  assert.equal(await f.factory.nativeVirtualQuote(), VQ, '$3,000 × 30,000/27,000 of ETH, rounded up');
  assert.equal(await f.factory.quoteVirtual(f.usdc.target), lowCapVirtualQuote({ startMcapUsd: 3_000, graduationMcapUsd: 30_000 }, { quoteUsdE6: 1_000_000n, quoteDecimals: 6 }));
  assert.equal((await f.factory.hook()).toLowerCase(), f.hook.target.toLowerCase());
});

test('with the fee off a launch costs no fee: the treasury and the factory receive nothing, and the creator pays only gas', async t => {
  const f = await lowCapFixture(t);
  const before = await f.provider.getBalance(f.treasury);
  const l = await launchLowCap(f);
  assert.equal(await f.provider.getBalance(f.treasury), before, 'the treasury got no launch fee');
  assert.equal(await f.provider.getBalance(f.factory.target), 0n);
  assert.equal(await f.provider.getBalance(f.hook.target), 0n);
  assert.equal(await f.factory.isElpidaToken(l.token.target), true);
  assert.equal(l.bought, 0n, 'no first buy');
  const events = parse(f.factory, l.receipt, 'Launched');
  assert.equal(events.length, 1);
  assert.equal(parse(f.factory, l.receipt, 'LaunchFeePaid').length, 0);
  assert.equal(await f.factory.launches(), 1n);
});

test('the factory takes exactly the first buy: extra value, a fee in USDC, or value on an ERC-20 pair all revert', async t => {
  const f = await lowCapFixture(t);
  await revertsWith(launchLowCap(f, { firstBuy: parseEther('0.01'), value: parseEther('0.01') + 1n }), 'value');
  await revertsWith(launchLowCap(f, { firstBuy: parseEther('0.01'), value: parseEther('0.01') - 1n }), 'value');
  await revertsWith(launchLowCap(f, { value: 1n }), 'value');
  await revertsWith(launchLowCap(f, { inUsdc: true }), 'no launch fee');
  await revertsWith(launchLowCap(f, { pair: 'usdc', firstBuy: 100n * 10n ** 6n, value: 1n }), 'value');
  assert.equal(await f.factory.launches(), 0n, 'nothing launched');
  const ok = await launchLowCap(f, { firstBuy: parseEther('0.01') });
  assert.ok(ok.bought > 0n);
  const usdc = await launchLowCap(f, { pair: 'usdc', firstBuy: 50n * 10n ** 6n, symbol: 'HOPEU' });
  assert.ok(usdc.bought > 0n, 'a USDC-paired launch with a 50 USDC first buy');
});

test('it starts at $3,000, sells 75.97% on the curve and graduates at $30,000 in the same pool', async t => {
  const f = await lowCapFixture(t);
  const l = await launchLowCap(f);
  const info = await f.hook.launchOf(l.token.target);
  assert.equal(info.upperTick - info.lowerTick, 23_030n);
  const start = await poolPrice(f, l);
  const startMcap = mcapUsd(start.sqrtPrice);
  assert.ok(startMcap >= 3_000 && startMcap < 3_000 * 1.001, `starts at $${startMcap.toFixed(2)}`);
  const sale = await f.hook.saleRemaining(l.token.target);
  const expected = saleTokens({ vT: lowCapVirtualToken(), multiple: 10n });
  assert.ok((sale > expected ? sale - expected : expected - sale) < expected / 10_000n, `the sale position holds ${sale / E18} tokens`);
  assert.ok(Math.abs(Number(sale) / Number(SUPPLY) - 0.7597) < 0.0005, 'about 75.97% of the supply');
  await f.advance(61);
  const half = await trade(f, l, { buy: true, amount: parseEther('1') });
  assert.equal((await f.hook.launchOf(l.token.target)).graduated, false);
  assert.equal(parse(f.hook, half, 'Milestone').length, 0, '1 ETH ($2,500) does not reach $30,000');
  const midMcap = mcapUsd((await poolPrice(f, l)).sqrtPrice);
  assert.ok(midMcap > 3_000 && midMcap < 30_000, `$${midMcap.toFixed(0)} part way`);
  const grad = await trade(f, l, { buy: true, amount: parseEther('3') });
  const [m] = parse(f.hook, grad, 'Milestone');
  assert.ok(m, 'the second buy crossed $30,000');
  // The curve raises vQ × (√10 − 1) ≈ 2.883 ETH ≈ $7,207 in total.
  const raised = Number(m.args.saleQuote) / 1e18;
  assert.ok(raised > 2.85 && raised < 2.92, `the curve raised ${raised.toFixed(4)} ETH into the locked pool`);
  const after = await f.hook.launchOf(l.token.target);
  assert.equal(after.graduated, true);
  const gradMcap = startMcap * 1.0001 ** 23_030;
  assert.ok(gradMcap > 30_000 && gradMcap < 30_000 * 1.0035, `graduates at $${gradMcap.toFixed(0)}`);
  assert.equal(after.upperTick, info.upperTick, 'ticks do not change');
});

test('graduation is not a migration: trading carries on in the same pool, with the price continuous and no sell wall', async t => {
  const f = await lowCapFixture(t);
  const l = await launchLowCap(f);
  await f.advance(61);
  const trader = f.signers[1], who = await trader.getAddress();
  await trade(f, l, { signer: trader, buy: true, amount: parseEther('2') });
  const beforeTick = (await poolPrice(f, l)).tick;
  const grad = await trade(f, l, { signer: trader, buy: true, amount: parseEther('2') });
  assert.equal(parse(f.hook, grad, 'Milestone').length, 1);
  const atGraduation = await poolPrice(f, l);
  // The pool's price is tokens per quote, so the token getting dearer is the tick falling.
  assert.ok(atGraduation.tick < beforeTick, 'the token kept getting dearer through the milestone');
  assert.ok(atGraduation.liquidity > 0n, 'liquidity is in place above the milestone price: no gap');
  // After graduation: buys and sells both work, in the same pool key.
  const held = await l.token.balanceOf(who);
  assert.ok(held > 0n);
  const ethBefore = await f.provider.getBalance(who);
  await trade(f, l, { signer: trader, buy: false, amount: held / 2n });
  assert.ok(await f.provider.getBalance(who) > ethBefore - parseEther('0.01'), 'selling half the position after graduation paid out');
  const priceAfterSell = await poolPrice(f, l);
  assert.ok(priceAfterSell.tick > atGraduation.tick, 'a sell makes the token cheaper again, smoothly from where it stood');
  assert.ok(priceAfterSell.liquidity > 0n, 'the one pool still has liquidity after the sell');
  const rest = await l.token.balanceOf(who);
  await trade(f, l, { signer: trader, buy: false, amount: rest });
  assert.equal(await l.token.balanceOf(who), 0n, 'the whole position exits through the same pool');
  assert.ok((await poolPrice(f, l)).liquidity > 0n, 'and it is still there: nothing was withdrawn, nothing migrated');
  await trade(f, l, { signer: trader, buy: true, amount: parseEther('0.5') });
  assert.equal((await f.hook.launchOf(l.token.target)).graduated, true);
  // Nobody else can open a pool with this hook: its beforeInitialize refuses everyone but the hook itself.
  await revertsWith(f.manager.connect(f.signers[0]).initialize([ZeroAddress, f.addresses[4], 0, 10, f.hook.target], 1n << 96n), errorSelector(f.hook, 'OnlyElpida'));
});

test('fees split 50% traders / 30% creator / 20% treasury, as V2.3', async t => {
  const f = await lowCapFixture(t);
  const l = await launchLowCap(f);
  await f.advance(61);
  await trade(f, l, { buy: true, amount: parseEther('1') });
  const [owed] = await f.hook.ledgers(l.token.target);
  const o = [...owed].map(Number), fee = parseEther('1') * 125n / 10_000n;
  assert.equal(Number(fee), 12_500_000_000_000_000);
  // [creator, traderAirdrop, flywheel, holderRewards, treasury]
  assert.equal(o[0], Number(fee * 3_000n / 10_000n), 'creator 30%');
  assert.equal(o[1], Number(fee * 5_000n / 10_000n), 'traders 50%');
  assert.equal(o[2], 0, 'no flywheel');
  assert.equal(o[3], 0, 'no holder rewards');
  assert.ok(Math.abs(o[4] - Number(fee * 2_000n / 10_000n)) <= 4, 'treasury 20% and the rounding remainder');
  assert.equal(await f.hook.traderAirdropVault(), f.airdrop);
  assert.equal(await f.hook.flywheelVault(), ZeroAddress);
});

test('the anti-snipe fee, the fee range and the 3% first-buy cap are V2.3’s', async t => {
  const f = await lowCapFixture(t);
  assert.equal(await f.hook.SNIPE_START_BPS(), 9_000n);
  assert.equal(await f.hook.SNIPE_WINDOW(), 60n);
  assert.equal(await f.hook.FIRST_BUY_CAP(), firstBuyCapTokens());
  await revertsWith(launchLowCap(f, { feeBps: 99 }), errorSelector(f.hook, 'FeeOutOfRange'));
  await revertsWith(launchLowCap(f, { feeBps: 401 }), errorSelector(f.hook, 'FeeOutOfRange'));
  const l = await launchLowCap(f, { feeBps: 200 });
  const early = await trade(f, l, { buy: true, amount: parseEther('0.1') });
  const [e1] = parse(f.hook, early, 'Fee');
  assert.ok(e1.args.feeBps > 5_000n, `a buy right after launch pays the anti-snipe fee (${e1.args.feeBps} bps)`);
  assert.ok(e1.args.lockedBonus > 0n, 'the surplus is locked into the liquidity');
  await f.advance(61);
  const late = await trade(f, l, { buy: true, amount: parseEther('0.1') });
  const [e2] = parse(f.hook, late, 'Fee');
  assert.equal(e2.args.feeBps, 200n, 'a minute later it is the token’s own fee');
  assert.equal(e2.args.lockedBonus, 0n);
  // The first buy cap is 3% of supply: at a $3,000 start that is a small buy (about $90), not $600 as at $20,000.
  const max = maxFirstBuyGross({ feeBps: 125, vQ: VQ, vT: lowCapVirtualToken() });
  assert.ok(max > parseEther('0.03') && max < parseEther('0.05'), `the cap allows about ${Number(max) / 1e18} ETH`);
  const top = await launchLowCap(f, { firstBuy: max, symbol: 'TOP' });
  assert.ok(top.bought <= firstBuyCapTokens() && top.bought > firstBuyCapTokens() * 99n / 100n);
  await revertsWith(launchLowCap(f, { firstBuy: max + parseEther('0.001'), symbol: 'OVER' }), errorSelector(f.hook, 'FirstBuyAboveCap'));
});

test('the hook refuses a curve whose virtual token and sale width describe different multiples', async t => {
  const f = await lowCapFixture(t), ok = lowCapTerms();
  const good = await deployHook(f, { virtualToken: ok.virtualToken, saleTicks: ok.saleTicks, minFeeBps: 50 }); // a different min fee: another address
  assert.equal(await good.SALE_TICKS(), 23_030n);
  for (const [why, virtualToken, saleTicks] of [
    ['×5 virtual token with ×10 ticks', 1_250_000_000n * E18, 23_030],
    ['×10 virtual token with ×5 ticks', ok.virtualToken, 16_100],
    ['one spacing too narrow', ok.virtualToken, 23_020],
    ['one spacing too wide', ok.virtualToken, 23_040],
    ['not a multiple of the tick spacing', ok.virtualToken, 23_035],
    ['zero width', ok.virtualToken, 0],
    ['negative width', ok.virtualToken, -23_030],
    ['virtual token equal to the supply', SUPPLY, 23_030],
    ['virtual token below the supply', SUPPLY - 1n, 23_030],
    ['virtual token above 100 × supply', SUPPLY * 100n + 1n, 10],
    ['width above 100,000 ticks', ok.virtualToken, 100_010],
  ]) await assert.rejects(deployHook(f, { virtualToken, saleTicks }), Error, why);
});

test('the factory only accepts a hook for the same curve, treasury and factory, and only once', async t => {
  // A valid ×5 hook (1.25 × supply, 16,100 ticks) against a ×10 factory.
  const f = await lowCapFixture(t, { hookArgs: [1_250_000_000n * E18, 16_100], wireHook: false });
  assert.equal(await f.hook.SALE_TICKS(), 16_100n);
  await revertsWith(f.factory.connect(f.owner).setHook(f.hook.target), 'curve');
  await revertsWith(f.factory.connect(f.signers[1]).setHook(f.hook.target), 'owner only/set');
  assert.equal(await f.factory.hook(), ZeroAddress);
  await revertsWith(launchLowCap(f), 'hook/reward');
  const g = await lowCapFixture(t);
  await revertsWith(g.factory.connect(g.owner).setHook(g.hook.target), 'owner only/set');
});

test('the factory rejects terms it cannot serve', async t => {
  const f = await lowCapFixture(t);
  const make = (t, s, g, m, fee = 0) => f.deploy(v4Art('ElpidaLowCapFactory'), t, s, g, m, fee);
  await assert.rejects(make(f.treasury, 0, 10, false), /start market cap/);
  await assert.rejects(make(f.treasury, 1_000_001, 3_000_000_000, false), /start market cap/);
  await assert.rejects(make(f.treasury, 3_000, 5_999, false), /graduation market cap/);
  await assert.rejects(make(f.treasury, 3_000, 3_000_001, false), /graduation market cap/);
  await assert.rejects(make(ZeroAddress, 3_000, 30_000, false), /zero address/);
  const edge = await make(f.treasury, 3_000, 6_000, false);
  assert.equal(await edge.virtualToken(), SUPPLY * 2n, '×2 → vT = 2 × supply');
  const wide = await make(f.treasury, 1_000, 1_000_000, false);
  assert.equal(await wide.virtualToken(), SUPPLY * 1_000n / 999n);
  assert.equal(await wide.testSized(), false);
  const small = await make(f.treasury, 50, 500, false);
  assert.equal(await small.testSized(), true, 'a $50 start is test-sized');
});

test('launch controls are the V2.3 factory’s: guardian stop, treasury resume, daily cap', async t => {
  const f = await lowCapFixture(t);
  const guardian = f.signers[3], g = await guardian.getAddress();
  await revertsWith(f.factory.connect(f.signers[1]).setGuardian(g), 'owner only');
  await mined(f.factory.connect(f.owner).setGuardian(g));
  await mined(f.factory.connect(f.owner).setDailyLaunchCap(2));
  assert.equal(await f.factory.launchesLeftToday(), 2n);
  await launchLowCap(f, { symbol: 'A' });
  await launchLowCap(f, { symbol: 'B' });
  await revertsWith(launchLowCap(f, { symbol: 'C' }), 'daily launch cap');
  assert.equal(await f.factory.launchesLeftToday(), 0n);
  await mined(f.factory.connect(f.owner).setDailyLaunchCap(0));
  assert.equal(await f.factory.launchesLeftToday(), 2n ** 256n - 1n, 'uncapped');
  await mined(f.factory.connect(guardian).pauseLaunches());
  assert.equal(await f.factory.launchesLeftToday(), 0n);
  await revertsWith(launchLowCap(f), 'launches paused');
  await revertsWith(f.factory.connect(guardian).resumeLaunches(), 'owner only');
  await mined(f.factory.connect(f.owner).resumeLaunches());
  await launchLowCap(f, { symbol: 'D' });
});

test('custom terms work end to end, including a multiple that is not a whole number ($2,000 → $15,000, ×7.5)', async t => {
  for (const [start, grad] of [[2_000, 15_000], [5_000, 25_000], [3_000, 45_000]]) {
    const f = await lowCapFixture(t, { startMcapUsd: start, graduationMcapUsd: grad });
    const terms = lowCapTerms({ startMcapUsd: start, graduationMcapUsd: grad });
    assert.equal(await f.hook.VIRTUAL_TOKEN(), terms.virtualToken, `${start}→${grad}`);
    assert.equal(await f.hook.SALE_TICKS(), BigInt(terms.saleTicks));
    const vq = lowCapVirtualQuote({ startMcapUsd: start, graduationMcapUsd: grad }, { quoteUsdE6: 2_500_000_000n, quoteDecimals: 18 });
    assert.equal(await f.factory.nativeVirtualQuote(), vq);
    const l = await launchLowCap(f);
    const startMcap = mcapUsd((await poolPrice(f, l)).sqrtPrice);
    assert.ok(startMcap >= start && startMcap < start * 1.001, `$${start} start: ${startMcap.toFixed(2)}`);
    await f.advance(61);
    const r = grad / start, raised = Number(vq) / 1e18 * (Math.sqrt(r) - 1);
    const crossing = await trade(f, l, { buy: true, amount: BigInt(Math.floor((raised * 1.05 + 0.01) * 1e18)) });
    const [m] = parse(f.hook, crossing, 'Milestone');
    assert.ok(m, `${start}→${grad} graduated`);
    assert.ok(Math.abs(Number(m.args.saleQuote) / 1e18 / raised - 1) < 0.01, 'raised the modelled amount');
    assert.equal((await f.hook.launchOf(l.token.target)).graduated, true);
  }
});

test('the JavaScript tick count is accepted by the hook for a spread of terms, and one spacing less is refused', async t => {
  const f = await lowCapFixture(t);
  let minFeeBps = 10; // each accepted hook differs in its minimum fee, so no two share a CREATE2 address
  for (const [start, grad] of [[100, 200], [50, 500], [1_000, 25_000], [3_000, 30_000], [7_000, 31_000], [10_000, 100_000], [20_000, 100_000], [1, 1000]]) {
    const terms = lowCapTerms({ startMcapUsd: start, graduationMcapUsd: grad });
    const hook = await deployHook(f, { virtualToken: terms.virtualToken, saleTicks: terms.saleTicks, minFeeBps: ++minFeeBps });
    assert.equal(await hook.SALE_TICKS(), BigInt(terms.saleTicks), `${start}→${grad}: ${terms.saleTicks} ticks`);
    assert.equal(await hook.VIRTUAL_TOKEN(), terms.virtualToken);
    assert.equal(lowCapSaleTicks({ startMcapUsd: start, graduationMcapUsd: grad }), terms.saleTicks);
    await assert.rejects(deployHook(f, { virtualToken: terms.virtualToken, saleTicks: terms.saleTicks - 10 }), Error, `${start}→${grad}: one spacing narrower`);
  }
});

test('the hook is ElpidaV23Hook with only the curve made configurable: nothing else differs', () => {
  const code = (path, name) => readFileSync(new URL(path, import.meta.url), 'utf8').split('\n').map(l => l.replace(name, 'ElpidaHook').trim()).filter(l => l && !l.startsWith('//'));
  const base = code('../contracts/evm/v2/ElpidaV23Hook.sol', 'ElpidaV23Hook'), low = code('../contracts/evm/v2/ElpidaLowCapHook.sol', 'ElpidaLowCapHook');
  const count = lines => lines.reduce((m, l) => m.set(l, (m.get(l) ?? 0) + 1), new Map());
  const diff = (a, b) => { const cb = count(b); return [...count(a)].flatMap(([l, n]) => Array(Math.max(0, n - (cb.get(l) ?? 0))).fill(l)); };
  assert.deepEqual(diff(base, low), [
    'uint256 public constant VIRTUAL_TOKEN = 1_250_000_000 ether;',
    'int24 public constant SALE_TICKS = 16_100;',
    'uint256 public constant MODEL_VERSION = 23;',
    'constructor(IPoolManager manager, address factory_, address treasury_, address airdrop_, address flywheel_, address holder_, uint256 minFeeBps_) BaseHook(manager) {',
  ], 'lines the low-cap hook drops');
  assert.deepEqual(diff(low, base).map(l => l.replace(/\s+\/\/.*$/, '')), [
    'uint256 public immutable VIRTUAL_TOKEN;',
    'int24 public immutable SALE_TICKS;',
    'uint256 public constant MODEL_VERSION = 24;',
    'constructor(IPoolManager manager, address factory_, address treasury_, address airdrop_, address flywheel_, address holder_, uint256 minFeeBps_, uint256 virtualToken_, int24 saleTicks_) BaseHook(manager) {',
    'if (virtualToken_ <= TOKEN_SUPPLY || virtualToken_ > TOKEN_SUPPLY * 100) revert BadTerms();',
    'if (saleTicks_ <= 0 || saleTicks_ % TICK_SPACING != 0 || saleTicks_ > 100_000) revert BadTerms();',
    'uint256 sq = TickMath.getSqrtPriceAtTick(saleTicks_);',
    'uint256 reached = FullMath.mulDiv(sq, sq, Q96);',
    'uint256 wanted = FullMath.mulDiv(virtualToken_, Q96, virtualToken_ - TOKEN_SUPPLY);',
    'uint256 one = TickMath.getSqrtPriceAtTick(TICK_SPACING);',
    'uint256 spacingRatio = FullMath.mulDiv(one, one, Q96);',
    'if (reached < wanted || FullMath.mulDiv(reached, Q96, spacingRatio) >= wanted) revert BadTerms();',
    'VIRTUAL_TOKEN = virtualToken_; SALE_TICKS = saleTicks_;',
  ], 'lines the low-cap hook adds');
});

test('both contracts fit the EVM size limit and the factory keeps V2’s launch ABI', async t => {
  const f = await lowCapFixture(t);
  for (const name of ['ElpidaLowCapFactory', 'ElpidaLowCapHook']) assert.ok(v4Art(name).evm.deployedBytecode.object.length / 2 <= 24_576, `${name} fits`);
  const v2 = v4Art('ElpidaV2Factory').abi.find(x => x.name === 'launch'), low = v4Art('ElpidaLowCapFactory').abi.find(x => x.name === 'launch');
  assert.deepEqual(low.inputs, v2.inputs, 'same launch(name,symbol,asset,feeBps,firstBuy,minOut,reward,uri,inUsdc)');
  assert.deepEqual(low.outputs, v2.outputs);
  assert.equal(low.stateMutability, 'payable');
  for (const view of ['launchFee', 'price', 'nativeVirtualQuote', 'quoteVirtual', 'launchesLeftToday', 'requiresMetadata', 'testSized', 'startMcapUsd', 'feeUsdc', 'usdFeed', 'hook', 'treasury', 'approvedQuotes', 'tokenMetadataURI', 'isElpidaToken'])
    assert.ok(v4Art('ElpidaLowCapFactory').abi.some(x => x.name === view), `${view} is readable as on the V2 factory`);
  assert.ok(f.router, 'the Model 11 router trades it unchanged');
});
